# Configuration

## Settings files

| File | Scope |
|---|---|
| `~/.localcoder/settings.json` | You, all projects. Written by the Settings window |
| `.localcoder/settings.json` | The project, meant to be committed |
| `.localcoder/settings.local.json` | The project, only on this machine (add it to `.gitignore`) |

Later files override earlier ones. From the terminal:

```powershell
lc config                      # show the merged settings
lc config get profile
lc config set profile speed
```

`LOCALCODER_HOME` moves `~/.localcoder` elsewhere, for example to keep a test setup apart.

## Common settings

| Key | Default | |
|---|---|---|
| `engine` | `"seppia"` | `seppia`, `lmstudio` or `openai`, see [Engines](engines.md) |
| `profile` | `"balanced"` | Active model profile, see below |
| `idleUnloadSeconds` | `1800` | Unload the model after this much idle time |
| `autoCompactThreshold` | `0.8` | Summarize the conversation when this share of the context window is used |
| `responseLanguage` | `"auto"` | `auto` (follow the user, English or German), `english`, `german` |
| `permissions` | | `allow`, `deny`, `ask` rules and `defaultMode`, see below |
| `hooks` | `{}` | Shell commands on agent events, see below |
| `mcpServers` | `{}` | MCP servers, see below |
| `searxngUrl` | `"http://127.0.0.1:8888"` | Local web search |
| `updateUrl` | GitHub releases of this repository | Where the desktop app looks for updates. Empty: never |
| `claudeCompat` | `true` | Also read skills, plugins, MCP servers and `CLAUDE.md` from `~/.claude` (read-only) |
| `remoteDefault` | `false` | New chats can be opened from the phone right away |

## Profiles

| Profile | Context | Notes |
|---|---|---|
| `balanced` | 128K | The default |
| `speed` | 64K | The whole model fits on the GPU in LM Studio; also the choice for 24 GB cards |
| `quality` | 128K | Lower temperature, longer answers allowed |
| `huge-context` | 256K | For large repositories; slower in LM Studio |

A profile sets `model`, `contextLength`, `gpu`, `parallel`, `mtp`, `temperature`, `topP`, `topK` and `maxOutputTokens`. Add your own under `profiles`, or switch with `/model` in the terminal or the model menu in the app.

## Permissions

Modes (Shift+Tab cycles them):

| Mode | The agent may, without asking |
|---|---|
| `default` | Read and search |
| `acceptEdits` | Also edit files in the project |
| `plan` | Only read; it writes a plan for you to approve |
| `bypassPermissions` | Everything. Use only in a sandbox or a folder you can restore |

Rules use the tool name and an optional pattern:

```json
{
  "permissions": {
    "defaultMode": "acceptEdits",
    "allow": ["Bash(git status)", "Bash(bun test:*)", "WebFetch(domain:docs.python.org)"],
    "deny": ["Bash(git push:*)", "Read(.env)"],
    "ask": ["Bash(rm:*)"]
  }
}
```

`deny` always wins.

## Project instructions

`LOCALCODER.md` (or `CLAUDE.md`) in the project root, and in subfolders the agent works in, is added to the system prompt. `/init` writes a first version from the code. `~/.localcoder/LOCALCODER.md` applies to all projects.

## Hooks

Shell commands that run on agent events: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SubagentStop`, `SessionStart`, `SessionEnd`, `PreCompact`, `Notification`. A hook gets the event as JSON on stdin and can block an action or add context.

```json
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "bunx prettier --write $(jq -r .tool_input.file_path)" }] }
    ]
  }
}
```

## MCP servers

```powershell
lc mcp add github https://api.githubcopilot.com/mcp/   # remote server, logs in with OAuth via /mcp
lc mcp add files npx -y @modelcontextprotocol/server-filesystem C:/data
lc mcp list
```

With many servers the tool descriptions are loaded on demand through a `ToolSearch` tool (`toolSearch: "auto"`), so they cost no context until the model needs one.

## Skills, commands, agents

LocalCoder reads skills (`skills/<name>/SKILL.md`), slash commands (`commands/*.md`) and subagents (`agents/*.md`) from `~/.localcoder/`, from the project's `.localcoder/` and, with `claudeCompat`, from `~/.claude/`.
