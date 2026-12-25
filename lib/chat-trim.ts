/**
 * Firestore ek document me max ~1 MiB leta hai. Ye limit cross hui to us chat me
 * aage koi bhi message save nahi hota, isliye save se pehle entry/list trim hoti hai.
 * Nested array (array ke andar array) bhi Firestore reject karta hai.
 */
export const ENTRY_MAX_BYTES = 200_000;
export const MESSAGES_MAX_BYTES = 700_000;
const CONTENT_MAX_CHARS = 40_000;

const HEAVY_FIELDS = [
  "fileContent", "files", "items", "repos", "projects", "sites", "services",
  "deployments", "repo_info", "site_info", "env_vars", "checks_summary", "display",
];

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");

function hasNestedArray(v: unknown, inArray = false): boolean {
  if (Array.isArray(v)) return inArray || v.some((x) => hasNestedArray(x, true));
  if (v && typeof v === "object") return Object.values(v).some((x) => hasNestedArray(x));
  return false;
}

/** Bahut badi entry ka rich card hata ke sirf text rakhta hai. */
export function slimEntry(entry: Record<string, any>): Record<string, any> {
  if (size(entry) <= ENTRY_MAX_BYTES && !hasNestedArray(entry)) return entry;
  const slim = { ...entry };
  for (const key of HEAVY_FIELDS) delete slim[key];
  delete slim.action;
  if (typeof slim.content === "string" && slim.content.length > CONTENT_MAX_CHARS) {
    slim.content = slim.content.slice(0, CONTENT_MAX_CHARS) + "\n…(history me chhota kiya gaya)";
  }
  return slim;
}

/** Sabse purane messages hatata hai jab tak count aur size limit me na aa jaye. */
export function trimMessages(messages: any[], maxCount: number): any[] {
  const out = messages.slice(-maxCount);
  while (out.length > 1 && size(out) > MESSAGES_MAX_BYTES) out.shift();
  return out;
}
