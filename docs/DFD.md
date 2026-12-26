# Easy DevOps: Data Flow Diagram (DFD)

Gol = process, box = external entity, cylinder = data store.

## Level 0 (context diagram)

```mermaid
flowchart LR
  U["User"]
  S(("0.0<br/>Easy DevOps"))
  G["GitHub"]
  H["Vercel, Netlify, Render"]
  A["AI providers<br/>(Google, OpenRouter)"]

  U -->|"Commands, files"| S
  S -->|"Reply, status"| U
  S <-->|"Login, repo, code"| G
  S <-->|"Deploy, env"| H
  S <-->|"Prompt, response"| A
```

## Level 1

```mermaid
flowchart LR
  U["User"]

  P1(("1.0<br/>Authentication"))
  P2(("2.0<br/>Command<br/>processing"))
  P3(("3.0<br/>AI planner"))
  P4(("4.0<br/>Action<br/>executor"))
  P5(("5.0<br/>Chat history"))

  D1[("D1 Users, tokens")]
  D2[("D2 AI keys")]
  D3[("D3 Chat sessions")]
  D4[("D4 Usage log")]

  A["AI providers"]
  E["GitHub, Vercel,<br/>Netlify, Render"]

  U <-->|"GitHub login"| P1
  P1 <-->|"User record"| D1
  U -->|"Message, files"| P2
  P2 -->|"Reply"| U
  P2 <-->|"Unclear task, plan"| P3
  P3 <-->|"Prompt, plan"| A
  D2 -->|"API key"| P3
  P2 <-->|"Command, result"| P4
  D1 -->|"Tokens"| P4
  P4 <-->|"API calls"| E
  P2 -->|"Usage entry"| D4
  U <-->|"Messages"| P5
  P5 <-->|"Sessions"| D3
```

## Processes

| No. | Process | Kaam |
|---|---|---|
| 1.0 | Authentication | GitHub se login |
| 2.0 | Command processing | Message ko rules se samajhna |
| 3.0 | AI planner | Unclear ya multi-step kaam ka plan |
| 4.0 | Action executor | GitHub aur hosting APIs pe kaam karna |
| 5.0 | Chat history | Chat save aur load karna |

Ye simplified view hai: rate limit, confirm tokens aur AI settings alag se nahi dikhaye gaye.
