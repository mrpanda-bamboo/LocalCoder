# Architecture

LocalCoder is a TypeScript monorepo run by [Bun](https://bun.sh). Both front ends use the same core, so a chat started in the terminal can be continued in the desktop app and the other way round.

```mermaid
flowchart LR
  subgraph Front ends
    CLI["lc (Ink terminal UI)"]
    App["Desktop app (Electron)"]
    Phone["Phone browser"]
  end
  App -->|loads| Web["Web UI (React)"]
  Web <-->|WebSocket| Server["Server (hub, PTY, HTTP)"]
  Phone <-->|WebSocket + token| Server
  CLI --> Core
  Server --> Core["Core: agent loop, tools, permissions, sessions, MCP"]
  Core -->|OpenAI-compatible HTTP| Engine["Seppia or LM Studio"]
  Engine --> GPU[(GPU)]
```

## Packages

| Package | What it holds |
|---|---|
| `packages/core` | Agent loop (`agent.ts`), model client (`provider.ts`), engine control (`engine.ts`), tools (`tools/`), permissions, hooks, MCP client with OAuth, sessions and checkpoints, slash commands, settings |
| `packages/cli` | The `lc` command: argument parsing, one-shot mode (`-p`), the Ink terminal UI (`ui/`) |
| `packages/server` | HTTP and WebSocket server, one `LiveSession` per open chat (`hub.ts`), terminal panes over a PTY, the React web UI (`web/`) |
| `packages/app` | Electron shell, tray, updater, NSIS installer |

## A turn

1. The front end sends the user message to a `Runtime` (core).
2. `EngineManager.ensureLoaded()` starts or reuses the engine for the active profile.
3. The agent streams a completion. Text and thinking go to the front end as events; tool calls are collected.
4. Each tool call passes the permission check (rules, mode, hooks), may ask the user, then runs. Results go back into the conversation.
5. Steps 3 and 4 repeat until the model answers without a tool call. A checkpoint of every changed file is kept, so `/rewind` can undo the turn.

Sessions are JSON Lines files in `~/.localcoder/projects/<project>/<session-id>.jsonl`.

## Tools

| File | Tools |
|---|---|
| `files.ts` | Read, Write, Edit, NotebookEdit |
| `shell.ts` | Bash, PowerShell, BashOutput and KillShell for background shells |
| `search.ts` | Glob, Grep |
| `web.ts` | WebFetch, WebSearch (SearXNG, DuckDuckGo fallback) |
| `codesearch.ts` | CodebaseSearch (local embeddings) |
| `meta.ts`, `index.ts` | Task (subagents), TodoWrite, ExitPlanMode, AskUserQuestion, Skill |
| `toolsearch.ts` | ToolSearch, loads deferred tool schemas on demand |
| `browser.ts`, `computer.ts` | Browser (CDP) and Computer (desktop), both deferred and asking every time |

## Tests

`bun test` runs the unit tests: agent loop with a scripted fake model, permissions, hooks, storage under parallel writes, session ordering, the updater's checksum handling, server security rules, layout and dictation logic. `bench/` holds the benchmarks that need a real GPU ([Benchmarks](benchmarks.md)).
