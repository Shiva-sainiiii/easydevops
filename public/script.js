// ── STATE ──
const history = [];
let isLoading = false;
let activeController = null;   // AbortController for the in-flight /chat (or /upload) request
let userCancelled = false;     // distinguishes a manual Stop from a network error

// ══════════════════════════════════════════════════════════════════
// APP SETTINGS (localStorage) — small client-only UI preferences.
// Nothing here is security/auth-relevant; safe defaults if storage is
// unavailable or the key is missing/corrupt.
// ══════════════════════════════════════════════════════════════════
const APP_SETTINGS_KEY = 'devops_agent_settings_v1';
const DEFAULT_SETTINGS = { haptics: true, autoscroll: true, confirmClear: true, amoled: false };

function loadAppSettings() {
  try {
    const raw = localStorage.getItem(APP_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch (e) {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveAppSettings() {
  try { localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(appSettings)); } catch (e) {}
}

let appSettings = loadAppSettings();

function applyTheme() {
  document.documentElement.setAttribute('data-theme', appSettings.amoled ? 'amoled' : 'default');
}
applyTheme();

// ══════════════════════════════════════════════════════════════════
// AUTH — GitHub OAuth session check.
// This app never stores its own credentials client-side; it only ever
// asks the server "am I logged in right now?" via the session cookie
// (httponly, so JS can't read/forge it) and reflects whatever the
// server says. /api/me is the single source of truth.
// ══════════════════════════════════════════════════════════════════
let authedUser = null; // { login, avatar_url, vercelConnected, vercelUsername, netlifyConnected, netlifyEmail, renderConnected, renderEmail, aiConnected, aiProvider, aiModel, aiKeyCount } | null

async function checkAuth() {
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    const data = await res.json();
    if (data.logged_in) {
      authedUser = {
        login: data.login,
        avatar_url: data.avatar_url,
        vercelConnected: !!data.vercel_connected,
        vercelUsername: data.vercel_username || null,
        netlifyConnected: !!data.netlify_connected,
        netlifyEmail: data.netlify_email || null,
        renderConnected: !!data.render_connected,
        renderEmail: data.render_email || null,
        aiConnected: !!data.ai_connected,
        aiProvider: data.ai_provider || null,
        aiModel: data.ai_model || null,
        aiKeyCount: data.ai_key_count || 0,
        pendingInvites: data.pending_invites || 0,
      };
      hideLoginGate();
      renderUserBadge();
    } else {
      authedUser = null;
      showLoginGate();
    }
  } catch (e) {
    // Network hiccup — don't hard-fail into the login gate on a transient
    // error, but don't pretend we're logged in either.
    showLoginGate();
  }
}

function showLoginGate() {
  document.getElementById('login-gate').classList.add('show');
  document.getElementById('user-badge').style.display = 'none';
  const params = new URLSearchParams(location.search);
  const err = params.get('auth_error');
  if (err) {
    const banner = document.getElementById('login-error-banner');
    const messages = {
      state_mismatch: 'Login verify nahi hua (state mismatch). Dubara try karo.',
      no_code: 'GitHub se code nahi mila. Dubara try karo.',
      identity_fetch_failed: 'GitHub identity fetch nahi hui. Dubara try karo.',
      access_denied: 'Tumne permission deny kar di. Connect karne ke liye access dena zaroori hai.',
    };
    banner.textContent = messages[err] || `Login error: ${err}`;
    banner.classList.add('show');
    history_replaceCleanUrl();
  }
}

function history_replaceCleanUrl() {
  // Strip ?auth_error=... from the URL bar without a reload, so a page
  // refresh doesn't re-show the same stale error.
  const url = new URL(location.href);
  url.searchParams.delete('auth_error');
  window.history.replaceState({}, '', url.pathname + url.search);
}

function hideLoginGate() {
  document.getElementById('login-gate').classList.remove('show');
}

function renderUserBadge() {
  if (!authedUser) return;
  const badge = document.getElementById('user-badge');
  const avatar = document.getElementById('user-avatar');
  avatar.src = authedUser.avatar_url || '';
  avatar.alt = authedUser.login;
  badge.style.display = 'flex';
  document.getElementById('user-menu-name').textContent = '@' + authedUser.login;
  renderVercelMenuState();
  renderNetlifyMenuState();
  renderRenderMenuState();
  renderAIMenuState();
  renderInviteBadge();
  initNotifBell();
  refreshNotifications();
}

// Pending repo invitations: avatar pe chhota emerald dot + menu me "Invitations (N)" item.
// Markup/CSS ko nahi chhua — dono JS se bante hain, count 0 ho to dono hat jaate hain.
function renderInviteBadge() {
  const n = (authedUser && authedUser.pendingInvites) || 0;
  const badge = document.getElementById('user-badge');
  const menu = document.getElementById('user-menu');
  let dot = document.getElementById('invite-dot');
  if (n > 0 && badge) {
    if (!dot) {
      dot = document.createElement('span');
      dot.id = 'invite-dot';
      dot.style.cssText = 'position:absolute;top:-2px;right:-2px;width:10px;height:10px;border-radius:50%;background:var(--accent);border:2px solid #18181b;pointer-events:none;';
      if (getComputedStyle(badge).position === 'static') badge.style.position = 'relative';
      badge.appendChild(dot);
    }
  } else if (dot) {
    dot.remove();
  }
  let item = document.getElementById('invites-menu-item');
  if (n > 0 && menu) {
    if (!item) {
      item = document.createElement('div');
      item.className = 'user-menu-item';
      item.id = 'invites-menu-item';
      item.onclick = () => {
        menu.classList.remove('show');
        resendMessage('my invitations');
      };
      const nameEl = document.getElementById('user-menu-name');
      if (nameEl) nameEl.insertAdjacentElement('afterend', item);
      else menu.insertBefore(item, menu.firstChild);
    }
    item.textContent = `📨 Invitations (${n})`;
  } else if (item) {
    item.remove();
  }
}

// Sirf invite count refresh — checkAuth() nahi, kyunki wo network hiccup pe login gate dikha deta hai.
async function refreshPendingInvites() {
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    const d = await res.json();
    if (d && d.logged_in && authedUser) {
      authedUser.pendingInvites = d.pending_invites || 0;
      renderInviteBadge();
      refreshNotifications();
    }
  } catch (e) { /* ignore */ }
}

// ══════════════════════════════════════════════════════════════════
// NOTIFICATION BELL (header): repo invites (Accept/Decline) + GitHub notifications.
// Data /api/notifications se; panel DOM textContent se banta hai (XSS safe).
// ══════════════════════════════════════════════════════════════════
let notifState = { invitations: [], notifications: [], unread: 0 };
let notifTimer = null;

function initNotifBell() {
  if (document.getElementById('notif-btn')) return;
  const status = document.querySelector('header .status');
  if (!status) return;
  const btn = document.createElement('button');
  btn.id = 'notif-btn';
  btn.className = 'notif-btn';
  btn.title = 'Notifications';
  btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0"/></svg>';
  btn.onclick = (e) => { e.stopPropagation(); toggleNotifPanel(); };
  const clear = status.querySelector('.clear-chat-btn');
  status.insertBefore(btn, clear || status.firstChild);
  const panel = document.createElement('div');
  panel.id = 'notif-panel';
  document.body.appendChild(panel);
  document.addEventListener('click', (e) => {
    if (!panel.contains(e.target) && e.target !== btn) panel.classList.remove('show');
  });
  if (!notifTimer) {
    notifTimer = setInterval(() => { if (!document.hidden && authedUser) refreshNotifications(); }, 90000);
  }
}

async function refreshNotifications() {
  try {
    const res = await fetch('/api/notifications', { credentials: 'same-origin' });
    if (!res.ok) return;
    const d = await res.json();
    notifState = { invitations: d.invitations || [], notifications: d.notifications || [], unread: d.unread || 0 };
    renderNotifBell();
  } catch (e) { /* ignore */ }
}

function renderNotifBell() {
  const btn = document.getElementById('notif-btn');
  if (!btn) return;
  let badge = btn.querySelector('.notif-badge');
  const n = notifState.unread;
  btn.classList.toggle('has-unread', n > 0);
  if (n > 0) {
    if (!badge) { badge = document.createElement('span'); badge.className = 'notif-badge'; btn.appendChild(badge); }
    badge.textContent = n > 9 ? '9+' : String(n);
  } else if (badge) {
    badge.remove();
  }
  const panel = document.getElementById('notif-panel');
  if (panel && panel.classList.contains('show')) renderNotifPanel();
}

function toggleNotifPanel() {
  const panel = document.getElementById('notif-panel');
  if (!panel) return;
  if (panel.classList.contains('show')) { panel.classList.remove('show'); return; }
  renderNotifPanel();
  panel.classList.add('show');
  refreshNotifications();
}

function renderNotifPanel() {
  const panel = document.getElementById('notif-panel');
  panel.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'notif-head';
  const title = document.createElement('span');
  title.textContent = 'Notifications';
  head.appendChild(title);
  if (notifState.notifications.some(x => x.unread)) {
    const mark = document.createElement('button');
    mark.textContent = 'Sab read karo';
    mark.onclick = async () => {
      try { await fetch('/api/notifications', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'read_all' }) }); } catch (e) {}
      refreshNotifications();
    };
    head.appendChild(mark);
  }
  panel.appendChild(head);

  const list = document.createElement('div');
  list.className = 'notif-list';
  const inv = notifState.invitations, nts = notifState.notifications;
  if (!inv.length && !nts.length) {
    const e = document.createElement('div');
    e.className = 'notif-empty';
    e.textContent = 'Koi notification nahi. Sab clear ✨';
    list.appendChild(e);
  }
  if (inv.length) {
    const sec = document.createElement('div'); sec.className = 'notif-sec'; sec.textContent = 'Invitations'; list.appendChild(sec);
    inv.forEach(i => {
      const row = document.createElement('div');
      row.className = 'notif-item unread';
      const t = document.createElement('div'); t.className = 'notif-title';
      t.textContent = `📨 @${i.inviter || '?'} ne tumhe ${i.repo} me invite kiya`;
      const sub = document.createElement('div'); sub.className = 'notif-sub';
      sub.textContent = `${i.permission || 'push'}${i.private ? ' · private' : ''}`;
      const act = document.createElement('div'); act.className = 'notif-actions';
      const ok = document.createElement('button'); ok.className = 'ok'; ok.textContent = 'Accept';
      const no = document.createElement('button'); no.textContent = 'Decline';
      ok.onclick = () => { document.getElementById('notif-panel').classList.remove('show'); resendMessage(`accept invite ${i.repo}`); };
      no.onclick = () => { document.getElementById('notif-panel').classList.remove('show'); resendMessage(`decline invite ${i.repo}`); };
      act.appendChild(ok); act.appendChild(no);
      row.appendChild(t); row.appendChild(sub); row.appendChild(act);
      list.appendChild(row);
    });
  }
  if (nts.length) {
    const sec = document.createElement('div'); sec.className = 'notif-sec'; sec.textContent = 'GitHub'; list.appendChild(sec);
    nts.forEach(x => {
      const row = document.createElement('a');
      row.className = 'notif-item' + (x.unread ? ' unread' : '');
      row.href = x.url || '#'; row.target = '_blank'; row.rel = 'noopener';
      const t = document.createElement('div'); t.className = 'notif-title';
      t.textContent = `${x.icon || '🔔'} ${x.title || ''}`;
      const sub = document.createElement('div'); sub.className = 'notif-sub';
      sub.textContent = `${x.repo || ''} · ${x.reason_label || ''}${x.updated_at ? ' · ' + timeAgo(new Date(x.updated_at).getTime()) : ''}`;
      row.appendChild(t); row.appendChild(sub);
      list.appendChild(row);
    });
  }
  panel.appendChild(list);
}

function renderVercelMenuState() {
  const item = document.getElementById('vercel-menu-item');
  const label = document.getElementById('vercel-menu-label');
  if (!authedUser) return;
  if (authedUser.vercelConnected) {
    item.classList.add('connected');
    label.textContent = `Vercel: @${authedUser.vercelUsername || 'connected'} ✓`;
  } else {
    item.classList.remove('connected');
    label.textContent = 'Connect Vercel';
  }
  // Keep the drawer's Connected Apps list in sync too, in case it's open
  // (or gets opened next) after a connect/disconnect changed authedUser.
  renderAppsList();
  renderDrawerProfile();
}

function renderNetlifyMenuState() {
  const item = document.getElementById('netlify-menu-item');
  const label = document.getElementById('netlify-menu-label');
  if (!authedUser) return;
  if (authedUser.netlifyConnected) {
    item.classList.add('connected');
    label.textContent = `Netlify: ${authedUser.netlifyEmail || 'connected'} ✓`;
  } else {
    item.classList.remove('connected');
    label.textContent = 'Connect Netlify';
  }
  renderAppsList();
  renderDrawerProfile();
}

function renderRenderMenuState() {
  const item = document.getElementById('render-menu-item');
  const label = document.getElementById('render-menu-label');
  if (!authedUser) return;
  if (authedUser.renderConnected) {
    item.classList.add('connected');
    label.textContent = `Render: ${authedUser.renderEmail || 'connected'} ✓`;
  } else {
    item.classList.remove('connected');
    label.textContent = 'Connect Render';
  }
  renderAppsList();
  renderDrawerProfile();
}

function toggleUserMenu() {
  document.getElementById('user-menu').classList.toggle('show');
}

document.addEventListener('click', (e) => {
  const menu = document.getElementById('user-menu');
  const badge = document.getElementById('user-badge');
  if (menu.classList.contains('show') && !menu.contains(e.target) && !badge.contains(e.target)) {
    menu.classList.remove('show');
  }
});

async function handleLogout() {
  document.getElementById('user-menu').classList.remove('show');
  try {
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch (e) {
    // Even if the network call fails, still clear local state and show
    // the gate — worst case the server-side session lingers until it
    // naturally expires, but the user isn't stuck looking logged-in.
  }
  authedUser = null;
  // Wipe ALL local chat sessions and settings on logout, not just the
  // active one — this device may be shared, and the next person to log
  // in (a different GitHub account) shouldn't see this user's chat
  // history sitting in the drawer.
  try {
    localStorage.removeItem(SESSIONS_KEY);
    localStorage.removeItem(APP_SETTINGS_KEY);
  } catch (e) {}
  location.reload();
}

// ══════════════════════════════════════════════════════════════════
// VERCEL CONNECTION — manual token paste (see server.py comment near
// /api/vercel/connect for why this is a paste flow, not OAuth).
// Clicking the menu item either opens the paste modal (not connected yet)
// or disconnects (already connected) — same click-to-toggle pattern as
// a lot of "connected account" UIs.
// ══════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════
// CLIENT-SIDE TOKEN PRE-VALIDATION (tick/cross before submit)
// Debounced call to /api/<provider>/validate as the user types/pastes
// into a token field — shows a spinner while checking, then a green
// tick or red cross + short label, all BEFORE they hit Connect. The
// real /connect call on submit still re-validates server-side (this
// never skips that), it just gives earlier feedback so a typo'd or
// expired token doesn't have to round-trip through the full connect
// flow to be caught.
// ══════════════════════════════════════════════════════════════════
const TOKEN_VALIDATE_DEBOUNCE_MS = 600;
const _tokenValidateTimers = {};
const _tokenValidateSeq = { vercel: 0, netlify: 0, render: 0 };

const TOKEN_ICON_SPINNER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 3a9 9 0 019 9"/></svg>';
const TOKEN_ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
const TOKEN_ICON_CROSS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>';

const TOKEN_VALIDATE_LABELS = {
  vercel: { valid: 'Token valid hai', invalid: 'Ye token valid nahi hai' },
  netlify: { valid: 'Token valid hai', invalid: 'Ye token valid nahi hai' },
  render: { valid: 'API key valid hai', invalid: 'Ye API key valid nahi hai' },
};

function onTokenInput(provider) {
  const input = document.getElementById(`${provider}-token-input`);
  const icon = document.getElementById(`${provider}-token-icon`);
  const label = document.getElementById(`${provider}-token-label`);
  const value = input.value.trim();

  clearTimeout(_tokenValidateTimers[provider]);

  if (!value) {
    input.classList.remove('token-valid', 'token-invalid');
    icon.classList.remove('show', 'checking', 'valid', 'invalid');
    label.classList.remove('show', 'valid', 'invalid');
    return;
  }

  // Show a checking spinner immediately so typing feels responsive,
  // then actually fire the validate call after the debounce window.
  input.classList.remove('token-valid', 'token-invalid');
  icon.className = 'token-validate-icon show checking';
  icon.innerHTML = TOKEN_ICON_SPINNER;
  label.classList.remove('show');

  const mySeq = ++_tokenValidateSeq[provider];
  _tokenValidateTimers[provider] = setTimeout(async () => {
    try {
      const res = await fetch(`/api/${provider}/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ token: value }),
      });
      const data = await res.json();

      // Stale response guard — if the user kept typing, a newer call has
      // already been fired; don't let a slow older response overwrite it.
      if (mySeq !== _tokenValidateSeq[provider]) return;

      if (data.valid === true) {
        input.classList.add('token-valid');
        input.classList.remove('token-invalid');
        icon.className = 'token-validate-icon show valid';
        icon.innerHTML = TOKEN_ICON_CHECK;
        label.textContent = data.label ? `${TOKEN_VALIDATE_LABELS[provider].valid} (@${data.label})` : TOKEN_VALIDATE_LABELS[provider].valid;
        label.className = 'token-validate-label show valid';
      } else if (data.valid === false) {
        input.classList.add('token-invalid');
        input.classList.remove('token-valid');
        icon.className = 'token-validate-icon show invalid';
        icon.innerHTML = TOKEN_ICON_CROSS;
        label.textContent = TOKEN_VALIDATE_LABELS[provider].invalid;
        label.className = 'token-validate-label show invalid';
      } else {
        // valid === null (network hiccup talking to the provider) —
        // inconclusive, so just hide the indicator rather than guess.
        input.classList.remove('token-valid', 'token-invalid');
        icon.classList.remove('show', 'checking', 'valid', 'invalid');
        label.classList.remove('show');
      }
    } catch (e) {
      if (mySeq !== _tokenValidateSeq[provider]) return;
      input.classList.remove('token-valid', 'token-invalid');
      icon.classList.remove('show', 'checking', 'valid', 'invalid');
      label.classList.remove('show');
    }
  }, TOKEN_VALIDATE_DEBOUNCE_MS);
}

function onVercelMenuClick() {
  document.getElementById('user-menu').classList.remove('show');
  if (authedUser && authedUser.vercelConnected) {
    confirmDisconnectVercel();
  } else {
    showVercelModal();
  }
}

function resetTokenValidateUI(provider) {
  const input = document.getElementById(`${provider}-token-input`);
  const icon = document.getElementById(`${provider}-token-icon`);
  const label = document.getElementById(`${provider}-token-label`);
  clearTimeout(_tokenValidateTimers[provider]);
  _tokenValidateSeq[provider]++; // invalidates any in-flight validate response
  input.classList.remove('token-valid', 'token-invalid');
  icon.classList.remove('show', 'checking', 'valid', 'invalid');
  label.classList.remove('show', 'valid', 'invalid');
}

function showVercelModal() {
  document.getElementById('vercel-modal-overlay').classList.add('show');
  document.getElementById('vercel-modal-error').classList.remove('show');
  const input = document.getElementById('vercel-token-input');
  input.value = '';
  resetTokenValidateUI('vercel');
  setTimeout(() => input.focus(), 50);
}

function hideVercelModal() {
  document.getElementById('vercel-modal-overlay').classList.remove('show');
}

async function submitVercelToken() {
  const input = document.getElementById('vercel-token-input');
  const errBox = document.getElementById('vercel-modal-error');
  const btn = document.getElementById('vercel-connect-btn');
  const token = input.value.trim();

  errBox.classList.remove('show');
  if (!token) {
    errBox.textContent = 'Token paste karo pehle.';
    errBox.classList.add('show');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Connecting...';

  try {
    const res = await fetch('/api/vercel/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ token }),
    });
    const data = await res.json();

    if (!res.ok || !data.ok) {
      errBox.textContent = data.reply || 'Connect nahi hua. Token check karke dubara try karo.';
      errBox.classList.add('show');
      btn.disabled = false;
      btn.textContent = 'Connect';
      return;
    }

    authedUser.vercelConnected = true;
    authedUser.vercelUsername = data.vercel_username;
    renderVercelMenuState();
    hideVercelModal();
    addMessage('agent', `✅ Vercel connect ho gaya! (@${data.vercel_username}) Ab tum apne repos Vercel pe deploy kar sakte ho.`, 'success');
  } catch (e) {
    errBox.textContent = 'Server se connect nahi ho paya. Dubara try karo.';
    errBox.classList.add('show');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Connect';
  }
}

function confirmDisconnectVercel() {
  const messages = document.getElementById('messages');
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';
  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble warning';
  bubble.innerHTML = `Vercel disconnect kar du? (@${authedUser.vercelUsername || ''}) Vercel commands tab tak kaam nahi karenge jab tak dubara connect na karo.`;

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';
  const yesBtn = document.createElement('button');
  yesBtn.className = 'confirm-btn danger';
  yesBtn.textContent = 'Haan, Disconnect Karo';
  yesBtn.onclick = async () => {
    yesBtn.disabled = true;
    noBtn.disabled = true;
    try {
      await fetch('/api/vercel/disconnect', { method: 'POST', credentials: 'same-origin' });
    } catch (e) {}
    authedUser.vercelConnected = false;
    authedUser.vercelUsername = null;
    renderVercelMenuState();
    addMessage('agent', 'Vercel disconnect ho gaya.', '');
  };
  const noBtn = document.createElement('button');
  noBtn.className = 'confirm-btn cancel';
  noBtn.textContent = 'Cancel';
  noBtn.onclick = () => { yesBtn.disabled = true; noBtn.disabled = true; };

  actions.appendChild(yesBtn);
  actions.appendChild(noBtn);
  bubble.appendChild(actions);
  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
}

// ══════════════════════════════════════════════════════════════════
// NETLIFY CONNECTION — same manual-token-paste pattern as Vercel above.
// See server.py comment near /api/netlify/connect for why this is a
// paste flow, not OAuth.
// ══════════════════════════════════════════════════════════════════
function onNetlifyMenuClick() {
  document.getElementById('user-menu').classList.remove('show');
  if (authedUser && authedUser.netlifyConnected) {
    confirmDisconnectNetlify();
  } else {
    showNetlifyModal();
  }
}

function showNetlifyModal() {
  document.getElementById('netlify-modal-overlay').classList.add('show');
  document.getElementById('netlify-modal-error').classList.remove('show');
  const input = document.getElementById('netlify-token-input');
  input.value = '';
  resetTokenValidateUI('netlify');
  setTimeout(() => input.focus(), 50);
}

function hideNetlifyModal() {
  document.getElementById('netlify-modal-overlay').classList.remove('show');
}

async function submitNetlifyToken() {
  const input = document.getElementById('netlify-token-input');
  const errBox = document.getElementById('netlify-modal-error');
  const btn = document.getElementById('netlify-connect-btn');
  const token = input.value.trim();

  errBox.classList.remove('show');
  if (!token) {
    errBox.textContent = 'Token paste karo pehle.';
    errBox.classList.add('show');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Connecting...';

  try {
    const res = await fetch('/api/netlify/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ token }),
    });
    const data = await res.json();

    if (!res.ok || !data.ok) {
      errBox.textContent = data.reply || 'Connect nahi hua. Token check karke dubara try karo.';
      errBox.classList.add('show');
      btn.disabled = false;
      btn.textContent = 'Connect';
      return;
    }

    authedUser.netlifyConnected = true;
    authedUser.netlifyEmail = data.netlify_email;
    renderNetlifyMenuState();
    hideNetlifyModal();
    addMessage('agent', `✅ Netlify connect ho gaya! (${data.netlify_email}) Ab tum apni sites Netlify pe manage kar sakte ho.`, 'success');
  } catch (e) {
    errBox.textContent = 'Server se connect nahi ho paya. Dubara try karo.';
    errBox.classList.add('show');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Connect';
  }
}

function confirmDisconnectNetlify() {
  const messages = document.getElementById('messages');
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';
  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble warning';
  bubble.innerHTML = `Netlify disconnect kar du? (${authedUser.netlifyEmail || ''}) Netlify commands tab tak kaam nahi karenge jab tak dubara connect na karo.`;

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';
  const yesBtn = document.createElement('button');
  yesBtn.className = 'confirm-btn danger';
  yesBtn.textContent = 'Haan, Disconnect Karo';
  yesBtn.onclick = async () => {
    yesBtn.disabled = true;
    noBtn.disabled = true;
    try {
      await fetch('/api/netlify/disconnect', { method: 'POST', credentials: 'same-origin' });
    } catch (e) {}
    authedUser.netlifyConnected = false;
    authedUser.netlifyEmail = null;
    renderNetlifyMenuState();
    addMessage('agent', 'Netlify disconnect ho gaya.', '');
  };
  const noBtn = document.createElement('button');
  noBtn.className = 'confirm-btn cancel';
  noBtn.textContent = 'Cancel';
  noBtn.onclick = () => { yesBtn.disabled = true; noBtn.disabled = true; };

  actions.appendChild(yesBtn);
  actions.appendChild(noBtn);
  bubble.appendChild(actions);
  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
}

// ══════════════════════════════════════════════════════════════════
// RENDER CONNECTION — same manual-token-paste pattern as Vercel/Netlify
// above. See server.py comment near /api/render/connect for why this is
// a paste flow (Render has no public OAuth at all).
// ══════════════════════════════════════════════════════════════════
function onRenderMenuClick() {
  document.getElementById('user-menu').classList.remove('show');
  if (authedUser && authedUser.renderConnected) {
    confirmDisconnectRender();
  } else {
    showRenderModal();
  }
}

function showRenderModal() {
  document.getElementById('render-modal-overlay').classList.add('show');
  document.getElementById('render-modal-error').classList.remove('show');
  const input = document.getElementById('render-token-input');
  input.value = '';
  resetTokenValidateUI('render');
  setTimeout(() => input.focus(), 50);
}

function hideRenderModal() {
  document.getElementById('render-modal-overlay').classList.remove('show');
}

async function submitRenderToken() {
  const input = document.getElementById('render-token-input');
  const errBox = document.getElementById('render-modal-error');
  const btn = document.getElementById('render-connect-btn');
  const token = input.value.trim();

  errBox.classList.remove('show');
  if (!token) {
    errBox.textContent = 'API key paste karo pehle.';
    errBox.classList.add('show');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Connecting...';

  try {
    const res = await fetch('/api/render/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ token }),
    });
    const data = await res.json();

    if (!res.ok || !data.ok) {
      errBox.textContent = data.reply || 'Connect nahi hua. Key check karke dubara try karo.';
      errBox.classList.add('show');
      btn.disabled = false;
      btn.textContent = 'Connect';
      return;
    }

    authedUser.renderConnected = true;
    authedUser.renderEmail = data.render_email;
    renderRenderMenuState();
    hideRenderModal();
    addMessage('agent', `✅ Render connect ho gaya! (${data.render_email}) Ab tum apni services Render pe manage kar sakte ho.`, 'success');
  } catch (e) {
    errBox.textContent = 'Server se connect nahi ho paya. Dubara try karo.';
    errBox.classList.add('show');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Connect';
  }
}

function confirmDisconnectRender() {
  const messages = document.getElementById('messages');
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';
  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble warning';
  bubble.innerHTML = `Render disconnect kar du? (${authedUser.renderEmail || ''}) Render commands tab tak kaam nahi karenge jab tak dubara connect na karo.`;

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';
  const yesBtn = document.createElement('button');
  yesBtn.className = 'confirm-btn danger';
  yesBtn.textContent = 'Haan, Disconnect Karo';
  yesBtn.onclick = async () => {
    yesBtn.disabled = true;
    noBtn.disabled = true;
    try {
      await fetch('/api/render/disconnect', { method: 'POST', credentials: 'same-origin' });
    } catch (e) {}
    authedUser.renderConnected = false;
    authedUser.renderEmail = null;
    renderRenderMenuState();
    addMessage('agent', 'Render disconnect ho gaya.', '');
  };
  const noBtn = document.createElement('button');
  noBtn.className = 'confirm-btn cancel';
  noBtn.textContent = 'Cancel';
  noBtn.onclick = () => { yesBtn.disabled = true; noBtn.disabled = true; };

  actions.appendChild(yesBtn);
  actions.appendChild(noBtn);
  bubble.appendChild(actions);
  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
}


// ══════════════════════════════════════════════════════════════════
// CHAT PERSISTENCE (Firestore, via server/api/sessions/*) — multi-session
// Keeps multiple separate conversations across page reloads/app restarts/
// devices — this used to be pure localStorage, which meant a cleared
// browser cache or a fresh device lost every conversation. Now the
// server (server/firestore_db.py) is the source of truth; this module is
// a thin in-memory mirror (`sessionsState`) of the server's state, kept
// around so the existing render code (renderChatHistoryList,
// renderActiveChatIntoView, etc.) can stay synchronous and instant —
// every mutation updates the mirror immediately for a snappy UI, then
// fires a background call to persist it server-side. If that background
// call fails (offline, server hiccup), the in-memory chat still works
// for the rest of the session; it just won't have survived a reload.
// Each session is {id, title, messages: [{role, content, actionClass}],
// updatedAt}. Deliberately does NOT persist confirm-action buttons
// (delete/destructive prompts) — those are re-issued fresh by the server
// each time and should never be resurrected from a stale save after a
// reload.
// ══════════════════════════════════════════════════════════════════
const SESSION_MSG_MAX = 200; // cap per session, mirrors server/firestore_db.py SESSION_MSG_MAX
const SESSIONS_MAX = 50;     // cap number of sessions kept, mirrors server/firestore_db.py SESSIONS_MAX

let sessionsState = { sessions: [], activeSessionId: null };

// Background persistence. Requests ek line me jaati hain taaki messages ka
// order na bigde. Fail hone pe user ko ek baar bata dete hain.
let _syncChain = Promise.resolve();
let _syncWarned = false;

function _warnSync(reason) {
  console.warn('Chat history sync failed:', reason);
  if (_syncWarned) return;
  _syncWarned = true;
  renderMessage('agent', `⚠️ Chat history save/load nahi ho rahi (${reason}). Refresh pe ye chat gayab ho sakti hai.`, 'warning');
}

function _sync(url, options) {
  _syncChain = _syncChain.then(async () => {
    try {
      const res = await fetch(url, { credentials: 'same-origin', ...options });
      // 401 = logged out, uske liye login gate already hai
      if (!res.ok && res.status !== 401) _warnSync(`error ${res.status}`);
    } catch (e) {
      _warnSync('network');
    }
  });
  return _syncChain;
}

function _syncPost(url, body) {
  const json = body ? JSON.stringify(body) : undefined;
  return _sync(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: json,
    // keepalive: turant refresh/close pe bhi request poori ho (browser limit 64KB)
    keepalive: !json || new TextEncoder().encode(json).length < 60000,
  });
}

function _syncDelete(url) {
  return _sync(url, { method: 'DELETE' });
}

function titleFromMessages(messages) {
  const firstUser = messages.find(m => m.role === 'user');
  if (!firstUser) return 'Nayi Chat';
  const base = (firstUser.display && firstUser.display.typed) ? firstUser.display.typed : firstUser.content;
  const t = base.trim().replace(/\s+/g, ' ');
  return t.length > 42 ? t.slice(0, 42) + '…' : t;
}

function getActiveSession() {
  if (!sessionsState.activeSessionId) return null;
  return sessionsState.sessions.find(s => s.id === sessionsState.activeSessionId) || null;
}

// ensureActiveSession() historically both "get or create" AND was called
// synchronously from saveChatEntry(). Keeping it synchronous (operating
// only on the in-memory mirror) avoids making every single message-send
// path async just to persist a session id — the background sync calls
// below (append_message etc.) create the session server-side on first
// write anyway (see append_message() in firestore_db.py), so a client-
// minted id here is fine; it just needs to be stable for this browser tab.
function ensureActiveSession() {
  let s = getActiveSession();
  if (s) return s;
  s = { id: 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), title: 'Nayi Chat', messages: [], updatedAt: Date.now() };
  sessionsState.sessions.unshift(s);
  sessionsState.activeSessionId = s.id;
  _syncPost(`/api/sessions/${encodeURIComponent(s.id)}/active`, null);
  return s;
}

function saveChatEntry(entry) {
  const s = ensureActiveSession();
  s.messages.push(entry);
  if (s.messages.length > SESSION_MSG_MAX) s.messages.splice(0, s.messages.length - SESSION_MSG_MAX);
  if (s.messages.length === 1 && entry.role === 'user') s.title = titleFromMessages(s.messages);
  s.updatedAt = Date.now();
  if (sessionsState.sessions.length > SESSIONS_MAX) {
    sessionsState.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    sessionsState.sessions = sessionsState.sessions.slice(0, SESSIONS_MAX);
  }
  renderChatHistoryList();
  _syncPost(`/api/sessions/${encodeURIComponent(s.id)}/messages`, entry);
}

function clearSavedChat() {
  const s = getActiveSession();
  if (s) {
    s.messages = [];
    s.title = 'Nayi Chat';
    s.updatedAt = Date.now();
    renderChatHistoryList();
    _syncPost(`/api/sessions/${encodeURIComponent(s.id)}/clear`, null);
  }
}

// Wipes the visible chat area and (re)renders whichever session is
// currently active — used on load and after switching sessions.
function renderActiveChatIntoView() {
  const messages = document.getElementById('messages');
  messages.innerHTML = '';
  history.length = 0;
  resetDividerTracking();

  const s = getActiveSession();
  const es = document.getElementById('empty-state');

  if (!s || !s.messages.length) {
    if (es) es.style.display = 'flex';
    scrollToBottom();
    renderChatHistoryList();
    return;
  }

  if (es) es.style.display = 'none';

  s.messages.forEach(entry => {
    // Rich cards (file lists, repo/vercel/netlify/render grids) need their
    // structured data (items/repos/projects/etc, saved alongside content —
    // see saveChatEntry calls above) rebuilt as real DOM widgets here too,
    // not just plain markdown — otherwise they only look right until the
    // next reload. buildRichBubbleNode is the same dispatcher the live
    // /chat response path uses, so a saved entry renders identically to
    // how it looked when it first arrived.
    const richNode = entry.role === 'agent' ? buildRichBubbleNode(entry) : null;
    const { wrap, bubble } = renderMessage(entry.role, entry.content, entry.actionClass || '', entry.ts || null, entry.action || null, entry.display || null, entry.usage || null);
    if (richNode) {
      bubble.innerHTML = '';
      bubble.appendChild(richNode);
    }
    addMessageActions(wrap, bubble, entry.role, entry.content, entry.actionClass || '', () => resendMessage(entry.content));
    history.push({ role: entry.role === 'user' ? 'user' : 'assistant', content: entry.content });
  });

  // If the conversation was left mid-confirmation (buttons intentionally
  // aren't persisted — see the note above SESSIONS_KEY), let the user know
  // instead of leaving them wondering where the Yes/Cancel buttons went.
  const last = s.messages[s.messages.length - 1];
  if (last && last.role === 'agent' && /pakka|confirm|sure\?|delete karna/i.test(last.content)) {
    renderMessage('agent', '_(Ye confirmation expire ho gaya — command dobara bhejo agar abhi bhi karna hai.)_', 'warning');
  }

  scrollToBottom();
  renderChatHistoryList();
}

async function restoreChatOnLoad() {
  try {
    const res = await fetch('/api/sessions', { credentials: 'same-origin' });
    if (res.ok) {
      const state = await res.json();
      if (state && Array.isArray(state.sessions)) {
        // Defensive: guarantee every session has a messages array, even
        // if a doc somehow lacks one — every render path below assumes
        // s.messages exists without re-checking.
        state.sessions.forEach(s => { if (!Array.isArray(s.messages)) s.messages = []; });
        // Load hone se pehle jo message bhej diye gaye, unhe overwrite mat karo
        const local = sessionsState.sessions.filter(s => s.messages.length);
        if (local.length) {
          sessionsState.sessions = local.concat(state.sessions.filter(s => !local.some(l => l.id === s.id)));
          renderChatHistoryList();
          return;
        }
        sessionsState = state;
      }
    } else if (res.status !== 401) {
      _warnSync(`error ${res.status}`);
    }
  } catch (e) {
    // Offline or not logged in yet — fall back to a fresh empty session so
    // the chat UI still works; ensureActiveSession() below mints one
    // locally and it'll sync once connectivity/login is available.
  }
  ensureActiveSession();
  renderActiveChatIntoView();
}

function startNewChatSession() {
  vibrate(10);
  const s = { id: 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), title: 'Nayi Chat', messages: [], updatedAt: Date.now() };
  sessionsState.sessions.unshift(s);
  sessionsState.activeSessionId = s.id;
  renderActiveChatIntoView();
  closeDrawer();
  _syncPost(`/api/sessions/${encodeURIComponent(s.id)}/active`, null);
}

function switchToSession(id) {
  if (id === sessionsState.activeSessionId) { closeDrawer(); return; }
  vibrate(10);
  sessionsState.activeSessionId = id;
  renderActiveChatIntoView();
  closeDrawer();
  _syncPost(`/api/sessions/${encodeURIComponent(id)}/active`, null);
}

function deleteSession(id) {
  sessionsState.sessions = sessionsState.sessions.filter(s => s.id !== id);
  if (sessionsState.activeSessionId === id) {
    sessionsState.activeSessionId = sessionsState.sessions.length ? sessionsState.sessions[0].id : null;
  }
  renderChatHistoryList();
  // If we just deleted the active session, the view needs to reflect
  // whatever session (or empty state) is now active.
  if (!getActiveSession() || sessionsState.activeSessionId !== id) {
    renderActiveChatIntoView();
  }
  _syncDelete(`/api/sessions/${encodeURIComponent(id)}`);
}

// Finds the first message in a session whose content contains the query
// (case-insensitive) and returns a short "...around the match..." snippet
// — same idea as a browser's Ctrl+F result preview, so picking the right
// chat out of a search result doesn't require opening each one first.
function findMatchSnippet(session, query) {
  const q = query.toLowerCase();
  for (const m of session.messages) {
    const content = (m.content || '');
    const idx = content.toLowerCase().indexOf(q);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 24);
    const end = Math.min(content.length, idx + q.length + 32);
    let snippet = content.slice(start, end).replace(/\s+/g, ' ').trim();
    if (start > 0) snippet = '…' + snippet;
    if (end < content.length) snippet = snippet + '…';
    return snippet;
  }
  return null;
}

// Keeps the tab-switcher's count badge and (if open) its card grid in
// sync with sessionsState. Named renderChatHistoryList still, even
// though the drawer's own "Recent Chats" list this used to also render
// is gone now (removed per request — the tab switcher covers session
// browsing on its own, so keeping a second list in the drawer was
// redundant) — kept the name rather than rename+update every call site,
// since every caller here really does just mean "sessions changed,
// resync whatever's showing them".
function renderChatHistoryList() {
  updateTabSwitcherCount();
  if (document.getElementById('tab-switcher-overlay').classList.contains('open')) {
    renderTabSwitcherGrid();
  }
}

// ── CHROME-STYLE TAB SWITCHER ──
// A second view onto the exact same sessionsState the drawer's "Recent
// Chats" list reads — full-screen card grid instead of a list, closer to
// how Chrome's own tab switcher looks (grid of cards, X to close, tap to
// switch, count badge in the toolbar). Doesn't duplicate any session
// data or add a separate store — renderChatHistoryList() already calls
// updateTabSwitcherCount()/renderTabSwitcherGrid() on every session
// change, so the grid and the drawer list never drift out of sync.
let tabSwitcherSearchQuery = '';

function updateTabSwitcherCount() {
  const n = sessionsState.sessions.length || 1;
  const countEl = document.getElementById('tab-switcher-count');
  const pillEl = document.getElementById('tab-switcher-pill');
  if (countEl) countEl.textContent = n > 99 ? '99+' : String(n);
  if (pillEl) pillEl.textContent = `${n} tab${n === 1 ? '' : 's'}`;
}

function openTabSwitcher() {
  document.getElementById('tab-switcher-overlay').classList.add('open');
  renderTabSwitcherGrid();
  vibrate(8);
}

function closeTabSwitcher() {
  document.getElementById('tab-switcher-overlay').classList.remove('open');
}

function onTabSwitcherSearchInput(e) {
  tabSwitcherSearchQuery = e.target.value.trim();
  document.getElementById('tab-switcher-search-clear').classList.toggle('hidden', !tabSwitcherSearchQuery);
  renderTabSwitcherGrid();
}

function clearTabSwitcherSearch() {
  tabSwitcherSearchQuery = '';
  const input = document.getElementById('tab-switcher-search-input');
  if (input) input.value = '';
  document.getElementById('tab-switcher-search-clear').classList.add('hidden');
  renderTabSwitcherGrid();
}

// Builds the small multi-line text preview shown on each card — last few
// messages of the session, most recent first, truncated. This is the
// closest equivalent this app has to Chrome's actual page-thumbnail:
// there's no page render to snapshot for a chat session, so a text
// preview is the informative stand-in. When a search query matches
// inside the session's messages (not just its title), the matching
// snippet is shown highlighted at the top instead, so scanning the grid
// for a search hit doesn't require opening each card.
function tabSwitcherCardPreview(session, query) {
  if (query) {
    const snip = findMatchSnippet(session, query);
    if (snip) return `<span class="snippet-hit">${escHtml(snip)}</span>`;
  }
  const wide = window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
  const recent = session.messages.slice(-(wide ? 6 : 3)).reverse();
  if (!recent.length) return 'Koi message nahi hai abhi.';
  return recent.map(m => {
    const who = m.role === 'user' ? 'Aap' : 'Agent';
    const text = (m.content || '').replace(/\s+/g, ' ').trim().slice(0, wide ? 130 : 80);
    return `<strong>${who}:</strong> ${escHtml(text)}`;
  }).join('<br>');
}

function renderTabSwitcherGrid() {
  const grid = document.getElementById('tab-switcher-grid');
  if (!grid) return;
  grid.innerHTML = '';

  const sorted = [...sessionsState.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const query = tabSwitcherSearchQuery;

  let visible = sorted;
  if (query) {
    const q = query.toLowerCase();
    visible = sorted.filter(s => (s.title || '').toLowerCase().includes(q) || findMatchSnippet(s, query));
  }

  if (!visible.length) {
    grid.innerHTML = query
      ? `<div class="tab-switcher-empty">"${escHtml(query)}" ke liye kuch nahi mila.</div>`
      : '<div class="tab-switcher-empty">Koi tab open nahi hai.</div>';
    return;
  }

  visible.forEach(s => {
    const card = document.createElement('div');
    card.className = 'tab-switcher-card' + (s.id === sessionsState.activeSessionId ? ' active' : '');
    card.onclick = () => {
      switchToSession(s.id);
      closeTabSwitcher();
    };

    const hdr = document.createElement('div');
    hdr.className = 'tab-switcher-card-hdr';
    const title = document.createElement('div');
    title.className = 'tab-switcher-card-title';
    title.textContent = s.title || 'Nayi Chat';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-switcher-card-close';
    closeBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6L6 18M6 6l12 12"/></svg>`;
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      vibrate(12);
      if (confirm(`"${s.title}" delete karein? Ye wapas nahi aayega.`)) {
        deleteSession(s.id);
      }
    };
    hdr.appendChild(title);
    hdr.appendChild(closeBtn);

    const preview = document.createElement('div');
    preview.className = 'tab-switcher-card-preview';
    preview.innerHTML = tabSwitcherCardPreview(s, query);

    const meta = document.createElement('div');
    meta.className = 'tab-switcher-card-meta';
    meta.textContent = `${s.messages.length} msgs · ${timeAgo(s.updatedAt)}`;

    card.appendChild(hdr);
    card.appendChild(preview);
    card.appendChild(meta);
    grid.appendChild(card);
  });
}

function timeAgo(ts) {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'abhi';
  if (mins < 60) return `${mins}m pehle`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h pehle`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d pehle`;
  return new Date(ts).toLocaleDateString();
}

// ══════════════════════════════════════════════════════════════════
// COMMAND AUTOFILL — mirrors server.py INTENT_RULES for this multi-tenant
// build. GitHub commands always show; Vercel commands only show once the
// user has connected Vercel (checked at render time via authedUser).
// ══════════════════════════════════════════════════════════════════
const COMMANDS = [
  { id: 'LIST_FILES',   tpl: 'list files in {repo}',                          desc: 'GitHub · list files in a repo',        kw: ['list','files','file','sare','dikhao','repo'] },
  { id: 'READ_FILE',    tpl: 'read file {path} from {repo}',                  desc: 'GitHub · read a file',                 kw: ['read','padho','file','open','kholo'] },
  { id: 'DELETE_FILE',  tpl: 'delete file {path} from {repo}',                desc: 'GitHub · delete a file',               kw: ['delete','uda','hata','remove','file'] },
  { id: 'EDIT_FILE',    tpl: 'edit file {path} in {repo}',                    desc: 'GitHub · edit/update a file (AI content)', kw: ['edit','update','change','badlo','file'] },
  { id: 'CREATE_FILE',  tpl: 'create file {path} in {repo}',                  desc: 'GitHub · create a new file (AI content)',  kw: ['create','banao','naya','file','new'] },

  { id: 'CREATE_REPO',  tpl: 'create repo {repo}',                            desc: 'GitHub · create a new repository',     kw: ['create','banao','naya','repo','repository'] },
  { id: 'DELETE_REPO',  tpl: 'delete repo {repo}',                            desc: 'GitHub · delete a repository ⚠️',      kw: ['delete','uda','hata','remove','repo'] },
  { id: 'LIST_REPOS',   tpl: 'list all my repos',                             desc: 'GitHub · list all repositories',       kw: ['list','sare','mere','repos','show'] },
  { id: 'GET_REPO_INFO', tpl: 'info about {repo}',                            desc: 'GitHub · get repo details',            kw: ['info','information','details','repo'] },
  { id: 'CHECK_STATUS',  tpl: 'check status of {repo}',                       desc: 'GitHub · view CI / Actions check status', kw: ['check','ci','status','build','actions','checks'] },
  { id: 'CREATE_PR',     tpl: 'open a pr for {head} in {repo}',               desc: 'GitHub · open a pull request',         kw: ['pr','pull','request','open','create'] },

  // ── VERCEL (only surfaced in suggestions once connected — see
  // renderSuggestions' filter below) ──
  { id: 'VERCEL_LIST',  tpl: 'list vercel projects',                          desc: 'Vercel · list all projects',           kw: ['list','vercel','projects','sare','dikhao'], vercel: true },
  { id: 'VERCEL_IMPORT', tpl: 'import {repo} to vercel',                      desc: 'Vercel · import a GitHub repo',        kw: ['import','connect','vercel','repo'], vercel: true },
  { id: 'VERCEL_DEPLOY', tpl: 'deploy {project_name} to vercel',              desc: 'Vercel · deploy a project',            kw: ['deploy','vercel','project'], vercel: true },
  { id: 'VERCEL_DELETE', tpl: 'delete vercel project {project_name}',         desc: 'Vercel · delete a project ⚠️',         kw: ['delete','uda','hata','vercel','project'], vercel: true },
  { id: 'VERCEL_ENV_GET', tpl: 'get env for {project_name} vercel',           desc: 'Vercel · view environment variables',  kw: ['env','environment','vars','get','show','vercel'], vercel: true },
  { id: 'VERCEL_ENV_SET', tpl: 'set vercel env {KEY}={value} for {project_name}', desc: 'Vercel · set an environment variable', kw: ['set','env','vercel','add','update'], vercel: true },
  { id: 'VERCEL_LIST_DEPLOYMENTS', tpl: 'list deployments for {project_name} vercel', desc: 'Vercel · list recent production deployments', kw: ['deployments','history','list','vercel','recent'], vercel: true },
  { id: 'VERCEL_ROLLBACK', tpl: 'rollback {project_name} to previous version', desc: 'Vercel · roll back to a previous deployment ⚠️', kw: ['rollback','revert','undo','previous','pichli','vercel'], vercel: true },

  // ── AI CODE GENERATION (multi-file, no provider gate) ──
  { id: 'CODE_GENERATE', tpl: 'build {feature} in {repo}',                    desc: 'AI · generate/edit code across the repo', kw: ['build','banao','code','editor','edit','fix','feature','create','refactor'] },

  // ── TEAMWORK (collaboration) — GitHub, koi connect gate nahi ──
  { id: 'INVITE_COLLABORATOR', team: true, tpl: 'invite {usernames} to {repo}', desc: 'Teamwork · dost ko collaborator invite karo (ek ya zyada usernames)', kw: ['invite','collab','collabration','collaboration','collaborator','dost','friend','team','add','share','username'] },
  { id: 'LIST_COLLABORATORS', team: true, tpl: 'list collaborators of {repo}', desc: 'Teamwork · repo ke collaborators + pending invites', kw: ['collaborators','collab','collabration','collaboration','list','team','access','who','members'] },
  { id: 'REMOVE_COLLABORATOR', team: true, tpl: 'remove {username} as collaborator from {repo}', desc: 'Teamwork · collaborator hatao ⚠️', kw: ['remove','kick','collaborator','collab','collabration','hatao','access','revoke'] },
  { id: 'CANCEL_INVITE', team: true, tpl: 'cancel invite of {username} from {repo}', desc: 'Teamwork · bheja hua invite cancel karo', kw: ['cancel','invite','withdraw','collab','collabration','wapas'] },
  { id: 'LIST_MY_INVITATIONS', team: true, tpl: 'my invitations', desc: 'Teamwork · mujhe aaye repo invites', kw: ['my','invitations','invites','invite','pending','accept','collab','collabration','aaye'] },
  { id: 'ACCEPT_INVITATION', team: true, tpl: 'accept invite {invite_repo}', desc: 'Teamwork · mila hua invite accept karo', kw: ['accept','invite','invitation','collab','collabration','manzoor'] },
  { id: 'DECLINE_INVITATION', team: true, tpl: 'decline invite {invite_repo}', desc: 'Teamwork · mila hua invite decline karo', kw: ['decline','reject','invite','invitation','collab','collabration'] },
  { id: 'LIST_SHARED_REPOS', team: true, tpl: 'show shared repos', desc: 'Teamwork · mere saath share kiye gaye repos', kw: ['shared','share','repos','collab','collabration','collaboration','mere'] },
  { id: 'LIST_BRANCHES', team: true, tpl: 'list branches of {repo}', desc: 'Teamwork · repo ki branches', kw: ['branch','branches','list','team','collab'] },
  { id: 'CREATE_BRANCH', team: true, tpl: 'create branch {branch} in {repo}', desc: 'Teamwork · nayi branch banao', kw: ['branch','create','new','banao','naya','collab','team'] },
  { id: 'LIST_PRS', team: true, tpl: 'list prs of {repo}', desc: 'Teamwork · pull requests ki list', kw: ['pr','prs','pull','request','requests','list','collab','review'] },
  { id: 'PR_DETAILS', team: true, tpl: 'compare pr {number} in {repo}', desc: 'Teamwork · PR compare: files, diff, checks', kw: ['pr','compare','pull','request','details','diff','review','collab'] },
  { id: 'MERGE_PR', team: true, tpl: 'merge pr {number} in {repo}', desc: 'Teamwork · PR merge karo ⚠️', kw: ['merge','pr','pull','request','collab','squash'] },
  { id: 'CLOSE_PR', team: true, tpl: 'close pr {number} in {repo}', desc: 'Teamwork · PR bina merge ke close karo ⚠️', kw: ['close','pr','pull','request','band','collab'] },
  { id: 'COMMENT_PR', team: true, tpl: 'comment on pr {number} in {repo}: {comment}', desc: 'Teamwork · PR pe comment likho', kw: ['comment','pr','pull','request','review','collab'] },
  { id: 'PR_PREVIEW', team: true, tpl: 'preview of pr {number} in {repo}', desc: 'Teamwork · PR ka preview/deploy URL', kw: ['preview','pr','url','deploy','collab'] },
  { id: 'FORK_REPO', team: true, tpl: 'fork {invite_repo}', desc: 'Teamwork · kisi ka repo fork karo (owner/repo)', kw: ['fork','repo','copy','collab','contribute'] },
  { id: 'LIST_NOTIFICATIONS', team: true, tpl: 'show my notifications', desc: 'Teamwork · GitHub notifications', kw: ['notifications','notification','activity','alerts','collab','new'] },
  { id: 'MARK_NOTIFICATIONS_READ', team: true, tpl: 'mark notifications read', desc: 'Teamwork · saari notifications read mark karo', kw: ['notifications','read','mark','clear','saaf'] },

  // ── NETLIFY (only surfaced once connected) ──
  { id: 'NETLIFY_LIST',  tpl: 'list netlify sites',                          desc: 'Netlify · list all sites',             kw: ['list','netlify','sites','sare','dikhao'], netlify: true },
  { id: 'NETLIFY_DEPLOY', tpl: 'deploy netlify site {site_name}',            desc: 'Netlify · trigger a deploy',           kw: ['deploy','netlify','site','build'], netlify: true },
  { id: 'NETLIFY_INFO',  tpl: 'info about netlify site {site_name}',         desc: 'Netlify · get site details',           kw: ['info','information','details','netlify','site'], netlify: true },
  { id: 'NETLIFY_DELETE', tpl: 'delete netlify site {site_name}',            desc: 'Netlify · delete a site ⚠️',           kw: ['delete','uda','hata','netlify','site'], netlify: true },
  { id: 'NETLIFY_ENV_GET', tpl: 'get env for {site_name} netlify',           desc: 'Netlify · view environment variables', kw: ['env','environment','vars','get','show','netlify'], netlify: true },
  { id: 'NETLIFY_ENV_SET', tpl: 'set netlify env {KEY}={value} for {site_name}', desc: 'Netlify · set an environment variable', kw: ['set','env','netlify','add','update'], netlify: true },

  // ── RENDER (only surfaced once connected) ──
  { id: 'RENDER_LIST',  tpl: 'list render services',                         desc: 'Render · list all services',           kw: ['list','render','services','sare','dikhao'], render: true },
  { id: 'RENDER_CREATE', tpl: 'create a new render service for {repo}',      desc: 'Render · create a new web service',    kw: ['create','new','naya','banao','render','service'], render: true },
  { id: 'RENDER_DELETE', tpl: 'delete service {service_id}',                 desc: 'Render · delete a service ⚠️',         kw: ['delete','uda','hata','render','service'], render: true },
  { id: 'RENDER_ENV_GET', tpl: 'get env for {service_id} render',            desc: 'Render · view environment variables',  kw: ['env','environment','vars','get','show','render'], render: true },
  { id: 'RENDER_ENV_SET', tpl: 'set render env {KEY}={value} for {service_id}', desc: 'Render · set an environment variable', kw: ['set','env','render','add','update'], render: true },
  { id: 'RENDER_DEPLOY', tpl: 'deploy {service_id} to render',               desc: 'Render · trigger a deploy',            kw: ['deploy','render','service'], render: true },
  { id: 'RENDER_YAML',  tpl: 'generate render.yaml for {repo}',              desc: 'Render · generate a render.yaml blueprint', kw: ['generate','yaml','blueprint','render','iac'], render: true },
];

// ── AUTOFILL STATE ──
let suggestIndex = -1;   // currently highlighted suggestion (keyboard nav)
let activeSuggestions = [];

function onInputChange() {
  const input = document.getElementById('userInput');
  renderSuggestions(input.value);
}

// Lightweight fuzzy match: scores by how many typed words appear as a
// substring in the template text or its keyword list. No network calls,
// no build step — just string scanning against the static COMMANDS list.
function scoreCommand(cmd, queryWords) {
  const haystack = ((cmd.tpl || '') + ' ' + cmd.desc + ' ' + cmd.kw.join(' ')).toLowerCase();
  let score = 0;
  for (const w of queryWords) {
    if (!w) continue;
    if (haystack.includes(w)) score += w.length >= 3 ? 2 : 1;
  }
  return score;
}

function renderSuggestions(rawValue) {
  const panel = document.getElementById('suggest-panel');
  const value = rawValue.trim();

  if (!value) {
    panel.classList.remove('show');
    panel.innerHTML = '';
    activeSuggestions = [];
    suggestIndex = -1;
    return;
  }

  const queryWords = value.toLowerCase().split(/\s+/).filter(Boolean);
  const vercelReady = !!(authedUser && authedUser.vercelConnected);
  const netlifyReady = !!(authedUser && authedUser.netlifyConnected);
  const renderReady = !!(authedUser && authedUser.renderConnected);
  const scored = COMMANDS
    .filter(cmd => (!cmd.vercel || vercelReady) && (!cmd.netlify || netlifyReady) && (!cmd.render || renderReady))
    .map(cmd => ({ cmd, score: scoreCommand(cmd, queryWords) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  activeSuggestions = scored.map(x => x.cmd);
  suggestIndex = -1;

  if (activeSuggestions.length === 0) {
    panel.classList.remove('show');
    panel.innerHTML = '';
    return;
  }

  panel.innerHTML = '';

  // Grouped by platform instead of one flat list — typing a common verb
  // like "delete" or "list" matches the same-shaped command on every
  // connected platform at once (DELETE_FILE, DELETE_REPO,
  // VERCEL_DELETE, NETLIFY_DELETE, RENDER_DELETE all score on "delete"),
  // and a flat list made those five look interchangeable at a glance —
  // you had to actually read each description to tell them apart. A
  // small icon+name header per platform group turns that into "which
  // section has the icon I want" instead of "read every line".
  // activeSuggestions itself stays flat/in-score-order (nothing else
  // about keyboard nav / index-based selection changes) — only the
  // visual grouping below reorders how they're painted into the DOM.
  const order = ['github', 'team', 'vercel', 'netlify', 'render', 'ai'];
  const groups = new Map();
  activeSuggestions.forEach((cmd, i) => {
    const platform = commandPlatform(cmd);
    if (!groups.has(platform)) groups.set(platform, []);
    groups.get(platform).push({ cmd, i });
  });

  order.filter(p => groups.has(p)).forEach(platform => {
    const groupLabel = document.createElement('div');
    groupLabel.className = 'suggest-group-label';
    if (platform === 'ai') {
      groupLabel.textContent = '✨ AI';
    } else if (platform === 'team') {
      groupLabel.textContent = '🤝 Teamwork';
    } else {
      groupLabel.innerHTML = `<span class="suggest-group-icon">${PROVIDER_ICONS[platform]}</span>${PROVIDER_NAMES[platform]}`;
    }
    panel.appendChild(groupLabel);

    groups.get(platform).forEach(({ cmd, i }) => {
      const item = document.createElement('div');
      item.className = 'suggest-item';
      item.dataset.index = i;

      const tplEl = document.createElement('div');
      tplEl.className = 'tpl';
      tplEl.innerHTML = highlightTemplate(cmd.tpl, queryWords);

      const descEl = document.createElement('div');
      descEl.className = 'desc';
      // Platform name is now redundant with the group header above it,
      // so trim the "Platform · " prefix off desc here rather than
      // changing every entry's desc string in COMMANDS.
      descEl.textContent = cmd.desc.replace(/^[A-Za-z]+ · /, '');

      item.appendChild(tplEl);
      item.appendChild(descEl);
      item.onclick = () => applySuggestion(cmd);

      panel.appendChild(item);
    });
  });

  panel.classList.add('show');
}

// Derives which platform group a command belongs to for the suggestion
// panel's grouped display — from the same vercel/netlify/render flags
// already used to gate visibility, plus an explicit 'ai' for
// CODE_GENERATE (no provider flag, not a plain GitHub CRUD command
// either, so it gets its own small group rather than being lumped into
// GitHub where "build {feature} in {repo}" would look out of place next
// to "list files in {repo}").
function commandPlatform(cmd) {
  if (cmd.id === 'CODE_GENERATE') return 'ai';
  if (cmd.team) return 'team';
  if (cmd.vercel) return 'vercel';
  if (cmd.netlify) return 'netlify';
  if (cmd.render) return 'render';
  return 'github';
}

// Renders the template with {placeholders} styled distinctly, and any
// matched query words underlined so the user sees why it matched.
function highlightTemplate(tpl, queryWords) {
  let out = escHtml(tpl);
  out = out.replace(/\{([a-zA-Z_]+)\}/g, '<span class="ph">$1</span>');
  queryWords.forEach(w => {
    if (w.length < 2) return;
    const safe = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`(${safe})(?![^<]*>)`, 'gi'), '<span class="hl">$1</span>');
  });
  return out;
}

// ══════════════════════════════════════════════════════════════════
// STRUCTURED COMMAND FORMS
// Selecting a suggestion no longer dumps a raw "{repo}" text template
// into the input for manual typing. Instead it opens an in-chat form
// bubble (same visual pattern as the file-upload flow) with one field
// per placeholder. Fields with a known live data source — repo, path,
// vercel project, render service — render as a searchable dropdown
// pre-filled from the backend; everything else stays a plain text
// input. On submit, the template placeholders are substituted and the
// resulting sentence is sent through the normal sendMsg() pipeline —
// the backend's regex intent parser is untouched.
// ══════════════════════════════════════════════════════════════════

// Maps a {placeholder} name (+ the owning command id, for the few cases
// that need to disambiguate) to a field "kind". Add new mappings here as
// new live sources appear.
function placeholderKind(name, cmdId) {
  if (name === 'repo') return 'repo';
  if (name === 'project_name') return 'vercel_project';
  if (name === 'site_name') return 'netlify_site';
  if (name === 'service_id') return 'render_service';
  if (name === 'usernames') return 'usernames';
  if (name === 'path') {
    // CREATE_FILE's {path} is a brand-new file that doesn't exist yet —
    // showing existing files as suggestions would be misleading, so it
    // stays a plain text field. READ/EDIT/DELETE FILE genuinely pick from
    // what's already in the repo.
    return cmdId === 'CREATE_FILE' ? 'new_path' : 'path';
  }
  return 'text';
}

function placeholderLabel(name) {
  const labels = {
    repo: 'Repository', path: 'File path', message: 'Message',
    project_name: 'Vercel project', site_name: 'Netlify site',
    service_id: 'Render service', KEY: 'Env key', value: 'Env value',
    usernames: 'GitHub usernames (ek ya zyada)', username: 'GitHub username', branch: 'Branch name', number: 'PR number',
    comment: 'Comment', invite_repo: 'Repo (owner/repo)',
    ref: 'Branch (optional)', head: 'Head branch', base: 'Base branch (optional)',
  };
  return labels[name] || name.replace(/_/g, ' ');
}

// ── APPLY SUGGESTION: open a structured form bubble for this command ──
function applySuggestion(cmd) {
  hideSuggestions();
  const input = document.getElementById('userInput');
  input.value = '';
  autoResize(input);

  const placeholders = [...new Set((cmd.tpl.match(/\{([a-zA-Z_]+)\}/g) || []).map(p => p.slice(1, -1)))];

  // No placeholders at all (e.g. "list all my repos") — one tap should
  // be enough. Filling the input and waiting for a second manual tap
  // on send was the reported "2 taps to run a suggestion" bug; since
  // there's nothing left for the user to fill in, send immediately.
  if (placeholders.length === 0) {
    input.value = cmd.tpl;
    autoResize(input);
    sendMsg();
    return;
  }

  buildCommandFormBubble(cmd, placeholders);
}

// Builds the in-chat form bubble: one row per placeholder, a Run
// button that substitutes values into cmd.tpl and sends it.
function buildCommandFormBubble(cmd, placeholders) {
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  bubble.innerHTML = `<strong>${escHtml(cmd.desc)}</strong>`;

  const form = document.createElement('div');
  form.className = 'prompt-form';

  // fieldRefs[name] = { input, kind, datalist? }
  const fieldRefs = {};

  placeholders.forEach(name => {
    const kind = placeholderKind(name, cmd.id);
    const fieldWrap = document.createElement('div');

    const fieldLabel = document.createElement('div');
    fieldLabel.className = 'prompt-hint';
    fieldLabel.textContent = placeholderLabel(name);
    fieldWrap.appendChild(fieldLabel);

    let getValue = null;
    let inputEl;
    if (kind === 'select') {
      inputEl = document.createElement('select');
      [['production', 'Production'], ['preview', 'Preview'], ['development', 'Development']].forEach(([v, l]) => {
        const o = document.createElement('option'); o.value = v; o.textContent = l; inputEl.appendChild(o);
      });
      fieldWrap.appendChild(inputEl);
    } else if (kind === 'usernames') {
      // Multi-username chip input: space / comma / enter se chip banta hai (max 10).
      const box = document.createElement('div');
      box.className = 'chip-input';
      inputEl = document.createElement('input');
      inputEl.type = 'text';
      inputEl.placeholder = 'rahul123, amit-dev ...';
      inputEl.autocomplete = 'off';
      inputEl.autocapitalize = 'off';
      inputEl.spellcheck = false;
      const names = [];
      const addNames = (raw) => {
        const keep = [];
        String(raw).split(/[\s,;]+/).forEach(w => {
          const u = w.replace(/^@+/, '').trim().toLowerCase();
          if (!u) return;
          if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(u)) { keep.push(w); return; }
          if (names.includes(u) || names.length >= 10) return;
          names.push(u);
          const chip = document.createElement('span');
          chip.className = 'user-chip';
          chip.appendChild(document.createTextNode('@' + u));
          const x = document.createElement('button');
          x.type = 'button'; x.textContent = '×';
          x.onclick = () => { const i = names.indexOf(u); if (i >= 0) names.splice(i, 1); chip.remove(); };
          chip.appendChild(x);
          box.insertBefore(chip, inputEl);
        });
        inputEl.value = keep.join(' ');
      };
      inputEl.addEventListener('input', () => { if (/[\s,;]/.test(inputEl.value)) addNames(inputEl.value); });
      inputEl.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ',' || e.key === ' ') && inputEl.value.trim()) { e.preventDefault(); addNames(inputEl.value); }
        else if (e.key === 'Backspace' && !inputEl.value && names.length) { names.pop(); const chips = box.querySelectorAll('.user-chip'); if (chips.length) chips[chips.length - 1].remove(); }
      });
      inputEl.addEventListener('blur', () => addNames(inputEl.value));
      getValue = () => { addNames(inputEl.value); return names.join(', '); };
      box.appendChild(inputEl);
      fieldWrap.appendChild(box);
    } else {
      inputEl = document.createElement('input');
      inputEl.type = 'text';
      inputEl.placeholder = placeholderLabel(name);
      inputEl.autocomplete = 'off';
      fieldWrap.appendChild(inputEl);
    }

    let dropdownCtl = null;
    if (kind === 'repo') {
      dropdownCtl = attachSuggestDropdown(inputEl, fieldWrap, getRepoNames);
    } else if (kind === 'vercel_project') {
      dropdownCtl = attachSuggestDropdown(inputEl, fieldWrap, getVercelProjectNames);
    } else if (kind === 'netlify_site') {
      dropdownCtl = attachSuggestDropdown(inputEl, fieldWrap, getNetlifySiteNames);
    } else if (kind === 'render_service') {
      dropdownCtl = attachSuggestDropdown(inputEl, fieldWrap, getRenderServiceNames);
    } else if (kind === 'path') {
      inputEl.placeholder = 'file path (pick a repo first)';
      // Starts with an empty source — populated once a repo is picked,
      // via the repo->path refresh listener below. No point fetching
      // "files in no particular repo".
      dropdownCtl = attachSuggestDropdown(inputEl, fieldWrap, () => Promise.resolve([]));
    } else if (kind === 'new_path') {
      inputEl.placeholder = 'e.g. src/newfile.js';
    }

    form.appendChild(fieldWrap);
    fieldRefs[name] = { input: inputEl, kind, dropdownCtl, getValue };
  });

  // If both a repo field and a real (existing-file) path field exist,
  // refresh the path suggestions whenever the repo field changes — same
  // live-lookup pattern as the upload flow's askUploadPath step. Skipped
  // for CREATE_FILE's 'new_path' kind, which has no suggestion source to
  // refresh.
  if (fieldRefs.repo && fieldRefs.path && fieldRefs.path.kind === 'path') {
    fieldRefs.repo.input.addEventListener('change', () => {
      const repo = fieldRefs.repo.input.value.trim();
      if (!repo) return;
      fetch(`/api/repo-files?repo=${encodeURIComponent(repo)}`)
        .then(r => r.json())
        .then(data => fieldRefs.path.dropdownCtl.setNames(data.files || []))
        .catch(() => {});
    });
  }

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = 'Run →';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';

  const submit = () => {
    let sentence = cmd.tpl;
    for (const name of placeholders) {
      let val = (fieldRefs[name].getValue ? fieldRefs[name].getValue() : fieldRefs[name].input.value).trim();
      if (!val) { fieldRefs[name].input.focus(); return; }
      // Render service dropdown shows "name (id)" — extract just the id.
      if (fieldRefs[name].kind === 'render_service') {
        const idMatch = val.match(/\(([^)]+)\)\s*$/);
        if (idMatch) val = idMatch[1];
      }
      sentence = sentence.replace(`{${name}}`, () => val);
    }
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    Object.values(fieldRefs).forEach(f => { f.input.disabled = true; });
    const input = document.getElementById('userInput');
    input.value = sentence;
    autoResize(input);
    sendMsg();
  };

  goBtn.onclick = submit;
  cancelBtn.onclick = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    Object.values(fieldRefs).forEach(f => { f.input.disabled = true; });
    addMessage('agent', 'Theek hai, cancel kar diya.', '');
  };

  actions.appendChild(goBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(actions);
  bubble.appendChild(form);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();

  const firstInput = form.querySelector('input');
  if (firstInput) firstInput.focus();
}

function hideSuggestions() {
  const panel = document.getElementById('suggest-panel');
  panel.classList.remove('show');
  panel.innerHTML = '';
  activeSuggestions = [];
  suggestIndex = -1;
}

// Finds the next {placeholder} at/after `fromPos` and selects its inner
// text (including braces removed) so typing immediately replaces it —
// snippet-editor style. Returns true if a placeholder was found.
function selectNextPlaceholder(input, fromPos) {
  const val = input.value;
  const re = /\{[a-zA-Z_]+\}/g;
  re.lastIndex = fromPos;
  const match = re.exec(val);
  if (!match) return false;

  const start = match.index;
  const end = start + match[0].length;
  // Replace "{repo}" with "repo" (strip braces) and select it in place.
  const inner = match[0].slice(1, -1);
  input.value = val.slice(0, start) + inner + val.slice(end);
  input.setSelectionRange(start, start + inner.length);
  autoResize(input);
  return true;
}

function jumpToNextPlaceholder() {
  const input = document.getElementById('userInput');
  const found = selectNextPlaceholder(input, input.selectionEnd || 0);
  if (!found) {
    // No more placeholders — just place cursor at the end.
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

document.addEventListener('click', (e) => {
  const panel = document.getElementById('suggest-panel');
  const input = document.getElementById('userInput');
  if (!panel.contains(e.target) && e.target !== input) {
    hideSuggestions();
  }
});

// ── ATTACH SHEET (files / folder / zip / env picker) ──
// Claude-style full-screen bottom sheet now, not a small popover — the
// scrim div (#attach-sheet-scrim) sits behind it and its own onclick
// already calls hideAttachMenu(), so this listener is just a second,
// harmless line of defense for stray taps that land outside both the
// sheet and the scrim (e.g. a hardware back gesture region on some
// devices) rather than the primary close mechanism.
function toggleAttachMenu() {
  const menu = document.getElementById('attach-menu');
  const scrim = document.getElementById('attach-sheet-scrim');
  const opening = !menu.classList.contains('show');
  menu.classList.toggle('show');
  scrim.classList.toggle('show', opening);
  if (opening) vibrate(8);
}
function hideAttachMenu() {
  document.getElementById('attach-menu').classList.remove('show');
  document.getElementById('attach-sheet-scrim').classList.remove('show');
}
document.addEventListener('click', (e) => {
  const menu = document.getElementById('attach-menu');
  const clipBtn = document.querySelector('.clip-btn');
  if (menu.classList.contains('show') && !menu.contains(e.target) && e.target !== clipBtn && !clipBtn.contains(e.target)) {
    hideAttachMenu();
  }
});

// ── TEXTAREA AUTO RESIZE ──
function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

// ── KEY HANDLER ──
function handleKey(e) {
  const panelOpen = document.getElementById('suggest-panel').classList.contains('show');

  // Navigate suggestion list with arrow keys while panel is open.
  if (panelOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    moveSuggestIndex(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }

  // Enter selects the highlighted suggestion if one is active;
  // otherwise falls through to normal send behavior.
  if (panelOpen && e.key === 'Enter' && !e.shiftKey && suggestIndex >= 0) {
    e.preventDefault();
    applySuggestion(activeSuggestions[suggestIndex]);
    return;
  }

  if (e.key === 'Escape' && panelOpen) {
    e.preventDefault();
    hideSuggestions();
    return;
  }

  // Tab jumps to the next {placeholder} in the input instead of
  // shifting focus away — makes filling multi-field commands fast.
  if (e.key === 'Tab' && !panelOpen) {
    const input = e.target;
    if (/\{[a-zA-Z_]+\}/.test(input.value)) {
      e.preventDefault();
      jumpToNextPlaceholder();
      return;
    }
  }

  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMsg();
  }
}

function moveSuggestIndex(delta) {
  if (activeSuggestions.length === 0) return;
  const items = document.querySelectorAll('#suggest-panel .suggest-item');
  items.forEach(el => el.classList.remove('active'));

  suggestIndex += delta;
  if (suggestIndex < 0) suggestIndex = activeSuggestions.length - 1;
  if (suggestIndex >= activeSuggestions.length) suggestIndex = 0;

  const el = items[suggestIndex];
  if (el) {
    el.classList.add('active');
    el.scrollIntoView({ block: 'nearest' });
  }
}

function fillInput(text) {
  const input = document.getElementById('userInput');
  input.value = text;
  input.focus();
  autoResize(input);
  hideSuggestions();
}

// ══════════════════════════════════════════════════════════════════
// ATTACHMENT TRAY + PASTE CHIP + "FILE + TASK" (v2.2)
//
// Pehle: file/folder/zip chunte hi turant "kis repo me?" poochha jaata tha,
// isliye custom task (jaise "isko new-repo me daal ke deploy kar") likhne ka
// raasta hi nahi tha. Ab:
//   1. File/folder/zip pehle input ke upar tray me chip ban kar rukti hai.
//   2. Lambi paste (≥700 chars / ≥12 lines) bhi textarea me nahi, chip me jaati hai.
//   3. Send dabane par:
//        - task likha hai + sirf text files/paste  -> content message ke saath
//          /chat ko jaata hai (chain/AI planner use karta hai, bubble me chips dikhte hain)
//        - task likha hai + zip/folder/binary       -> ek chhota card: repo + folder
//          confirm karo, upload hoga, phir task apne aap chalega
//        - task khaali                               -> purana seedha upload flow
// ══════════════════════════════════════════════════════════════════
const PASTE_CHIP_MIN_CHARS = 700;
const PASTE_CHIP_MIN_LINES = 12;
const INLINE_FILE_MAX = 150 * 1024;
const INLINE_TOTAL_MAX = 400 * 1024;
const AUTO_COLLAPSE_CHARS = 900;
const AUTO_COLLAPSE_LINES = 18;
const SAVE_CONTENT_CAP = 100000;
const INLINE_TEXT_EXT = /\.(html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|json|md|txt|py|java|c|cpp|h|go|rs|php|rb|sh|yml|yaml|toml|xml|svg|sql|csv|vue|svelte)$/i;
const SAFE_REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

let pendingAtts = [];   // {id, kind:'pasted'|'text'|'zip'|'folder'|'binary', name, size, ...}
let attSeq = 0;

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
function textStats(t) {
  return { lines: t.split('\n').length, bytes: new Blob([t]).size };
}
function fileExt(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(name || '');
  return m ? m[1] : '';
}
// .env files kabhi chat/AI/session me inline nahi jaati (secrets) — sirf upload.
function isEnvName(name) {
  return /(^\.env($|\.))|(\.env$)/i.test(name || '');
}
function inlineBytesUsed() {
  return pendingAtts.reduce((n, a) => n + ((a.kind === 'pasted' || a.kind === 'text') ? a.size : 0), 0);
}
function uniqueAttName(name) {
  const taken = new Set(pendingAtts.filter(a => a.file).map(a => a.name));
  if (!taken.has(name)) return name;
  const m = /^(.*?)(\.[^.]*)?$/.exec(name);
  const base = m[1], ext = m[2] || '';
  let i = 2;
  while (taken.has(`${base}-${i}${ext}`)) i++;
  return `${base}-${i}${ext}`;
}

// mode: 'files' | 'folder' | 'zip' | 'auto' (drag&drop: folder/loose khud pehchano)
async function stageFiles(files, mode) {
  files = Array.from(files || []).filter(Boolean);
  if (!files.length) return;
  const asFolders = mode === 'folder' ||
    (mode === 'auto' && files.some(f => (f.webkitRelativePath || '').includes('/')));
  const loose = [];
  if (asFolders) {
    const groups = new Map();
    for (const f of files) {
      const rel = f.webkitRelativePath || '';
      if (!rel.includes('/')) { loose.push(f); continue; }
      const top = rel.split('/')[0];
      if (!groups.has(top)) groups.set(top, []);
      groups.get(top).push(f);
    }
    for (const [name, arr] of groups) {
      pendingAtts.push({
        id: ++attSeq, kind: 'folder', name, files: arr,
        size: arr.reduce((n, f) => n + f.size, 0), count: arr.length
      });
    }
  } else {
    loose.push(...files);
  }

  for (let f of loose) {
    const uniq = uniqueAttName(f.name);
    if (uniq !== f.name) f = new File([f], uniq, { type: f.type });
    if (/\.zip$/i.test(f.name)) {
      pendingAtts.push({ id: ++attSeq, kind: 'zip', name: f.name, file: f, size: f.size });
      continue;
    }
    const canInline = INLINE_TEXT_EXT.test(f.name) && !isEnvName(f.name) &&
      f.size <= INLINE_FILE_MAX && inlineBytesUsed() + f.size <= INLINE_TOTAL_MAX;
    if (canInline) {
      let text = null;
      try { text = await f.text(); } catch (e) { text = null; }
      // ``` wali ya binary-jaisi file inline karne se message/fence toot sakta hai -> upload hi rahegi
      if (text !== null && !text.includes('```') && !text.includes('\u0000')) {
        pendingAtts.push({ id: ++attSeq, kind: 'text', name: f.name, file: f, text, size: f.size });
        continue;
      }
    }
    pendingAtts.push({ id: ++attSeq, kind: 'binary', name: f.name, file: f, size: f.size });
  }
  renderAttTray();
  const inp = document.getElementById('userInput');
  if (inp) inp.focus();
}

function addPastedAtt(text) {
  const st = textStats(text);
  pendingAtts.push({ id: ++attSeq, kind: 'pasted', name: 'Pasted text', text, size: st.bytes, lines: st.lines });
  renderAttTray();
}

function removeAtt(id) {
  pendingAtts = pendingAtts.filter(a => a.id !== id);
  renderAttTray();
}
function clearAtts() {
  pendingAtts = [];
  renderAttTray();
}

function ensureAttTray() {
  let t = document.getElementById('att-tray');
  if (t) return t;
  const dock = document.getElementById('dock');
  const bar = document.getElementById('chatbar');
  if (!dock || !bar) return null;
  t = document.createElement('div');
  t.id = 'att-tray';
  dock.insertBefore(t, bar);
  return t;
}

function renderAttTray() {
  const tray = ensureAttTray();
  if (!tray) return;
  const input = document.getElementById('userInput');
  if (input && !input.dataset.defaultPh) input.dataset.defaultPh = input.placeholder;
  tray.innerHTML = '';
  if (!pendingAtts.length) {
    tray.classList.remove('show');
    if (input) input.placeholder = input.dataset.defaultPh || 'Message Easy DevOps…';
    return;
  }
  tray.classList.add('show');
  if (input) input.placeholder = 'Apna task likho… (khaali bhejoge to seedha upload)';

  pendingAtts.forEach(a => {
    const chip = document.createElement('div');
    chip.className = 'att-chip';
    const icon = document.createElement('div');
    icon.className = 'att-chip-icon';
    icon.innerHTML = a.kind === 'zip' ? iconZip() : a.kind === 'folder' ? iconFolder() : iconFile();
    const text = document.createElement('div');
    text.className = 'att-chip-text';
    const nm = document.createElement('div');
    nm.className = 'att-chip-name';
    nm.textContent = a.name;
    const sub = document.createElement('div');
    sub.className = 'att-chip-sub';
    sub.textContent =
      a.kind === 'pasted' ? `Pasted · ${a.lines} lines` :
      a.kind === 'folder' ? `Folder · ${a.count} files` :
      a.kind === 'zip' ? `Zip · ${fmtSize(a.size)}` :
      `${(fileExt(a.name) || 'file')} · ${fmtSize(a.size)}`;
    text.appendChild(nm);
    text.appendChild(sub);
    const x = document.createElement('button');
    x.className = 'att-chip-x';
    x.type = 'button';
    x.title = 'Hata do';
    x.textContent = '×';
    x.onclick = (e) => { e.stopPropagation(); removeAtt(a.id); };
    chip.appendChild(icon);
    chip.appendChild(text);
    chip.appendChild(x);
    if (a.kind === 'pasted' || a.kind === 'text') {
      chip.onclick = () => openTextViewer(a.name, `${a.lines || textStats(a.text).lines} lines · ${fmtSize(a.size)}`, a.text);
    } else {
      chip.style.cursor = 'default';
    }
    tray.appendChild(chip);
  });

  const hint = document.createElement('div');
  hint.className = 'att-tray-hint';
  const hasUpload = pendingAtts.some(a => a.kind !== 'pasted');
  if (hasUpload) {
    hint.appendChild(document.createTextNode('Task likho (jaise “isko my-site repo me daal ke deploy kar”) ya '));
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'seedha upload karo →';
    b.onclick = startPlainUploadFromTray;
    hint.appendChild(b);
  } else {
    hint.textContent = 'Apna task likho aur bhejo — paste/file ka content message ke saath jaayega.';
  }
  tray.appendChild(hint);
}

function startPlainUploadFromTray() {
  const list = pendingAtts.filter(a => a.kind !== 'pasted');
  if (!list.length) return;
  pendingAtts = pendingAtts.filter(a => a.kind === 'pasted');
  renderAttTray();
  startPlainUpload(list);
}

// Purana flow: repo -> folder poochho -> upload (koi task nahi)
function startPlainUpload(list) {
  const zips = list.filter(a => a.kind === 'zip');
  const others = list.filter(a => a.kind !== 'zip');
  if (others.length) {
    const files = [];
    others.forEach(a => { if (a.kind === 'folder') files.push(...a.files); else files.push(a.file); });
    if (zips.length) {
      pendingAtts = pendingAtts.concat(zips);
      renderAttTray();
      addMessage('agent', 'ℹ️ Pehle baaki files upload hongi. Zip abhi tray me rakhi hai — uske liye alag se send dabana.', 'info');
    }
    askUploadRepo(files);
  } else if (zips.length) {
    if (zips.length > 1) {
      pendingAtts = pendingAtts.concat(zips.slice(1));
      renderAttTray();
      addMessage('agent', 'ℹ️ Ek baar me ek zip. Baaki zip tray me hain — iske baad send dabana.', 'info');
    }
    askZipUploadRepo(zips[0].file);
  }
}

// Message + attachments ko ek content me jodta hai; display (chips ke liye) alag se.
// Text file ka content ek aisi line ke baad fence me jaata hai jo chain parser ko "is file me ye code" samjhaye.
function buildMessageContent(typed, bodyAtts, staticAtts) {
  let content = typed || '';
  const display = { typed: typed || '', atts: [] };
  for (const a of bodyAtts) {
    if (content) content += '\n\n';
    const body = a.text.replace(/\s+$/, '');
    let start, end;
    if (a.kind === 'text') {
      content += `${a.name} file me ye code daalo:\n\`\`\`\n`;
      start = content.length;
      content += body;
      end = content.length;
      content += '\n```';
    } else {
      start = content.length;
      content += body;
      end = content.length;
    }
    const st = textStats(body);
    display.atts.push({ kind: a.kind === 'pasted' ? 'pasted' : 'file', name: a.name, start, end, lines: st.lines, size: st.bytes });
  }
  for (const a of staticAtts) {
    display.atts.push({ kind: a.kind, name: a.name, size: a.size, count: a.count || 1 });
  }
  return { content, display };
}

// sendMsg se call hota hai jab tray me kuch ho. null => yahin handle ho gaya (upload flow / task card).
async function prepareAttachmentSend(typed) {
  const atts = pendingAtts.slice();
  const input = document.getElementById('userInput');
  const pasted = atts.filter(a => a.kind === 'pasted');
  const uploadish = atts.filter(a => a.kind !== 'pasted');
  const hasHeavy = atts.some(a => a.kind === 'zip' || a.kind === 'folder' || a.kind === 'binary');
  const resetInput = () => { input.value = ''; autoResize(input); hideSuggestions(); };

  // Koi task nahi (na typed, na paste) -> seedha purana upload flow
  if (!typed && !pasted.length) {
    clearAtts(); resetInput();
    startPlainUpload(uploadish);
    return null;
  }

  // zip/folder/binary + task -> ek card: repo+folder confirm, upload, phir task
  if (hasHeavy) {
    const built = buildMessageContent(typed, pasted, uploadish);
    clearAtts(); resetInput();
    addMessage('user', built.content, '', null, null, built.display);
    askUploadWithTask(uploadish, built.content);
    return null;
  }

  // Sirf text files / paste + task -> normal chat message (content saath me)
  const built = buildMessageContent(typed, atts, []);
  clearAtts();
  return { msg: built.content, display: built.display };
}

// Paste: lambi text textarea me nahi, chip me; copy ki hui file/image bhi chip me.
document.addEventListener('paste', (e) => {
  const t = e.target;
  if (!t || t.id !== 'userInput') return;
  const cd = e.clipboardData;
  if (!cd) return;
  const pf = Array.from(cd.files || []);
  if (pf.length) {
    e.preventDefault();
    stageFiles(pf, 'files');
    return;
  }
  const txt = cd.getData('text/plain') || '';
  if (!txt) return;
  const lines = txt.split('\n').length;
  if (txt.length >= PASTE_CHIP_MIN_CHARS || lines >= PASTE_CHIP_MIN_LINES) {
    e.preventDefault();
    addPastedAtt(txt);
  }
});

// ── User bubble: typed text + PASTED / file cards (live aur reload dono me) ──
function capEntryForSave(content, display) {
  if (content.length <= SAVE_CONTENT_CAP) return { content, display };
  const clamp = (n) => Math.min(n, SAVE_CONTENT_CAP);
  const d = display
    ? { ...display, atts: (display.atts || []).map(a => typeof a.end === 'number' ? { ...a, start: clamp(a.start), end: clamp(a.end) } : a) }
    : null;
  return { content: content.slice(0, SAVE_CONTENT_CAP) + '\n…[bahut lamba message — save ke liye chhota kiya]', display: d };
}

function makeAttCard(att, content) {
  const hasBody = typeof att.start === 'number' && typeof att.end === 'number' &&
    att.end > att.start && att.end <= content.length;
  const el = document.createElement(hasBody ? 'button' : 'div');
  el.className = 'msg-att-card' + (hasBody ? '' : ' static');
  if (hasBody) el.type = 'button';
  const body = hasBody ? content.slice(att.start, att.end) : '';
  const bodyLines = body ? body.split('\n') : [];
  const firstLine = (bodyLines.find(l => l.trim()) || '').trim();

  const badge = document.createElement('div');
  badge.className = 'msg-att-badge';
  badge.textContent =
    att.kind === 'pasted' ? 'Pasted' :
    att.kind === 'zip' ? 'ZIP' :
    att.kind === 'folder' ? 'Folder' :
    (fileExt(att.name) || 'file').toUpperCase();

  const title = document.createElement('div');
  title.className = 'msg-att-title';
  const titleText = att.kind === 'pasted' && firstLine
    ? (firstLine.length > 90 ? firstLine.slice(0, 90) + '…' : firstLine)
    : att.name;
  title.textContent = titleText;

  el.appendChild(title);
  if (att.kind === 'pasted' && bodyLines.length > 1) {
    const pv = document.createElement('div');
    pv.className = 'msg-att-preview';
    pv.textContent = bodyLines.filter(l => l.trim()).slice(1, 4).join('\n').slice(0, 160);
    if (pv.textContent) el.appendChild(pv);
  }
  const meta = document.createElement('div');
  meta.className = 'msg-att-meta';
  const lines = att.lines || bodyLines.length;
  meta.textContent = hasBody
    ? `${lines} lines · ${fmtSize(att.size || new Blob([body]).size)}`
    : (att.kind === 'folder' ? `${att.count || 0} files` : fmtSize(att.size || 0));
  el.appendChild(meta);
  el.appendChild(badge);
  if (hasBody) {
    const sub = `${lines} lines · ${fmtSize(att.size || new Blob([body]).size)}`;
    el.onclick = () => openTextViewer(att.kind === 'pasted' ? 'Pasted text' : att.name, sub, body);
  }
  return el;
}

function renderUserBubble(bubble, content, display) {
  let typed = null, atts = null;
  if (display && Array.isArray(display.atts) && display.atts.length) {
    typed = display.typed || '';
    atts = display.atts;
  } else {
    // Purani / seedhi-paste hui lambi message: chhota lead dikhao, poora PASTED card me
    const lines = content.split('\n').length;
    if (content.length > AUTO_COLLAPSE_CHARS || lines > AUTO_COLLAPSE_LINES) {
      const nl = content.indexOf('\n');
      let lead;
      if (nl > 0 && nl <= 240) {
        lead = content.slice(0, nl);
      } else {
        lead = content.slice(0, 200);
        const sp = lead.lastIndexOf(' ');
        if (sp > 100) lead = lead.slice(0, sp);
        lead += '…';
      }
      typed = lead;
      atts = [{ kind: 'pasted', name: 'Pasted text', start: 0, end: content.length }];
    }
  }
  if (!atts) {
    bubble.innerHTML = `<div class="msg-user-text">${escHtml(content)}</div>`;
    return;
  }
  bubble.innerHTML = '';
  const t = document.createElement('div');
  t.className = 'msg-user-text';
  t.textContent = typed;
  bubble.appendChild(t);
  const row = document.createElement('div');
  row.className = 'msg-att-row';
  atts.forEach(a => row.appendChild(makeAttCard(a, content)));
  bubble.appendChild(row);
}

// ── Text viewer modal ──
function openTextViewer(title, sub, text) {
  let ov = document.getElementById('txt-viewer-overlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'txt-viewer-overlay';
    ov.className = 'txt-viewer-overlay';
    ov.innerHTML =
      '<div class="txt-viewer">' +
        '<div class="txt-viewer-head">' +
          '<div class="txt-viewer-title"><span id="txt-viewer-title"></span><div class="txt-viewer-sub" id="txt-viewer-sub"></div></div>' +
          '<button class="txt-viewer-btn" id="txt-viewer-copy" type="button">Copy</button>' +
          '<button class="txt-viewer-btn" id="txt-viewer-close" type="button">Close</button>' +
        '</div>' +
        '<pre class="txt-viewer-body txt-viewer-nl" id="txt-viewer-body"></pre>' +
      '</div>';
    document.body.appendChild(ov);
    const close = () => ov.classList.remove('show');
    ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
    ov.querySelector('#txt-viewer-close').onclick = close;
    ov.querySelector('#txt-viewer-copy').onclick = async (e) => {
      const btn = e.currentTarget;
      try { await navigator.clipboard.writeText(ov._text || ''); btn.textContent = 'Copied ✓'; }
      catch (err) { btn.textContent = 'Copy fail'; }
      setTimeout(() => { btn.textContent = 'Copy'; }, 1300);
    };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ov.classList.contains('show')) close(); });
  }
  ov._text = text;
  ov.querySelector('#txt-viewer-title').textContent = title;
  ov.querySelector('#txt-viewer-sub').textContent = sub || '';
  const bodyEl = ov.querySelector('#txt-viewer-body');
  bodyEl.textContent = text;
  bodyEl.scrollTop = 0;
  ov.classList.add('show');
}

// ── "File + task": zip/folder/binary ke saath prompt ──
function guessRepoFromText(text, names) {
  const tokens = new Set(String(text).toLowerCase().match(/[a-z0-9._-]+/g) || []);
  let best = '';
  for (const n of names) {
    const nm = String(n);
    if (nm.length >= 3 && tokens.has(nm.toLowerCase()) && nm.length > best.length) best = nm;
  }
  if (best) return best;
  // naya repo: sirf quoted naam ("new-repo") aur text me 'repo' lafz ho tab hi guess
  if (/\brepo/i.test(text)) {
    const q = /["'“‘]([A-Za-z0-9][A-Za-z0-9._-]{1,60})["'”’]/.exec(text);
    if (q && SAFE_REPO_NAME.test(q[1])) return q[1];
  }
  return '';
}

function relPathOfFile(f) {
  if (f.webkitRelativePath) {
    const parts = f.webkitRelativePath.split('/');
    return parts.slice(1).join('/') || f.name;
  }
  return f.name;
}

async function createRepoViaChat(repo) {
  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `create repo ${repo}`, history: [] })
    });
    const data = await res.json();
    addMessage('agent', data.reply || '', actionColorFor(data.action), null, data.action);
    if (data.action === 'create_repo') {
      if (Array.isArray(cachedRepoNames)) cachedRepoNames.push(repo);
      return true;
    }
    return false;
  } catch (e) {
    addMessage('agent', '❌ Repo nahi ban paya. Server se connect nahi ho paya.', 'error');
    return false;
  }
}

async function runUploads(uploadables, repo, dir) {
  let allOk = true;
  for (const z of uploadables.filter(a => a.kind === 'zip')) {
    const ok = await doZipUpload(z.file, repo, dir);
    if (!ok) allOk = false;
  }
  const files = [], paths = [];
  for (const a of uploadables) {
    if (a.kind === 'zip') continue;
    const list = a.kind === 'folder' ? a.files : [a.file];
    for (const f of list) {
      const rel = relPathOfFile(f);
      files.push(f);
      paths.push(dir ? `${dir}/${rel}` : rel);
    }
  }
  if (files.length) {
    const ok = await doUploadMany(files, repo, paths);
    if (!ok) allOk = false;
  }
  return allOk;
}

function askUploadWithTask(uploadables, taskText) {
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';
  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';
  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';

  const nFiles = uploadables.reduce((n, a) => n + (a.kind === 'folder' ? a.count : 1), 0);
  const head = document.createElement('div');
  head.innerHTML = `📎 <strong>${nFiles} file${nFiles > 1 ? 's' : ''}</strong> tayyar. Kahan upload karni hain? Upload ke baad tumhara task chalega:`;
  bubble.appendChild(head);

  const taskLine = document.createElement('div');
  taskLine.className = 'task-card-line';
  taskLine.textContent = taskText.length > 260 ? taskText.slice(0, 260) + '…' : taskText;
  bubble.appendChild(taskLine);

  const form = document.createElement('div');
  form.className = 'prompt-form';
  const row = document.createElement('div');
  row.className = 'task-card-row';

  const repoCell = document.createElement('div');
  const repoLbl = document.createElement('span');
  repoLbl.className = 'task-card-label';
  repoLbl.textContent = 'Repo';
  const repoWrap = document.createElement('div');
  const repoInput = document.createElement('input');
  repoInput.type = 'text';
  repoInput.placeholder = 'repo-name';
  repoInput.autocomplete = 'off';
  repoInput.value = lastUploadRepo || '';
  repoWrap.appendChild(repoInput);
  attachSuggestDropdown(repoInput, repoWrap, getRepoNames);
  repoCell.appendChild(repoLbl);
  repoCell.appendChild(repoWrap);

  const dirCell = document.createElement('div');
  const dirLbl = document.createElement('span');
  dirLbl.className = 'task-card-label';
  dirLbl.textContent = 'Folder (optional)';
  const dirWrap = document.createElement('div');
  const dirInput = document.createElement('input');
  dirInput.type = 'text';
  dirInput.placeholder = 'khaali = root';
  dirInput.autocomplete = 'off';
  dirWrap.appendChild(dirInput);
  dirCell.appendChild(dirLbl);
  dirCell.appendChild(dirWrap);

  row.appendChild(repoCell);
  row.appendChild(dirCell);

  const hint = document.createElement('div');
  hint.className = 'prompt-hint';

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';
  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = 'Upload + task chalao';
  const onlyBtn = document.createElement('button');
  onlyBtn.className = 'prompt-btn cancel';
  onlyBtn.textContent = 'Sirf upload';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';
  actions.appendChild(goBtn);
  actions.appendChild(onlyBtn);
  actions.appendChild(cancelBtn);

  form.appendChild(row);
  form.appendChild(hint);
  form.appendChild(actions);
  bubble.appendChild(form);
  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();

  // Repo list fresh lao: guess + "ye repo naya hai" pehchan ke liye
  let knownNames = null; // null = list nahi mili -> auto-create kabhi nahi
  const refreshState = () => {
    const r = repoInput.value.trim();
    const isNew = !!(knownNames && knownNames.size && r && SAFE_REPO_NAME.test(r) && !knownNames.has(r.toLowerCase()));
    goBtn.textContent = isNew ? 'Repo banao + upload + task' : 'Upload + task chalao';
    onlyBtn.textContent = isNew ? 'Repo banao + sirf upload' : 'Sirf upload';
    hint.textContent = isNew ? `“${r}” naam ka repo abhi nahi hai — pehle ban jayega.` : '';
    return isNew;
  };
  cachedRepoNames = null;
  repoNamesFetchPromise = null;
  getRepoNames().then(names => {
    const list = (names || []).map(n => (typeof n === 'string' ? n : (n && n.name) || '')).filter(Boolean);
    if (list.length) knownNames = new Set(list.map(n => n.toLowerCase()));
    if (!repoInput.value.trim() || repoInput.value === lastUploadRepo) {
      const g = guessRepoFromText(taskText, list);
      if (g) repoInput.value = g;
    }
    refreshState();
  }).catch(() => {});
  repoInput.addEventListener('input', refreshState);

  const lock = (v) => {
    goBtn.disabled = v; onlyBtn.disabled = v; cancelBtn.disabled = v;
    repoInput.disabled = v; dirInput.disabled = v;
  };

  const run = async (withTask) => {
    const repo = repoInput.value.trim();
    if (!SAFE_REPO_NAME.test(repo)) {
      hint.textContent = 'Repo ka naam sahi likho (letters, numbers, - _ . hi).';
      repoInput.focus();
      return;
    }
    const dir = dirInput.value.trim().replace(/^\/+|\/+$/g, '');
    lock(true);
    lastUploadRepo = repo;
    lastUploadDir = dir;
    if (refreshState()) {
      const created = await createRepoViaChat(repo);
      if (!created) { lock(false); return; }
    }
    const ok = await runUploads(uploadables, repo, dir);
    if (ok && withTask) {
      await sendMsg({ text: taskText, context: { repo }, silentUser: true });
    } else if (!ok && withTask) {
      addMessage('agent', '⚠️ Upload poora nahi hua, isliye task nahi chalaya. Theek karke dobara try karo.', 'warning');
    }
  };

  goBtn.onclick = () => run(true);
  onlyBtn.onclick = () => run(false);
  repoInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); run(true); } };
  cancelBtn.onclick = () => {
    lock(true);
    addMessage('agent', 'Theek hai, upload cancel kar diya.', '');
  };
  repoInput.focus();
}

// ── FILE UPLOAD (attach button) ──
// Remembers the last repo/path the user typed, so repeat uploads to the
// same place don't re-prompt every time.
let lastUploadRepo = '';
let lastUploadDir = '';

function onFilePicked(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = ''; // allow picking the same file(s) again later
  if (!files.length) return;
  // Set by the post-CREATE_REPO "Upload Files" shortcut button — repo is
  // already known, so skip straight to the destination-folder step.
  if (pendingShortcutRepo) {
    const repo = pendingShortcutRepo;
    pendingShortcutRepo = null;
    lastUploadRepo = repo;
    askUploadPath(files, repo);
    return;
  }
  // Ab turant repo/folder nahi poochte — pehle tray me rakhte hain, user task likh sakta hai.
  stageFiles(files, 'files');
}

// Folder picker (webkitdirectory) — browser gives us every file inside the
// chosen folder (recursively) with .webkitRelativePath set on each, so the
// nested structure comes along for free. Reuses the exact same
// askUploadRepo → askUploadPath → doUploadMany pipeline as regular
// multi-file upload; askUploadPath's relPath() helper below does the work
// of preserving subfolders instead of flattening everything to the root.
function onFolderPicked(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  stageFiles(files, 'folder');
}

// Zip picker — routed to a separate flow since it needs its own /upload-zip
// endpoint (server extracts it), not the per-file /upload endpoint.
function onZipPicked(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  const file = files[0];
  if (!/\.zip$/i.test(file.name)) {
    addMessage('agent', '❌ Ye zip file nahi lag rahi. `.zip` extension chahiye.', 'error');
    return;
  }
  // Set by the post-CREATE_REPO "Upload Zip" shortcut button — repo is
  // already known, so skip straight to the destination-folder step.
  if (pendingShortcutRepo) {
    const repo = pendingShortcutRepo;
    pendingShortcutRepo = null;
    lastUploadRepo = repo;
    askZipUploadPath(file, repo);
    return;
  }
  stageFiles([file], 'zip');
}

// .env picker — separate 2-step flow (pick platform, then pick target
// project/site/service) since /upload-env needs both, unlike GitHub
// upload's single repo field. Any text/plain-ish file is accepted, not
// just literally-named ".env", since real .env files often have no
// extension at all (".env" itself, or ".env.production" etc.) and
// browsers vary on how they filter those via the accept attribute.
function onEnvPicked(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  askEnvPlatform(files[0]);
}

let lastEnvPlatform = '';
let lastEnvTarget = '';

// Step 1: which platform (Vercel / Netlify / Render) to import into —
// shown as tappable chips rather than a text field since there are only
// ever exactly three valid values.
function askEnvPlatform(file) {
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  const sizeKb = (file.size / 1024).toFixed(1);
  bubble.innerHTML = `📄 <strong>${escHtml(file.name)}</strong> (${sizeKb} KB) select hui hai. Kis platform pe import karni hai?`;

  const chipRow = document.createElement('div');
  chipRow.className = 'prompt-chip-row';

  const platforms = [
    { id: 'vercel', label: '▲ Vercel', connected: !!(authedUser && authedUser.vercelConnected) },
    { id: 'netlify', label: '◆ Netlify', connected: !!(authedUser && authedUser.netlifyConnected) },
    { id: 'render', label: '● Render', connected: !!(authedUser && authedUser.renderConnected) },
  ];

  let anyConnected = false;
  platforms.forEach(p => {
    const chip = document.createElement('button');
    chip.className = 'prompt-chip';
    chip.textContent = p.label;
    if (!p.connected) {
      chip.disabled = true;
      chip.title = `Pehle ${p.label.replace(/^\S+\s/, '')} connect karo`;
    } else {
      anyConnected = true;
      chip.onclick = () => {
        chipRow.querySelectorAll('.prompt-chip').forEach(c => c.disabled = true);
        askEnvTarget(file, p.id);
      };
    }
    chipRow.appendChild(chip);
  });

  bubble.appendChild(chipRow);

  if (!anyConnected) {
    const hint = document.createElement('div');
    hint.className = 'prompt-hint';
    hint.textContent = 'Koi bhi deploy platform connected nahi hai — pehle user menu se Vercel, Netlify, ya Render connect karo.';
    bubble.appendChild(hint);
  }

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
}

const ENV_PLATFORM_LABELS = { vercel: 'Vercel project', netlify: 'Netlify site', render: 'Render service' };

// Step 2: target project/site/service name. Vercel gets the existing
// live-fetched project-name datalist for free (getVercelProjectNames());
// Netlify/Render don't have an equivalent name-list endpoint yet, so
// those stay plain text entry for now — still functional, just no
// autocomplete until that's added.
function askEnvTarget(file, platform) {
  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  const targetLabel = ENV_PLATFORM_LABELS[platform];
  bubble.innerHTML = `Kis <strong>${escHtml(targetLabel)}</strong> me import karni hai?`;

  const form = document.createElement('div');
  form.className = 'prompt-form';

  const fieldWrap = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = platform === 'render' ? 'srv-xxxxxxxxxxxx' : `${platform}-project-name`;
  input.value = lastEnvPlatform === platform ? lastEnvTarget : '';
  input.autocomplete = 'off';
  fieldWrap.appendChild(input);

  const namesFetcher = { vercel: getVercelProjectNames, netlify: getNetlifySiteNames, render: getRenderServiceNames }[platform];
  if (namesFetcher) attachSuggestDropdown(input, fieldWrap, namesFetcher);
  form.appendChild(fieldWrap);

  const hint = document.createElement('div');
  hint.className = 'prompt-hint';
  hint.textContent = platform === 'render'
    ? 'Render service ID chahiye (list render services se mil jayegi), naam se nahi.'
    : `Existing ${targetLabel} ka exact naam.`;

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = 'Import env vars';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';

  const submit = () => {
    const target = input.value.trim();
    if (!target) { input.focus(); return; }
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    lastEnvPlatform = platform;
    lastEnvTarget = target;
    doEnvUpload(file, platform, target);
  };

  goBtn.onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  cancelBtn.onclick = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    addMessage('agent', 'Theek hai, env import cancel kar diya.', '');
  };

  actions.appendChild(goBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(hint);
  form.appendChild(actions);
  bubble.appendChild(form);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
  input.focus();
}

async function doEnvUpload(file, platform, target) {
  addMessage('user', `📄 Importing "${file.name}" → ${ENV_PLATFORM_LABELS[platform]} (${target})`);

  isLoading = true;
  document.getElementById('sendBtn').disabled = true;

  const ring = showUploadProgress(file.name);
  scrollToBottom();

  try {
    const form = new FormData();
    form.append('file', file);
    form.append('platform', platform);
    form.append('target', target);

    const { data } = await xhrUploadWithProgress('/upload-env', form, ring.update);
    ring.remove();

    const cls = actionColorFor(data.action);
    addMessage('agent', data.reply, cls, null, data.action);
    history.push({ role: 'assistant', content: data.reply });
  } catch (err) {
    ring.remove();
    addMessage('agent', '❌ Env import fail ho gaya. Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    document.getElementById('sendBtn').disabled = false;
  }
}

// Cache repo names once per page load (refreshed lazily on each upload flow start).
let cachedRepoNames = null;
let repoNamesFetchPromise = null;

function getRepoNames() {
  if (cachedRepoNames) return Promise.resolve(cachedRepoNames);
  if (repoNamesFetchPromise) return repoNamesFetchPromise;
  repoNamesFetchPromise = fetch('/api/repos')
    .then(r => r.json())
    .then(data => { cachedRepoNames = data.repos || []; return cachedRepoNames; })
    .catch(() => []);
  return repoNamesFetchPromise;
}

// Same cache-once pattern as getRepoNames() above, for the Vercel
// {project_name} field. Only meaningful once Vercel is connected — the
// endpoint itself returns an empty list otherwise, so this just quietly
// yields no suggestions rather than erroring.
let cachedVercelProjectNames = null;
let vercelProjectNamesFetchPromise = null;

function getVercelProjectNames() {
  if (cachedVercelProjectNames) return Promise.resolve(cachedVercelProjectNames);
  if (vercelProjectNamesFetchPromise) return vercelProjectNamesFetchPromise;
  vercelProjectNamesFetchPromise = fetch('/api/vercel-projects')
    .then(r => r.json())
    .then(data => { cachedVercelProjectNames = data.projects || []; return cachedVercelProjectNames; })
    .catch(() => []);
  return vercelProjectNamesFetchPromise;
}

// Same pattern, for the Netlify {site_name} field.
let cachedNetlifySiteNames = null;
let netlifySiteNamesFetchPromise = null;

function getNetlifySiteNames() {
  if (cachedNetlifySiteNames) return Promise.resolve(cachedNetlifySiteNames);
  if (netlifySiteNamesFetchPromise) return netlifySiteNamesFetchPromise;
  netlifySiteNamesFetchPromise = fetch('/api/netlify-sites')
    .then(r => r.json())
    .then(data => { cachedNetlifySiteNames = data.sites || []; return cachedNetlifySiteNames; })
    .catch(() => []);
  return netlifySiteNamesFetchPromise;
}

// Same pattern, for the Render {service_id} field. Items come back as
// "name (id)" strings — buildCommandFormBubble's submit handler already
// extracts just the id for kind === 'render_service' (Render's commands
// all key off the raw service id, not the display name).
let cachedRenderServiceNames = null;
let renderServiceNamesFetchPromise = null;

function getRenderServiceNames() {
  if (cachedRenderServiceNames) return Promise.resolve(cachedRenderServiceNames);
  if (renderServiceNamesFetchPromise) return renderServiceNamesFetchPromise;
  renderServiceNamesFetchPromise = fetch('/api/render-services')
    .then(r => r.json())
    .then(data => { cachedRenderServiceNames = data.services || []; return cachedRenderServiceNames; })
    .catch(() => []);
  return renderServiceNamesFetchPromise;
}

// ── CUSTOM 1-TAP SUGGESTION DROPDOWN ──
// Native <input list> + <datalist> is what repo/project/service fields
// used before this — but on mobile (Android Chrome especially) tapping a
// datalist option is unreliable: the first tap just closes the on-screen
// keyboard/suggestion tray without committing a value, so the field
// needs a second tap to actually pick something. That's a platform
// quirk of native datalist on touch, not fixable by tweaking it — the
// fix is a hand-rolled dropdown that responds to one real click/touch
// event, same as any custom autocomplete widget.
//
// attachSuggestDropdown(inputEl, fetchNamesFn) wires:
//   - focus/input on inputEl -> fetch names (cached by fetchNamesFn
//     itself, e.g. getRepoNames()) -> render a filtered list underneath
//   - one tap/click on an item -> fills the input, closes the list,
//     fires a synthetic 'change' event (existing listeners like the
//     repo->path datalist refresh in buildCommandFormBubble already key
//     off 'change', so they keep working unmodified)
//   - tap outside -> closes the list without changing the value
// fieldWrap must be position:relative (all call sites below create it
// that way) since the list is positioned absolute against it.
function attachSuggestDropdown(inputEl, fieldWrap, fetchNamesFn) {
  let allNames = [];
  let namesLoaded = false;
  const list = document.createElement('div');
  list.className = 'suggest-dropdown';
  fieldWrap.appendChild(list);

  function render(filterText) {
    const q = (filterText || '').toLowerCase();
    const matches = (q ? allNames.filter(n => n.toLowerCase().includes(q)) : allNames).slice(0, 30);
    list.innerHTML = '';
    if (!matches.length) { list.classList.remove('open'); return; }
    matches.forEach(name => {
      const item = document.createElement('div');
      item.className = 'suggest-dropdown-item';
      item.textContent = name;
      // touchend fires (and is handled) before the input's blur can close
      // the list out from under it — this is what makes selection a
      // single tap instead of needing the list to survive a second one.
      const pick = (e) => {
        e.preventDefault();
        inputEl.value = name;
        list.classList.remove('open');
        inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      };
      item.addEventListener('touchend', pick);
      item.addEventListener('mousedown', pick);
      list.appendChild(item);
    });
    list.classList.add('open');
  }

  function openWithNames() {
    if (namesLoaded) { render(inputEl.value); return; }
    fetchNamesFn().then(names => {
      allNames = names || [];
      namesLoaded = true;
      render(inputEl.value);
    });
  }

  inputEl.addEventListener('focus', openWithNames);
  inputEl.addEventListener('input', () => render(inputEl.value));
  inputEl.addEventListener('blur', () => {
    // Delay so a touchend/mousedown on a list item (which doesn't itself
    // steal focus) still lands before the list gets torn down.
    setTimeout(() => list.classList.remove('open'), 150);
  });

  // Returns a controller so callers with a dynamic source (the {path}
  // field, whose valid values depend on which repo was picked) can push
  // a fresh name list in without re-attaching the whole widget — used by
  // buildCommandFormBubble's repo->path refresh below.
  return {
    setNames(names) {
      allNames = names || [];
      namesLoaded = true;
      render(inputEl.value);
    },
  };
}

// Step 1: ask which repo, as an in-chat form bubble (not a native prompt).
function askUploadRepo(files) {
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  const filesDesc = files.length === 1
    ? `<strong>${escHtml(files[0].name)}</strong>`
    : `<strong>${files.length} files</strong> (${escHtml(files.map(f => f.name).join(', '))})`;
  bubble.innerHTML = `📎 ${filesDesc} select hui hai${files.length > 1 ? 'n' : ''}. Kis repo me upload karni hai${files.length > 1 ? 'n' : ''}?`;

  const form = document.createElement('div');
  form.className = 'prompt-form';

  const fieldWrap = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'repo-name';
  input.value = lastUploadRepo;
  input.autocomplete = 'off';
  fieldWrap.appendChild(input);
  attachSuggestDropdown(input, fieldWrap, getRepoNames);

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = 'Next →';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';

  const submit = () => {
    const repo = input.value.trim();
    if (!repo) { input.focus(); return; }
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    lastUploadRepo = repo;
    askUploadPath(files, repo);
  };

  goBtn.onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  cancelBtn.onclick = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    addMessage('agent', 'Theek hai, upload cancel kar diya.', '');
  };

  actions.appendChild(goBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(fieldWrap);
  form.appendChild(actions);
  bubble.appendChild(form);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
  input.focus();
}

// Step 2: ask which folder inside that repo (blank = repo root).
function askUploadPath(files, repo) {
  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  bubble.innerHTML = `<strong>${escHtml(repo)}</strong> me kis folder me daalni hai? Khaali chhodo root ke liye.`;

  const form = document.createElement('div');
  form.className = 'prompt-form';

  const fieldWrap = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'folder (optional)';
  input.value = lastUploadDir;
  input.autocomplete = 'off';
  fieldWrap.appendChild(input);
  const pathDropdownCtl = attachSuggestDropdown(input, fieldWrap, () => Promise.resolve([]));

  fetch(`/api/repo-folders?repo=${encodeURIComponent(repo)}`)
    .then(r => r.json())
    .then(data => pathDropdownCtl.setNames(data.folders || []))
    .catch(() => {});

  const hint = document.createElement('div');
  hint.className = 'prompt-hint';
  hint.id = 'upload-path-hint';

  // For a folder-picker selection each File carries webkitRelativePath
  // (e.g. "my-folder/src/index.js") which preserves the nested structure.
  // We drop only the top-level picked-folder name — the destination
  // folder the user types here replaces it — so subfolders inside stay intact.
  const relPath = (f) => {
    if (f.webkitRelativePath) {
      const parts = f.webkitRelativePath.split('/');
      return parts.slice(1).join('/') || f.name;
    }
    return f.name;
  };
  const buildDestList = (dir) => files.map(f => dir ? `${dir}/${relPath(f)}` : relPath(f));
  const updateHint = () => {
    const dir = input.value.trim().replace(/^\/+|\/+$/g, '');
    const dests = buildDestList(dir);
    if (dests.length === 1) {
      hint.textContent = `Save hogi: ${dests[0]}`;
    } else if (dests.length <= 8) {
      hint.textContent = `${dests.length} files save hongi:\n${dests.join('\n')}`;
    } else {
      hint.textContent = `${dests.length} files save hongi (structure preserve hoga):\n${dests.slice(0, 6).join('\n')}\n… +${dests.length - 6} more`;
    }
    hint.style.whiteSpace = 'pre-line';
  };
  input.oninput = updateHint;
  updateHint();

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = files.length === 1 ? 'Upload' : `Upload ${files.length} files`;

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';

  const submit = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    const dir = input.value.trim().replace(/^\/+|\/+$/g, '');
    lastUploadDir = dir;
    const paths = buildDestList(dir);
    doUploadMany(files, repo, paths);
  };

  goBtn.onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  cancelBtn.onclick = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    addMessage('agent', 'Theek hai, upload cancel kar diya.', '');
  };

  actions.appendChild(goBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(fieldWrap);
  form.appendChild(hint);
  form.appendChild(actions);
  bubble.appendChild(form);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
  input.focus();
}

// Step 3: actually send one file.
// ══════════════════════════════════════════════════════════════════
// UPLOAD PROGRESS — shared XHR wrapper (fetch() has no upload progress
// events) + a small SVG ring rendered as a chat bubble while it runs.
// ══════════════════════════════════════════════════════════════════
function xhrUploadWithProgress(url, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      let data;
      try { data = JSON.parse(xhr.responseText); } catch (_) { data = { reply: 'Server se invalid response aaya.', action: 'error' }; }
      resolve({ status: xhr.status, data });
    };
    xhr.onerror = () => reject(new Error('network error'));
    xhr.send(formData);
  });
}

const RING_RADIUS = 13;
const RING_CIRC = 2 * Math.PI * RING_RADIUS;

// Renders a progress-ring bubble into the messages list and returns
// {update(pct), setLabel(text, indeterminate), remove()} to drive it.
function showUploadProgress(label) {
  const messages = document.getElementById('messages');
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const wrap = document.createElement('div');
  wrap.className = 'upload-progress-wrap';
  wrap.innerHTML = `
    <div class="upload-progress-ring-box">
      <svg class="upload-progress-ring" width="32" height="32" viewBox="0 0 32 32">
        <circle class="ring-track" cx="16" cy="16" r="${RING_RADIUS}"></circle>
        <circle class="ring-fill" cx="16" cy="16" r="${RING_RADIUS}"
          stroke-dasharray="${RING_CIRC}" stroke-dashoffset="${RING_CIRC}"></circle>
      </svg>
      <div class="upload-progress-pct">0%</div>
    </div>
    <div class="upload-progress-info">
      <div class="upload-progress-name">${escHtml(label)}</div>
      <div class="upload-progress-sub">Uploading…</div>
    </div>
  `;
  messages.appendChild(wrap);
  scrollToBottom();

  const fillEl = wrap.querySelector('.ring-fill');
  const pctEl = wrap.querySelector('.upload-progress-pct');
  const subEl = wrap.querySelector('.upload-progress-sub');
  let spinTimer = null;

  return {
    update(pct) {
      clearInterval(spinTimer);
      spinTimer = null;
      const clamped = Math.max(0, Math.min(100, pct));
      fillEl.style.strokeDasharray = `${RING_CIRC}`;
      fillEl.style.strokeDashoffset = `${RING_CIRC * (1 - clamped / 100)}`;
      pctEl.textContent = `${clamped}%`;
      subEl.textContent = clamped >= 100 ? 'Processing…' : 'Uploading…';
    },
    setLabel(text, indeterminate) {
      subEl.textContent = text;
      if (indeterminate && !spinTimer) {
        // Small indeterminate spin so the ring doesn't look frozen while
        // the server does post-upload work (e.g. zip extraction) that
        // has no progress signal of its own.
        pctEl.textContent = '';
        let offset = 0;
        spinTimer = setInterval(() => {
          offset = (offset + RING_CIRC * 0.08) % RING_CIRC;
          fillEl.style.strokeDasharray = `${RING_CIRC * 0.25} ${RING_CIRC}`;
          fillEl.style.strokeDashoffset = `${-offset}`;
        }, 60);
      }
    },
    remove() {
      clearInterval(spinTimer);
      wrap.remove();
    },
  };
}

async function doUpload(file, repo, path) {
  addMessage('user', `📎 Uploading "${file.name}" → ${repo}/${path}`);

  isLoading = true;
  document.getElementById('sendBtn').disabled = true;

  const ring = showUploadProgress(file.name);
  scrollToBottom();

  try {
    const form = new FormData();
    form.append('file', file);
    form.append('repo', repo);
    form.append('path', path);
    form.append('message', `Upload ${path} via Easy DevOps`);

    const { status, data } = await xhrUploadWithProgress('/upload', form, ring.update);
    ring.remove();

    const cls = actionColorFor(data.action);
    const msgRef = addMessage('agent', data.reply, cls, null, data.action);
    const okUp = status >= 200 && status < 300;
    if (okUp) appendPostUploadDeployAction(msgRef, repo);
    history.push({ role: 'assistant', content: data.reply });
    return okUp;
  } catch (err) {
    ring.remove();
    addMessage('agent', '❌ Upload fail ho gaya. Server se connect nahi ho paya.', 'error');
    return false;
  } finally {
    isLoading = false;
    document.getElementById('sendBtn').disabled = false;
  }
}

// Step 3 (multi-file): upload one at a time — sequential, so GitHub's API
// isn't hit with a burst of concurrent PUTs, and a failure on one file
// doesn't stop the rest from going through. Ends with a summary line.
async function doUploadMany(files, repo, paths) {
  if (files.length === 1) {
    return await doUpload(files[0], repo, paths[0]);
  }

  addMessage('user', `📎 Uploading ${files.length} files → ${repo}${paths[0].includes('/') ? '/' + paths[0].split('/').slice(0, -1).join('/') : ''}`);

  isLoading = true;
  document.getElementById('sendBtn').disabled = true;

  let okCount = 0;
  const failed = [];

  for (let i = 0; i < files.length; i++) {
    const ring = showUploadProgress(`${files[i].name} (${i + 1}/${files.length})`);
    scrollToBottom();
    try {
      const form = new FormData();
      form.append('file', files[i]);
      form.append('repo', repo);
      form.append('path', paths[i]);
      form.append('message', `Upload ${paths[i]} via Easy DevOps`);

      const { status, data } = await xhrUploadWithProgress('/upload', form, ring.update);
      ring.remove();

      if (status >= 200 && status < 300) {
        okCount++;
        addMessage('agent', data.reply, actionColorFor(data.action));
      } else {
        failed.push(files[i].name);
        addMessage('agent', data.reply, 'error');
      }
      history.push({ role: 'assistant', content: data.reply });
    } catch (err) {
      ring.remove();
      failed.push(files[i].name);
      addMessage('agent', `❌ "${files[i].name}" upload fail ho gaya. Server se connect nahi ho paya.`, 'error');
    }
  }

  isLoading = false;
  document.getElementById('sendBtn').disabled = false;

  const summary = failed.length === 0
    ? `✅ Saari ${okCount} files upload ho gayin!`
    : `⚠️ ${okCount}/${files.length} files upload hui. Fail hui: ${failed.join(', ')}`;
  const msgRef = addMessage('agent', summary, failed.length === 0 ? 'success' : 'warning');
  if (okCount > 0) appendPostUploadDeployAction(msgRef, repo);
  return failed.length === 0 && okCount > 0;
}

// ══════════════════════════════════════════════════════════════════
// ZIP UPLOAD FLOW — same two-step (repo → destination folder) pattern
// as the regular file upload, but ends in a single /upload-zip POST
// instead of per-file /upload calls. The server extracts the zip and
// pushes everything as one commit.
// ══════════════════════════════════════════════════════════════════
function askZipUploadRepo(file) {
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  const sizeKb = (file.size / 1024).toFixed(1);
  bubble.innerHTML = `🗜️ <strong>${escHtml(file.name)}</strong> (${sizeKb} KB) select hui hai. Kis repo me extract karni hai?`;

  const form = document.createElement('div');
  form.className = 'prompt-form';

  const fieldWrap = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'repo-name';
  input.value = lastUploadRepo;
  input.autocomplete = 'off';
  fieldWrap.appendChild(input);
  attachSuggestDropdown(input, fieldWrap, getRepoNames);

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = 'Next →';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';

  const submit = () => {
    const repo = input.value.trim();
    if (!repo) { input.focus(); return; }
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    lastUploadRepo = repo;
    askZipUploadPath(file, repo);
  };

  goBtn.onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  cancelBtn.onclick = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    addMessage('agent', 'Theek hai, zip upload cancel kar diya.', '');
  };

  actions.appendChild(goBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(fieldWrap);
  form.appendChild(actions);
  bubble.appendChild(form);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
  input.focus();
}

function askZipUploadPath(file, repo) {
  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  bubble.innerHTML = `<strong>${escHtml(repo)}</strong> me kis folder me extract karni hai? Khaali chhodo root ke liye. Zip ke andar ki folder structure preserve rahegi.`;

  const form = document.createElement('div');
  form.className = 'prompt-form';

  const fieldWrap = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'folder (optional)';
  input.value = lastUploadDir;
  input.autocomplete = 'off';
  fieldWrap.appendChild(input);
  const zipPathDropdownCtl = attachSuggestDropdown(input, fieldWrap, () => Promise.resolve([]));

  fetch(`/api/repo-folders?repo=${encodeURIComponent(repo)}`)
    .then(r => r.json())
    .then(data => zipPathDropdownCtl.setNames(data.folders || []))
    .catch(() => {});

  const hint = document.createElement('div');
  hint.className = 'prompt-hint';
  hint.textContent = 'Zip extract hoke iske andar push hogi.';

  const actions = document.createElement('div');
  actions.className = 'prompt-actions';

  const goBtn = document.createElement('button');
  goBtn.className = 'prompt-btn go';
  goBtn.textContent = 'Extract & Upload';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';

  const submit = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    const dir = input.value.trim().replace(/^\/+|\/+$/g, '');
    lastUploadDir = dir;
    doZipUpload(file, repo, dir);
  };

  goBtn.onclick = submit;
  input.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  cancelBtn.onclick = () => {
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    input.disabled = true;
    addMessage('agent', 'Theek hai, zip upload cancel kar diya.', '');
  };

  actions.appendChild(goBtn);
  actions.appendChild(cancelBtn);
  form.appendChild(fieldWrap);
  form.appendChild(hint);
  form.appendChild(actions);
  bubble.appendChild(form);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
  input.focus();
}

async function doZipUpload(file, repo, dir) {
  const dest = dir ? `${repo}/${dir}` : repo;
  addMessage('user', `🗜️ Extracting "${file.name}" → ${dest}`);

  isLoading = true;
  document.getElementById('sendBtn').disabled = true;

  const ring = showUploadProgress(file.name);
  scrollToBottom();

  try {
    const form = new FormData();
    form.append('file', file);
    form.append('repo', repo);
    form.append('path', dir);
    form.append('message', `Extract ${file.name} via Easy DevOps`);

    const { data } = await xhrUploadWithProgress('/upload-zip', form, (pct) => {
      // Upload itself is usually the fast part; once bytes are fully sent,
      // the server is still extracting the zip and pushing a commit, so
      // switch the label instead of leaving the ring pinned at 100%
      // looking stuck. Two-phase label (extract → push) instead of one
      // generic "Processing…" so it's clearer something is actually
      // happening during the part of the request with no progress signal.
      if (pct >= 100) {
        ring.setLabel('Zip extract kar raha hu…', true);
        setTimeout(() => ring.setLabel(`Files ${repo} me push kar raha hu…`, true), 1200);
      } else {
        ring.update(pct);
      }
    });
    ring.remove();

    const cls = actionColorFor(data.action);
    const msgRef = addMessage('agent', data.reply, cls, null, data.action);
    if (data.action === 'create_file') appendPostUploadDeployAction(msgRef, repo);
    history.push({ role: 'assistant', content: data.reply });
    return data.action === 'create_file';
  } catch (err) {
    ring.remove();
    addMessage('agent', '❌ Zip upload fail ho gaya. Server se connect nahi ho paya.', 'error');
    return false;
  } finally {
    isLoading = false;
    document.getElementById('sendBtn').disabled = false;
  }
}

// ── MARKDOWN RENDERER (lightweight) ──
function renderMarkdown(text) {
  text = text.replace(/```([\s\S]*?)```/g, (_, code) => `<pre>${escHtml(code.trim())}</pre>`);
  text = text.replace(/`([^`]+)`/g, (_, code) => `<code>${escHtml(code)}</code>`);
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  text = text.replace(/\n/g, '<br>');
  return text;
}

// ── ICON HELPERS ──
function iconFile() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
}
function iconFolder() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>`;
}
function iconDl() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
}
function iconTrash() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14z"/></svg>`;
}
function iconZip() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18M9 7h1M9 11h1M9 15h1"/></svg>`;
}

// ── BUILD FILE-LIST BUBBLE (for list_files action) ──
// Returns a DOM element with each file on its own row + download button,
// plus a delete button that routes through the same confirm-token flow
// as chat-typed delete commands. Files that are type=dir are clickable —
// tapping one descends into that folder via /api/list-files and swaps
// this same bubble's contents in place (no new chat message), with a
// breadcrumb row above the list to jump back to any parent level.
// Expects agentData.items = [{type, path, name}] from the server, and
// `path` = the folder currently being viewed ("" for repo root).
function buildFileListBubble(repo, items, path) {
  path = (path || '').replace(/^\/+|\/+$/g, '');
  const wrap = document.createElement('div');
  wrap.className = 'file-list-bubble';
  wrap.dataset.repo = repo;
  wrap.dataset.path = path;

  // Navigates this bubble to a new folder in place: fetches the listing
  // and re-renders the same wrap element's contents, so folder-browsing
  // doesn't spam the chat with a new bubble per level.
  async function navigateTo(newPath) {
    wrap.classList.add('file-list-loading');
    try {
      const r = await fetch(`/api/list-files?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(newPath)}`);
      const data = await r.json();
      if (!r.ok || data.action === 'error') {
        addMessage('agent', data.reply || '❌ Folder open nahi hui.', 'error');
        return;
      }
      const fresh = buildFileListBubble(repo, data.items || [], data.path || newPath);
      wrap.replaceWith(fresh);
    } catch (e) {
      addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
    } finally {
      wrap.classList.remove('file-list-loading');
    }
  }

  // Header line: repo name + "select" toggle + "download as zip".
  // Select-mode state lives on the wrap element itself (dataset flag)
  // rather than a module-level variable, since multiple file-list
  // bubbles can be open in the same chat history at once and each
  // needs its own independent select state.
  const hdr = document.createElement('div');
  hdr.className = 'file-list-hdr';

  const hdrText = document.createElement('div');
  const repoCode = document.createElement('code');
  repoCode.textContent = repo + '/';
  hdrText.appendChild(document.createTextNode('Files in '));
  hdrText.appendChild(repoCode);
  hdrText.appendChild(document.createTextNode(' :'));
  hdr.appendChild(hdrText);

  const hdrActions = document.createElement('div');
  hdrActions.className = 'file-list-hdr-actions';

  const selectBtn = document.createElement('button');
  selectBtn.className = 'file-list-select-btn';
  selectBtn.textContent = 'Select';
  hdrActions.appendChild(selectBtn);

  const zipBtn = document.createElement('a');
  zipBtn.className = 'repo-zip-btn';
  zipBtn.href = `/download-repo-zip?repo=${encodeURIComponent(repo)}`;
  zipBtn.innerHTML = iconZip() + ' .zip';
  zipBtn.title = `Download ${repo} as zip`;
  hdrActions.appendChild(zipBtn);

  hdr.appendChild(hdrActions);
  wrap.appendChild(hdr);

  // Breadcrumb — always shown (root crumb + one per path segment) so
  // there's a visible "where am I" and a one-tap way back to any
  // ancestor folder, not just the immediate parent.
  const crumbBar = document.createElement('div');
  crumbBar.className = 'file-list-breadcrumb';
  const segments = path ? path.split('/').filter(Boolean) : [];

  const rootCrumb = document.createElement('span');
  rootCrumb.className = 'file-list-crumb' + (segments.length === 0 ? ' current' : '');
  rootCrumb.textContent = repo;
  if (segments.length > 0) rootCrumb.onclick = () => navigateTo('');
  crumbBar.appendChild(rootCrumb);

  segments.forEach((seg, i) => {
    const sep = document.createElement('span');
    sep.className = 'file-list-crumb-sep';
    sep.textContent = '/';
    crumbBar.appendChild(sep);

    const crumbPath = segments.slice(0, i + 1).join('/');
    const crumb = document.createElement('span');
    crumb.className = 'file-list-crumb' + (i === segments.length - 1 ? ' current' : '');
    crumb.textContent = seg;
    if (i !== segments.length - 1) crumb.onclick = () => navigateTo(crumbPath);
    crumbBar.appendChild(crumb);
  });
  wrap.appendChild(crumbBar);

  // Bulk action bar — hidden until select-mode is on, then shows
  // selected-count + "select all" + "delete selected".
  const bulkBar = document.createElement('div');
  bulkBar.className = 'file-list-bulk-bar';
  const bulkCount = document.createElement('span');
  bulkCount.className = 'file-list-bulk-count';
  bulkCount.textContent = '0 selected';
  const bulkSelectAllBtn = document.createElement('button');
  bulkSelectAllBtn.className = 'file-list-bulk-selectall';
  bulkSelectAllBtn.textContent = 'Select all';
  const bulkDeleteBtn = document.createElement('button');
  bulkDeleteBtn.className = 'file-list-bulk-delete';
  bulkDeleteBtn.innerHTML = iconTrash() + ' Delete selected';
  bulkDeleteBtn.disabled = true;
  bulkBar.appendChild(bulkCount);
  bulkBar.appendChild(bulkSelectAllBtn);
  bulkBar.appendChild(bulkDeleteBtn);
  wrap.appendChild(bulkBar);

  const list = document.createElement('div');
  list.className = 'file-list';

  const checkboxes = []; // {checkbox, path} — only for file rows (dirs aren't selectable)

  function updateBulkBar() {
    const checked = checkboxes.filter(c => c.checkbox.checked);
    bulkCount.textContent = `${checked.length} selected`;
    bulkDeleteBtn.disabled = checked.length === 0;
    bulkSelectAllBtn.textContent = checked.length === checkboxes.length && checkboxes.length > 0 ? 'Deselect all' : 'Select all';
  }

  function setSelectMode(on) {
    wrap.classList.toggle('select-mode', on);
    selectBtn.textContent = on ? 'Cancel' : 'Select';
    if (!on) {
      checkboxes.forEach(c => { c.checkbox.checked = false; });
      updateBulkBar();
    }
  }

  selectBtn.onclick = () => setSelectMode(!wrap.classList.contains('select-mode'));

  bulkSelectAllBtn.onclick = () => {
    const allChecked = checkboxes.every(c => c.checkbox.checked) && checkboxes.length > 0;
    checkboxes.forEach(c => { c.checkbox.checked = !allChecked; });
    updateBulkBar();
  };

  bulkDeleteBtn.onclick = () => {
    const paths = checkboxes.filter(c => c.checkbox.checked).map(c => c.path);
    if (paths.length) requestBulkFileDelete(repo, paths, bulkDeleteBtn, () => setSelectMode(false));
  };

  const rowCache = new Map(); // item -> row/swipeWrap element, built once and reused

  function createRow(item) {
    if (rowCache.has(item)) return rowCache.get(item);

    const row = document.createElement('div');
    row.className = 'file-row';

    if (item.type !== 'dir') {
      const checkboxWrap = document.createElement('label');
      checkboxWrap.className = 'file-row-checkbox';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.onchange = updateBulkBar;
      checkboxWrap.appendChild(checkbox);
      row.appendChild(checkboxWrap);
      checkboxes.push({ checkbox, path: item.path });
    }

    const nameEl = document.createElement('div');
    nameEl.className = 'file-row-name';
    nameEl.innerHTML = (item.type === 'dir' ? iconFolder() : iconFile()) + escHtml(item.path || item.name || '');
    row.appendChild(nameEl);

    if (item.type !== 'dir') {
      const rowActions = document.createElement('div');
      rowActions.className = 'file-row-actions';

      const readBtn = document.createElement('button');
      readBtn.className = 'file-read-btn';
      readBtn.innerHTML = iconEye();
      readBtn.title = 'Read ' + (item.path || '');
      readBtn.onclick = () => resendMessage(`read file ${item.path} from ${repo}`);
      rowActions.appendChild(readBtn);

      const editBtn = document.createElement('button');
      editBtn.className = 'file-edit-btn';
      editBtn.innerHTML = iconEdit();
      editBtn.title = 'Edit ' + (item.path || '');
      editBtn.onclick = () => openCodeEditor(repo, item.path);
      rowActions.appendChild(editBtn);

      const dlUrl = `/download?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(item.path)}`;
      const dlBtn = document.createElement('a');
      dlBtn.className = 'file-dl-btn';
      dlBtn.href = dlUrl;
      dlBtn.download = (item.path || '').split('/').pop();
      dlBtn.innerHTML = iconDl();
      dlBtn.title = 'Download ' + (item.path || '');
      rowActions.appendChild(dlBtn);

      const delBtn = document.createElement('button');
      delBtn.className = 'file-del-btn';
      delBtn.innerHTML = iconTrash();
      delBtn.title = 'Delete ' + (item.path || '');
      delBtn.onclick = () => requestFileRowDelete(repo, item.path, delBtn);
      rowActions.appendChild(delBtn);

      row.appendChild(rowActions);

      // ── SWIPE-TO-ACTION WRAP ──
      // Only files (not dirs) get swipe — dirs have no download/delete
      // action to swipe to anyway. Swipe right reveals + fires download,
      // swipe left reveals + fires delete (through the same confirm-token
      // flow as the trash-icon button, via requestFileRowDelete above).
      const swipeWrap = document.createElement('div');
      swipeWrap.className = 'file-row-swipe';

      const bgDl = document.createElement('div');
      bgDl.className = 'file-row-swipe-bg file-row-swipe-bg-dl';
      bgDl.innerHTML = iconDl() + '<span>Download</span>';

      const bgDel = document.createElement('div');
      bgDel.className = 'file-row-swipe-bg file-row-swipe-bg-del';
      bgDel.innerHTML = '<span>Delete</span>' + iconTrash();

      swipeWrap.appendChild(bgDl);
      swipeWrap.appendChild(bgDel);
      swipeWrap.appendChild(row);
      attachSwipeActions(swipeWrap, row, {
        onSwipeRight: () => dlBtn.click(),
        onSwipeLeft: () => requestFileRowDelete(repo, item.path, delBtn),
      });
      rowCache.set(item, swipeWrap);
      return swipeWrap;
    }

    // Dir row: whole row is a tap target that descends into the folder
    // via navigateTo(), same as clicking a breadcrumb segment.
    row.classList.add('file-row-dir');
    row.onclick = () => navigateTo(item.path);
    rowCache.set(item, row);
    return row;
  }

  // Only the first FILE_LIST_VISIBLE_CAP rows are built and appended up
  // front — a folder with many files was turning "list files" into a huge
  // chat bubble. The rest render lazily via "Show all" or the filter box.
  const FILE_LIST_VISIBLE_CAP = 10;
  const initialItems = items.slice(0, FILE_LIST_VISIBLE_CAP);
  initialItems.forEach(item => list.appendChild(createRow(item)));

  wrap.appendChild(list);

  const showAllSlot = document.createComment('show-all-slot');
  wrap.appendChild(showAllSlot);

  let noMatchRow = null;
  let showAllBtn = null;
  const hasMore = items.length > FILE_LIST_VISIBLE_CAP;
  if (hasMore) {
    const hiddenCount = items.length - FILE_LIST_VISIBLE_CAP;
    showAllBtn = document.createElement('button');
    showAllBtn.className = 'activity-list-show-all';
    showAllBtn.textContent = `Show all ${items.length} (${hiddenCount} more)`;
    showAllBtn.onclick = () => {
      items.slice(FILE_LIST_VISIBLE_CAP).forEach(item => list.insertBefore(createRow(item), noMatchRow));
      showAllBtn.remove();
    };
    wrap.insertBefore(showAllBtn, showAllSlot.nextSibling);
  }

  // A filter box only earns its place once there's actually something to
  // filter through — same threshold logic as the activity list.
  if (items.length > 6) {
    const filterWrap = document.createElement('div');
    filterWrap.className = 'activity-list-filter-wrap';
    const filterInput = document.createElement('input');
    filterInput.type = 'text';
    filterInput.className = 'activity-list-filter-input';
    filterInput.placeholder = `Filter ${items.length} by name…`;
    filterInput.autocomplete = 'off';
    filterInput.autocapitalize = 'off';
    filterInput.spellcheck = false;
    filterWrap.appendChild(filterInput);
    wrap.insertBefore(filterWrap, list);

    noMatchRow = document.createElement('div');
    noMatchRow.className = 'activity-list-no-match hidden';
    noMatchRow.textContent = 'No matches';
    list.appendChild(noMatchRow);

    filterInput.oninput = () => {
      const q = filterInput.value.trim().toLowerCase();

      if (!q) {
        Array.from(list.children).forEach(c => { if (c !== noMatchRow) c.remove(); });
        initialItems.forEach(item => list.insertBefore(createRow(item), noMatchRow));
        if (hasMore && showAllBtn && !wrap.contains(showAllBtn)) wrap.insertBefore(showAllBtn, showAllSlot.nextSibling);
        noMatchRow.classList.add('hidden');
        return;
      }

      if (showAllBtn && wrap.contains(showAllBtn)) showAllBtn.remove();
      const matches = items.filter(item => (item.path || item.name || '').toLowerCase().includes(q));
      Array.from(list.children).forEach(c => { if (c !== noMatchRow) c.remove(); });
      matches.forEach(item => list.insertBefore(createRow(item), noMatchRow));
      noMatchRow.classList.toggle('hidden', matches.length !== 0);
    };
  }

  return wrap;
}

function iconEye() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
}

// ── BULK FILE DELETE — multi-select delete via /api/bulk-action ──
// Same two-phase confirm pattern as every other destructive action:
// first call returns confirm_required, the Yes tap replays with
// confirmed:true. Reuses the existing chat confirm-bubble UI by just
// posting a normal agent message with the confirm data attached —
// no separate confirm-dialog component needed for bulk ops.
async function requestBulkFileDelete(repo, paths, btnEl, onDone) {
  if (isLoading) return;
  btnEl.disabled = true;
  isLoading = true;
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus('Files delete kar raha hu…');
  typing.classList.add('show');
  scrollToBottom();

  try {
    const res = await fetch('/api/bulk-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ op: 'delete_files', repo, paths }),
    });
    const data = await res.json();
    typing.classList.remove('show');

    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command,
        pending_value: data.pending_value,
        confirm_token: data.confirm_token,
        confirm_verb: data.confirm_verb,
        bulk_op: 'delete_files',
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
    if (onDone) onDone();
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

// ── SWIPE-TO-ACTION GESTURE HANDLER (mobile file list rows) ──
// Attaches touch handlers to `row` (the visible foreground element) inside
// `container` (the position:relative wrapper holding the background
// affordances). Tracks a horizontal drag via touch events, translates the
// row live as the finger moves, and fires the matching callback once the
// drag passes SWIPE_COMMIT_PX in either direction — otherwise the row
// snaps back to rest. Vertical scroll intent is detected early (first
// ~10px of movement) and yielded to so this never fights the page's
// normal vertical scrolling.
const SWIPE_COMMIT_PX = 72;
const SWIPE_MAX_PX = 96;

function attachSwipeActions(container, row, { onSwipeRight, onSwipeLeft }) {
  let startX = 0, startY = 0, currentX = 0, dragging = false, axisLocked = null;

  row.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    currentX = 0;
    axisLocked = null;
    dragging = false;
  }, { passive: true });

  row.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    if (axisLocked === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return; // not enough movement yet to decide
      axisLocked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (axisLocked === 'x') {
        dragging = true;
        container.classList.add('dragging');
      }
    }
    if (axisLocked !== 'x') return; // vertical drag — let the page scroll normally

    e.preventDefault(); // we own horizontal movement now
    currentX = Math.max(-SWIPE_MAX_PX, Math.min(SWIPE_MAX_PX, dx));
    row.style.transform = `translateX(${currentX}px)`;
  }, { passive: false });

  row.addEventListener('touchend', () => {
    if (!dragging) return;
    container.classList.remove('dragging');
    dragging = false;
    if (currentX >= SWIPE_COMMIT_PX) {
      onSwipeRight && onSwipeRight();
    } else if (currentX <= -SWIPE_COMMIT_PX) {
      onSwipeLeft && onSwipeLeft();
    }
    row.style.transform = 'translateX(0)';
    currentX = 0;
  });

  row.addEventListener('touchcancel', () => {
    container.classList.remove('dragging');
    dragging = false;
    row.style.transform = 'translateX(0)';
    currentX = 0;
  });
}

// ── DELETE BUTTON ON A FILE ROW (list_files bubble) ──
// Fires the exact same "delete file X from Y" sentence a user could type
// in chat, through the normal /chat endpoint — so it goes through the
// regex parser → DESTRUCTIVE_COMMANDS check → confirm-token flow exactly
// like a typed command would. The resulting confirm prompt (with its
// Haan/Cancel buttons) is rendered as a normal new agent message via the
// existing addMessage(..., confirmData) path — nothing about the
// confirmation plumbing itself is duplicated here.
async function requestFileRowDelete(repo, path, btnEl) {
  if (isLoading) return;
  btnEl.disabled = true;

  const msg = `delete file ${path} from ${repo}`;
  addMessage('user', msg);
  history.push({ role: 'user', content: msg });

  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(guessStatusText(msg));
  typing.classList.add('show');
  scrollToBottom();
  isLoading = true;

  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, history: history.slice(0, -1) })
    });
    const data = await res.json();
    typing.classList.remove('show');

    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command,
        pending_value: data.pending_value,
        confirm_token: data.confirm_token,
        confirm_verb: data.confirm_verb
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya. Page refresh karo.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

// ══════════════════════════════════════════════════════════════════
// COMPACT ACTIVITY CARDS — list_repos / vercel_list / netlify_list /
// render_list. Replaces the old big text-block reply with a scannable
// grid of small tappable cards (icon, name, one-line meta, status
// badge). Each provider has slightly different fields, so a small
// per-kind adapter below normalizes them into one shape:
//   { icon, title, meta: [strings], status: 'live'|'building'|'error'|'neutral', statusLabel, url }
// before handing off to the shared card-grid renderer.
// ══════════════════════════════════════════════════════════════════

function timeAgoShort(iso) {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  const diff = Math.max(0, Date.now() - then);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'abhi';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

// Maps each provider's raw status vocabulary to one of the four badge
// states the CSS knows about. Unrecognized/missing values fall back to
// 'neutral' rather than guessing "live" — an unknown status is not the
// same claim as a confirmed-healthy one.
function normalizeActivityStatus(kind, raw) {
  const s = (raw || '').toString().toLowerCase();
  if (kind === 'repo') {
    return { state: 'neutral', label: null }; // repos don't have a live/build state
  }
  if (kind === 'vercel') {
    if (s === 'ready') return { state: 'live', label: 'Live' };
    if (s === 'building' || s === 'initializing' || s === 'queued') return { state: 'building', label: 'Building' };
    if (s === 'error') return { state: 'error', label: 'Error' };
    if (s === 'canceled') return { state: 'neutral', label: 'Canceled' };
    return { state: 'neutral', label: 'Unknown' };
  }
  if (kind === 'netlify') {
    if (s === 'ready' || s === 'current') return { state: 'live', label: 'Live' };
    if (s === 'building' || s === 'enqueued' || s === 'processing') return { state: 'building', label: 'Building' };
    if (s === 'error') return { state: 'error', label: 'Error' };
    return { state: 'neutral', label: 'Unknown' };
  }
  if (kind === 'render') {
    if (s === 'suspended') return { state: 'error', label: 'Suspended' };
    if (s === 'active') return { state: 'live', label: 'Active' };
    return { state: 'neutral', label: 'Unknown' };
  }
  return { state: 'neutral', label: null };
}

function activityIconFor(kind, item) {
  if (kind === 'repo') return item.fork ? '🍴' : '📁';
  if (kind === 'vercel') return '▲';
  if (kind === 'netlify') return '🌐';
  if (kind === 'render') {
    const typeIcons = { web_service: '🌐', static_site: '📦', private_service: '🔒',
                         background_worker: '⚙️', cron_job: '⏰', postgres: '🐘', redis: '🟥' };
    return typeIcons[item.type] || '🧩';
  }
  return '•';
}

function activityMetaFor(kind, item) {
  const meta = [];
  if (kind === 'repo') {
    meta.push(item.visibility || 'public');
    if (item.language) meta.push(item.language);
    const ago = timeAgoShort(item.updated_at);
    if (ago) meta.push(`updated ${ago}`);
  } else if (kind === 'vercel') {
    meta.push(item.framework || 'static');
  } else if (kind === 'netlify') {
    if (item.url) meta.push(item.url.replace(/^https?:\/\//, ''));
  } else if (kind === 'render') {
    meta.push(item.type || 'service');
  }
  return meta;
}

function activityUrlFor(kind, item, owner) {
  if (kind === 'repo') return item.url;
  if (kind === 'vercel') return item.url;
  if (kind === 'netlify') return item.url;
  if (kind === 'render') return item.url || null;
  return null;
}

// Builds the full bubble: header line ("Tere N repos:") + select toggle
// + bulk-action bar + card grid. `kind` is one of 'repo' | 'vercel' |
// 'netlify' | 'render'.
//
// Cards no longer navigate on tap — tapping opens the details sheet
// (openCardDetailsSheet) showing full meta with an explicit "Open live
// URL" action and a Delete button, so a stray tap never leaves the app.
// Render cards keep their special onCardTap behavior (env-var lookup)
// since they don't have a single obvious live URL the way repo/Vercel/
// Netlify do — that's passed straight through to the details sheet's
// "primary" button slot instead of a URL.
function buildActivityListBubble(kind, items, headerText, onCardTap) {
  const wrap = document.createElement('div');
  wrap.className = 'activity-list-bubble';

  const hdr = document.createElement('div');
  hdr.className = 'activity-list-hdr';
  const hdrText = document.createElement('span');
  hdrText.textContent = headerText;
  hdr.appendChild(hdrText);

  // Bulk select is available for all four kinds — repo/vercel (name-based
  // delete) and netlify/render (netlify by name, render by id — see
  // requestBulkNetlifyDelete/requestBulkRenderDelete below for why render
  // uses item.id instead of item.name).
  const supportsBulk = kind === 'repo' || kind === 'vercel' || kind === 'netlify' || kind === 'render';
  let selectBtn = null;
  if (supportsBulk) {
    selectBtn = document.createElement('button');
    selectBtn.className = 'activity-list-select-btn';
    selectBtn.textContent = 'Select';
    hdr.appendChild(selectBtn);
  }
  wrap.appendChild(hdr);

  // Client-side name filter — only worth showing once a list is long enough
  // that scanning it by eye is painful (P6). No backend change: the full
  // list is already in the DOM, this just toggles which cards are visible.
  let filterInput = null;
  let noMatchRow = null;
  if (items.length > 6) {
    const filterWrap = document.createElement('div');
    filterWrap.className = 'activity-list-filter-wrap';
    filterInput = document.createElement('input');
    filterInput.type = 'text';
    filterInput.className = 'activity-list-filter-input';
    filterInput.placeholder = `Filter ${items.length} by name…`;
    filterInput.autocomplete = 'off';
    filterInput.autocapitalize = 'off';
    filterInput.spellcheck = false;
    filterWrap.appendChild(filterInput);
    wrap.appendChild(filterWrap);
  }

  // Only the first ACTIVITY_LIST_VISIBLE_CAP cards are actually built and
  // put in the DOM up front — with long lists (many repos/projects) building
  // every card bloated the chat bubble hugely. Cards beyond the cap are
  // built lazily, on demand, either by typing in the filter (which searches
  // the full `items` array, not just what's rendered) or by tapping
  // "Show all N".
  const ACTIVITY_LIST_VISIBLE_CAP = 10;
  const cardCache = new Map(); // item -> card element, built once and reused

  const bulkBar = document.createElement('div');
  bulkBar.className = 'activity-list-bulk-bar';
  const checkboxes = []; // {checkbox, item}

  let bulkCount, bulkSelectAllBtn, bulkPrivateBtn, bulkPublicBtn, bulkDeleteBtn;
  if (supportsBulk) {
    bulkCount = document.createElement('span');
    bulkCount.className = 'activity-list-bulk-count';
    bulkCount.textContent = '0 selected';
    bulkBar.appendChild(bulkCount);

    bulkSelectAllBtn = document.createElement('button');
    bulkSelectAllBtn.className = 'activity-list-bulk-selectall';
    bulkSelectAllBtn.textContent = 'Select all';
    bulkBar.appendChild(bulkSelectAllBtn);

    if (kind === 'repo') {
      bulkPrivateBtn = document.createElement('button');
      bulkPrivateBtn.className = 'activity-list-bulk-private';
      bulkPrivateBtn.textContent = '🔒 Private';
      bulkPrivateBtn.disabled = true;
      bulkBar.appendChild(bulkPrivateBtn);

      bulkPublicBtn = document.createElement('button');
      bulkPublicBtn.className = 'activity-list-bulk-public';
      bulkPublicBtn.textContent = '🌐 Public';
      bulkPublicBtn.disabled = true;
      bulkBar.appendChild(bulkPublicBtn);
    }

    bulkDeleteBtn = document.createElement('button');
    bulkDeleteBtn.className = 'activity-list-bulk-delete';
    bulkDeleteBtn.innerHTML = iconTrash() + ' Delete';
    bulkDeleteBtn.disabled = true;
    bulkBar.appendChild(bulkDeleteBtn);
  }
  wrap.appendChild(bulkBar);

  // A card that's been searched/collapsed out of the grid entirely (see
  // the capped-list + on-demand filter above) is detached from the DOM,
  // so .closest('.activity-card') returns null for its checkbox — treat
  // that the same as "not visible" rather than throwing on .style.
  function isCardVisible(checkbox) {
    const card = checkbox.closest('.activity-card');
    return !!card && card.style.display !== 'none';
  }

  function updateBulkBar() {
    const checked = checkboxes.filter(c => c.checkbox.checked);
    // "Select all" only ever means "all visible" — a filtered-out card
    // stays exactly as it was (checked or not) rather than being silently
    // swept into a bulk action the user can't currently see.
    const visible = checkboxes.filter(c => isCardVisible(c.checkbox));
    bulkCount.textContent = `${checked.length} selected`;
    bulkDeleteBtn.disabled = checked.length === 0;
    if (bulkPrivateBtn) bulkPrivateBtn.disabled = checked.length === 0;
    if (bulkPublicBtn) bulkPublicBtn.disabled = checked.length === 0;
    const visibleChecked = visible.filter(c => c.checkbox.checked);
    bulkSelectAllBtn.textContent = visibleChecked.length === visible.length && visible.length > 0 ? 'Deselect all' : 'Select all';
  }

  function setSelectMode(on) {
    wrap.classList.toggle('select-mode', on);
    selectBtn.textContent = on ? 'Cancel' : 'Select';
    if (!on) {
      checkboxes.forEach(c => { c.checkbox.checked = false; });
      updateBulkBar();
    }
  }

  if (supportsBulk) {
    selectBtn.onclick = () => setSelectMode(!wrap.classList.contains('select-mode'));
    bulkSelectAllBtn.onclick = () => {
      // Only toggle cards the filter is currently showing.
      const visible = checkboxes.filter(c => isCardVisible(c.checkbox));
      const allChecked = visible.every(c => c.checkbox.checked) && visible.length > 0;
      visible.forEach(c => { c.checkbox.checked = !allChecked; });
      updateBulkBar();
    };
    bulkDeleteBtn.onclick = () => {
      const checked = checkboxes.filter(c => c.checkbox.checked);
      if (!checked.length) return;
      // Render has no name-based delete/lookup endpoint anywhere else in
      // this app (RENDER_DELETE_SERVICE etc. all take the raw service_id
      // directly) — every other kind deletes by name.
      const keys = kind === 'render' ? checked.map(c => c.item.id) : checked.map(c => c.item.name);
      if (kind === 'repo') requestBulkRepoDelete(keys, bulkDeleteBtn, () => setSelectMode(false));
      else if (kind === 'vercel') requestBulkVercelDelete(keys, bulkDeleteBtn, () => setSelectMode(false));
      else if (kind === 'netlify') requestBulkNetlifyDelete(keys, bulkDeleteBtn, () => setSelectMode(false));
      else requestBulkRenderDelete(keys, bulkDeleteBtn, () => setSelectMode(false));
    };
    if (bulkPrivateBtn) bulkPrivateBtn.onclick = () => {
      const names = checkboxes.filter(c => c.checkbox.checked).map(c => c.item.name);
      if (names.length) requestBulkRepoVisibility(names, true, bulkPrivateBtn);
    };
    if (bulkPublicBtn) bulkPublicBtn.onclick = () => {
      const names = checkboxes.filter(c => c.checkbox.checked).map(c => c.item.name);
      if (names.length) requestBulkRepoVisibility(names, false, bulkPublicBtn);
    };
  }

  const grid = document.createElement('div');
  grid.className = 'activity-grid';

  function createCard(item) {
    if (cardCache.has(item)) return cardCache.get(item);

    const status = normalizeActivityStatus(kind, item.status);
    const url = activityUrlFor(kind, item);

    const card = document.createElement('div');
    card.className = 'activity-card';
    card.onclick = (e) => {
      // A tap on the checkbox itself shouldn't also open the details
      // sheet — let the checkbox's own change handler run instead.
      if (e.target.closest('.activity-card-checkbox')) return;
      openCardDetailsSheet(kind, item, url, onCardTap);
    };

    if (supportsBulk) {
      const checkboxWrap = document.createElement('label');
      checkboxWrap.className = 'activity-card-checkbox';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.onchange = updateBulkBar;
      checkboxWrap.appendChild(checkbox);
      card.appendChild(checkboxWrap);
      checkboxes.push({ checkbox, item });
    }

    const icon = document.createElement('div');
    icon.className = 'activity-card-icon';
    icon.textContent = activityIconFor(kind, item);
    card.appendChild(icon);

    const main = document.createElement('div');
    main.className = 'activity-card-main';

    const title = document.createElement('div');
    title.className = 'activity-card-title';
    title.textContent = item.name || 'unnamed';
    main.appendChild(title);

    const meta = activityMetaFor(kind, item);
    if (meta.length) {
      const subEl = document.createElement('div');
      subEl.className = 'activity-card-sub';
      meta.forEach((m, i) => {
        if (i > 0) {
          const sep = document.createElement('span');
          sep.className = 'dot-sep';
          sep.textContent = '·';
          subEl.appendChild(sep);
        }
        const span = document.createElement('span');
        span.textContent = m;
        subEl.appendChild(span);
      });
      main.appendChild(subEl);
    }
    card.appendChild(main);

    if (status.label) {
      const statusEl = document.createElement('div');
      statusEl.className = `activity-status ${status.state}`;
      const dot = document.createElement('span');
      dot.className = 'status-dot-sm';
      statusEl.appendChild(dot);
      const label = document.createElement('span');
      label.textContent = status.label;
      statusEl.appendChild(label);
      card.appendChild(statusEl);
    } else if (kind === 'repo' && typeof item.stars === 'number') {
      // Repos don't have a live/build state, so show stars instead —
      // still gives a useful at-a-glance signal in the same badge slot.
      const starsEl = document.createElement('div');
      starsEl.className = 'activity-status neutral';
      starsEl.textContent = `⭐ ${item.stars}`;
      card.appendChild(starsEl);
    }

    const chevron = document.createElement('svg');
    chevron.className = 'activity-card-chevron';
    chevron.setAttribute('viewBox', '0 0 24 24');
    chevron.setAttribute('fill', 'none');
    chevron.setAttribute('stroke', 'currentColor');
    chevron.setAttribute('stroke-width', '2');
    chevron.setAttribute('stroke-linecap', 'round');
    chevron.setAttribute('stroke-linejoin', 'round');
    chevron.innerHTML = '<path d="M9 18l6-6-6-6"/>';
    card.appendChild(chevron);

    cardCache.set(item, card);
    return card;
  }

  // Up front, only build+append the first N cards — this is what keeps a
  // long repo/project list from ballooning the chat message. The rest of
  // `items` stays un-rendered until the filter searches for them or
  // "Show all" is tapped.
  const initialItems = items.slice(0, ACTIVITY_LIST_VISIBLE_CAP);
  initialItems.forEach(item => grid.appendChild(createCard(item)));

  wrap.appendChild(grid);

  // Fixed anchor slot for the "Show all" button, right after the grid —
  // showAllBtn always gets inserted/removed relative to this, so its
  // position in `wrap` never depends on filter state.
  const showAllSlot = document.createComment('show-all-slot');
  wrap.appendChild(showAllSlot);

  let showAllBtn = null;
  const hasMore = items.length > ACTIVITY_LIST_VISIBLE_CAP;
  if (hasMore) {
    const hiddenCount = items.length - ACTIVITY_LIST_VISIBLE_CAP;
    showAllBtn = document.createElement('button');
    showAllBtn.className = 'activity-list-show-all';
    showAllBtn.textContent = `Show all ${items.length} (${hiddenCount} more)`;
    showAllBtn.onclick = () => {
      items.slice(ACTIVITY_LIST_VISIBLE_CAP).forEach(item => grid.insertBefore(createCard(item), noMatchRow));
      showAllBtn.remove();
    };
    wrap.insertBefore(showAllBtn, showAllSlot.nextSibling);
  }

  if (filterInput) {
    noMatchRow = document.createElement('div');
    noMatchRow.className = 'activity-list-no-match hidden';
    noMatchRow.textContent = 'No matches';
    grid.appendChild(noMatchRow);

    filterInput.oninput = () => {
      const q = filterInput.value.trim().toLowerCase();

      if (!q) {
        // Cleared filter — collapse back to the capped view rather than
        // leaving every searched-up card sitting in the DOM.
        Array.from(grid.querySelectorAll('.activity-card')).forEach(c => c.remove());
        initialItems.forEach(item => grid.insertBefore(createCard(item), noMatchRow));
        if (hasMore && showAllBtn && !wrap.contains(showAllBtn)) wrap.insertBefore(showAllBtn, showAllSlot.nextSibling);
        noMatchRow.classList.add('hidden');
        if (supportsBulk) updateBulkBar();
        return;
      }

      // A live query searches the FULL items array (not just whatever's
      // currently rendered), building any newly-matched card on demand.
      if (showAllBtn && wrap.contains(showAllBtn)) showAllBtn.remove();
      const matches = items.filter(item => (item.name || '').toLowerCase().includes(q));
      Array.from(grid.querySelectorAll('.activity-card')).forEach(c => c.remove());
      matches.forEach(item => grid.insertBefore(createCard(item), noMatchRow));
      noMatchRow.classList.toggle('hidden', matches.length !== 0);
      if (supportsBulk) updateBulkBar();
    };
  }

  return wrap;
}

// ── CARD DETAILS SHEET ──
// Opened on tap for any repo/vercel/netlify/render card. Shows the full
// meta the compact card doesn't have room for, an explicit "Open live
// URL" button (nothing happens on tap without this — no more accidental
// navigations), and Delete gated through the same confirm flow as
// everywhere else in the app.
function openCardDetailsSheet(kind, item, url, onCardTap) {
  const overlay = document.getElementById('card-details-overlay');
  document.getElementById('card-details-icon').textContent = activityIconFor(kind, item);
  document.getElementById('card-details-title').textContent = item.name || 'unnamed';

  const kindLabel = { repo: 'GitHub repo', vercel: 'Vercel project', netlify: 'Netlify site', render: 'Render service' }[kind] || kind;
  document.getElementById('card-details-sub').textContent = kindLabel;

  const metaEl = document.getElementById('card-details-meta');
  metaEl.innerHTML = '';
  const rows = cardDetailsMetaRows(kind, item);
  rows.forEach(([k, v]) => {
    if (!v) return;
    const row = document.createElement('div');
    row.className = 'card-details-meta-row';
    const kEl = document.createElement('span');
    kEl.className = 'card-details-meta-key';
    kEl.textContent = k;
    const vEl = document.createElement('span');
    vEl.className = 'card-details-meta-val';
    vEl.textContent = v;
    row.appendChild(kEl);
    row.appendChild(vEl);
    metaEl.appendChild(row);
  });

  const openBtn = document.getElementById('card-details-open-btn');
  if (url) {
    openBtn.href = url;
    openBtn.classList.remove('hidden');
    openBtn.onclick = null;
  } else if (onCardTap) {
    // Render services without a direct URL fall back to their existing
    // special action (env-var lookup via chat) instead of a link.
    openBtn.removeAttribute('href');
    openBtn.textContent = 'View env vars';
    openBtn.classList.remove('hidden');
    openBtn.onclick = (e) => { e.preventDefault(); closeCardDetailsSheet(); onCardTap(item); };
  } else {
    openBtn.classList.add('hidden');
  }
  if (url) openBtn.textContent = 'Open live URL';

  // Env download — only meaningful for the three deploy platforms (a
  // plain GitHub repo card has no platform env store to pull from).
  // Render always downloads real values; Vercel/Netlify downloads are a
  // key-only scaffold (their APIs never return values — see
  // env_transfer.py) so the click handler surfaces that as a toast via
  // the X-Env-Export-Warning response header instead of pretending it's
  // a full backup.
  const envBtn = document.getElementById('card-details-env-btn');
  if (kind === 'vercel' || kind === 'netlify' || kind === 'render') {
    envBtn.classList.remove('hidden');
    envBtn.disabled = false;
    envBtn.textContent = '⬇ Download .env';
    // Render's env-vars endpoint is keyed by service ID (srv-xxx), not
    // the display name — Vercel/Netlify's lookup-by-name helpers
    // (vercel_find_project / netlify_find_site) resolve the name
    // themselves server-side, so those two pass item.name as-is.
    const envTarget = kind === 'render' ? item.id : item.name;
    envBtn.onclick = () => downloadEnvFile(kind, envTarget);
  } else {
    envBtn.classList.add('hidden');
  }

  const deleteBtn = document.getElementById('card-details-delete-btn');
  deleteBtn.disabled = false;
  deleteBtn.textContent = 'Delete';
  deleteBtn.onclick = () => requestCardDelete(kind, item, deleteBtn);

  overlay.classList.add('show');
}

// Triggers a .env download for a Vercel project / Netlify site / Render
// service, and — unlike the plain <a href> used for GitHub file
// downloads — goes through fetch() first because the warning about
// Vercel/Netlify only ever containing key names (never values, a
// platform-API limitation — see env_transfer.py) rides on a response
// header that a plain link click can't read.
async function downloadEnvFile(platform, target, envTarget) {
  const url = `/download-env?platform=${encodeURIComponent(platform)}&target=${encodeURIComponent(target)}` +
    (envTarget ? `&env=${encodeURIComponent(envTarget)}` : '');
  try {
    const res = await fetch(url);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      addMessage('agent', data.reply || '❌ Env file download nahi hui.', 'error');
      return;
    }
    const warning = res.headers.get('X-Env-Export-Warning');
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : `${target}${envTarget && envTarget !== 'production' ? '.' + envTarget : ''}.env`;

    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);

    if (warning) addMessage('agent', `⚠️ ${warning}`, 'warning');
  } catch (err) {
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  }
}

function closeCardDetailsSheet() {
  document.getElementById('card-details-overlay').classList.remove('show');
}

function cardDetailsMetaRows(kind, item) {
  if (kind === 'repo') {
    return [
      ['Visibility', item.visibility || (item.private ? 'private' : 'public')],
      ['Language', item.language],
      ['Stars', typeof item.stars === 'number' ? String(item.stars) : null],
      ['Updated', timeAgoShort(item.updated_at) ? `${timeAgoShort(item.updated_at)} ago` : null],
      ['URL', item.url],
    ];
  }
  if (kind === 'vercel') {
    return [
      ['Framework', item.framework || 'static'],
      ['Status', item.status],
      ['URL', item.url],
    ];
  }
  if (kind === 'netlify') {
    return [
      ['Status', item.status],
      ['URL', item.url],
    ];
  }
  if (kind === 'render') {
    return [
      ['Type', item.type],
      ['Status', item.status],
      ['URL', item.url],
    ];
  }
  return [];
}

// Single-card delete from the details sheet — same natural-language +
// confirm-token flow as requestFileRowDelete, just phrased per kind.
async function requestCardDelete(kind, item, btnEl) {
  if (isLoading) return;
  btnEl.disabled = true;
  btnEl.textContent = 'Deleting…';

  const msgByKind = {
    repo: `delete repo ${item.name}`,
    vercel: `delete vercel project ${item.name}`,
    netlify: `delete netlify site ${item.name}`,
    render: `delete render service ${item.id || item.name}`,
  };
  const msg = msgByKind[kind];
  if (!msg) { btnEl.disabled = false; return; }

  addMessage('user', msg);
  history.push({ role: 'user', content: msg });
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(guessStatusText(msg));
  typing.classList.add('show');
  scrollToBottom();
  isLoading = true;

  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, history: history.slice(0, -1) })
    });
    const data = await res.json();
    typing.classList.remove('show');
    closeCardDetailsSheet();

    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command,
        pending_value: data.pending_value,
        confirm_token: data.confirm_token,
        confirm_verb: data.confirm_verb
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
  } catch (err) {
    typing.classList.remove('show');
    closeCardDetailsSheet();
    addMessage('agent', '❌ Server se connect nahi ho paya. Page refresh karo.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

// ── BULK REPO / VERCEL ACTIONS — via /api/bulk-action ──
async function requestBulkRepoDelete(repos, btnEl, onDone) {
  if (isLoading) return;
  btnEl.disabled = true;
  isLoading = true;
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(`${repos.length} repo${repos.length !== 1 ? 's' : ''} delete kar raha hu…`);
  typing.classList.add('show');
  scrollToBottom();
  try {
    const res = await fetch('/api/bulk-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ op: 'delete_repos', repos }),
    });
    const data = await res.json();
    typing.classList.remove('show');
    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command, pending_value: data.pending_value,
        confirm_token: data.confirm_token, confirm_verb: data.confirm_verb, bulk_op: 'delete_repos',
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
    if (onDone) onDone();
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

async function requestBulkVercelDelete(projects, btnEl, onDone) {
  if (isLoading) return;
  btnEl.disabled = true;
  isLoading = true;
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(`${projects.length} Vercel project${projects.length !== 1 ? 's' : ''} delete kar raha hu…`);
  typing.classList.add('show');
  scrollToBottom();
  try {
    const res = await fetch('/api/bulk-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ op: 'delete_vercel_projects', projects }),
    });
    const data = await res.json();
    typing.classList.remove('show');
    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command, pending_value: data.pending_value,
        confirm_token: data.confirm_token, confirm_verb: data.confirm_verb, bulk_op: 'delete_vercel_projects',
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
    if (onDone) onDone();
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

async function requestBulkNetlifyDelete(sites, btnEl, onDone) {
  if (isLoading) return;
  btnEl.disabled = true;
  isLoading = true;
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(`${sites.length} Netlify site${sites.length !== 1 ? 's' : ''} delete kar raha hu…`);
  typing.classList.add('show');
  scrollToBottom();
  try {
    const res = await fetch('/api/bulk-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ op: 'delete_netlify_sites', sites }),
    });
    const data = await res.json();
    typing.classList.remove('show');
    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command, pending_value: data.pending_value,
        confirm_token: data.confirm_token, confirm_verb: data.confirm_verb, bulk_op: 'delete_netlify_sites',
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
    if (onDone) onDone();
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

async function requestBulkRenderDelete(services, btnEl, onDone) {
  if (isLoading) return;
  btnEl.disabled = true;
  isLoading = true;
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(`${services.length} Render service${services.length !== 1 ? 's' : ''} delete kar raha hu…`);
  typing.classList.add('show');
  scrollToBottom();
  try {
    const res = await fetch('/api/bulk-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ op: 'delete_render_services', services }),
    });
    const data = await res.json();
    typing.classList.remove('show');
    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command, pending_value: data.pending_value,
        confirm_token: data.confirm_token, confirm_verb: data.confirm_verb, bulk_op: 'delete_render_services',
      });
    } else {
      addMessage('agent', data.reply, actionColorFor(data.action));
      history.push({ role: 'assistant', content: data.reply });
    }
    if (onDone) onDone();
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

// Not destructive (reversible) — runs immediately, no confirm step,
// same as the backend route treats it.
async function requestBulkRepoVisibility(repos, makePrivate, btnEl) {
  if (isLoading) return;
  btnEl.disabled = true;
  isLoading = true;
  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(`${repos.length} repo${repos.length !== 1 ? 's' : ''} ${makePrivate ? 'private' : 'public'} kar raha hu…`);
  typing.classList.add('show');
  scrollToBottom();
  try {
    const res = await fetch('/api/bulk-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ op: 'set_repo_visibility', repos, private: makePrivate }),
    });
    const data = await res.json();
    typing.classList.remove('show');
    addMessage('agent', data.reply, actionColorFor(data.action));
    history.push({ role: 'assistant', content: data.reply });
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya.', 'error');
  } finally {
    isLoading = false;
    btnEl.disabled = false;
  }
}

// ── RICH BUBBLE DISPATCH ──
// Single source of truth for "does this message need a rich DOM widget
// instead of a plain markdown bubble, and if so which one" — used both
// right after a live /chat response comes back AND when replaying saved
// history on page load/session-switch. Previously the live path built
// these widgets inline (see git history) while the reload path only ever
// called renderMarkdown() on entry.content, so file-list/activity cards
// looked right live and silently degraded to plain text after a refresh
// (the structured items/repos/projects arrays were never saved, only the
// human-readable reply string was). Centralizing it here means both paths
// automatically stay in sync — fix a bubble once, it's fixed everywhere.
//
// `entry` shape (superset of what saveChatEntry stores): {action, reply,
// repo, path, items, repos, projects, sites, services}. Returns a DOM
// node to append into the bubble, or null if this action has no rich
// widget (caller should fall back to renderMarkdown(entry.reply/content)).
const ACTIVITY_LIST_CONFIG = {
  list_repos:   { kind: 'repo',    itemsKey: 'repos',    badge: 'github' },
  vercel_list:  { kind: 'vercel',  itemsKey: 'projects', badge: 'vercel' },
  netlify_list: { kind: 'netlify', itemsKey: 'sites',    badge: 'netlify' },
  render_list:  { kind: 'render',  itemsKey: 'services', badge: 'render' },
};

function richBubbleBadgeFor(entry) {
  if (entry.action === 'list_files' || entry.action === 'read_file' || entry.action === 'code_generate' || entry.action === 'repo_info' || entry.action === 'pr_created' || entry.action === 'check_status' || entry.action === 'invitations' || entry.action === 'pr_list' || entry.action === 'pr_details' || entry.action === 'notifications') return 'github';
  if (entry.action === 'vercel_deployments' || entry.action === 'vercel_env') return 'vercel';
  if (entry.action === 'netlify_site_info' || entry.action === 'netlify_env') return 'netlify';
  if (entry.action === 'render_env') return 'render';
  const cfg = ACTIVITY_LIST_CONFIG[entry.action];
  return cfg ? cfg.badge : null;
}

function buildRichBubbleNode(entry) {
  const replyText = entry.reply != null ? entry.reply : entry.content;

  if (entry.action === 'list_files' && entry.items && entry.repo) {
    return buildFileListBubble(entry.repo, entry.items, entry.path);
  }

  if (entry.action === 'read_file' && entry.repo && entry.path) {
    // entry.fileContent is the RAW file text (no markdown fence, no "📄
    // path (N bytes):" prefix) saved alongside the reply specifically
    // for this — entry.reply/content is the human-readable wrapped
    // version meant for older/AI-narrated clients. The preview/full-
    // screen viewer needs the raw text so line-splitting and syntax
    // highlighting operate on actual file content, not fence markers.
    const rawContent = entry.fileContent != null ? entry.fileContent : replyText;
    return buildReadFileBubble(entry.repo, entry.path, rawContent);
  }

  if (entry.action === 'code_generate' && Array.isArray(entry.files) && entry.files.length) {
    return buildCodeGenDiffBubble(entry.reply != null ? entry.reply : replyText, entry.files, entry.repo, entry.repo_link, entry.branch, entry.pr_url, entry.direct_commit);
  }

  if (entry.action === 'vercel_deployments' && Array.isArray(entry.deployments) && entry.deployments.length) {
    return buildDeploymentsListBubble(entry.project_name, entry.deployments);
  }

  if (entry.action === 'repo_info' && entry.repo_info) {
    return buildRepoInfoBubble(entry.repo_info);
  }

  if (entry.action === 'check_status' && entry.checks_summary) {
    return buildCheckStatusBubble(entry.repo, entry.ref, entry.checks_summary);
  }

  if (entry.action === 'netlify_site_info' && entry.site_info) {
    return buildSiteInfoBubble(entry.site_info);
  }

  if (entry.action === 'vercel_env' && Array.isArray(entry.env_vars) && entry.env_vars.length) {
    return buildEnvVarsBubble('vercel', entry.project_name, entry.env_vars);
  }

  if (entry.action === 'netlify_env' && Array.isArray(entry.env_vars) && entry.env_vars.length) {
    return buildEnvVarsBubble('netlify', entry.site_name, entry.env_vars);
  }

  if (entry.action === 'render_env' && Array.isArray(entry.env_vars) && entry.env_vars.length) {
    return buildEnvVarsBubble('render', entry.service_id, entry.env_vars);
  }

  if (entry.action === 'invitations' && Array.isArray(entry.invitations) && entry.invitations.length) {
    return buildInvitationsBubble(entry.invitations);
  }

  if (entry.action === 'pr_list' && Array.isArray(entry.prs) && entry.prs.length) {
    return buildPrListBubble(entry);
  }

  if (entry.action === 'pr_details' && Array.isArray(entry.files) && entry.number) {
    return buildPrDetailsBubble(entry);
  }

  if (entry.action === 'notifications' && Array.isArray(entry.notifications) && entry.notifications.length) {
    return buildNotificationsBubble(entry);
  }

  const activityCfg = ACTIVITY_LIST_CONFIG[entry.action];
  if (activityCfg && Array.isArray(entry[activityCfg.itemsKey]) && entry[activityCfg.itemsKey].length) {
    const items = entry[activityCfg.itemsKey];
    const headerText = (replyText || '').split('\n')[0];
    const onCardTap = activityCfg.kind === 'render'
      ? (item) => resendMessage(`get env for ${item.id} render`)
      : null;
    return buildActivityListBubble(activityCfg.kind, items, headerText, onCardTap);
  }

  return null;
}

// ── INVITATIONS BUBBLE (Phase 2): mujhe aaye repo invites, Accept/Decline buttons ke saath ──
// Buttons ek normal chat message bhejte hain ("accept invite owner/repo"), isliye same /chat flow,
// same server-side checks. saveChatEntry me `invitations` nahi jaata: refresh ke baad ye bubble
// text list ban jaata hai (purane/stale Accept buttons na dikhein).
function buildInvitationsBubble(invitations) {
  const wrap = document.createElement('div');
  wrap.className = 'activity-list-bubble';

  const hdr = document.createElement('div');
  hdr.className = 'activity-list-hdr';
  const hdrText = document.createElement('span');
  hdrText.textContent = `📨 ${invitations.length} pending invitation${invitations.length !== 1 ? 's' : ''}`;
  hdr.appendChild(hdrText);
  wrap.appendChild(hdr);

  const grid = document.createElement('div');
  grid.className = 'activity-grid';

  invitations.forEach((inv) => {
    const card = document.createElement('div');
    card.className = 'activity-card';
    card.style.cursor = 'default';
    card.style.flexWrap = 'wrap';

    const icon = document.createElement('div');
    icon.className = 'activity-card-icon';
    icon.textContent = inv.private ? '🔒' : '📨';
    card.appendChild(icon);

    const main = document.createElement('div');
    main.className = 'activity-card-main';
    const title = document.createElement('div');
    title.className = 'activity-card-title';
    title.textContent = inv.repo || 'unknown';
    main.appendChild(title);
    const sub = document.createElement('div');
    sub.className = 'activity-card-sub';
    sub.textContent = `@${inv.inviter || '?'} ne bheja · ${inv.permission || 'push'}${inv.private ? ' · private' : ''}`;
    main.appendChild(sub);
    card.appendChild(main);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;width:100%;margin-top:2px;';
    const mkBtn = (label, accent) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText =
        'flex:1;padding:7px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;' +
        'font-family:var(--font-mono);-webkit-tap-highlight-color:transparent;' +
        (accent
          ? 'background:rgba(52,211,153,0.14);border:1px solid rgba(52,211,153,0.4);color:var(--accent);'
          : 'background:#1f1f23;border:1px solid var(--border-2);color:var(--muted);');
      return b;
    };
    const acceptBtn = mkBtn('✅ Accept', true);
    const declineBtn = mkBtn('Decline', false);
    const lock = (clicked) => {
      acceptBtn.disabled = true;
      declineBtn.disabled = true;
      clicked.textContent = '…';
    };
    acceptBtn.onclick = () => { lock(acceptBtn); resendMessage(`accept invite ${inv.repo}`); };
    declineBtn.onclick = () => { lock(declineBtn); resendMessage(`decline invite ${inv.repo}`); };
    actions.appendChild(acceptBtn);
    actions.appendChild(declineBtn);
    card.appendChild(actions);

    grid.appendChild(card);
  });

  wrap.appendChild(grid);
  return wrap;
}

// ── PR BUBBLES (Phase 3): PR list + compare card ──
// Buttons normal chat message bhejte hain ("compare pr 3 in owner/repo", "merge pr 3 in ..."), isliye
// same /chat flow aur server-side permission checks; merge/close pe confirm prompt aata hai.
// saveChatEntry me prs/files nahi jaate: refresh ke baad ye text ban jaate hain (stale Merge buttons na dikhein).
function prMiniBtn(label, accent, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  b.style.cssText =
    'flex:1;min-width:90px;padding:7px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;' +
    'font-family:var(--font-mono);-webkit-tap-highlight-color:transparent;' +
    (accent
      ? 'background:rgba(52,211,153,0.14);border:1px solid rgba(52,211,153,0.4);color:var(--accent);'
      : 'background:#1f1f23;border:1px solid var(--border-2);color:var(--muted);');
  b.onclick = () => { b.disabled = true; onClick(); };
  return b;
}

function buildPrListBubble(entry) {
  const wrap = document.createElement('div');
  wrap.className = 'activity-list-bubble';
  const hdr = document.createElement('div');
  hdr.className = 'activity-list-hdr';
  const hdrText = document.createElement('span');
  hdrText.textContent = `🔀 ${entry.repo} — ${entry.prs.length} ${entry.state === 'all' ? '' : entry.state + ' '}PR${entry.prs.length !== 1 ? 's' : ''}`;
  hdr.appendChild(hdrText);
  wrap.appendChild(hdr);

  const grid = document.createElement('div');
  grid.className = 'activity-grid';
  entry.prs.forEach((pr) => {
    const card = document.createElement('div');
    card.className = 'activity-card';
    card.style.cursor = 'pointer';
    const icon = document.createElement('div');
    icon.className = 'activity-card-icon';
    icon.textContent = pr.state === 'open' ? '🟢' : pr.state === 'merged' ? '🟣' : '🔴';
    card.appendChild(icon);
    const main = document.createElement('div');
    main.className = 'activity-card-main';
    const title = document.createElement('div');
    title.className = 'activity-card-title';
    title.textContent = `#${pr.number} ${pr.title}`;
    main.appendChild(title);
    const sub = document.createElement('div');
    sub.className = 'activity-card-sub';
    sub.textContent = `@${pr.author} · ${pr.head} → ${pr.base}${pr.draft ? ' · draft' : ''}`;
    main.appendChild(sub);
    card.appendChild(main);
    card.onclick = () => resendMessage(`compare pr ${pr.number} in ${entry.repo}`);
    grid.appendChild(card);
  });
  wrap.appendChild(grid);
  return wrap;
}

function buildPrDetailsBubble(entry) {
  const wrap = document.createElement('div');
  wrap.className = 'activity-list-bubble pr-details';

  const hdr = document.createElement('div');
  hdr.className = 'activity-list-hdr';
  const hdrText = document.createElement('span');
  const icon = entry.state === 'open' ? '🟢' : entry.state === 'merged' ? '🟣' : '🔴';
  hdrText.textContent = `${icon} PR #${entry.number} · ${entry.title}`;
  hdr.appendChild(hdrText);
  wrap.appendChild(hdr);

  const meta = document.createElement('div');
  meta.className = 'activity-card-sub';
  meta.style.cssText = 'padding:2px 2px 8px;line-height:1.6;';
  const cs = entry.checks_summary;
  const checkTxt = cs
    ? (cs.state === 'none' ? 'checks: none' : `checks: ${cs.state === 'success' ? '✅' : cs.state === 'pending' ? '⏳' : '❌'} ${cs.passed} pass / ${cs.failed} fail / ${cs.pending} pending`)
    : '';
  const lines = [
    `${entry.repo} · @${entry.author} · ${entry.head} → ${entry.base}`,
    `${entry.changed_files} files · +${entry.additions} / -${entry.deletions}${entry.commits != null ? ` · ${entry.commits} commits` : ''}`,
  ];
  if (entry.merge_note) lines.push(entry.merge_note);
  if (checkTxt) lines.push(checkTxt);
  lines.forEach((t) => {
    const d = document.createElement('div');
    d.textContent = t;
    meta.appendChild(d);
  });
  wrap.appendChild(meta);

  const grid = document.createElement('div');
  grid.className = 'activity-grid';
  entry.files.forEach((f) => {
    const card = document.createElement('div');
    card.className = 'activity-card';
    card.style.cssText = 'cursor:pointer;flex-wrap:wrap;';
    const main = document.createElement('div');
    main.className = 'activity-card-main';
    const title = document.createElement('div');
    title.className = 'activity-card-title';
    title.textContent = f.filename;
    main.appendChild(title);
    const sub = document.createElement('div');
    sub.className = 'activity-card-sub';
    sub.textContent = `${f.status} · +${f.additions} / -${f.deletions}`;
    main.appendChild(sub);
    card.appendChild(main);

    const pre = document.createElement('pre');
    pre.className = 'pr-diff';
    pre.style.display = 'none';
    if (f.binary || !f.patch) {
      pre.textContent = f.binary ? '(binary ya bahut bada diff — GitHub pe dekho)' : '(diff nahi hai)';
    } else {
      f.patch.split('\n').forEach((ln) => {
        const row = document.createElement('div');
        row.textContent = ln;
        if (ln.startsWith('+')) row.className = 'pr-add';
        else if (ln.startsWith('-')) row.className = 'pr-del';
        else if (ln.startsWith('@@')) row.className = 'pr-hunk';
        pre.appendChild(row);
      });
      if (f.truncated) {
        const note = document.createElement('div');
        note.className = 'pr-hunk';
        note.textContent = '… diff kaata gaya (bada hai)';
        pre.appendChild(note);
      }
    }
    pre.style.width = '100%';
    card.appendChild(pre);
    card.onclick = (ev) => {
      if (ev.target.closest && ev.target.closest('.pr-diff')) return;
      pre.style.display = pre.style.display === 'none' ? 'block' : 'none';
    };
    grid.appendChild(card);
  });
  wrap.appendChild(grid);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;width:100%;margin-top:8px;';
  if (entry.state === 'open') {
    if (!entry.draft) {
      actions.appendChild(prMiniBtn('🟣 Merge (squash)', true, () => resendMessage(`merge pr ${entry.number} in ${entry.repo}`)));
      actions.appendChild(prMiniBtn('Merge + branch delete', false, () => resendMessage(`merge pr ${entry.number} in ${entry.repo} and delete branch`)));
    }
    actions.appendChild(prMiniBtn('Close PR', false, () => resendMessage(`close pr ${entry.number} in ${entry.repo}`)));
  }
  if (entry.preview_url && /^https?:\/\//.test(entry.preview_url)) {
    actions.appendChild(prMiniBtn('🌐 Preview ↗', false, () => { window.open(entry.preview_url, '_blank', 'noopener'); }));
  }
  if (entry.url) {
    actions.appendChild(prMiniBtn('GitHub ↗', false, () => { window.open(entry.url, '_blank', 'noopener'); }));
  }
  wrap.appendChild(actions);
  return wrap;
}

// ── NOTIFICATIONS BUBBLE (Phase 4): GitHub activity feed ──
// Card tap = GitHub link khulta hai; "Sab read" button ek normal chat message bhejta hai.
// saveChatEntry me notifications nahi jaati: refresh ke baad text list ban jaati hai (stale unread state na dikhe).
function buildNotificationsBubble(entry) {
  const wrap = document.createElement('div');
  wrap.className = 'activity-list-bubble';
  const hdr = document.createElement('div');
  hdr.className = 'activity-list-hdr';
  const hdrText = document.createElement('span');
  hdrText.textContent = `🔔 ${entry.notifications.length} ${entry.all ? '' : 'unread '}notification${entry.notifications.length !== 1 ? 's' : ''}`;
  hdr.appendChild(hdrText);
  wrap.appendChild(hdr);

  const typeIcon = { PullRequest: '🔀', Issue: '🐞', Commit: '📝', CheckSuite: '⚙️', Release: '🏷️', Discussion: '💬', RepositoryInvitation: '📨' };
  const grid = document.createElement('div');
  grid.className = 'activity-grid';
  entry.notifications.forEach((n) => {
    const card = document.createElement('div');
    card.className = 'activity-card';
    card.style.cursor = n.url ? 'pointer' : 'default';
    const icon = document.createElement('div');
    icon.className = 'activity-card-icon';
    icon.textContent = typeIcon[n.type] || '🔔';
    card.appendChild(icon);
    const main = document.createElement('div');
    main.className = 'activity-card-main';
    const title = document.createElement('div');
    title.className = 'activity-card-title';
    title.textContent = (n.unread ? '● ' : '') + n.title;
    main.appendChild(title);
    const sub = document.createElement('div');
    sub.className = 'activity-card-sub';
    sub.textContent = `${n.repo} · ${n.reason_label || n.reason}`;
    main.appendChild(sub);
    card.appendChild(main);
    if (n.url && /^https:\/\//.test(n.url)) card.onclick = () => window.open(n.url, '_blank', 'noopener');
    grid.appendChild(card);
  });
  wrap.appendChild(grid);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:6px;width:100%;margin-top:8px;';
  actions.appendChild(prMiniBtn('✅ Sab read mark karo', true, () => resendMessage('mark notifications read')));
  wrap.appendChild(actions);
  return wrap;
}

// ── BUILD READ-FILE BUBBLE with a capped preview + full-screen view ──
// Previously this rendered the ENTIRE file content inline via
// renderMarkdown, so a large file turned the chat bubble into a
// page-length wall of text — the only way to see all of it was
// scrolling the whole page. Now the inline bubble shows a capped,
// horizontally+vertically scrollable preview (READ_PREVIEW_MAX_LINES
// lines) in its own bordered box, with a "View full screen" button
// that opens the same overlay the editor uses, in read-only mode, for
// the complete file — full-screen and independently scrollable so the
// rest of the chat page never has to move.
const READ_PREVIEW_MAX_LINES = 25;

function buildReadFileBubble(repo, filePath, content) {
  const wrap = document.createElement('div');

  const allLines = content.split('\n');
  const isTruncated = allLines.length > READ_PREVIEW_MAX_LINES;
  const previewText = isTruncated ? allLines.slice(0, READ_PREVIEW_MAX_LINES).join('\n') : content;

  const codeBox = document.createElement('pre');
  codeBox.className = 'read-file-preview';
  const codeEl = document.createElement('code');
  codeEl.innerHTML = previewText.split('\n').map(l => highlightLine(l, detectEditorLang(filePath))).join('\n');
  codeBox.appendChild(codeEl);
  wrap.appendChild(codeBox);

  if (isTruncated) {
    const moreNote = document.createElement('div');
    moreNote.className = 'read-file-more-note';
    moreNote.textContent = `… ${allLines.length - READ_PREVIEW_MAX_LINES} more lines — pura file dekhne ke liye full screen kholo.`;
    wrap.appendChild(moreNote);
  }

  const actionsRow = document.createElement('div');
  actionsRow.className = 'read-file-actions';

  const fullScreenBtn = document.createElement('button');
  fullScreenBtn.className = 'read-fullscreen-btn';
  fullScreenBtn.innerHTML = iconExpand() + ' Full screen';
  fullScreenBtn.title = 'View full file';
  fullScreenBtn.onclick = () => openCodeEditor(repo, filePath, { readOnly: true });
  actionsRow.appendChild(fullScreenBtn);

  const dlUrl = `/download?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(filePath)}`;
  const fileName = filePath.split('/').pop();
  const dlBtn = document.createElement('a');
  dlBtn.className = 'read-dl-btn';
  dlBtn.href = dlUrl;
  dlBtn.download = fileName;
  dlBtn.innerHTML = iconDl() + ' Download';
  dlBtn.title = 'Download ' + filePath;
  actionsRow.appendChild(dlBtn);

  const editBtn = document.createElement('button');
  editBtn.className = 'read-edit-btn';
  editBtn.innerHTML = iconEdit() + ' Edit';
  editBtn.title = 'Edit ' + filePath;
  editBtn.onclick = () => openCodeEditor(repo, filePath);
  actionsRow.appendChild(editBtn);

  wrap.appendChild(actionsRow);

  return wrap;
}

// ── CODE_GENERATE RESULT BUBBLE: per-file line diff instead of a bare
// file-touched list. Reuses computeLineDiff/diffLineHtml (the same LCS
// diff engine the manual inline editor's "Review changes" pane uses) —
// see the block comment above computeLineDiff for how that works. Each
// file gets its own collapsed-by-default section (multi-file AI edits
// commonly touch 3-8 files at once; showing every diff expanded by
// default would make the chat bubble enormous) with a +added/-removed
// summary in the header so you know what's inside before expanding.
function buildCodeGenDiffBubble(replyText, files, repo, repoLink, branch, prUrl, directCommit) {
  const wrap = document.createElement('div');
  wrap.className = 'codegen-diff-bubble';

  if (replyText) {
    const summaryText = document.createElement('div');
    summaryText.className = 'codegen-reply-text';
    summaryText.innerHTML = renderMarkdown(replyText);
    wrap.appendChild(summaryText);
  }

  // Branch/PR status strip — shown above the file diffs so it's the first
  // thing visible, since "did this land on main or go through review" is
  // the most important fact about a code_generate result. Falls back to
  // nothing if neither branch nor prUrl is present (older saved chat
  // entries from before P4, or a direct-commit result on a very old
  // client) so this stays backward compatible.
  if (!directCommit && (branch || prUrl)) {
    const status = document.createElement('div');
    status.className = 'codegen-branch-status';
    if (prUrl) {
      status.innerHTML = `🌿 <span class="codegen-branch-name">${escHtml(branch || '')}</span> → 🔀 <a href="${prUrl}" target="_blank" rel="noopener">PR dekho</a>`;
    } else {
      status.innerHTML = `🌿 Branch par commit ho gaya: <span class="codegen-branch-name">${escHtml(branch || '')}</span>`;
    }
    wrap.appendChild(status);
  }

  files.forEach((f, idx) => {
    const path = f.path || `file-${idx + 1}`;
    const before = f.before || '';
    const after = f.after || '';
    const isNew = before === '';

    const section = document.createElement('div');
    section.className = 'codegen-file-section';

    const diff = computeLineDiff(before, after);
    const added = diff.filter(d => d.type === 'add').length;
    const removed = diff.filter(d => d.type === 'del').length;

    const header = document.createElement('button');
    header.type = 'button';
    header.className = 'codegen-file-header';
    header.innerHTML = `
      <span class="codegen-file-caret">${iconExpand()}</span>
      <span class="codegen-file-path">${isNew ? '🆕 ' : ''}${escHtml(path)}</span>
      <span class="codegen-file-stats"><span class="plus">+${added}</span> <span class="minus">-${removed}</span></span>
    `;

    const body = document.createElement('div');
    body.className = 'codegen-file-diff';
    body.style.display = 'none';

    let rendered = false;
    header.onclick = () => {
      const expanded = body.style.display !== 'none';
      body.style.display = expanded ? 'none' : 'block';
      section.classList.toggle('expanded', !expanded);
      if (!rendered && !expanded) {
        renderCodeGenFileDiff(body, diff);
        rendered = true;
      }
    };

    section.appendChild(header);
    section.appendChild(body);
    wrap.appendChild(section);

    // First file (most likely the one the user cares about most) opens
    // expanded by default; the rest stay collapsed to keep the bubble
    // scannable for a typical 3-8 file multi-file edit.
    if (idx === 0) {
      header.click();
    }
  });

  // In the branch+PR flow the branch-status strip above already links out
  // (to the PR, or to the branch itself if the PR failed to open) — this
  // footer link is redundant there and would just point at the same
  // branch tree twice. Show it for the direct-commit path, AND for older
  // saved chat entries from before branch/PR existed (direct_commit is
  // undefined there, not false — those have a repoLink and nothing else,
  // so this is the only place they can still link out from).
  const isLegacyEntry = directCommit === undefined && !branch && !prUrl;
  if ((directCommit || isLegacyEntry) && repo && repoLink) {
    const link = document.createElement('a');
    link.className = 'codegen-repo-link';
    link.href = repoLink;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = `🔗 ${repo} par dekho`;
    wrap.appendChild(link);
  }

  return wrap;
}

// Same context-collapse behavior as the inline editor's renderDiffPane
// (unchanged runs over CONTEXT_COLLAPSE_THRESHOLD lines only show their
// first/last CONTEXT_EDGE lines) — factored out so both the manual
// editor's diff pane and this chat bubble render identically instead of
// keeping two slightly-different copies of the same collapsing logic.
function renderCodeGenFileDiff(container, diff) {
  if (diff.length === 1 && diff[0].type === 'note') {
    container.innerHTML = `<div class="diff-empty-note">${escHtml(diff[0].text)}</div>`;
    return;
  }
  const hasChanges = diff.some(d => d.type === 'add' || d.type === 'del');
  if (!hasChanges) {
    container.innerHTML = `<div class="diff-empty-note">Koi change nahi hai.</div>`;
    return;
  }

  const CONTEXT_EDGE = 3;
  const CONTEXT_COLLAPSE_THRESHOLD = 8;
  let html = '';
  let ctxRun = [];

  function flushCtxRun() {
    if (ctxRun.length === 0) return;
    if (ctxRun.length <= CONTEXT_COLLAPSE_THRESHOLD) {
      for (const line of ctxRun) html += diffLineHtml('ctx', line);
    } else {
      for (const line of ctxRun.slice(0, CONTEXT_EDGE)) html += diffLineHtml('ctx', line);
      html += `<div class="diff-line diff-line-ctx"><span class="diff-line-marker"> </span>… ${ctxRun.length - CONTEXT_EDGE * 2} unchanged lines …</div>`;
      for (const line of ctxRun.slice(-CONTEXT_EDGE)) html += diffLineHtml('ctx', line);
    }
    ctxRun = [];
  }

  for (const d of diff) {
    if (d.type === 'ctx') {
      ctxRun.push(d.text);
    } else {
      flushCtxRun();
      html += diffLineHtml(d.type, d.text);
    }
  }
  flushCtxRun();
  container.innerHTML = html;
}

// ── VERCEL DEPLOYMENTS LIST BUBBLE (tap-to-rollback) ──
// Reuses the same .activity-card/.activity-status visual classes the
// repo/vercel/netlify/render list grids use (see buildActivityListBubble)
// for a consistent look, but as its own standalone builder rather than
// going through ACTIVITY_LIST_CONFIG — deployments aren't a "resource
// with a name + live URL" the way repos/projects/sites/services are, so
// the bulk-select/details-sheet machinery built around that shape
// doesn't apply here. Tapping a card resends "rollback {project} to
// {id}" as a normal chat message — same one-tap-resend pattern
// appendDeployAction already uses elsewhere.
function buildDeploymentsListBubble(projectName, deployments) {
  const wrap = document.createElement('div');
  wrap.className = 'activity-list-bubble';

  const hdr = document.createElement('div');
  hdr.className = 'activity-list-hdr';
  const hdrText = document.createElement('span');
  hdrText.textContent = `${projectName || 'Project'} ki recent deployments`;
  hdr.appendChild(hdrText);
  wrap.appendChild(hdr);

  const grid = document.createElement('div');
  grid.className = 'activity-grid';

  deployments.forEach(dep => {
    const state = (dep.state || 'UNKNOWN').toUpperCase();
    const status = state === 'READY' ? { state: 'live', label: 'Ready' }
      : state === 'ERROR' ? { state: 'error', label: 'Error' }
      : state === 'BUILDING' || state === 'QUEUED' || state === 'INITIALIZING' ? { state: 'building', label: 'Building' }
      : { state: 'neutral', label: state };

    const card = document.createElement('div');
    card.className = 'activity-card';
    card.onclick = () => {
      if (!projectName) return;
      resendMessage(`rollback ${projectName} to ${dep.id}`);
    };

    const icon = document.createElement('div');
    icon.className = 'activity-card-icon';
    icon.textContent = '▲';

    const main = document.createElement('div');
    main.className = 'activity-card-main';
    const title = document.createElement('div');
    title.className = 'activity-card-title';
    title.textContent = dep.id || 'unknown';
    const sub = document.createElement('div');
    sub.className = 'activity-card-sub';
    const ageText = dep.age_min != null
      ? (dep.age_min < 120 ? `${dep.age_min}m pehle` : `${Math.floor(dep.age_min / 60)}h pehle`)
      : '';
    sub.textContent = ageText || 'Tap to rollback';
    main.appendChild(title);
    main.appendChild(sub);

    const statusEl = document.createElement('span');
    statusEl.className = `activity-status ${status.state}`;
    statusEl.innerHTML = `<span class="status-dot-sm"></span>${status.label}`;

    card.appendChild(icon);
    card.appendChild(main);
    card.appendChild(statusEl);
    grid.appendChild(card);
  });

  wrap.appendChild(grid);

  const hint = document.createElement('div');
  hint.className = 'read-file-more-note';
  hint.textContent = 'Kisi deployment par tap karo rollback karne ke liye.';
  wrap.appendChild(hint);

  return wrap;
}

// ── REPO INFO CARD ──
function buildRepoInfoBubble(info) {
  const wrap = document.createElement('div');
  wrap.className = 'info-card';

  const title = document.createElement('div');
  title.className = 'info-card-title';
  title.textContent = `📁 ${info.name}`;
  wrap.appendChild(title);

  if (info.description) {
    const desc = document.createElement('div');
    desc.className = 'info-card-desc';
    desc.textContent = info.description;
    wrap.appendChild(desc);
  }

  const stats = document.createElement('div');
  stats.className = 'info-card-stats';
  const statPairs = [
    ['⭐', info.stars], ['🍴', info.forks], ['👁️', info.watchers],
  ];
  statPairs.forEach(([icon, val]) => {
    const stat = document.createElement('span');
    stat.className = 'info-card-stat';
    stat.textContent = `${icon} ${val}`;
    stats.appendChild(stat);
  });
  wrap.appendChild(stats);

  // Best-effort CI badge — repo_info.checks is null when the check-runs
  // fetch failed/was skipped (see executor.py's GET_REPO_INFO), and
  // {state:'none'} when the repo simply has no Actions check-runs on its
  // default branch. Both cases render no badge — a missing/absent CI
  // signal isn't worth a row, only an actual pass/fail/pending is.
  if (info.checks && info.checks.state !== 'none') {
    const ciMeta = {
      success: ['✅', 'ci-success', 'Checks passing'],
      failure: ['❌', 'ci-failure', 'Checks failing'],
      pending: ['🟡', 'ci-pending', 'Checks running'],
    }[info.checks.state];
    if (ciMeta) {
      const [icon, cls, label] = ciMeta;
      const badge = document.createElement('span');
      badge.className = `info-card-ci-badge ${cls}`;
      badge.textContent = `${icon} ${label} (${info.checks.passed}/${info.checks.total})`;
      wrap.appendChild(badge);
    }
  }

  const rows = document.createElement('div');
  rows.className = 'info-card-rows';
  const rowData = [
    ['Visibility', info.visibility],
    ['Language', info.language],
    ['Default branch', info.default_branch],
    ['Last updated', timeAgoShort(info.updated_at) ? `${timeAgoShort(info.updated_at)} pehle` : info.updated_at],
  ].filter(([, v]) => v);
  rowData.forEach(([label, val]) => {
    const row = document.createElement('div');
    row.className = 'info-card-row';
    row.innerHTML = `<span class="info-card-row-label">${escHtml(label)}</span><span class="info-card-row-val">${escHtml(String(val))}</span>`;
    rows.appendChild(row);
  });
  wrap.appendChild(rows);

  if (info.url) {
    const link = document.createElement('a');
    link.className = 'codegen-repo-link';
    link.href = info.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = `🔗 ${info.url.replace(/^https?:\/\//, '')}`;
    wrap.appendChild(link);
  }

  return wrap;
}

// ── GITHUB CHECK STATUS CARD (GITHUB_CHECK_STATUS full detail card) ──
function buildCheckStatusBubble(repo, ref, summary) {
  const wrap = document.createElement('div');
  wrap.className = 'info-card';

  const title = document.createElement('div');
  title.className = 'info-card-title';
  title.textContent = `🔧 ${repo}${ref ? ` (${ref})` : ''}`;
  wrap.appendChild(title);

  if (summary.state === 'none') {
    const desc = document.createElement('div');
    desc.className = 'info-card-desc';
    desc.textContent = 'Is branch par koi GitHub Actions check-run nahi mila.';
    wrap.appendChild(desc);
    return wrap;
  }

  const ciMeta = {
    success: ['✅', 'ci-success', 'Sab checks pass ho gaye'],
    failure: ['❌', 'ci-failure', 'Kuch checks fail ho gaye'],
    pending: ['🟡', 'ci-pending', 'Checks abhi chal rahe hain'],
  }[summary.state] || ['•', '', ''];
  const [headIcon, headCls, headLabel] = ciMeta;
  const badge = document.createElement('span');
  badge.className = `info-card-ci-badge ${headCls}`;
  badge.textContent = `${headIcon} ${headLabel} (${summary.passed}/${summary.total})`;
  wrap.appendChild(badge);

  const list = document.createElement('div');
  list.className = 'check-status-list';
  const rowIcons = { success: '✅', failure: '❌', pending: '🟡', skipped: '⏭️' };
  (summary.checks || []).forEach((c) => {
    const row = document.createElement('div');
    row.className = 'check-status-row' + (c.url ? ' is-link' : '');
    const icon = document.createElement('span');
    icon.className = 'check-status-row-icon';
    icon.textContent = rowIcons[c.state] || '•';
    const name = document.createElement('span');
    name.className = 'check-status-row-name';
    name.textContent = c.name || 'check';
    row.appendChild(icon);
    row.appendChild(name);
    if (c.url) {
      row.addEventListener('click', () => window.open(c.url, '_blank', 'noopener'));
    }
    list.appendChild(row);
  });
  wrap.appendChild(list);

  return wrap;
}

// ── NETLIFY SITE INFO CARD ──
function buildSiteInfoBubble(info) {
  const wrap = document.createElement('div');
  wrap.className = 'info-card';

  const title = document.createElement('div');
  title.className = 'info-card-title';
  title.textContent = `🌐 ${info.name}`;
  wrap.appendChild(title);

  const rows = document.createElement('div');
  rows.className = 'info-card-rows';
  const rowData = [
    ['Site ID', info.id],
    ['Custom domain', info.custom_domain],
    ['Last updated', timeAgoShort(info.updated_at) ? `${timeAgoShort(info.updated_at)} pehle` : info.updated_at],
  ].filter(([, v]) => v);
  rowData.forEach(([label, val]) => {
    const row = document.createElement('div');
    row.className = 'info-card-row';
    row.innerHTML = `<span class="info-card-row-label">${escHtml(label)}</span><span class="info-card-row-val">${escHtml(String(val))}</span>`;
    rows.appendChild(row);
  });
  wrap.appendChild(rows);

  if (info.url) {
    const link = document.createElement('a');
    link.className = 'codegen-repo-link';
    link.href = info.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = `🔗 ${info.url.replace(/^https?:\/\//, '')}`;
    wrap.appendChild(link);
  }

  return wrap;
}

// ── ENV VARS LIST BUBBLE ──
// Shared across Vercel/Netlify (keys only — values stay encrypted at
// rest on those platforms, same as the existing text replies already
// said) and Render (keys AND values — Render's API returns plaintext
// values, unlike the other two).
function buildEnvVarsBubble(platform, targetName, envVars) {
  const wrap = document.createElement('div');
  wrap.className = 'info-card';

  const title = document.createElement('div');
  title.className = 'info-card-title';
  const platformIcon = platform === 'vercel' ? '▲' : platform === 'netlify' ? '🌐' : '⚙️';
  title.textContent = `${platformIcon} Env vars${targetName ? ` — ${targetName}` : ''}`;
  wrap.appendChild(title);

  if (platform === 'netlify') {
    const note = document.createElement('div');
    note.className = 'info-card-desc';
    note.textContent = 'Values encrypted hai, sirf keys dikha sakta hu.';
    wrap.appendChild(note);
  } else if (platform === 'vercel') {
    const note = document.createElement('div');
    note.className = 'info-card-desc';
    note.textContent = 'Chat me sirf keys. Asli values ke liye .env download karo (Sensitive-type vars ki value Vercel deta hi nahi).';
    wrap.appendChild(note);
  }

  const rows = document.createElement('div');
  rows.className = 'info-card-rows env-var-rows';
  envVars.forEach(e => {
    const row = document.createElement('div');
    row.className = 'info-card-row';
    const targets = Array.isArray(e.target) && e.target.length ? ` <span class="env-var-targets">(${e.target.join(', ')})</span>` : '';
    if (platform === 'render' && e.value != null) {
      row.innerHTML = `<span class="info-card-row-label">${escHtml(e.key)}</span><span class="info-card-row-val env-var-value">${escHtml(e.value)}</span>`;
    } else {
      row.innerHTML = `<span class="info-card-row-label">${escHtml(e.key)}${targets}</span>`;
    }
    rows.appendChild(row);
  });
  wrap.appendChild(rows);

  if (platform === 'vercel' && targetName) {
    const bar = document.createElement('div');
    bar.className = 'env-dl-bar';
    ['production', 'preview', 'development'].forEach(envT => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'file-dl-btn env-dl-btn';
      b.textContent = '\u2B07 .env \u00B7 ' + envT;
      b.onclick = () => downloadEnvFile('vercel', targetName, envT);
      bar.appendChild(b);
    });
    wrap.appendChild(bar);
  }

  return wrap;
}

function iconExpand() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`;
}

function iconEdit() {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
}

// ══════════════════════════════════════════════════════════════════
// INLINE CODE EDITOR / DIFF WIDGET
//
// Flow: openCodeEditor(repo, path) -> fetch current content+sha from
// /api/file-source -> textarea editor with a synced line-number gutter
// -> "Review changes" builds a line-level diff against the original and
// swaps to the diff pane -> "Commit" (relabeled save button in diff mode)
// posts to /api/file-source, which re-checks the sha server-side and
// either saves or returns a 409 conflict the UI surfaces inline.
// ══════════════════════════════════════════════════════════════════
let editorState = null; // { repo, path, originalContent, sha, mode }

async function openCodeEditor(repo, path, opts = {}) {
  const readOnly = !!opts.readOnly;
  const overlay = document.getElementById('code-editor-overlay');
  const textarea = document.getElementById('editor-textarea');
  const statusLeft = document.getElementById('editor-status-left');
  const saveBtn = document.getElementById('editor-save-btn');
  const conflictNote = document.getElementById('editor-conflict-note');

  document.getElementById('editor-path-label').textContent = path;
  document.getElementById('editor-repo-label').textContent = repo;
  textarea.value = '';
  statusLeft.textContent = 'Loading…';
  conflictNote.classList.remove('show');
  saveBtn.disabled = true;
  saveBtn.textContent = readOnly ? 'Edit this file' : 'Review changes';
  setEditorMode('editing');
  overlay.classList.add('show');
  overlay.classList.toggle('view-only', readOnly);
  textarea.readOnly = readOnly;

  try {
    const res = await fetch(`/api/file-source?repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}`, {
      credentials: 'same-origin',
    });
    const data = await res.json();
    if (!res.ok) {
      statusLeft.textContent = data.reply || 'File load nahi hui.';
      return;
    }
    editorState = { repo, path, originalContent: data.content, sha: data.sha, mode: 'editing', lang: detectEditorLang(path), readOnly };
    textarea.value = data.content;
    renderEditorGutter();
    renderEditorHighlight();
    const lineCount = data.content.split('\n').length;
    statusLeft.textContent = readOnly ? `${lineCount} lines · view only` : `${lineCount} lines`;
    saveBtn.disabled = false;
  } catch (e) {
    statusLeft.textContent = '❌ Server se connect nahi ho paya.';
  }
}

// Flips an open read-only viewer into an editable session in place —
// no re-fetch needed, the content/sha are already loaded. Used by the
// save button's click handler when editorState.readOnly is true (see
// initCodeEditorHandlers), so "Edit this file" is a one-tap switch
// rather than closing the viewer and reopening the editor from scratch.
function switchEditorToEditable() {
  if (!editorState) return;
  editorState.readOnly = false;
  document.getElementById('editor-textarea').readOnly = false;
  document.getElementById('code-editor-overlay').classList.remove('view-only');
  document.getElementById('editor-save-btn').textContent = 'Review changes';
  document.getElementById('editor-status-left').textContent =
    document.getElementById('editor-status-left').textContent.replace(' · view only', '');
}

function closeCodeEditor() {
  document.getElementById('code-editor-overlay').classList.remove('show');
  editorState = null;
}

function setEditorMode(mode) {
  const editPane = document.getElementById('editor-edit-pane');
  const diffPane = document.getElementById('editor-diff-pane');
  const saveBtn = document.getElementById('editor-save-btn');
  if (mode === 'editing') {
    editPane.style.display = 'flex';
    diffPane.classList.remove('show');
    saveBtn.textContent = (editorState && editorState.readOnly) ? 'Edit this file' : 'Review changes';
  } else {
    editPane.style.display = 'none';
    diffPane.classList.add('show');
    saveBtn.textContent = 'Commit change';
  }
  if (editorState) editorState.mode = mode;
}

// Keeps the line-number gutter in sync with the textarea's line count and
// scroll position — re-rendered on input and scroll rather than using a
// contenteditable overlay, which is simpler and avoids caret/IME bugs.
function renderEditorGutter() {
  const textarea = document.getElementById('editor-textarea');
  const gutter = document.getElementById('editor-gutter');
  const lineCount = textarea.value.split('\n').length;
  let html = '';
  for (let i = 1; i <= lineCount; i++) html += `<div class="editor-gutter-line">${i}</div>`;
  gutter.innerHTML = html;
  gutter.scrollTop = textarea.scrollTop;
}

// ══════════════════════════════════════════════════════════════════
// SYNTAX HIGHLIGHTING — lightweight regex tokenizer, no external lib.
// Covers the common surface (keywords, strings, comments, numbers,
// function-call names, HTML/JSX tags+attributes) across the language
// family this app's users actually edit (JS/TS/Python/HTML/CSS/JSON/
// YAML/shell) well enough to be genuinely useful, without pulling in
// a real tokenizer+grammar engine for a single textarea overlay.
// Deliberately NOT trying to be a correct parser (no nested-string-
// interpolation handling, no multi-line-comment state machine across
// re-renders) — good-enough coloring that fails safe: a token pattern
// that doesn't match just stays plain-colored text, never breaks
// rendering or throws.
// ══════════════════════════════════════════════════════════════════
function detectEditorLang(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  const map = {
    js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js',
    py: 'py', html: 'html', htm: 'html', css: 'css', scss: 'css',
    json: 'json', yml: 'yaml', yaml: 'yaml',
    sh: 'shell', bash: 'shell',
    md: 'markdown',
  };
  return map[ext] || 'generic';
}

const EDITOR_KEYWORDS = {
  js: ['const','let','var','function','return','if','else','for','while','do','switch','case','break','continue',
       'class','extends','new','this','super','import','export','default','from','as','async','await','try',
       'catch','finally','throw','typeof','instanceof','in','of','yield','static','get','set','null','undefined',
       'true','false','void','delete'],
  py: ['def','class','return','if','elif','else','for','while','break','continue','pass','import','from','as',
       'try','except','finally','raise','with','lambda','yield','global','nonlocal','assert','del','is','in',
       'not','and','or','None','True','False','async','await','self'],
  yaml: ['true','false','null'],
  shell: ['if','then','else','elif','fi','for','while','do','done','case','esac','function','return','export','local'],
};

// Tokenizes one line at a time (comments/strings don't span lines in
// this simplified model — the one accuracy tradeoff of the "no state
// machine" choice above) and returns highlighted HTML for that line.
function highlightLine(line, lang) {
  if (lang === 'generic' || !line) return escHtml(line);

  if (lang === 'html') return highlightMarkupLine(line);
  if (lang === 'markdown') return escHtml(line); // prose — not worth tokenizing

  const kw = EDITOR_KEYWORDS[lang] || [];
  const kwRe = kw.length ? new RegExp(`\\b(?<keyword>${kw.join('|')})\\b`) : null;

  // Single combined regex per language, using NAMED capture groups so the
  // class for a match is a direct lookup (groups.<name>) rather than
  // guessing from a numeric index that shifts per-language — that
  // index-guessing was the root cause of the JSON string-value
  // mis-coloring bug (a plain string and a "key:" string used different
  // group slots per language, and the class-assignment cascade below
  // didn't account for that).
  let pattern;
  if (lang === 'py') {
    pattern = /(?<comment>#.*$)|(?<string>"""[\s\S]*?"""|'''[\s\S]*?'''|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')|(?<number>\b\d+\.?\d*\b)|(?<function>\b[a-zA-Z_]\w*(?=\())/;
  } else if (lang === 'js') {
    pattern = /(?<comment>\/\/.*$)|(?<string>`[^`]*`|"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')|(?<number>\b\d+\.?\d*\b)|(?<function>\b[a-zA-Z_$]\w*(?=\())/;
  } else if (lang === 'css') {
    pattern = /(?<comment>\/\*.*?\*\/)|(?<string>"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')|(?<number>\b\d+\.?\d*(?:px|em|rem|%|s|ms)?\b)|(?<tag>[.#][a-zA-Z_-][\w-]*)/;
  } else if (lang === 'json') {
    pattern = /(?<property>"[^"\\]*(?:\\.[^"\\]*)*"(?=\s*:))|(?<string>"[^"\\]*(?:\\.[^"\\]*)*")|(?<number>\b(?:true|false|null|-?\d+\.?\d*)\b)/;
  } else if (lang === 'yaml') {
    pattern = /(?<comment>#.*$)|(?<property>^\s*[\w.-]+(?=\s*:))|(?<string>"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')/;
  } else if (lang === 'shell') {
    pattern = /(?<comment>#.*$)|(?<string>"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*')|(?<property>\$\w+|\$\{[^}]*\})/;
  } else {
    pattern = kwRe;
  }

  const CLASS_BY_GROUP = {
    comment: 'tok-comment', string: 'tok-string', number: 'tok-number',
    function: 'tok-function', tag: 'tok-tag', property: 'tok-property', keyword: 'tok-keyword',
  };

  let out = '';
  let rest = line;
  let guard = 0;
  while (rest.length && guard++ < 2000) {
    const m = pattern ? rest.match(pattern) : null;
    const kwM = kwRe ? rest.match(kwRe) : null;
    // Pick whichever matches earliest in the remaining string; on a tie
    // the language-specific pattern (comment/string/number/etc.) wins
    // over a bare keyword match, since e.g. "class" inside a string
    // shouldn't be colored as a keyword.
    let use = null;
    if (m && kwM) use = m.index <= kwM.index ? m : kwM;
    else use = m || kwM;

    if (!use) { out += escHtml(rest); break; }

    if (use.index > 0) out += escHtml(rest.slice(0, use.index));

    const token = use[0];
    const groupName = use.groups ? Object.keys(use.groups).find(k => use.groups[k] !== undefined) : null;
    const cls = CLASS_BY_GROUP[groupName] || 'tok-punct';

    out += `<span class="${cls}">${escHtml(token)}</span>`;
    rest = rest.slice(use.index + token.length);
  }
  if (guard >= 2000) out += escHtml(rest); // pathological line — bail to plain text rather than hang
  return out;
}

function highlightMarkupLine(line) {
  // Single-pass tokenizer rather than chained .replace() calls — the
  // previous chained-replace version ran the attribute/string passes
  // over text that already contained <span> markup from the tag pass,
  // so later replacements matched inside earlier ones' output and
  // corrupted it (e.g. an attr-name regex matching "class" inside
  // class="tok-tag"). One combined regex avoids that entirely since
  // each character of the original line is only ever considered once.
  const pattern = /(?<tag><\/?[a-zA-Z][\w-]*)|(?<attr>\b[a-zA-Z-][\w-]*(?==))|(?<string>"[^"]*"|'[^']*')|(?<punct>[<>=\/])/;
  const CLASS_BY_GROUP = { tag: 'tok-tag', attr: 'tok-attr', string: 'tok-string', punct: 'tok-tag' };

  let out = '';
  let rest = line;
  let guard = 0;
  while (rest.length && guard++ < 2000) {
    const m = rest.match(pattern);
    if (!m) { out += escHtml(rest); break; }
    if (m.index > 0) out += escHtml(rest.slice(0, m.index));
    const token = m[0];
    const groupName = m.groups ? Object.keys(m.groups).find(k => m.groups[k] !== undefined) : null;
    const cls = CLASS_BY_GROUP[groupName];
    out += cls ? `<span class="${cls}">${escHtml(token)}</span>` : escHtml(token);
    rest = rest.slice(m.index + token.length);
  }
  if (guard >= 2000) out += escHtml(rest);
  return out;
}


function renderEditorHighlight() {
  if (!editorState) return;
  const textarea = document.getElementById('editor-textarea');
  const codeEl = document.getElementById('editor-highlight-code');
  const lines = textarea.value.split('\n');
  // Rebuilding all lines on every keystroke is fine at the file sizes
  // this editor targets (a few thousand lines, see MAX_EDITOR_FILE_BYTES
  // server-side) — a real editor would diff just the changed line, but
  // that optimization isn't worth the complexity here.
  codeEl.innerHTML = lines.map(l => highlightLine(l, editorState.lang)).join('\n');
}

function syncHighlightScroll() {
  const textarea = document.getElementById('editor-textarea');
  const highlight = document.getElementById('editor-highlight');
  const gutter = document.getElementById('editor-gutter');
  highlight.scrollTop = textarea.scrollTop;
  highlight.scrollLeft = textarea.scrollLeft;
  gutter.scrollTop = textarea.scrollTop;
}

// ── LINE-LEVEL DIFF (LCS-based) ──
// Good enough for typical source files (hundreds to a few thousand
// lines) without pulling in a diff library. Returns an array of
// {type: 'ctx'|'add'|'del', text} in display order.
function computeLineDiff(oldText, newText) {
  const a = oldText.split('\n');
  const b = newText.split('\n');
  const n = a.length, m = b.length;

  // LCS table (classic DP) — fine at this scale; for pathological huge
  // files this could be slow, so cap it defensively.
  if (n * m > 4_000_000) {
    return [{ type: 'note', text: 'File bahut badi hai line-by-line diff ke liye — seedha commit karo, ya download karke local diff dekho.' }];
  }

  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      result.push({ type: 'ctx', text: a[i] });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'del', text: a[i] });
      i++;
    } else {
      result.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < n) { result.push({ type: 'del', text: a[i] }); i++; }
  while (j < m) { result.push({ type: 'add', text: b[j] }); j++; }
  return result;
}

function renderDiffPane() {
  const scroll = document.getElementById('editor-diff-scroll');
  const summary = document.getElementById('editor-diff-summary');
  const textarea = document.getElementById('editor-textarea');
  const diff = computeLineDiff(editorState.originalContent, textarea.value);

  if (diff.length === 1 && diff[0].type === 'note') {
    scroll.innerHTML = `<div class="diff-empty-note">${escHtml(diff[0].text)}</div>`;
    summary.textContent = '';
    return;
  }

  const added = diff.filter(d => d.type === 'add').length;
  const removed = diff.filter(d => d.type === 'del').length;
  if (added === 0 && removed === 0) {
    scroll.innerHTML = `<div class="diff-empty-note">Koi change nahi hai.</div>`;
    summary.textContent = 'No changes';
    return;
  }
  summary.innerHTML = `<span class="plus">+${added}</span> &nbsp; <span class="minus">-${removed}</span> &nbsp; changed lines`;

  // Context-collapse: unchanged runs longer than 6 lines only show the
  // first/last 3, so a one-line edit in a 2000-line file doesn't render
  // the whole file. Small unchanged runs stay fully visible for readability.
  const CONTEXT_EDGE = 3;
  const CONTEXT_COLLAPSE_THRESHOLD = 8;
  let html = '';
  let ctxRun = [];

  function flushCtxRun() {
    if (ctxRun.length === 0) return;
    if (ctxRun.length <= CONTEXT_COLLAPSE_THRESHOLD) {
      for (const line of ctxRun) html += diffLineHtml('ctx', line);
    } else {
      for (const line of ctxRun.slice(0, CONTEXT_EDGE)) html += diffLineHtml('ctx', line);
      html += `<div class="diff-line diff-line-ctx"><span class="diff-line-marker"> </span>… ${ctxRun.length - CONTEXT_EDGE * 2} unchanged lines …</div>`;
      for (const line of ctxRun.slice(-CONTEXT_EDGE)) html += diffLineHtml('ctx', line);
    }
    ctxRun = [];
  }

  for (const d of diff) {
    if (d.type === 'ctx') {
      ctxRun.push(d.text);
    } else {
      flushCtxRun();
      html += diffLineHtml(d.type, d.text);
    }
  }
  flushCtxRun();
  scroll.innerHTML = html;
}

function diffLineHtml(type, text) {
  const cls = type === 'add' ? 'diff-line-add' : type === 'del' ? 'diff-line-del' : 'diff-line-ctx';
  const marker = type === 'add' ? '+' : type === 'del' ? '−' : ' ';
  return `<div class="diff-line ${cls}"><span class="diff-line-marker">${marker}</span>${escHtml(text) || '&nbsp;'}</div>`;
}

async function commitEditorChange() {
  const saveBtn = document.getElementById('editor-save-btn');
  const statusLeft = document.getElementById('editor-status-left');
  const conflictNote = document.getElementById('editor-conflict-note');
  const textarea = document.getElementById('editor-textarea');

  saveBtn.disabled = true;
  saveBtn.classList.add('saving');
  saveBtn.textContent = 'Committing…';
  conflictNote.classList.remove('show');

  try {
    const res = await fetch('/api/file-source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        repo: editorState.repo,
        path: editorState.path,
        content: textarea.value,
        sha: editorState.sha,
        message: `Edit ${editorState.path} via inline editor`,
      }),
    });
    const data = await res.json();

    if (res.status === 409) {
      // Conflict — someone/something changed the file since we opened it.
      conflictNote.classList.add('show');
      statusLeft.textContent = data.reply || 'Conflict.';
      saveBtn.disabled = false;
      saveBtn.classList.remove('saving');
      saveBtn.textContent = 'Commit change';
      return;
    }
    if (!res.ok) {
      statusLeft.textContent = data.reply || 'Save nahi hui.';
      saveBtn.disabled = false;
      saveBtn.classList.remove('saving');
      saveBtn.textContent = 'Commit change';
      return;
    }

    // Success — reflect it in chat history same as any other file-write
    // action, then close the editor.
    addMessage('agent', data.reply, 'success', null, data.action);
    history.push({ role: 'assistant', content: data.reply });
    closeCodeEditor();
  } catch (e) {
    statusLeft.textContent = '❌ Server se connect nahi ho paya.';
    saveBtn.disabled = false;
    saveBtn.classList.remove('saving');
    saveBtn.textContent = 'Commit change';
  }
}

function initCodeEditorHandlers() {
  const textarea = document.getElementById('editor-textarea');
  const gutter = document.getElementById('editor-gutter');
  const saveBtn = document.getElementById('editor-save-btn');
  const closeBtn = document.getElementById('editor-close-btn');

  textarea.addEventListener('input', () => { renderEditorGutter(); renderEditorHighlight(); });
  textarea.addEventListener('scroll', syncHighlightScroll);
  // Tab inserts two spaces instead of moving focus — expected editor
  // behavior, and without this a mobile keyboard's Tab key (if present)
  // would just jump focus away from the textarea.
  textarea.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const start = textarea.selectionStart, end = textarea.selectionEnd;
    textarea.value = textarea.value.slice(0, start) + '  ' + textarea.value.slice(end);
    textarea.selectionStart = textarea.selectionEnd = start + 2;
    renderEditorGutter();
    renderEditorHighlight();
  });

  saveBtn.addEventListener('click', () => {
    if (!editorState) return;
    if (editorState.readOnly) {
      switchEditorToEditable();
      return;
    }
    if (editorState.mode === 'editing') {
      renderDiffPane();
      setEditorMode('diffing');
    } else {
      commitEditorChange();
    }
  });

  closeBtn.addEventListener('click', () => {
    if (editorState && editorState.mode === 'diffing') {
      // Back out of the diff view to keep editing, rather than closing —
      // closing entirely still needs a second tap, which also guards
      // against an accidental discard of unsaved edits.
      setEditorMode('editing');
      return;
    }
    closeCodeEditor();
  });
}
document.addEventListener('DOMContentLoaded', initCodeEditorHandlers);

function initCardDetailsSheetHandlers() {
  document.getElementById('card-details-close-btn').addEventListener('click', closeCardDetailsSheet);
  document.getElementById('card-details-backdrop').addEventListener('click', closeCardDetailsSheet);
}
document.addEventListener('DOMContentLoaded', initCardDetailsSheetHandlers);

function escHtml(t) {
  return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ── ADD MESSAGE ──
// Pure DOM rendering — no persistence, no confirm buttons. Used both for
// live messages and for replaying saved history on page load.
function formatTimestamp(ts) {
  const d = new Date(ts || Date.now());
  let h = d.getHours();
  const m = d.getMinutes().toString().padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

const DIVIDER_GAP_MS = 5 * 60 * 1000; // 5 minutes
let lastRenderedTs = null; // tracks the timestamp of the last message actually painted to #messages

function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function formatDividerLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const timeStr = formatTimestamp(ts);
  if (isSameDay(d, now)) return timeStr;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(d, yesterday)) return `Kal · ${timeStr}`;
  const dateStr = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return `${dateStr} · ${timeStr}`;
}

// Inserts a "── 5:32 PM ──" style divider into #messages if the gap since
// the last rendered message is 5+ minutes (or this is the first message
// in the view). Called right before a new message is painted.
function maybeInsertDivider(ts) {
  const messages = document.getElementById('messages');
  if (lastRenderedTs !== null && (ts - lastRenderedTs) < DIVIDER_GAP_MS) return;
  const divider = document.createElement('div');
  divider.className = 'time-divider';
  const label = document.createElement('span');
  label.textContent = formatDividerLabel(ts);
  divider.appendChild(label);
  messages.appendChild(divider);
}

function resetDividerTracking() {
  lastRenderedTs = null;
}

// Shared label builder (role name + timestamp) used by renderMessage and
// every one-off interactive bubble (env forms, confirm prompts, etc.) so
// the timestamp styling stays consistent everywhere a bubble appears.
// ── USAGE BADGE: har agent reply ke saath "⚡ Rules · 0 AI" ya "🤖 AI · model" ──
// Server /chat response me `usage: {mode, ai_calls, provider, model, tokens, ms}` bhejta hai.
// sendMsg/runConfirmedAction use _pendingUsage me rakhte hain; pehla agent bubble use utha leta hai
// (15s ke andar), aur saved entry me bhi jaata hai taaki reload ke baad badge dikhe.
let _pendingUsage = null;
function setPendingUsage(u) { _pendingUsage = u && u.mode ? { u, t: Date.now() } : null; }
function takePendingUsage() {
  const p = _pendingUsage;
  _pendingUsage = null;
  return p && Date.now() - p.t < 15000 ? p.u : null;
}
function buildUsageBadge(u) {
  if (!u || !u.mode) return null;
  const el = document.createElement('span');
  const calls = u.ai_calls || 0;
  const model = u.model ? String(u.model).replace(/^models\//, '') : '';
  const tip = [];
  if (u.provider) tip.push(u.provider);
  if (model) tip.push(model);
  if (u.tokens) tip.push(u.tokens + ' tokens');
  if (u.ms) tip.push((u.ms / 1000).toFixed(1) + 's AI time');
  if (u.mode === 'rules') {
    el.className = 'usage-badge rules';
    el.textContent = '⚡ Rules · 0 AI';
    el.title = 'Bina AI ke, command parser se ho gaya';
  } else if (u.mode === 'ai') {
    el.className = 'usage-badge ai';
    el.textContent = '🤖 AI · ' + (model || (calls + ' call' + (calls > 1 ? 's' : '')));
    el.title = 'AI call hui (' + calls + ' API call). ' + tip.join(' · ');
  } else {
    el.className = 'usage-badge hybrid';
    el.textContent = '⚡+🤖 Rules + AI · ' + calls + ' call' + (calls > 1 ? 's' : '');
    el.title = 'Command rules se, content/plan ke liye AI. ' + tip.join(' · ');
  }
  return el;
}

function makeMsgLabel(role, timestamp = null) {
  const label = document.createElement('div');
  label.className = 'msg-label';
  const roleSpan = document.createElement('span');
  roleSpan.textContent = role === 'user' ? 'You' : 'Agent';
  const timeSpan = document.createElement('span');
  timeSpan.className = 'msg-timestamp';
  timeSpan.textContent = formatTimestamp(timestamp);
  label.appendChild(roleSpan);
  label.appendChild(timeSpan);
  return label;
}

function renderMessage(role, content, actionClass = '', timestamp = null, action = null, display = null, usage = null) {
  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';

  const messages = document.getElementById('messages');
  const ts = timestamp || Date.now();
  maybeInsertDivider(ts);
  lastRenderedTs = ts;

  const wrap = document.createElement('div');
  wrap.className = `msg-wrap ${role}`;

  const label = makeMsgLabel(role, ts);

  // Provider badge (GitHub / Vercel / Netlify / Render icon + name) appended
  // to the label row when this reply came from a known provider action —
  // lets the user recognize the source at a glance without reading the
  // whole bubble. Only meaningful for agent messages; silently no-ops for
  // user messages or unmapped actions (see providerBadgeFor above).
  if (role === 'agent') {
    const badgeKey = providerBadgeFor(action);
    if (badgeKey) {
      const badge = document.createElement('span');
      badge.className = 'provider-badge';
      badge.innerHTML = providerBadgeHtml(badgeKey);
      label.appendChild(badge);
    }
    const ub = buildUsageBadge(usage);
    if (ub) label.appendChild(ub);
  }

  const bubble = document.createElement('div');
  bubble.className = `msg-bubble ${actionClass}`;
  if (role === 'user') renderUserBubble(bubble, content, display);
  else bubble.innerHTML = renderMarkdown(content);

  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  return { wrap, bubble };
}

function addMessage(role, content, actionClass = '', confirmData = null, action = null, display = null) {
  const ts = Date.now();
  const usage = role === 'agent' ? takePendingUsage() : null;
  const { wrap, bubble } = renderMessage(role, content, actionClass, ts, action, display, usage);

  // Confirm-action buttons are intentionally NOT saved to localStorage —
  // see the note above SESSIONS_KEY. They only ever exist live.
  if (confirmData) {
    const actions = document.createElement('div');
    actions.className = 'confirm-actions';

    // Server tells us which verb this confirmation is actually for
    // (confirm_verb: 'delete' | 'rollback', see build_confirmation in
    // server.py) — previously this button always said "Delete" even for
    // non-destructive-but-still-consequential actions like
    // VERCEL_ROLLBACK, which is misleading about what's about to happen.
    const isRollback = confirmData.confirm_verb === 'rollback';
    const isMerge = confirmData.confirm_verb === 'merge';
    const isClosePr = confirmData.confirm_verb === 'close';
    const isRun = confirmData.confirm_verb === 'run'; // multi-step plan / AI-suggested action

    const yesBtn = document.createElement('button');
    yesBtn.className = 'confirm-btn danger';
    yesBtn.textContent = isRollback ? 'Haan, Rollback Karo' : isMerge ? 'Haan, Merge Karo' : isClosePr ? 'Haan, Close Karo' : isRun ? 'Haan, Chalao' : 'Haan, Delete Karo';
    yesBtn.onclick = () => runConfirmedAction(confirmData, yesBtn, noBtn);

    const noBtn = document.createElement('button');
    noBtn.className = 'confirm-btn cancel';
    noBtn.textContent = 'Cancel';
    noBtn.onclick = () => {
      yesBtn.disabled = true;
      noBtn.disabled = true;
      addMessage('agent', isRollback ? 'Theek hai, cancel kar diya. Rollback nahi hua.' : isMerge ? 'Theek hai, cancel kar diya. Merge nahi hua.' : isClosePr ? 'Theek hai, cancel kar diya. PR close nahi hua.' : isRun ? 'Theek hai, cancel kar diya. Kuch nahi chalaya.' : 'Theek hai, cancel kar diya. Kuch delete nahi hua.', '');
    };

    actions.appendChild(yesBtn);
    actions.appendChild(noBtn);
    bubble.appendChild(actions);
  } else {
    // Only persist messages that aren't a live confirm-prompt — the prompt
    // text itself ("Pakka delete karna hai?") is fine to keep, just not
    // the still-clickable buttons.
    const saved = role === 'user' ? capEntryForSave(content, display) : { content, display };
    const entry = { role, content: saved.content, actionClass, ts, action };
    if (saved.display) entry.display = saved.display;
    if (usage) entry.usage = usage;
    saveChatEntry(entry);
    addMessageActions(wrap, bubble, role, content, actionClass, () => resendMessage(content));
  }

  scrollToBottom();
  return { wrap, bubble };
}

// ── POST-UPLOAD "DEPLOY / IMPORT TO VERCEL" SHORTCUT ──
// After a successful GitHub push (single file, multi-file, or zip
// extract-and-push), the very next thing most users do is get that repo
// onto Vercel — so offer it right in the same success bubble instead of
// making them go find the command. Only shown when Vercel is connected.
//
// Which button actually works depends on whether this repo has EVER
// been imported into Vercel before:
//   - already linked → "Deploy to Vercel" (VERCEL_DEPLOY just triggers a
//     new build on the existing linked project)
//   - never linked    → "Import to Vercel" (VERCEL_DEPLOY fails outright
//     on a repo Vercel has never heard of — see executor.py's "Pehle
//     import kar" error — so a brand-new repo, most commonly right
//     after CREATE_REPO + first upload, needs Import first, not Deploy)
// /api/vercel-repo-linked answers that so the button shown here always
// actually works, instead of "Deploy" failing ~automatically on new repos.
async function appendPostUploadDeployAction(bubbleRef, repo) {
  if (!bubbleRef || !repo) return;
  if (!(authedUser && authedUser.vercelConnected)) return;

  let linked = true; // safe fallback: pre-existing behavior if the check itself fails
  try {
    const res = await fetch(`/api/vercel-repo-linked?repo=${encodeURIComponent(repo)}`);
    const data = await res.json();
    linked = !!data.linked;
  } catch (e) { /* keep fallback */ }

  if (linked) {
    appendDeployAction(bubbleRef, `Deploy ${repo} to Vercel →`, `deploy ${repo} to vercel`);
  } else {
    appendDeployAction(bubbleRef, `Import ${repo} to Vercel →`, `import ${repo} to vercel`);
  }
}

// ── POST-CREATE-REPO "UPLOAD FILES / UPLOAD ZIP" SHORTCUTS ──
// Right after a brand-new repo is created, the next thing every user
// does is put something in it — so offer both upload paths directly in
// the same success bubble instead of making them retype an upload
// command or dig through the attach menu. Tapping a button opens the
// normal OS file/zip picker, just pre-aimed at this repo: it skips
// askUploadRepo/askZipUploadRepo's "which repo?" prompt (already known)
// via pendingShortcutRepo below, and drops straight into the existing
// askUploadPath / askZipUploadPath step — same underlying upload
// pipeline as a manual upload, nothing duplicated.
let pendingShortcutRepo = null;

function appendPostRepoCreateActions(bubbleRef, repo) {
  if (!bubbleRef || !repo) return;
  const { bubble } = bubbleRef;
  const actions = document.createElement('div');
  actions.className = 'post-upload-actions';

  const filesBtn = document.createElement('button');
  filesBtn.className = 'post-upload-deploy-btn';
  filesBtn.textContent = `📎 ${repo} me files upload karo →`;
  filesBtn.onclick = () => {
    pendingShortcutRepo = repo;
    document.getElementById('fileInput').click();
  };

  const zipBtn = document.createElement('button');
  zipBtn.className = 'post-upload-deploy-btn';
  zipBtn.textContent = `🗜️ ${repo} me zip upload karo →`;
  zipBtn.onclick = () => {
    pendingShortcutRepo = repo;
    document.getElementById('zipInput').click();
  };

  actions.appendChild(filesBtn);
  actions.appendChild(zipBtn);
  bubble.appendChild(actions);
}

// ── POST-ENV-SET "DEPLOY NOW" SHORTCUT ──
// Setting an env var on Vercel or Netlify doesn't apply it to the live
// site by itself — both platforms only pick up a new env var on the
// *next* deploy, which is exactly what the "⚠️ Naya deploy trigger
// karo" line already in these replies is warning about. Turning that
// warning into a one-tap button closes the loop instead of making the
// user go find the deploy command themselves.
//
// Deliberately NOT wired up for Render: RENDER_SET_ENV's PUT already
// triggers an automatic redeploy as a side effect of the API call
// itself (see executor.py's RENDER_SET_ENV — the reply already says so)
// — adding a manual deploy button there would just queue a redundant
// second deploy right after the automatic one.
function appendPostEnvSetDeployAction(bubbleRef, platform, target) {
  if (!bubbleRef || !target) return;
  if (platform === 'vercel') {
    appendDeployAction(bubbleRef, `Deploy ${target} now →`, `deploy ${target} to vercel`);
  } else if (platform === 'netlify') {
    appendDeployAction(bubbleRef, `Deploy ${target} now →`, `deploy netlify site ${target}`);
  }
}

// Shared button-builder behind both shortcuts above — same visual
// treatment (post-upload-actions/post-upload-deploy-btn classes) either
// way, just a different label/command sentence.
function appendDeployAction(bubbleRef, label, commandSentence) {
  const { bubble } = bubbleRef;
  const actions = document.createElement('div');
  actions.className = 'post-upload-actions';

  const deployBtn = document.createElement('button');
  deployBtn.className = 'post-upload-deploy-btn';
  deployBtn.textContent = label;
  deployBtn.onclick = () => {
    deployBtn.disabled = true;
    resendMessage(commandSentence);
  };

  actions.appendChild(deployBtn);
  bubble.appendChild(actions);
}

// ── COPY / RETRY buttons under a message ──
// `retryFn` is only meaningful for user messages (re-sends the same text);
// agent messages only get a copy button.
// Clipboard write with a fallback for contexts where navigator.clipboard
// isn't available (older in-app webviews, non-HTTPS local testing, etc.)
// — uses a hidden textarea + document.execCommand as a last resort so the
// Copy button still works there instead of silently failing.
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) { /* fall through to legacy path */ }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

function addMessageActions(wrap, bubble, role, plainText, actionClass, retryFn) {
  const actions = document.createElement('div');
  actions.className = 'msg-actions';

  const copyBtn = document.createElement('button');
  copyBtn.className = 'msg-action-btn copy';
  copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg> Copy`;
  copyBtn.onclick = async () => {
    await copyText(plainText);
    vibrate(8);
    copyBtn.classList.add('copied');
    copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg> Copied`;
    setTimeout(() => {
      copyBtn.classList.remove('copied');
      copyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg> Copy`;
    }, 1500);
  };
  actions.appendChild(copyBtn);

  if (role === 'user' && retryFn) {
    const retryBtn = document.createElement('button');
    retryBtn.className = 'msg-action-btn retry';
    retryBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4v6h6M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg> Retry`;
    retryBtn.onclick = () => { vibrate(10); retryFn(); };
    actions.appendChild(retryBtn);
  } else if (role === 'agent' && actionClass === 'error' && retryFn) {
    const retryBtn = document.createElement('button');
    retryBtn.className = 'msg-action-btn retry';
    retryBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4v6h6M23 20v-6h-6"/><path d="M20.49 9A9 9 0 005.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 013.51 15"/></svg> Retry`;
    retryBtn.onclick = () => { vibrate(10); retryFn(); };
    actions.appendChild(retryBtn);
  }

  wrap.appendChild(actions);
}

// Re-sends a previously-sent user message through the normal pipeline.
function resendMessage(text) {
  const input = document.getElementById('userInput');
  input.value = text;
  sendMsg();
}

function vibrate(pattern) {
  try {
    if (appSettings.haptics !== false && navigator.vibrate) navigator.vibrate(pattern);
  } catch (e) { /* not supported — silently ignore */ }
}

const CONFIRM_ACTION_STATUS = {
  DELETE_REPO: 'Repo delete kar raha hu…',
  DELETE_FILE: 'File delete kar raha hu…',
  VERCEL_DELETE_PROJECT: 'Vercel project delete kar raha hu…',
  NETLIFY_DELETE_SITE: 'Netlify site delete kar raha hu…',
  RENDER_DELETE_SERVICE: 'Render service delete kar raha hu…',
  VERCEL_ROLLBACK: 'Vercel deployment rollback kar raha hu…',
  MERGE_PR: 'PR merge kar raha hu…',
  CLOSE_PR: 'PR close kar raha hu…',
  BULK_DELETE_FILES: 'Files delete kar raha hu…',
  BULK_DELETE_REPOS: 'Repos delete kar raha hu…',
  BULK_DELETE_VERCEL_PROJECTS: 'Vercel projects delete kar raha hu…',
  BULK_DELETE_NETLIFY_SITES: 'Netlify sites delete kar raha hu…',
  BULK_DELETE_RENDER_SERVICES: 'Render services delete kar raha hu…',
};

// ── CONFIRMED DESTRUCTIVE ACTION ──
async function runConfirmedAction(confirmData, yesBtn, noBtn) {
  yesBtn.disabled = true;
  noBtn.disabled = true;
  yesBtn.textContent = confirmData.pending_command === 'MERGE_PR' ? 'Merge ho raha hai...' : confirmData.pending_command === 'CLOSE_PR' ? 'Close ho raha hai...' : confirmData.confirm_verb === 'run' ? 'Chal raha hai...' : 'Delete ho raha hai...';

  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(CONFIRM_ACTION_STATUS[confirmData.pending_command] || (confirmData.confirm_verb === 'run' ? 'Plan chala raha hu…' : 'Delete kar raha hu…'));
  typing.classList.add('show');
  scrollToBottom();

  // Bulk ops (multi-select delete etc.) were built and confirmed via
  // /api/bulk-action, not /chat — the confirm token itself works the
  // same way either endpoint, but the confirmed-replay call has to hit
  // the endpoint that knows the op (delete_files/delete_repos/etc.),
  // since /chat's replay path only recognizes single-item commands.
  const endpoint = confirmData.bulk_op ? '/api/bulk-action' : '/chat';
  const payload = confirmData.bulk_op
    ? { op: confirmData.bulk_op, confirmed: true, pending_command: confirmData.pending_command,
        pending_value: confirmData.pending_value, confirm_token: confirmData.confirm_token }
    : { confirmed: true, pending_command: confirmData.pending_command,
        pending_value: confirmData.pending_value, confirm_token: confirmData.confirm_token };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    typing.classList.remove('show');
    setPendingUsage(data && data.usage);

    const cls = actionColorFor(data.action);
    addMessage('agent', data.reply, cls, null, data.action);
    history.push({ role: 'assistant', content: data.reply });
  } catch (err) {
    typing.classList.remove('show');
    addMessage('agent', '❌ Server se connect nahi ho paya. Page refresh karo.', 'error');
  }
}

// ── PROVIDER ICONS ──
// Real brand SVG marks (replacing the old emoji placeholders),
// used both in the Connected Apps drawer rows and in the small provider
// badges appended to agent message labels below.
const PROVIDER_ICONS = {
  github: '<svg viewBox="0 0 16 16" fill="#1B1F23" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M8 0C3.58 0 0 3.58 0 8C0 11.54 2.29 14.53 5.47 15.59C5.87 15.66 6.02 15.42 6.02 15.21C6.02 15.02 6.01 14.39 6.01 13.72C4 14.09 3.48 13.23 3.32 12.78C3.23 12.55 2.84 11.84 2.5 11.65C2.22 11.5 1.82 11.13 2.49 11.12C3.12 11.11 3.57 11.7 3.72 11.94C4.44 13.15 5.59 12.81 6.05 12.6C6.12 12.08 6.33 11.73 6.56 11.53C4.78 11.33 2.92 10.64 2.92 7.58C2.92 6.71 3.23 5.99 3.74 5.43C3.66 5.23 3.38 4.41 3.82 3.31C3.82 3.31 4.49 3.1 6.02 4.13C6.66 3.95 7.34 3.86 8.02 3.86C8.7 3.86 9.38 3.95 10.02 4.13C11.55 3.09 12.22 3.31 12.22 3.31C12.66 4.41 12.38 5.23 12.3 5.43C12.81 5.99 13.12 6.7 13.12 7.58C13.12 10.65 11.25 11.33 9.47 11.53C9.76 11.78 10.01 12.26 10.01 13.01C10.01 14.08 10 14.94 10 15.21C10 15.42 10.15 15.67 10.55 15.59C13.71 14.53 16 11.53 16 8C16 3.58 12.42 0 8 0Z"/></svg>',
  vercel: '<svg viewBox="0 0 256 222" fill="#000000" xmlns="http://www.w3.org/2000/svg"><polygon points="128 0 256 221.705 0 221.705"/></svg>',
  netlify: '<svg viewBox="0 0 554 554" xmlns="http://www.w3.org/2000/svg"><path d="M0 0 C182.82 0 365.64 0 554 0 C554 182.82 554 365.64 554 554 C371.18 554 188.36 554 0 554 C0 371.18 0 188.36 0 0 Z" fill="#FEFEFE"/><path d="M0 0 C0.67 -0.005 1.35 -0.009 2.04 -0.014 C4.31 -0.026 6.57 -0.017 8.83 -0.007 C10.46 -0.011 12.08 -0.017 13.7 -0.023 C18.11 -0.037 22.51 -0.032 26.92 -0.022 C31.53 -0.014 36.13 -0.021 40.74 -0.026 C48.48 -0.032 56.22 -0.024 63.95 -0.01 C72.9 0.006 81.86 0.001 90.81 -0.016 C98.49 -0.029 106.17 -0.031 113.84 -0.023 C118.43 -0.019 123.02 -0.018 127.61 -0.028 C131.93 -0.037 136.24 -0.031 140.55 -0.013 C142.14 -0.009 143.73 -0.01 145.31 -0.017 C147.47 -0.025 149.63 -0.015 151.79 0 C153 0.001 154.21 0.002 155.46 0.003 C158.4 0.381 158.4 0.381 160.28 1.784 C161.7 3.822 161.78 5.057 161.78 7.529 C161.79 8.36 161.8 9.191 161.81 10.047 C161.8 11.388 161.8 11.388 161.79 12.756 C161.8 14.137 161.8 14.137 161.8 15.546 C161.8 17.493 161.8 19.44 161.79 21.387 C161.77 24.37 161.79 27.351 161.81 30.334 C161.8 32.225 161.8 34.115 161.79 36.006 C161.8 36.9 161.81 37.794 161.81 38.714 C161.8 39.961 161.8 39.961 161.78 41.233 C161.78 41.963 161.78 42.693 161.78 43.446 C161.26 46.065 160.54 46.787 158.4 48.381 C155.46 48.758 155.46 48.758 151.79 48.762 C151.12 48.767 150.44 48.771 149.75 48.776 C147.48 48.788 145.22 48.779 142.96 48.769 C141.33 48.773 139.71 48.779 138.09 48.785 C133.69 48.799 129.28 48.793 124.87 48.784 C120.26 48.776 115.66 48.783 111.05 48.788 C103.31 48.794 95.58 48.786 87.84 48.772 C78.89 48.756 69.93 48.761 60.98 48.778 C53.3 48.791 45.63 48.793 37.95 48.785 C33.36 48.781 28.77 48.78 24.18 48.79 C19.86 48.798 15.55 48.793 11.24 48.775 C9.65 48.771 8.07 48.772 6.48 48.779 C4.32 48.787 2.16 48.777 0 48.762 C-1.21 48.761 -2.42 48.76 -3.67 48.758 C-6.6 48.381 -6.6 48.381 -8.49 46.978 C-9.91 44.94 -9.98 43.705 -9.99 41.233 C-10 40.402 -10.01 39.571 -10.02 38.714 C-10.02 37.821 -10.01 36.927 -10 36.006 C-10.01 35.085 -10.01 34.164 -10.01 33.215 C-10.01 31.269 -10.01 29.322 -10 27.375 C-9.98 24.392 -10 21.411 -10.01 18.428 C-10.01 16.537 -10.01 14.647 -10 12.756 C-10.01 11.862 -10.02 10.968 -10.02 10.047 C-10.01 9.216 -10 8.386 -9.99 7.529 C-9.99 6.799 -9.99 6.069 -9.99 5.316 C-8.91 -0.141 -4.81 0.004 0 0 Z" fill="#05BDBA" transform="translate(382.6,252.6)"/><path d="M0 0 C0.67 -0.005 1.35 -0.009 2.04 -0.014 C4.31 -0.026 6.57 -0.017 8.83 -0.007 C10.46 -0.011 12.08 -0.017 13.7 -0.023 C18.11 -0.037 22.51 -0.032 26.92 -0.022 C31.53 -0.014 36.13 -0.021 40.74 -0.026 C48.48 -0.032 56.22 -0.024 63.95 -0.01 C72.9 0.006 81.86 0.001 90.81 -0.016 C98.49 -0.029 106.17 -0.031 113.84 -0.023 C118.43 -0.019 123.02 -0.018 127.61 -0.028 C131.93 -0.037 136.24 -0.031 140.55 -0.013 C142.14 -0.009 143.73 -0.01 145.31 -0.017 C147.47 -0.025 149.63 -0.015 151.79 0 C153 0.001 154.21 0.002 155.46 0.003 C158.4 0.381 158.4 0.381 160.28 1.784 C161.7 3.822 161.78 5.057 161.78 7.529 C161.79 8.36 161.8 9.191 161.81 10.047 C161.8 11.388 161.8 11.388 161.79 12.756 C161.8 14.137 161.8 14.137 161.8 15.546 C161.8 17.493 161.8 19.44 161.79 21.387 C161.77 24.37 161.79 27.351 161.81 30.334 C161.8 32.225 161.8 34.115 161.79 36.006 C161.8 36.9 161.81 37.794 161.81 38.714 C161.8 39.961 161.8 39.961 161.78 41.233 C161.78 41.963 161.78 42.693 161.78 43.446 C161.26 46.065 160.54 46.787 158.4 48.381 C155.46 48.758 155.46 48.758 151.79 48.762 C151.12 48.767 150.44 48.771 149.75 48.776 C147.48 48.788 145.22 48.779 142.96 48.769 C141.33 48.773 139.71 48.779 138.09 48.785 C133.69 48.799 129.28 48.793 124.87 48.784 C120.26 48.776 115.66 48.783 111.05 48.788 C103.31 48.794 95.58 48.786 87.84 48.772 C78.89 48.756 69.93 48.761 60.98 48.778 C53.3 48.791 45.63 48.793 37.95 48.785 C33.36 48.781 28.77 48.78 24.18 48.79 C19.86 48.798 15.55 48.793 11.24 48.775 C9.65 48.771 8.07 48.772 6.48 48.779 C4.32 48.787 2.16 48.777 0 48.762 C-1.21 48.761 -2.42 48.76 -3.67 48.758 C-6.6 48.381 -6.6 48.381 -8.49 46.978 C-9.91 44.94 -9.98 43.705 -9.99 41.233 C-10 40.402 -10.01 39.571 -10.02 38.714 C-10.02 37.821 -10.01 36.927 -10 36.006 C-10.01 35.085 -10.01 34.164 -10.01 33.215 C-10.01 31.269 -10.01 29.322 -10 27.375 C-9.98 24.392 -10 21.411 -10.01 18.428 C-10.01 16.537 -10.01 14.647 -10 12.756 C-10.01 11.862 -10.02 10.968 -10.02 10.047 C-10.01 9.216 -10 8.386 -9.99 7.529 C-9.99 6.799 -9.99 6.069 -9.99 5.316 C-8.91 -0.141 -4.81 0.004 0 0 Z" fill="#05BDBA" transform="translate(19.6,252.6)"/><path d="M0 0 C0.83 -0.009 1.66 -0.019 2.52 -0.029 C3.41 -0.023 4.31 -0.017 5.23 -0.01 C6.15 -0.013 7.07 -0.016 8.02 -0.019 C9.96 -0.021 11.91 -0.015 13.86 -0.003 C16.84 0.013 19.82 -0.003 22.8 -0.022 C24.7 -0.02 26.59 -0.016 28.48 -0.01 C29.37 -0.016 30.26 -0.022 31.19 -0.029 C32.43 -0.014 32.43 -0.014 33.7 0 C34.8 0.004 34.8 0.004 35.92 0.007 C38.48 0.512 39.25 1.338 40.85 3.388 C41.23 5.686 41.23 5.686 41.23 8.436 C41.25 10.001 41.25 10.001 41.26 11.597 C41.25 12.741 41.25 13.885 41.24 15.064 C41.25 16.269 41.25 17.474 41.26 18.716 C41.27 22.022 41.26 25.327 41.25 28.633 C41.25 32.091 41.25 35.549 41.26 39.007 C41.26 44.814 41.26 50.621 41.24 56.428 C41.23 63.144 41.23 69.86 41.25 76.576 C41.26 82.34 41.26 88.104 41.26 93.868 C41.25 97.311 41.25 100.755 41.26 104.198 C41.27 108.037 41.26 111.874 41.24 115.712 C41.25 116.856 41.25 118 41.26 119.179 C41.25 120.222 41.24 121.265 41.23 122.34 C41.23 123.248 41.23 124.156 41.23 125.091 C40.78 127.84 40.05 128.726 37.85 130.388 C35.92 130.769 35.92 130.769 33.7 130.776 C32.46 130.791 32.46 130.791 31.19 130.805 C30.29 130.799 29.4 130.793 28.48 130.787 C27.1 130.791 27.1 130.791 25.69 130.795 C23.74 130.797 21.79 130.792 19.85 130.779 C16.86 130.763 13.88 130.779 10.9 130.798 C9.01 130.796 7.12 130.793 5.23 130.787 C4.33 130.793 3.44 130.799 2.52 130.805 C1.69 130.796 0.86 130.786 0 130.776 C-0.73 130.774 -1.46 130.772 -2.21 130.769 C-4.78 130.264 -5.54 129.438 -7.15 127.388 C-7.53 125.091 -7.53 125.091 -7.53 122.34 C-7.54 121.297 -7.55 120.254 -7.56 119.179 C-7.55 118.035 -7.54 116.891 -7.54 115.712 C-7.54 114.507 -7.55 113.302 -7.55 112.061 C-7.56 108.755 -7.56 105.449 -7.55 102.144 C-7.54 98.686 -7.55 95.228 -7.56 91.77 C-7.56 85.963 -7.55 80.155 -7.54 74.348 C-7.52 67.632 -7.53 60.916 -7.55 54.2 C-7.56 48.436 -7.56 42.673 -7.55 36.909 C-7.55 33.465 -7.55 30.022 -7.56 26.578 C-7.57 22.74 -7.55 18.902 -7.54 15.064 C-7.54 13.92 -7.55 12.776 -7.56 11.597 C-7.55 10.554 -7.54 9.511 -7.53 8.436 C-7.53 7.529 -7.53 6.621 -7.53 5.686 C-6.79 1.216 -4.25 0.014 0 0 Z" fill="#06BDBA" transform="translate(260.15,372.61)"/><path d="M0 0 C4.34 -0.074 8.68 -0.129 13.02 -0.165 C14.5 -0.18 15.98 -0.2 17.45 -0.226 C19.58 -0.263 21.7 -0.28 23.83 -0.293 C25.74 -0.317 25.74 -0.317 27.7 -0.341 C31.27 0.028 32.6 0.371 35 3 C38.9 11.588 39.28 22.51 36.24 31.419 C31.38 41.534 21.87 49.718 13.88 57.438 C13.37 57.925 12.87 58.413 12.35 58.916 C8.95 62.223 5.49 65.469 1.99 68.684 C1.08 69.526 0.17 70.368 -0.76 71.236 C-1.63 71.998 -2.49 72.76 -3.37 73.545 C-4.12 74.215 -4.87 74.885 -5.65 75.576 C-8.67 77.404 -10.52 77.442 -14 77 C-15.78 75.977 -15.78 75.977 -17.25 74.525 C-17.81 73.984 -18.37 73.442 -18.95 72.885 C-19.53 72.291 -20.11 71.698 -20.71 71.086 C-21.32 70.479 -21.94 69.871 -22.57 69.246 C-23.86 67.96 -25.14 66.667 -26.42 65.367 C-28.37 63.381 -30.35 61.43 -32.34 59.48 C-33.59 58.226 -34.84 56.969 -36.09 55.711 C-36.98 54.839 -36.98 54.839 -37.88 53.949 C-38.7 53.109 -38.7 53.109 -39.52 52.251 C-40.24 51.525 -40.24 51.525 -40.98 50.785 C-42.54 48.052 -42.39 46.089 -42 43 C-40.45 40.735 -40.45 40.735 -38.25 38.587 C-37.43 37.773 -36.62 36.959 -35.77 36.12 C-34.88 35.261 -33.99 34.401 -33.07 33.516 C-32.16 32.619 -31.25 31.722 -30.32 30.798 C-27.9 28.42 -25.48 26.057 -23.05 23.699 C-19.63 20.367 -16.23 17.011 -12.82 13.659 C-11.01 11.876 -9.19 10.098 -7.36 8.324 C-6.13 7.122 -6.13 7.122 -4.88 5.896 C-3.79 4.837 -3.79 4.837 -2.68 3.757 C-0.92 2.092 -0.92 2.092 0 0 Z" fill="#06BDBA" transform="translate(180,339)"/><path d="M0 0 C5.9 1.389 9.46 5.153 13.81 9.227 C14.75 10.111 15.7 10.994 16.67 11.904 C18.67 13.787 20.65 15.689 22.62 17.599 C24.62 19.528 26.65 21.402 28.73 23.241 C47 39.418 47 39.418 48.17 51.89 C49.26 70.389 49.26 70.389 45.03 76.188 C37.99 81.326 25.07 80.055 16.62 78.841 C5.61 76.606 -2.16 66.408 -9.27 58.351 C-11.14 56.276 -13.07 54.274 -15.02 52.27 C-17.35 49.86 -19.64 47.415 -21.93 44.966 C-22.78 44.061 -23.62 43.157 -24.49 42.225 C-27.76 38.548 -30.02 35.991 -31.16 31.157 C-29.97 26.716 -27.86 24.447 -24.62 21.286 C-24.04 20.697 -23.46 20.107 -22.86 19.5 C-21.62 18.262 -20.38 17.033 -19.13 15.812 C-17.22 13.944 -15.36 12.041 -13.49 10.132 C-12.29 8.931 -11.08 7.732 -9.87 6.536 C-9.32 5.967 -8.76 5.399 -8.19 4.813 C-5.48 2.208 -3.69 0.985 0 0 Z" fill="#06BDBA" transform="translate(168.28,137.12)"/></svg>',
  render: '<svg viewBox="0 0 554 554" xmlns="http://www.w3.org/2000/svg"><path d="M0 0 C182.82 0 365.64 0 554 0 C554 182.82 554 365.64 554 554 C371.18 554 188.36 554 0 554 C0 371.18 0 188.36 0 0 Z" fill="#000000"/><path d="M0 0 C42.57 0 85.14 0 129 0 C129 182.82 129 365.64 129 554 C37.59 554 -53.82 554 -148 554 C-148.1 517.84 -148.21 481.69 -148.31 444.44 C-148.36 433.04 -148.4 421.64 -148.45 409.89 C-148.47 395.93 -148.47 395.93 -148.48 389.38 C-148.48 384.83 -148.5 380.28 -148.53 375.72 C-148.56 369.9 -148.57 364.08 -148.57 358.26 C-148.57 356.13 -148.58 354 -148.6 351.87 C-148.79 330.16 -143.68 313.43 -128.33 297.27 C-111.19 280.56 -93.48 276.56 -70.33 276.56 C-68.32 276.55 -66.31 276.53 -64.3 276.52 C-59.02 276.48 -53.75 276.46 -48.47 276.45 C-40.05 276.42 -31.62 276.38 -23.2 276.33 C-20.28 276.31 -17.36 276.31 -14.44 276.3 C25.01 276.15 59.8 262.77 88 235 C88.9 234.13 89.8 233.27 90.73 232.38 C115.72 206.96 127.57 170.56 127.42 135.47 C127.19 125.02 125.51 115.12 123 105 C122.82 104.24 122.64 103.49 122.45 102.7 C117.57 82.83 107.3 64.49 94 49 C93.28 48.16 92.56 47.31 91.81 46.44 C73.21 25.22 48.33 10.65 20.94 4.31 C20.02 4.1 19.09 3.88 18.14 3.66 C12.11 2.32 6.16 1.47 0 1 C0 0.67 0 0.34 0 0 Z" fill="#FEFEFE" transform="translate(425,0)"/><path d="M0 0 C132.99 0 265.98 0 403 0 C403 0.33 403 0.66 403 1 C401.91 1.16 400.82 1.32 399.7 1.48 C369.66 6.04 343.05 16.49 321 38 C319.84 38.93 318.68 39.84 317.5 40.75 C295.15 59.84 283.46 91.53 279.13 119.63 C274.61 148.32 264.08 175.4 247 199 C246.58 199.59 246.16 200.17 245.73 200.77 C224.81 229.64 194.93 254.21 161 266 C160.27 266.26 159.53 266.51 158.78 266.77 C115.12 281.67 63.91 282.35 21.85 261.96 C18.99 260.52 16.13 259.07 13.31 257.54 C9.74 255.65 7.07 254.44 3 255 C1.36 256.64 1.87 258.51 1.86 260.78 C1.86 261.82 1.85 262.86 1.84 263.93 C1.84 265.09 1.84 266.24 1.84 267.43 C1.84 268.65 1.83 269.87 1.83 271.12 C1.81 274.52 1.81 277.91 1.8 281.31 C1.79 284.97 1.78 288.62 1.76 292.28 C1.74 298.62 1.72 304.96 1.71 311.29 C1.69 320.46 1.66 329.62 1.63 338.79 C1.58 353.66 1.54 368.53 1.5 383.39 C1.46 397.84 1.42 412.29 1.37 426.74 C1.37 427.63 1.37 428.52 1.36 429.43 C1.35 433.9 1.34 438.36 1.32 442.82 C1.21 479.88 1.1 516.94 1 554 C0.67 554 0.34 554 0 554 C0 371.18 0 188.36 0 0 Z" fill="#FEFEFE" transform="translate(0,0)"/></svg>',
  ai: '<svg viewBox="0 0 24 24" fill="#059669" xmlns="http://www.w3.org/2000/svg"><path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9L12 2zM19 14l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9L19 14z"/></svg>',
};

// ── PROVIDER BADGE ──
// Maps an action string to a small icon + name tag (e.g. GitHub / Vercel
// mark) so a result is recognizable at a glance without reading the whole
// bubble — same icons already used elsewhere (Connected Apps rows).
const PROVIDER_BADGES = {
  create_repo: 'github', delete_repo: 'github',
  create_file: 'github', update_file: 'github', delete_file: 'github',
  list_repos: 'github', list_files: 'github', read_file: 'github', repo_info: 'github',
  check_status: 'github', pr_created: 'github',
  invitations: 'github', invite_accepted: 'github', invite_declined: 'github', list_shared_repos: 'github',
  collab_list: 'github', collab_invite: 'github', collab_remove: 'github', collab_cancel_invite: 'github',
  vercel_list: 'vercel', vercel_import: 'vercel', vercel_deploy: 'vercel',
  vercel_deploy_pending: 'vercel', vercel_delete_project: 'vercel',
  vercel_env: 'vercel', vercel_env_set: 'vercel',
  netlify_list: 'netlify', netlify_site_info: 'netlify', netlify_delete_site: 'netlify',
  netlify_env: 'netlify', netlify_env_set: 'netlify', netlify_deploy: 'netlify',
  render_list: 'render', render_create_service: 'render', render_delete_service: 'render',
  render_env: 'render', render_env_update: 'render', render_deploy: 'render',
};
const PROVIDER_NAMES = { github: 'GitHub', vercel: 'Vercel', netlify: 'Netlify', render: 'Render' };
// Builds the small pill HTML (icon + name) for a provider key, used by
// both the hardcoded spots and the config-driven ones.
function providerBadgeHtml(key) {
  if (!key || !PROVIDER_ICONS[key]) return '';
  return `<span class="provider-badge-icon">${PROVIDER_ICONS[key]}</span>${PROVIDER_NAMES[key]}`;
}

// ══════════════════════════════════════════════════════════════════
// TASK-AWARE LOADING STATUS
// The typing indicator used to always say "Sochte hue..." regardless of
// what was actually happening, which felt like a black box even for
// simple, fast commands. This guesses a short, specific status phrase
// from the outgoing message text — same intent vocabulary as
// PROVIDER_BADGES/actionColorFor above — and swaps it into the
// #think-text span. It's a client-side guess (not fed by the server's
// actual regex parser), so it's deliberately generic enough to stay
// truthful even if the guess is imprecise: "Repo dhoondh raha hu" is
// accurate whether the backend resolves it via regex or the AI fallback.
// Falls back to the original "Sochte hue..." for anything unmatched
// (free-form/AI-fallback requests, where there's no fast local guess).
// ══════════════════════════════════════════════════════════════════
const STATUS_PATTERNS = [
  { re: /\bdelete\b.*\brepo|\brepo\b.*\b(delete|uda|hata)/i, text: 'Repo delete kar raha hu…' },
  { re: /\b(create|bana|naya)\b.*\brepo/i, text: 'Naya repo bana raha hu…' },
  { re: /\blist\b.*\brepo|\bsare\b.*\brepo|\bmere\b.*\brepo/i, text: 'Repos fetch kar raha hu…' },
  { re: /\binfo\b.*\brepo|\brepo\b.*\binfo/i, text: 'Repo details laa raha hu…' },
  { re: /\blist\b.*\bfiles?\b|\bfiles?\b.*\bin\b/i, text: 'Files list kar raha hu…' },
  { re: /\bread\b.*\bfile|\bpadh/i, text: 'File padh raha hu…' },
  { re: /\bdelete\b.*\bfile|\bfile\b.*\b(delete|uda|hata)/i, text: 'File delete kar raha hu…' },
  { re: /\b(edit|update|badal)\b.*\bfile/i, text: 'File update kar raha hu…' },
  { re: /\b(create|bana|naya)\b.*\bfile/i, text: 'File bana raha hu…' },
  { re: /\bimport\b.*\bvercel|\bvercel\b.*\bimport/i, text: 'Vercel pe import kar raha hu…' },
  { re: /\bdeploy\b.*\bvercel/i, text: 'Vercel pe deploy kar raha hu…' },
  { re: /\bdelete\b.*\bvercel/i, text: 'Vercel project delete kar raha hu…' },
  { re: /\bvercel\b.*\benv|\benv\b.*\bvercel/i, text: 'Vercel env vars check kar raha hu…' },
  { re: /\blist\b.*\bvercel/i, text: 'Vercel projects fetch kar raha hu…' },
  { re: /\bnetlify\b.*\bsite|\bsite\b.*\bnetlify/i, text: 'Netlify se baat kar raha hu…' },
  { re: /\bnetlify/i, text: 'Netlify se baat kar raha hu…' },
  { re: /\bdeploy\b.*\brender|\brender\b.*\bdeploy/i, text: 'Render deploy trigger kar raha hu…' },
  { re: /\brender\b.*\bdelete|\bdelete\b.*\brender/i, text: 'Render service delete kar raha hu…' },
  { re: /\b(create|bana|naya)\b.*\brender\b.*\bservice/i, text: 'Render service bana raha hu…' },
  { re: /\brender/i, text: 'Render se baat kar raha hu…' },
];

function guessStatusText(userMessage) {
  const msg = (userMessage || '').toLowerCase();
  for (const p of STATUS_PATTERNS) {
    if (p.re.test(msg)) return p.text;
  }
  return 'Sochte hue…';
}

function setThinkingStatus(text) {
  const el = document.getElementById('think-text');
  if (el) el.textContent = text || 'Sochte hue…';
}

function providerBadgeFor(action) {
  return PROVIDER_BADGES[action] || null;
}

function actionColorFor(action) {
  const actionColors = {
    create_repo: 'success', delete_repo: 'success',
    create_file: 'success', update_file: 'success', delete_file: 'success',
    list_repos: 'info', list_files: 'info', read_file: 'info', repo_info: 'info',
    check_status: 'info',
    invitations: 'info', list_shared_repos: 'info', collab_list: 'info',
    invite_accepted: 'success', invite_declined: 'success',
    collab_invite: 'success', collab_remove: 'success', collab_cancel_invite: 'success',
    vercel_list: 'info', vercel_import: 'success', vercel_deploy: 'success',
    vercel_deploy_pending: 'warning', vercel_delete_project: 'success',
    vercel_env: 'info', vercel_env_set: 'success',
    vercel_rollback: 'success', vercel_deployments: 'info',
    netlify_list: 'info', netlify_site_info: 'info', netlify_delete_site: 'success',
    netlify_env: 'info', netlify_env_set: 'success', netlify_deploy: 'success',
    render_list: 'info', render_create_service: 'success', render_delete_service: 'success',
    render_env: 'info', render_env_update: 'success', render_deploy: 'success',
    confirm_required: 'warning', auth_required: 'warning', ai_setup_required: 'warning',
    vercel_auth_required: 'warning', netlify_auth_required: 'warning', render_auth_required: 'warning',
    plan_done: 'success', plan_failed: 'warning',
    error: 'error', warning: 'warning', message: ''
  };
  return actionColors[action] || '';
}

function scrollToBottom(force) {
  const area = document.getElementById('scroll-area');
  // Respect the "auto-scroll" setting for automatic calls (e.g. after every
  // new message), but always honor an explicit user tap on the FAB itself.
  if (!force && appSettings.autoscroll === false) return;
  requestAnimationFrame(() => {
    area.scrollTop = area.scrollHeight;
    updateScrollFab();
  });
}

function updateScrollFab() {
  const area = document.getElementById('scroll-area');
  const fab = document.getElementById('scroll-fab');
  if (!area || !fab) return;
  const distanceFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
  const shouldShow = distanceFromBottom > 240;
  fab.classList.toggle('show', shouldShow);
  if (!shouldShow) fab.classList.remove('has-new');
}

document.addEventListener('DOMContentLoaded', () => {
  const area = document.getElementById('scroll-area');
  if (area) area.addEventListener('scroll', updateScrollFab);
  initDragDrop();
});

// ══════════════════════════════════════════════════════════════════
// FULL-SCREEN DRAG & DROP
// Listens on the whole document so a file can be dropped anywhere in
// the app, not just a specific target. dragenter/dragleave use a
// counter because those events fire on every child element the
// cursor crosses — without it the overlay flickers on/off as the
// pointer moves over nested elements during a drag.
// A single dropped .zip routes to the zip pipeline (matches the clip
// menu's "Upload zip" behavior); anything else (one or more files,
// or a dropped folder via webkitGetAsEntry) goes through the regular
// multi-file upload pipeline.
// ══════════════════════════════════════════════════════════════════
let dragCounter = 0;

function initDragDrop() {
  const overlay = document.getElementById('dropzone-overlay');
  if (!overlay) return;

  document.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragCounter++;
    overlay.classList.add('show');
  });

  document.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
  });

  document.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer) return;
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) overlay.classList.remove('show');
  });

  document.addEventListener('drop', async (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragCounter = 0;
    overlay.classList.remove('show');

    const files = await filesFromDataTransfer(e.dataTransfer);
    if (!files.length) return;

    stageFiles(files, 'auto');
  });

  // Dropping outside the window entirely (e.g. onto another app) never
  // fires 'drop' on our document — reset the counter/overlay on
  // window blur as a safety net so it can't get stuck open.
  window.addEventListener('blur', () => { dragCounter = 0; overlay.classList.remove('show'); });
}

// Resolves dropped items to a flat File[] list, walking folders
// recursively via the (Chromium/WebKit) FileSystem entry API when
// available so a dropped folder behaves like the folder picker
// (relativePath preserved for nested-path uploads). Falls back to
// dataTransfer.files directly on browsers without entry support.
function filesFromDataTransfer(dataTransfer) {
  const items = dataTransfer.items;
  if (!items || !items.length || !items[0].webkitGetAsEntry) {
    return Promise.resolve(Array.from(dataTransfer.files || []));
  }

  const entries = Array.from(items)
    .map(it => it.webkitGetAsEntry && it.webkitGetAsEntry())
    .filter(Boolean);
  if (!entries.length) return Promise.resolve(Array.from(dataTransfer.files || []));

  const out = [];
  function readEntry(entry, prefix) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file(file => {
          if (prefix) {
            try { Object.defineProperty(file, 'webkitRelativePath', { value: prefix + file.name }); } catch (_) {}
          }
          out.push(file);
          resolve();
        }, () => resolve());
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readBatch = () => {
          reader.readEntries(async (children) => {
            if (!children.length) { resolve(); return; }
            await Promise.all(children.map(c => readEntry(c, prefix + entry.name + '/')));
            readBatch(); // readEntries may not return everything in one call
          }, () => resolve());
        };
        readBatch();
      } else {
        resolve();
      }
    });
  }

  return Promise.all(entries.map(en => readEntry(en, ''))).then(() => out);
}

// ── SEND ──
async function sendMsg(opts = {}) {
  if (isLoading) return;
  if (!opts || typeof opts !== 'object' || typeof opts.preventDefault === 'function') opts = {};

  const input = document.getElementById('userInput');
  const fromInput = opts.text === undefined;
  const typed = (fromInput ? input.value : String(opts.text)).trim();
  let msg = typed;
  let msgDisplay = null;
  const ctxRepo = (opts.context && typeof opts.context.repo === 'string') ? opts.context.repo : '';

  // Tray me files/paste hain: ya to upload-flow/task-card khulega (null), ya inline message banega.
  if (fromInput && pendingAtts.length) {
    const prepared = await prepareAttachmentSend(typed);
    if (!prepared) return;
    msg = prepared.msg;
    msgDisplay = prepared.display;
  }
  if (!msg) return;

  // Mobile keyboards only reopen on a real user gesture — calling
  // .focus() after an `await` (i.e. once the response comes back) is a
  // *programmatic* focus with no gesture behind it, so most mobile
  // browsers move the cursor back into the field but keep the keyboard
  // hidden, forcing a manual tap to type again. Remembering whether the
  // field was actually focused (keyboard likely open) at send-time lets
  // the `finally` block below skip the no-op refocus when it wouldn't
  // bring the keyboard back anyway, and keeps it for desktop/hardware-
  // keyboard users where refocusing is still the right call.
  const wasInputFocused = document.activeElement === input;

  isLoading = true;
  userCancelled = false;
  if (fromInput) {
    input.value = '';
    autoResize(input);
  }
  hideSuggestions();
  setSendBtnState(true);

  // silentUser: "file + task" flow me user ka message (chips ke saath) pehle hi chat me dikh chuka hai
  if (!opts.silentUser) addMessage('user', msg, '', null, null, msgDisplay);
  history.push({ role: 'user', content: msg });

  const typing = document.getElementById('typing-indicator');
  setThinkingStatus(guessStatusText(msg));
  typing.classList.add('show');
  scrollToBottom();

  const controller = new AbortController();
  activeController = controller;

  try {
    const res = await fetch('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: msg,
        history: history.slice(0, -1),
        ...(ctxRepo ? { context: { repo: ctxRepo } } : {})
      }),
      signal: controller.signal
    });

    const data = await res.json();
    typing.classList.remove('show');
    setPendingUsage(data && data.usage);

    // Invite accept/decline ke baad menu badge ka count refresh
    if (data && (data.action === 'invite_accepted' || data.action === 'invite_declined')) {
      refreshPendingInvites();
    }

    if (data.action === 'confirm_required') {
      addMessage('agent', data.reply, 'warning', {
        pending_command: data.pending_command,
        pending_value: data.pending_value,
        confirm_token: data.confirm_token,
        confirm_verb: data.confirm_verb
      });
      return;
    }

    // ── RICH BUBBLES: list_files / read_file / code_generate / list_repos /
    // vercel_list / netlify_list / render_list → structured DOM widgets
    // instead of a plain text block. buildRichBubbleNode() (single source
    // of truth, shared with the page-load restore path) decides whether
    // this action has a widget; falls through to the normal text bubble
    // below if not, or if the underlying array is missing/empty (server
    // already sends a friendly "koi X nahi mila" reply for the empty case).
    {
      const richNode = buildRichBubbleNode(data);
      if (richNode) {
        const es = document.getElementById('empty-state');
        if (es) es.style.display = 'none';
        const messages = document.getElementById('messages');
        const wrap = document.createElement('div');
        wrap.className = 'msg-wrap agent';
        const label = document.createElement('div');
        label.className = 'msg-label';
        label.textContent = 'Agent';
        const richUsage = takePendingUsage();
        const badgeKey = richBubbleBadgeFor(data);
        if (badgeKey) {
          const badge = document.createElement('span');
          badge.className = 'provider-badge';
          badge.innerHTML = providerBadgeHtml(badgeKey);
          label.appendChild(badge);
        }
        const richUb = buildUsageBadge(richUsage);
        if (richUb) label.appendChild(richUb);
        const bubble = document.createElement('div');
        bubble.className = 'msg-bubble info';
        bubble.appendChild(richNode);
        wrap.appendChild(label);
        wrap.appendChild(bubble);
        messages.appendChild(wrap);
        // Persist the full structured payload (items/repos/projects/etc),
        // not just the plain-text reply — this is what makes the card
        // survive a page refresh instead of degrading to a text bubble.
        saveChatEntry({
          role: 'agent', content: data.reply, actionClass: 'info', ts: Date.now(),
          usage: richUsage || undefined,
          action: data.action, repo: data.repo, path: data.path,
          items: data.items, repos: data.repos, projects: data.projects,
          sites: data.sites, services: data.services,
          // read_file's raw (unwrapped, un-fenced) file text — needed so
          // the preview/full-screen viewer can re-render correctly after
          // a page refresh instead of falling back to the markdown-fenced
          // `reply` string, which would show fence markers as if they
          // were file content.
          fileContent: data.action === 'read_file' ? data.content : undefined,
          // code_generate's per-file before/after pairs — needed so the
          // diff bubble survives a page refresh instead of degrading to
          // the plain-text reply (which only lists filenames, not diffs).
          files: data.action === 'code_generate' ? data.files : undefined,
          repo_link: data.action === 'code_generate' ? data.repo_link : undefined,
          branch: data.action === 'code_generate' ? data.branch : undefined,
          pr_url: data.action === 'code_generate' ? data.pr_url : undefined,
          direct_commit: data.action === 'code_generate' ? data.direct_commit : undefined,
          // Structured single-item payloads (repo info, site info, env
          // var lists, deployment list) — same "reply stays the text
          // fallback" pattern as everything else above, so these cards
          // survive a page refresh too instead of degrading to plain text.
          project_name: data.project_name, site_name: data.site_name, service_id: data.service_id,
          deployments: data.deployments, repo_info: data.repo_info, site_info: data.site_info,
          env_vars: data.env_vars,
          // GITHUB_CHECK_STATUS's check-runs summary — same survive-a-
          // refresh reasoning as repo_info/site_info above.
          ref: data.action === 'check_status' ? data.ref : undefined,
          checks_summary: data.action === 'check_status' ? data.checks_summary : undefined,
        });
        history.push({ role: 'assistant', content: data.reply });
        scrollToBottom();
        return;
      }
    }

    // ── AUTH: session expired / not connected mid-conversation ──
    if (data.action === 'auth_required') {
      addMessage('agent', data.reply, 'warning');
      showLoginGate();
      return;
    }

    // ── VERCEL AUTH: not connected, or token expired/revoked ──
    if (data.action === 'vercel_auth_required') {
      addMessage('agent', data.reply, 'warning');
      showVercelModal();
      return;
    }

    // ── NETLIFY AUTH: not connected, or token expired/revoked ──
    if (data.action === 'netlify_auth_required') {
      addMessage('agent', data.reply, 'warning');
      showNetlifyModal();
      return;
    }

    // ── RENDER AUTH: not connected, or token expired/revoked ──
    if (data.action === 'render_auth_required') {
      addMessage('agent', data.reply, 'warning');
      showRenderModal();
      return;
    }

    // ── AI SETUP: koi AI key / model set nahi → AI Gateway kholo ──
    if (data.action === 'ai_setup_required') {
      addMessage('agent', data.reply, 'warning');
      showAIModal();
      return;
    }

    // ── LIVE DEPLOY TERMINAL: Vercel deploy triggered → slide-up build
    // logs instead of just a text bubble. Still posts the normal chat
    // bubble too (so the reply is in history/scrollback either way), then
    // opens the terminal on top of it. 'vercel_deploy_pending' means the
    // 25s synchronous poll on the server timed out while still BUILDING —
    // the terminal keeps polling client-side past that point.
    if ((data.action === 'vercel_deploy' || data.action === 'vercel_deploy_pending') && data.deployment_id) {
      const cls = actionColorFor(data.action);
      addMessage('agent', data.reply, cls, null, data.action);
      history.push({ role: 'assistant', content: data.reply });
      openDeployTerminal(data.deployment_id, data.project_name || '');
      return;
    }

    const cls = actionColorFor(data.action);
    const msgRef = addMessage('agent', data.reply, cls, null, data.action);
    if (data.action === 'create_repo' && data.repo) {
      appendPostRepoCreateActions(msgRef, data.repo);
    } else if (data.action === 'vercel_import' && data.project_name) {
      // Mirrors the post-upload shortcut, just the other direction: right
      // after a repo is imported, offer to trigger the actual deploy too
      // (import alone only queues Vercel's automatic initial build — see
      // executor.py's VERCEL_IMPORT_REPO reply).
      appendDeployAction(msgRef, `Deploy ${data.project_name} to Vercel →`, `deploy ${data.project_name} to vercel`);
    } else if (data.action === 'vercel_env_set' && data.project_name) {
      appendPostEnvSetDeployAction(msgRef, 'vercel', data.project_name);
    } else if (data.action === 'netlify_env_set' && data.site_name) {
      appendPostEnvSetDeployAction(msgRef, 'netlify', data.site_name);
    }
    history.push({ role: 'assistant', content: data.reply });

  } catch (err) {
    typing.classList.remove('show');
    if (userCancelled || err.name === 'AbortError') {
      addMessage('agent', '⏹️ Rok diya. Kuch aur poochna hai?', '');
    } else {
      addMessage('agent', '❌ Server se connect nahi ho paya. Page refresh karo.', 'error');
    }
  } finally {
    isLoading = false;
    userCancelled = false;
    activeController = null;
    setSendBtnState(false);
    // See the comment above wasInputFocused: only refocus if the field
    // was genuinely focused (soft keyboard open) when send happened, and
    // do it on the next frame — still not a "real" gesture, but this at
    // least avoids yanking focus back onto a field the user had already
    // moved away from (e.g. tapped a confirm button, opened the drawer)
    // while the request was in flight, which was its own small bug.
    if (wasInputFocused) {
      requestAnimationFrame(() => input.focus());
    }
  }
}

function setSendBtnState(loading) {
  const btn = document.getElementById('sendBtn');
  const sendIcon = document.getElementById('sendIcon');
  const stopIcon = document.getElementById('stopIcon');
  btn.disabled = false; // stays clickable in both states — click means Stop while loading
  btn.classList.toggle('stopping', loading);
  btn.title = loading ? 'Rokne ke liye tap karo' : 'Bhejo';
  sendIcon.style.display = loading ? 'none' : 'block';
  stopIcon.style.display = loading ? 'block' : 'none';
}

function handleSendBtnClick() {
  vibrate(10);
  if (isLoading) {
    stopActiveRequest();
  } else {
    sendMsg();
  }
}

function stopActiveRequest() {
  if (activeController) {
    userCancelled = true;
    activeController.abort();
  }
}

// ── CLEAR CHAT ──
function confirmClearChat() {
  // If the user has turned off "confirm before clearing" in Settings, just
  // clear the active session instantly instead of showing the prompt.
  if (appSettings.confirmClear === false) {
    clearSavedChat();
    renderActiveChatIntoView();
    return;
  }

  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';

  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble warning';
  bubble.innerHTML = 'Is chat ki history clear kar du? Ye sirf is device se hatega, GitHub/Vercel/Netlify pe kuch nahi hoga.';

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';

  const yesBtn = document.createElement('button');
  yesBtn.className = 'confirm-btn danger';
  yesBtn.textContent = 'Haan, Clear Karo';
  yesBtn.onclick = () => {
    clearSavedChat();
    renderActiveChatIntoView();
  };

  const noBtn = document.createElement('button');
  noBtn.className = 'confirm-btn cancel';
  noBtn.textContent = 'Cancel';
  noBtn.onclick = () => {
    yesBtn.disabled = true;
    noBtn.disabled = true;
  };

  actions.appendChild(yesBtn);
  actions.appendChild(noBtn);
  bubble.appendChild(actions);
  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
}

// ══════════════════════════════════════════════════════════════════
// HAMBURGER DRAWER — open/close, populated with chat history (above),
// connected apps, and settings (below).
// ══════════════════════════════════════════════════════════════════
function openDrawer() {
  vibrate(8);
  document.getElementById('drawer').classList.add('show');
  document.getElementById('drawer-overlay').classList.add('show');
  renderDrawerProfile();
  renderChatHistoryList();
  renderAppsList();
}

function closeDrawer() {
  document.getElementById('drawer').classList.remove('show');
  document.getElementById('drawer-overlay').classList.remove('show');
}

// ══════════════════════════════════════════════════════════════════
// LIVE DEPLOY TERMINAL
// Slide-up drawer that polls /api/vercel/deploy-events every ~2.5s while
// a Vercel deployment is in progress, instead of leaving the chat stuck
// on "Sochte hue...". Opened automatically whenever a /chat response
// comes back with action 'vercel_deploy' or 'vercel_deploy_pending' and
// a deployment_id. Manual close (X button or overlay tap) just hides the
// panel and stops polling — it doesn't cancel the actual Vercel build.
// ══════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════
// INLINE DEPLOY LOG CARD
// Used to be a fixed slide-up drawer covering most of the screen; now
// it's a normal rich agent-message card appended straight into the chat
// thread (same insertion pattern as buildRichBubbleNode's other cards),
// so a live Vercel build shows up like any other agent response instead
// of taking over the screen. Only used for the 'vercel_deploy_pending'
// case (server's own 25s synchronous poll timed out while still
// building) — a deploy that already finished synchronously just gets
// its normal text/success bubble, no card needed.
// ══════════════════════════════════════════════════════════════════
let deployTerminalPollTimer = null;
let deployTerminalSince = 0;
let deployTerminalActive = false;
let deployTerminalConsecutiveErrors = 0;
let deployTerminalPollCount = 0;

// Safety caps so a bad deployment_id (e.g. one that 404s forever) or a
// persistent network failure can't leave this polling silently forever
// in the background: a fixed number of consecutive network-error retries
// (with linear backoff), and a hard ceiling on total polls regardless of
// state (covers "state never leaves UNKNOWN" — that's also not in
// VERCEL_TERMINAL_STATES so `done` would never naturally become true).
const DEPLOY_POLL_MAX_CONSECUTIVE_ERRORS = 5;
const DEPLOY_POLL_MAX_TOTAL_POLLS = 240; // ~ safety ceiling regardless of interval/backoff

// Heuristic for coloring a log line as an error in the card — Vercel's
// build output doesn't tag lines with a severity, so this matches on the
// same keywords a developer would visually scan for in a real terminal.
const DEPLOY_ERROR_LINE_RE = /\b(error|failed|exception|traceback|fatal|cannot find module|enoent|npm err!)\b/i;

// Holds references to the currently-live card's elements so the poll
// loop (a single global loop, same as before — only one deploy is
// tracked live at a time) can update them without re-querying the DOM
// by ID every tick. Only one card is ever "live" at once: opening a new
// one clears the previous poll loop first (same guard as before).
let liveDeployCard = null;

function buildDeployLogCard(deploymentId, projectName) {
  const card = document.createElement('div');
  card.className = 'deploy-log-card';

  const header = document.createElement('div');
  header.className = 'deploy-log-header';
  const dot = document.createElement('div');
  dot.className = 'deploy-log-dot';
  const title = document.createElement('div');
  title.className = 'deploy-log-title';
  title.textContent = 'Deploying' + (projectName ? ` — ${projectName}` : '');
  const sub = document.createElement('div');
  sub.className = 'deploy-log-title-sub';
  sub.textContent = 'Vercel · live build logs';
  title.appendChild(sub);
  header.appendChild(dot);
  header.appendChild(title);

  const body = document.createElement('div');
  body.className = 'deploy-log-body';
  body.innerHTML = '<div class="deploy-log-empty">Connecting to Vercel…</div>';

  const aiBlock = document.createElement('div');
  aiBlock.className = 'deploy-log-ai';
  const aiHead = document.createElement('div');
  aiHead.className = 'deploy-log-ai-head';
  aiHead.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.4 7.2H22l-6 4.6 2.3 7.2-6.3-4.6-6.3 4.6 2.3-7.2-6-4.6h7.6z"/></svg> AI ne error dekha';
  const aiBody = document.createElement('div');
  aiBody.className = 'deploy-log-ai-body';
  aiBody.innerHTML = '<span class="deploy-log-ai-loading">Analyze ho raha hai…</span>';
  aiBlock.appendChild(aiHead);
  aiBlock.appendChild(aiBody);

  const footer = document.createElement('div');
  footer.className = 'deploy-log-footer';
  const status = document.createElement('div');
  status.className = 'deploy-log-status';
  status.textContent = 'Build chal raha hai…';
  const link = document.createElement('a');
  link.className = 'deploy-log-link';
  link.href = '#';
  link.target = '_blank';
  link.rel = 'noopener';
  link.style.display = 'none';
  link.textContent = 'Live URL kholo →';
  footer.appendChild(status);
  footer.appendChild(link);

  card.appendChild(header);
  card.appendChild(body);
  card.appendChild(aiBlock);
  card.appendChild(footer);

  return { card, dot, body, aiBlock, aiBody, status, link };
}

function openDeployTerminal(deploymentId, projectName) {
  // A previous deployment's poll loop may still have a pending setTimeout
  // if this is called again before that one reached a terminal state
  // (e.g. user redeploys while the last card was still live). Without
  // this, the old timer fires later with the OLD deploymentId still in
  // its closure and both loops write into the same card DOM concurrently.
  // Clearing it here guarantees only one loop is ever in flight.
  if (deployTerminalPollTimer) {
    clearTimeout(deployTerminalPollTimer);
    deployTerminalPollTimer = null;
  }

  deployTerminalActive = true;
  deployTerminalSince = 0;
  deployTerminalConsecutiveErrors = 0;
  deployTerminalPollCount = 0;
  errorAnalysisRequested = false;

  const refs = buildDeployLogCard(deploymentId, projectName);
  liveDeployCard = refs;

  const es = document.getElementById('empty-state');
  if (es) es.style.display = 'none';
  const messages = document.getElementById('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap agent';
  const label = document.createElement('div');
  label.className = 'msg-label';
  label.textContent = 'Agent';
  const badge = document.createElement('span');
  badge.className = 'provider-badge';
  badge.innerHTML = providerBadgeHtml('vercel');
  label.appendChild(badge);
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble info';
  bubble.appendChild(refs.card);
  wrap.appendChild(label);
  wrap.appendChild(bubble);
  messages.appendChild(wrap);
  scrollToBottom();
  vibrate(8);

  pollDeployEvents(deploymentId);
}

// Ends the poll loop and shows a clear "give up" state, instead of the
// loop just silently stopping — a stuck "Building…" card with polling
// quietly dead in the background (or, before this fix, quietly running
// forever) is worse than a message that says "we're not sure, check
// Vercel directly."
function stopDeployPollingWithMessage(text) {
  deployTerminalActive = false;
  if (deployTerminalPollTimer) {
    clearTimeout(deployTerminalPollTimer);
    deployTerminalPollTimer = null;
  }
  if (liveDeployCard) {
    liveDeployCard.card.classList.add('state-error');
    liveDeployCard.status.textContent = text;
    liveDeployCard.status.className = 'deploy-log-status is-error';
  }
  appendDeployLogLine(text, true);
}

async function pollDeployEvents(deploymentId) {
  if (!deployTerminalActive || !liveDeployCard) return;

  deployTerminalPollCount++;
  if (deployTerminalPollCount > DEPLOY_POLL_MAX_TOTAL_POLLS) {
    stopDeployPollingWithMessage('⏱️ Bahut der ho gayi status confirm karne me. Vercel dashboard pe seedha check karo.');
    return;
  }

  const { card, body, status, link } = liveDeployCard;

  try {
    const url = `/api/vercel/deploy-events?deployment_id=${encodeURIComponent(deploymentId)}&since=${deployTerminalSince}`;
    const res = await fetch(url);

    if (res.status === 401) {
      appendDeployLogLine('Session/Vercel connection expired.', true);
      status.textContent = 'Connection expired';
      status.className = 'deploy-log-status is-error';
      card.classList.add('state-error');
      deployTerminalActive = false;
      return;
    }

    if (!res.ok) {
      // Non-401 HTTP error (500, etc.) — treat like a network hiccup:
      // retry with the same backoff/cap as a thrown fetch error, rather
      // than trying to read a body that may not be the expected shape.
      throw new Error(`HTTP ${res.status}`);
    }

    const data = await res.json();
    deployTerminalConsecutiveErrors = 0; // reset on any successful, well-formed response

    const emptyPlaceholder = body.querySelector('.deploy-log-empty');
    if (emptyPlaceholder && data.lines && data.lines.length) emptyPlaceholder.remove();

    (data.lines || []).forEach(line => appendDeployLogLine(line, DEPLOY_ERROR_LINE_RE.test(line)));
    if (typeof data.since === 'number') deployTerminalSince = data.since;

    if (data.state === 'READY') {
      card.classList.add('state-ready');
      status.textContent = '✓ Deployment live';
      status.className = 'deploy-log-status is-ready';
      if (data.live_url) {
        link.href = data.live_url;
        link.style.display = '';
      }
    } else if (data.state === 'ERROR' || data.state === 'CANCELED') {
      card.classList.add('state-error');
      status.textContent = data.error_message || 'Build fail ho gaya';
      status.className = 'deploy-log-status is-error';
      if (data.error_message) appendDeployLogLine(data.error_message, true);
      if (data.state === 'ERROR') requestErrorAnalysis(data.error_message);
    } else {
      status.textContent = `Building… (${data.state || 'BUILDING'})`;
    }

    if (data.done) {
      deployTerminalPollTimer = null;
      // A fast build can reach a terminal state (READY/ERROR/CANCELED)
      // without ever streaming a single build-log line — Vercel's events
      // API can lag behind or simply have nothing to report for a build
      // that finished in a couple seconds. Without this, "Connecting to
      // Vercel…" was left sitting in the log body forever even though the
      // footer above it already said "Deployment live", which read as
      // stuck/broken. If nothing ever arrived, swap the placeholder for a
      // clear final line instead of leaving stale connecting-text behind.
      const stillEmpty = body.querySelector('.deploy-log-empty');
      if (stillEmpty) {
        stillEmpty.textContent = data.state === 'READY'
          ? 'Build itni jaldi complete hui ki koi log line stream nahi hui.'
          : 'Koi build log nahi mili.';
      }
      return; // terminal state reached — stop polling, leave card as-is in the thread
    }
  } catch (err) {
    deployTerminalConsecutiveErrors++;
    if (deployTerminalConsecutiveErrors >= DEPLOY_POLL_MAX_CONSECUTIVE_ERRORS) {
      stopDeployPollingWithMessage('❌ Log stream se baar-baar connect nahi ho paya. Ruk gaya — Vercel dashboard pe check karo.');
      return;
    }
    appendDeployLogLine(`Log stream se connect nahi ho paya, retry ho raha hai… (${deployTerminalConsecutiveErrors}/${DEPLOY_POLL_MAX_CONSECUTIVE_ERRORS})`, false);
  }

  // Linear backoff on consecutive network errors (2.5s → 5s → 7.5s...)
  // instead of hammering a struggling connection/endpoint every 2.5s
  // regardless of how many attempts have already failed.
  const interval = 2500 + (deployTerminalConsecutiveErrors * 2500);
  deployTerminalPollTimer = setTimeout(() => pollDeployEvents(deploymentId), interval);
}

// AI error troubleshooting — fires once per failed deployment. Collects the
// error-highlighted lines currently in the log DOM (cheap, avoids a second
// server round-trip to re-fetch them) and sends them + the error_message to
// the backend for a short diagnosis, rendered in the card's AI block.
let errorAnalysisRequested = false;

function requestErrorAnalysis(errorMessage) {
  if (errorAnalysisRequested || !liveDeployCard) return;
  errorAnalysisRequested = true;

  const { body, aiBlock, aiBody } = liveDeployCard;
  aiBlock.classList.add('show');
  aiBody.innerHTML = '<span class="deploy-log-ai-loading">Analyze ho raha hai…</span>';

  const allLines = Array.from(body.querySelectorAll('.deploy-log-line')).map(el => el.textContent);

  fetch('/api/vercel/analyze-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lines: allLines, error_message: errorMessage || '' }),
  })
    .then(res => res.json())
    .then(data => {
      if (data.suggestion) {
        aiBody.textContent = data.suggestion;
      } else {
        aiBlock.classList.remove('show');
      }
    })
    .catch(() => { aiBlock.classList.remove('show'); });
}

function appendDeployLogLine(text, isError) {
  if (!liveDeployCard) return;
  const body = liveDeployCard.body;
  const line = document.createElement('div');
  line.className = 'deploy-log-line' + (isError ? ' is-error' : '');
  line.textContent = text;
  if (isError) {
    // Tap an error line to copy the exact stack-trace text — quicker than
    // trying to select monospace text by hand on a small screen.
    line.title = 'Tap to copy';
    line.onclick = () => {
      navigator.clipboard?.writeText(text).catch(() => {});
      vibrate(6);
    };
  }
  const wasNearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  body.appendChild(line);
  if (wasNearBottom) body.scrollTop = body.scrollHeight;
  // The card lives inside the normal chat scroll area now (it didn't
  // before, as a fixed overlay) — keep the thread scrolled down as log
  // lines stream in, same as any other growing agent message would.
  scrollToBottom();
}

function renderDrawerProfile() {
  const avatarEl = document.getElementById('drawer-avatar');
  const nameEl = document.getElementById('drawer-name');
  const subEl = document.getElementById('drawer-sub');
  if (!authedUser) {
    avatarEl.textContent = '?';
    nameEl.textContent = 'Not connected';
    subEl.textContent = '';
    return;
  }
  if (authedUser.avatar_url) {
    avatarEl.innerHTML = `<img src="${escHtml(authedUser.avatar_url)}" alt="" />`;
  } else {
    avatarEl.textContent = (authedUser.login || '?').charAt(0).toUpperCase();
  }
  nameEl.textContent = '@' + authedUser.login;
  const connectedCount = 1 + (authedUser.vercelConnected ? 1 : 0) + (authedUser.netlifyConnected ? 1 : 0) + (authedUser.renderConnected ? 1 : 0) + (authedUser.aiConnected ? 1 : 0);
  subEl.textContent = `${connectedCount} app${connectedCount === 1 ? '' : 's'} connected`;
}

// ── CONNECTED APPS LIST ──
// Adapted for our per-user OAuth/token model: this reflects authedUser's
// REAL connection state (from /api/me), with working Connect/Disconnect
// buttons wired to the same flows as the header user-menu — it's just a
// second, more discoverable place to reach them. GitHub is always-on
// (it's required to be logged in at all), so it has no toggle.
function renderAppsList() {
  const list = document.getElementById('apps-list');
  if (!list) return;
  list.innerHTML = '';

  const apps = [
    {
      key: 'github', name: 'GitHub', icon: PROVIDER_ICONS.github,
      connected: !!authedUser,
      sub: authedUser ? `@${authedUser.login}` : 'Not connected',
      alwaysOn: true,
    },
    {
      key: 'vercel', name: 'Vercel', icon: PROVIDER_ICONS.vercel,
      connected: !!(authedUser && authedUser.vercelConnected),
      sub: authedUser && authedUser.vercelConnected ? `@${authedUser.vercelUsername || 'connected'}` : 'Not connected',
      onConnect: () => { closeDrawer(); showVercelModal(); },
      onDisconnect: () => { closeDrawer(); confirmDisconnectVercel(); },
    },
    {
      key: 'netlify', name: 'Netlify', icon: PROVIDER_ICONS.netlify,
      connected: !!(authedUser && authedUser.netlifyConnected),
      sub: authedUser && authedUser.netlifyConnected ? (authedUser.netlifyEmail || 'connected') : 'Not connected',
      onConnect: () => { closeDrawer(); showNetlifyModal(); },
      onDisconnect: () => { closeDrawer(); confirmDisconnectNetlify(); },
    },
    {
      key: 'render', name: 'Render', icon: PROVIDER_ICONS.render,
      connected: !!(authedUser && authedUser.renderConnected),
      sub: authedUser && authedUser.renderConnected ? (authedUser.renderEmail || 'connected') : 'Not connected',
      onConnect: () => { closeDrawer(); showRenderModal(); },
      onDisconnect: () => { closeDrawer(); confirmDisconnectRender(); },
    },
    {
      key: 'ai', name: 'AI Gateway', icon: PROVIDER_ICONS.ai,
      connected: !!(authedUser && authedUser.aiConnected),
      sub: authedUser && authedUser.aiConnected
        ? `${aiProviderLabel(authedUser.aiProvider)} · ${authedUser.aiModel}`
        : 'Not set up',
      manage: true,
      onManage: () => { closeDrawer(); showAIModal(); },
    },
  ];

  apps.forEach(app => {
    const row = document.createElement('div');
    row.className = 'app-row';

    const icon = document.createElement('div');
    icon.className = 'app-icon';
    icon.innerHTML = app.icon;

    const info = document.createElement('div');
    info.className = 'app-info';
    const name = document.createElement('div');
    name.className = 'app-name';
    name.textContent = app.name;
    const status = document.createElement('div');
    status.className = 'app-status ' + (app.connected ? 'on' : 'off');
    status.textContent = app.sub;
    info.appendChild(name);
    info.appendChild(status);

    row.appendChild(icon);
    row.appendChild(info);

    if (app.alwaysOn) {
      const badge = document.createElement('button');
      badge.className = 'app-action-btn always-on';
      badge.textContent = '✓';
      badge.disabled = true;
      row.appendChild(badge);
    } else if (app.manage) {
      const manageBtn = document.createElement('button');
      manageBtn.className = 'app-action-btn';
      manageBtn.textContent = app.connected ? 'Edit' : 'Setup';
      manageBtn.onclick = () => { vibrate(8); app.onManage(); };
      row.appendChild(manageBtn);
    } else {
      // Toggle ON → opens the connect modal (same flow as before — still
      // requires pasting/validating a real token server-side, the toggle
      // is just a friendlier affordance than a text button).
      // Toggle OFF while connected → routes through the existing confirm
      // dialog (confirmDisconnectVercel/Netlify/Render), which still asks
      // "are you sure?" before actually clearing anything. If the user
      // cancels there, the toggle snaps back to ON to reflect that nothing
      // changed.
      const toggle = document.createElement('div');
      toggle.className = 'toggle-switch' + (app.connected ? ' on' : '');
      toggle.innerHTML = '<div class="knob"></div>';
      toggle.onclick = () => {
        vibrate(8);
        if (app.connected) {
          toggle.classList.remove('on'); // optimistic; confirm flow re-adds it back if cancelled
          app.onDisconnect();
        } else {
          app.onConnect();
        }
      };
      row.appendChild(toggle);
    }

    list.appendChild(row);
  });
}

// ── SETTINGS PANEL ──
const SETTINGS_LIST = [
  { key: 'haptics', name: 'Haptics', sub: 'Vibration on taps and actions' },
  { key: 'autoscroll', name: 'Auto-scroll', sub: 'Jump to latest message automatically' },
  { key: 'confirmClear', name: 'Confirm before clearing', sub: 'Ask before clearing a chat\'s history' },
  { key: 'amoled', name: 'True black (AMOLED)', sub: 'Pitch-black theme — saves battery on OLED screens' },
];

function toggleSettingsPanel() {
  const btn = document.getElementById('settings-toggle-btn');
  const list = document.getElementById('settings-list');
  const isOpen = list.classList.contains('settings-open');
  if (isOpen) {
    list.classList.remove('settings-open');
    list.classList.add('settings-collapsed');
    btn.classList.remove('open');
  } else {
    renderSettingsList();
    list.classList.remove('settings-collapsed');
    list.classList.add('settings-open');
    btn.classList.add('open');
  }
}

function renderSettingsList() {
  const list = document.getElementById('settings-list');
  const inner = document.createElement('div');
  inner.className = 'settings-inner';

  SETTINGS_LIST.forEach(s => {
    const row = document.createElement('div');
    row.className = 'setting-row';

    const info = document.createElement('div');
    info.className = 'setting-info';
    const name = document.createElement('div');
    name.className = 'setting-name';
    name.textContent = s.name;
    const sub = document.createElement('div');
    sub.className = 'setting-sub';
    sub.textContent = s.sub;
    info.appendChild(name);
    info.appendChild(sub);

    const toggle = document.createElement('div');
    // Most settings here default to true (so "not explicitly false" reads
    // as on). amoled defaults to false, so it needs the opposite check —
    // otherwise a fresh/never-set value would incorrectly render as "on".
    const isOn = DEFAULT_SETTINGS[s.key] === false ? appSettings[s.key] === true : appSettings[s.key] !== false;
    toggle.className = 'toggle-switch' + (isOn ? ' on' : '');
    toggle.innerHTML = '<div class="knob"></div>';
    toggle.onclick = () => {
      appSettings[s.key] = !toggle.classList.contains('on');
      saveAppSettings();
      vibrate(8);
      toggle.classList.toggle('on');
      if (s.key === 'amoled') applyTheme();
    };

    row.appendChild(info);
    row.appendChild(toggle);
    inner.appendChild(row);
  });

  list.innerHTML = '';
  list.appendChild(inner);
}

// ══════════════════════════════════════════════════════════════════
// HEX LOADER — reusable canvas hexagon+orbiting-packets animation.
// Used in four places: the typing indicator (start/stop driven by
// #typing-indicator.show), the header brand mark, the empty-state
// emblem, and the login-gate emblem (the latter three run continuously
// as the app's idle mark, replacing the old static star icon).
// ══════════════════════════════════════════════════════════════════
function createHexLoader(canvasId, opts = {}) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !canvas.getContext) return null;
  const ctx = canvas.getContext('2d');

  const cssSize = opts.size || 30;
  const hexRadius = cssSize * (opts.hexRadiusRatio || 0.217);
  const orbitRadius = cssSize * (opts.orbitRadiusRatio || 0.417);
  const nodeCount = 3;
  const speed = opts.speed || 1;

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = cssSize * dpr;
  canvas.height = cssSize * dpr;
  ctx.scale(dpr, dpr);

  const cx = cssSize / 2, cy = cssSize / 2;
  const accent = opts.color || '#34d399';
  const accentRGB = opts.colorRGB || '246,180,0';
  const accentDim = `rgba(${accentRGB},0.28)`;

  function hexPoints(r, rotation = 0) {
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const a = rotation + (Math.PI / 3) * i - Math.PI / 2;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }

  function drawHex(r, rotation, strokeStyle, lineWidth, fillStyle) {
    const pts = hexPoints(r, rotation);
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    if (fillStyle) { ctx.fillStyle = fillStyle; ctx.fill(); }
    if (strokeStyle) { ctx.strokeStyle = strokeStyle; ctx.lineWidth = lineWidth; ctx.stroke(); }
  }

  let rafId = null;
  let running = false;
  const startTime = { t: 0 };

  function frame(now) {
    if (!running) return;
    if (!startTime.t) startTime.t = now;
    const elapsed = ((now - startTime.t) / 1000) * speed;

    ctx.clearRect(0, 0, cssSize, cssSize);

    const slowRot = elapsed * 0.35;
    drawHex(hexRadius, slowRot, accentDim, Math.max(1, cssSize * 0.037), null);

    const breathe = 0.55 + 0.45 * Math.sin(elapsed * 2.4);
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = (6 + breathe * 6) * (cssSize / 30);
    drawHex(hexRadius * 0.42, -slowRot * 1.3, null, 0, `rgba(${accentRGB},${0.35 + breathe * 0.35})`);
    ctx.restore();

    const cycleLen = 1.35;
    for (let i = 0; i < nodeCount; i++) {
      const angle = (Math.PI * 2 / nodeCount) * i - Math.PI / 2 + slowRot;
      const phase = ((elapsed / cycleLen) + i / nodeCount) % 1;
      const travel = phase * phase * (3 - 2 * phase);
      const r = orbitRadius * (1 - travel * 0.82);
      const px = cx + r * Math.cos(angle);
      const py = cy + r * Math.sin(angle);
      const alpha = phase < 0.85 ? 1 : (1 - phase) / 0.15;
      const size = (cssSize / 30) * (1.6 - travel * 0.6);

      ctx.beginPath();
      ctx.arc(px, py, Math.max(size, 0.4), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${accentRGB},${Math.max(alpha, 0) * 0.9})`;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 4 * (cssSize / 30);
      ctx.fill();

      const orbitX = cx + orbitRadius * Math.cos(angle);
      const orbitY = cy + orbitRadius * Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(orbitX, orbitY);
      ctx.lineTo(px, py);
      ctx.strokeStyle = `rgba(${accentRGB},${Math.max(alpha, 0) * 0.18})`;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.shadowBlur = 0;

    rafId = requestAnimationFrame(frame);
  }

  function start() {
    if (running) return;
    running = true;
    startTime.t = 0;
    rafId = requestAnimationFrame(frame);
  }
  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    ctx.clearRect(0, 0, cssSize, cssSize);
  }

  return { start, stop };
}

// Typing indicator: start/stop driven by #typing-indicator.show.
(function initThinkLoader() {
  const loader = createHexLoader('think-canvas', { size: 30 });
  if (!loader) return;

  const indicator = document.getElementById('typing-indicator');
  const observer = new MutationObserver(() => {
    if (indicator.classList.contains('show')) loader.start(); else loader.stop();
  });
  observer.observe(indicator, { attributes: true, attributeFilter: ['class'] });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) loader.stop();
    else if (indicator.classList.contains('show')) loader.start();
  });

  if (indicator.classList.contains('show')) loader.start();
})();

// Empty-state emblem + login-gate emblem: these run continuously as the
// app's idle mark (not a loading state), pausing only when the tab is
// backgrounded to save battery. The header brand mark is now a static
// logo image (set directly in index.html) — no canvas draw needed here.
(function initBrandLoaders() {
  const loaders = [
    createHexLoader('emblem-canvas', { size: 56, speed: 0.85 }),
    createHexLoader('login-emblem-canvas', { size: 30, speed: 0.85 }),
  ].filter(Boolean);
  if (!loaders.length) return;

  loaders.forEach(l => l.start());
  document.addEventListener('visibilitychange', () => {
    loaders.forEach(l => document.hidden ? l.stop() : l.start());
  });
})();

// ══════════════════════════════════════════════════════════════════
// AI GATEWAY — user apni AI key (Google AI Studio / OpenRouter) lagata hai,
// provider + model chunta hai. Backend: /api/ai-gateway/*. Keys server pe
// encrypted rehti hain; yahan sirf last-4 hint aati hai.
// ══════════════════════════════════════════════════════════════════
let aiState = { providers: [], keys: [], active_provider: null, models: {} };
let aiModelCache = {};

function aiProviderLabel(id) {
  const p = (aiState.providers || []).find(x => x.id === id);
  if (p) return p.label;
  return { google: 'Google AI Studio', openrouter: 'OpenRouter' }[id] || id || '';
}

function renderAIMenuState() {
  const item = document.getElementById('ai-menu-item');
  const label = document.getElementById('ai-menu-label');
  if (!item || !label || !authedUser) return;
  if (authedUser.aiConnected) {
    item.classList.add('connected');
    label.textContent = 'AI: ' + aiProviderLabel(authedUser.aiProvider) + ' ✓';
  } else {
    item.classList.remove('connected');
    label.textContent = 'Setup AI Gateway';
  }
  renderAppsList();
  renderDrawerProfile();
}

function onAIMenuClick() {
  document.getElementById('user-menu').classList.remove('show');
  showAIModal();
}

function aiShowError(msg) {
  const box = document.getElementById('ai-modal-error');
  if (!box) return;
  if (msg) { box.textContent = msg; box.classList.add('show'); }
  else { box.classList.remove('show'); }
}

async function loadAIState() {
  const res = await fetch('/api/ai-gateway', { credentials: 'same-origin' });
  if (!res.ok) throw new Error('state');
  aiState = await res.json();
}

// aiState se authedUser + menu/drawer sync
function syncAuthedAI() {
  if (!authedUser) return;
  const prov = aiState.active_provider;
  const model = prov ? (aiState.models || {})[prov] : null;
  const hasKey = !!prov && (aiState.keys || []).some(k => k.provider === prov);
  authedUser.aiConnected = !!(prov && model && hasKey);
  authedUser.aiProvider = prov || null;
  authedUser.aiModel = model || null;
  authedUser.aiKeyCount = (aiState.keys || []).length;
  renderAIMenuState();
}

async function showAIModal() {
  document.getElementById('ai-modal-overlay').classList.add('show');
  aiShowError('');
  aiModelCache = {};
  document.getElementById('ai-key-input').value = '';
  document.getElementById('ai-key-label').value = '';
  try {
    await loadAIState();
  } catch (e) {
    aiShowError('AI Gateway load nahi hua. Dubara try karo.');
  }
  renderAIModal();
}

function hideAIModal() {
  document.getElementById('ai-modal-overlay').classList.remove('show');
}

function renderAIModal() {
  const providers = aiState.providers || [];
  const keys = aiState.keys || [];

  // add-key provider select (ek baar bhar do)
  const addSel = document.getElementById('ai-add-provider');
  if (!addSel.options.length) {
    providers.forEach(p => {
      const o = document.createElement('option');
      o.value = p.id; o.textContent = p.label;
      addSel.appendChild(o);
    });
  }
  updateAIKeyLink();

  // saved keys
  const list = document.getElementById('ai-keys-list');
  list.innerHTML = '';
  if (!keys.length) {
    list.innerHTML = '<div class="ai-empty">Abhi koi key nahi. Neeche se add karo.</div>';
  } else {
    keys.forEach(k => {
      const row = document.createElement('div');
      row.className = 'ai-key-row';
      row.innerHTML =
        '<div class="ai-key-info"><div class="ai-key-prov">' + escHtml(aiProviderLabel(k.provider)) + '</div>' +
        '<div class="ai-key-hint">••••' + escHtml(k.hint || '') + (k.label ? ' · ' + escHtml(k.label) : '') + '</div></div>';
      const del = document.createElement('button');
      del.className = 'ai-key-del';
      del.title = 'Key hatao';
      del.textContent = '✕';
      del.onclick = () => deleteAIKey(Number(k.id));
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  // active model box — sirf un providers ke liye jinki key saved hai
  const withKeys = providers.filter(p => keys.some(k => k.provider === p.id));
  const box = document.getElementById('ai-active-box');
  if (!withKeys.length) { box.style.display = 'none'; return; }
  box.style.display = 'block';

  const provSel = document.getElementById('ai-active-provider');
  const keep = provSel.value;
  provSel.innerHTML = '';
  withKeys.forEach(p => {
    const o = document.createElement('option');
    o.value = p.id; o.textContent = p.label;
    provSel.appendChild(o);
  });
  const want = withKeys.some(p => p.id === keep) ? keep
    : (withKeys.some(p => p.id === aiState.active_provider) ? aiState.active_provider : withKeys[0].id);
  provSel.value = want;
  onAIActiveProviderChange();
}

function updateAIKeyLink() {
  const sel = document.getElementById('ai-add-provider');
  const link = document.getElementById('ai-key-link');
  const p = (aiState.providers || []).find(x => x.id === sel.value);
  if (p) {
    link.href = p.key_url;
    link.textContent = p.label + ' pe key banao →';
    document.getElementById('ai-key-input').placeholder = 'Paste API key (' + (p.key_hint || '') + ')';
  }
}

async function onAIActiveProviderChange() {
  const prov = document.getElementById('ai-active-provider').value;
  const sel = document.getElementById('ai-active-model');
  const custom = document.getElementById('ai-active-custom');
  custom.value = '';
  sel.innerHTML = '<option>Models load ho rahe hain…</option>';
  sel.disabled = true;

  let models = aiModelCache[prov];
  if (!models) {
    try {
      const res = await fetch('/api/ai-gateway/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ provider: prov }),
      });
      const data = await res.json();
      models = Array.isArray(data.models) ? data.models : [];
      if (!res.ok) aiShowError(data.reply || 'Models list load nahi hui. Custom model ID likh sakte ho.');
      aiModelCache[prov] = models;
    } catch (e) {
      models = [];
      aiShowError('Models list load nahi hui. Custom model ID likh sakte ho.');
    }
  }
  // dropdown ab ka provider badal chuka ho to purani response ignore
  if (document.getElementById('ai-active-provider').value !== prov) return;

  const saved = (aiState.models || {})[prov];
  const list = models.slice();
  if (saved && !list.includes(saved)) list.unshift(saved);
  sel.innerHTML = '';
  if (!list.length) {
    const o = document.createElement('option');
    o.value = ''; o.textContent = 'Koi model nahi mila — neeche custom ID likho';
    sel.appendChild(o);
  } else {
    list.forEach(id => {
      const o = document.createElement('option');
      o.value = id; o.textContent = id;
      sel.appendChild(o);
    });
    sel.value = saved && list.includes(saved) ? saved : list[0];
  }
  sel.disabled = false;
}

async function saveAIActive() {
  const prov = document.getElementById('ai-active-provider').value;
  const model = document.getElementById('ai-active-custom').value.trim() || document.getElementById('ai-active-model').value;
  const btn = document.getElementById('ai-active-save');
  aiShowError('');
  if (!prov || !model) { aiShowError('Pehle model chuno ya custom model ID likho.'); return; }

  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const res = await fetch('/api/ai-gateway/active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ provider: prov, model }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { aiShowError(data.reply || 'Save nahi hua. Dubara try karo.'); return; }
    aiState.active_provider = prov;
    aiState.models = Object.assign({}, aiState.models, { [prov]: model });
    syncAuthedAI();
    hideAIModal();
    addMessage('agent', '✅ AI Gateway set ho gaya: ' + aiProviderLabel(prov) + ' → ' + model + '. Ab AI features isi se chalenge.', 'success');
  } catch (e) {
    aiShowError('Server se connect nahi ho paya. Dubara try karo.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save model';
  }
}

async function submitAIKey() {
  const prov = document.getElementById('ai-add-provider').value;
  const key = document.getElementById('ai-key-input').value.trim();
  const label = document.getElementById('ai-key-label').value.trim();
  const btn = document.getElementById('ai-add-btn');
  aiShowError('');
  if (!key) { aiShowError('API key paste karo pehle.'); return; }

  btn.disabled = true;
  btn.textContent = 'Checking...';
  try {
    const res = await fetch('/api/ai-gateway/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ provider: prov, key, label }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { aiShowError(data.reply || 'Key add nahi hui. Check karke dubara try karo.'); return; }

    document.getElementById('ai-key-input').value = '';
    document.getElementById('ai-key-label').value = '';
    delete aiModelCache[prov]; // nayi key se model list refresh ho
    await loadAIState();
    syncAuthedAI();
    renderAIModal();
    // is provider ka model abhi set nahi → seedha model chunne pe le aao
    if (!(aiState.models || {})[prov]) {
      document.getElementById('ai-active-provider').value = prov;
      onAIActiveProviderChange();
      aiShowError('✅ Key add ho gayi. Ab upar model chuno aur Save model dabao.');
    }
  } catch (e) {
    aiShowError('Server se connect nahi ho paya. Dubara try karo.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Key add karo';
  }
}

async function deleteAIKey(id) {
  if (!confirm('Ye key hata du?')) return;
  aiShowError('');
  try {
    await fetch('/api/ai-gateway/keys?id=' + encodeURIComponent(id), { method: 'DELETE', credentials: 'same-origin' });
    aiModelCache = {};
    await loadAIState();
    syncAuthedAI();
    renderAIModal();
  } catch (e) {
    aiShowError('Key hata nahi payi. Dubara try karo.');
  }
}

// ── RESTORE ON LOAD ──
restoreChatOnLoad();
checkAuth();


// ═══════════════════════════════════════════════════════════════
// USAGE DASHBOARD — requests per minute / day / month, rules vs AI, free-limit meters
// Data: GET /api/usage (sirf counts/metadata; prompts kabhi store nahi hote)
// ═══════════════════════════════════════════════════════════════
const USAGE_LIMITS_KEY = 'ed_usage_limits_v1';
// Approx free-tier defaults — providers inhe badalte rehte hain, isliye editable (apne provider dashboard se verify karo)
const USAGE_DEFAULT_LIMITS = { google: { rpm: 10, rpd: 250 }, openrouter: { rpm: 20, rpd: 50 } };
const USAGE_PROVIDER_LABEL = { google: 'Google AI Studio', openrouter: 'OpenRouter' };

function loadUsageLimits() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(USAGE_LIMITS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
  const out = {};
  Object.keys(USAGE_DEFAULT_LIMITS).forEach(p => { out[p] = Object.assign({}, USAGE_DEFAULT_LIMITS[p], saved[p] || {}); });
  Object.keys(saved).forEach(p => { if (!out[p]) out[p] = saved[p]; });
  return out;
}
function saveUsageLimit(provider, field, value) {
  const all = loadUsageLimits();
  const n = Math.max(0, Math.floor(Number(value) || 0));
  all[provider] = Object.assign({}, all[provider] || {}, { [field]: n });
  try { localStorage.setItem(USAGE_LIMITS_KEY, JSON.stringify(all)); } catch (e) {}
  if (window.__lastUsageData) renderUsageDashboard(window.__lastUsageData);
}

function onUsageMenuClick() {
  const m = document.getElementById('user-menu');
  if (m) m.classList.remove('show');
  openUsageDashboard();
}

async function openUsageDashboard() {
  const overlay = document.getElementById('usage-overlay');
  const body = document.getElementById('usage-body');
  if (!overlay || !body) return;
  overlay.classList.add('show');
  body.innerHTML = '<div class="ud-loading">Load ho raha hai…</div>';
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const res = await fetch('/api/usage?tz=' + encodeURIComponent(tz), { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    window.__lastUsageData = data;
    renderUsageDashboard(data);
  } catch (e) {
    body.innerHTML = '<div class="ud-error">Usage data load nahi hua. Thodi der baad ↻ dabao.</div>';
  }
}

function closeUsageDashboard() {
  const overlay = document.getElementById('usage-overlay');
  if (overlay) overlay.classList.remove('show');
}

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeUsageDashboard(); });

function _udPct(part, whole) { return whole > 0 ? Math.round((part / whole) * 100) : 0; }

function _udChart(buckets, series, labelOf) {
  const max = Math.max(1, ...buckets.map(b => series.reduce((n, s) => n + (b[s.key] || 0), 0)));
  const cols = buckets.map(b => {
    const total = series.reduce((n, s) => n + (b[s.key] || 0), 0);
    const parts = series.map(s => {
      const h = ((b[s.key] || 0) / max) * 100;
      return h > 0 ? '<i class="' + s.cls + '" style="height:' + h.toFixed(1) + '%"></i>' : '';
    }).join('');
    const tip = labelOf(b) + ' — ' + series.map(s => s.name + ': ' + (b[s.key] || 0)).join(', ');
    return '<div class="col" title="' + escHtml(tip) + '">' + (total ? parts : '') + '</div>';
  }).join('');
  return '<div class="ud-chart">' + cols + '</div>';
}

function _udFillMinutes(rows) {
  const map = new Map(rows.map(r => [Math.floor(new Date(r.t).getTime() / 60000), r]));
  const nowMin = Math.floor(Date.now() / 60000);
  const out = [];
  for (let i = 59; i >= 0; i--) {
    const k = nowMin - i;
    const r = map.get(k) || {};
    out.push({ t: k * 60000, chats: r.chats || 0, calls: r.calls || 0 });
  }
  return out;
}

function _udFillDays(rows, tz) {
  const map = new Map(rows.map(r => [r.d, r]));
  const out = [];
  for (let i = 29; i >= 0; i--) {
    const dt = new Date(Date.now() - i * 86400000);
    let key;
    try { key = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt); }
    catch (e) { key = dt.toISOString().slice(0, 10); }
    const r = map.get(key) || {};
    out.push({ d: key, rules: r.rules || 0, hybrid: r.hybrid || 0, ai: r.ai || 0, calls: r.calls || 0 });
  }
  return out;
}

function _udMeter(label, used, limit, field, provider) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const cls = pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : '';
  return '<div class="ud-meter"><div class="ud-meter-row"><span>' + label + ': <b>' + used + '</b> / ' +
    '<input type="number" min="0" value="' + limit + '" onchange="saveUsageLimit(\'' + provider + '\',\'' + field + '\',this.value)" aria-label="' + label + ' limit"></span>' +
    '<span>' + (limit > 0 ? pct + '%' : 'limit set karo') + '</span></div>' +
    '<div class="ud-bar"><i class="' + cls + '" style="width:' + pct + '%"></i></div></div>';
}

function renderUsageDashboard(d) {
  const body = document.getElementById('usage-body');
  if (!body) return;
  const t = d.totals || {};
  const limits = loadUsageLimits();
  const tz = d.tz || 'UTC';

  const card = (k, v, s, cls) => '<div class="ud-card ' + (cls || '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') + '</div>';
  const split = (rules, hybrid, ai) => {
    const tot = rules + hybrid + ai;
    return '<div class="ud-stack">' +
      '<i class="c-rules" style="width:' + _udPct(rules, tot) + '%"></i>' +
      '<i class="c-hybrid" style="width:' + _udPct(hybrid, tot) + '%"></i>' +
      '<i class="c-ai" style="width:' + _udPct(ai, tot) + '%"></i></div>';
  };
  const legend = '<div class="ud-legend"><span><b class="c-rules"></b>Rules (0 AI)</span><span><b class="c-hybrid"></b>Rules + AI</span><span><b class="c-ai"></b>Sirf AI</span><span><b class="c-calls"></b>AI API calls</span></div>';

  let html = '';

  // ── Aaj / is mahine ──
  const block = (title, chats, rules, hybrid, ai, calls) =>
    '<div><div class="ud-section-title">' + title + '</div><div class="ud-cards">' +
    card('Total requests', chats, '') +
    card('⚡ Bina AI ke', rules, _udPct(rules, chats) + '% kaam rules se', 'good') +
    card('🤖 AI involved', hybrid + ai, hybrid + ' hybrid · ' + ai + ' pure AI', 'ai') +
    card('AI API calls', calls, 'provider ko gayi hui calls') + '</div>' +
    split(rules, hybrid, ai) + '</div>';
  html += block('Aaj', t.chats_today || 0, t.rules_today || 0, t.hybrid_today || 0, t.ai_today || 0, t.calls_today || 0);
  html += block('Is mahine', t.chats_month || 0, t.rules_month || 0, t.hybrid_month || 0, t.ai_month || 0, t.calls_month || 0);
  html += legend;

  // ── Live + peaks ──
  html += '<div><div class="ud-section-title">Requests per minute</div><div class="ud-cards">' +
    card('Abhi (last 1 min)', (t.chats_1m || 0) + ' req', (t.calls_1m || 0) + ' AI calls') +
    card('Peak / min (24h)', (d.peaks && d.peaks.chats_per_min) || 0, 'requests') +
    card('Peak AI / min (24h)', (d.peaks && d.peaks.calls_per_min) || 0, 'AI calls') + '</div></div>';

  // ── Free limit meters (provider-wise) ──
  const byProv = {};
  (d.models || []).forEach(m => {
    const p = m.provider || 'unknown';
    const o = byProv[p] || (byProv[p] = { calls_1m: 0, calls_today: 0, limited_today: 0 });
    o.calls_1m += m.calls_1m; o.calls_today += m.calls_today; o.limited_today += m.limited_today;
  });
  Object.keys(limits).forEach(p => { if (!byProv[p]) byProv[p] = { calls_1m: 0, calls_today: 0, limited_today: 0 }; });
  html += '<div><div class="ud-section-title">Free limit meters</div><div class="ud-two">';
  Object.keys(byProv).forEach(p => {
    const lim = limits[p] || { rpm: 0, rpd: 0 };
    const u = byProv[p];
    html += '<div class="ud-meter-box"><div class="ud-meter-head"><span>' + escHtml(USAGE_PROVIDER_LABEL[p] || p) + '</span></div>' +
      _udMeter('Per minute', u.calls_1m, lim.rpm || 0, 'rpm', p) +
      _udMeter('Aaj (per day)', u.calls_today, lim.rpd || 0, 'rpd', p) +
      (u.limited_today ? '<div class="ud-warn">⚠️ Aaj ' + u.limited_today + ' baar provider ne limit (429) di.</div>' : '') + '</div>';
  });
  html += '</div><div class="ud-note" style="margin-top:8px">Limits sirf default/approx hain (providers badalte rehte hain) — apne provider dashboard se verify karke upar edit kar lo. ' +
    'Sirf Easy DevOps se gayi calls gini jaati hain; us key ko kahin aur use kiya to wo yahan nahi dikhega.</div></div>';

  // ── Charts ──
  const mins = _udFillMinutes(d.per_minute || []);
  html += '<div><div class="ud-section-title">Last 60 minutes (per minute)</div>' +
    _udChart(mins, [{ key: 'chats', cls: 'c-rules', name: 'Requests' }, { key: 'calls', cls: 'c-calls', name: 'AI calls' }],
      b => new Date(b.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) +
    '<div class="ud-axis"><span>60 min pehle</span><span>abhi</span></div></div>';

  const days = _udFillDays(d.per_day || [], tz);
  html += '<div><div class="ud-section-title">Last 30 din (per day)</div>' +
    _udChart(days, [{ key: 'rules', cls: 'c-rules', name: 'Rules' }, { key: 'hybrid', cls: 'c-hybrid', name: 'Rules+AI' }, { key: 'ai', cls: 'c-ai', name: 'AI' }], b => b.d) +
    '<div class="ud-axis"><span>' + days[0].d + '</span><span>' + days[days.length - 1].d + '</span></div></div>';

  const months = d.per_month || [];
  if (months.length) {
    html += '<div><div class="ud-section-title">Per month</div><table class="ud-table"><tr><th>Month</th><th class="num">Requests</th><th class="num">⚡ Rules</th><th class="num">Rules+AI</th><th class="num">AI</th><th class="num">AI API calls</th></tr>' +
      months.slice().reverse().map(m => {
        const tot = m.rules + m.hybrid + m.ai;
        return '<tr><td>' + escHtml(m.m) + '</td><td class="num">' + tot + '</td><td class="num">' + m.rules + ' (' + _udPct(m.rules, tot) + '%)</td><td class="num">' + m.hybrid + '</td><td class="num">' + m.ai + '</td><td class="num">' + m.calls + '</td></tr>';
      }).join('') + '</table></div>';
  }

  // ── Model-wise ──
  if ((d.models || []).length) {
    html += '<div><div class="ud-section-title">Model wise (is mahine)</div><table class="ud-table"><tr><th>Model</th><th class="num">Aaj</th><th class="num">Month</th><th class="num">Tokens</th><th class="num">429</th></tr>' +
      d.models.map(m => '<tr><td>' + escHtml((USAGE_PROVIDER_LABEL[m.provider] || m.provider || '?') + ' · ' + String(m.model || '?').replace(/^models\//, '')) + '</td><td class="num">' + m.calls_today +
        '</td><td class="num">' + m.calls_month + '</td><td class="num">' + (m.tokens_month || 0).toLocaleString() + '</td><td class="num">' + m.limited_today + '</td></tr>').join('') + '</table></div>';
  } else {
    html += '<div class="ud-note">Is mahine abhi tak koi AI call nahi hui — sab kaam rules se ho gaya 🎉</div>';
  }

  html += '<div class="ud-note">Timezone: ' + escHtml(tz) + '. Sirf counts/metadata store hote hain — tumhare messages ya AI replies nahi.</div>';
  body.innerHTML = html;
}
