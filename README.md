<p align="center">
  <img src="packages/app/assets/icon.png" alt="LocalCoder" width="96">
</p>

<h1 align="center">LocalCoder</h1>

<p align="center">
  A coding agent that runs entirely on your own GPU.<br>
  Desktop app and terminal CLI. No cloud, no account, no API bill.
</p>

<p align="center">
  <a href="https://github.com/mrpanda-bamboo/LocalCoder/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/mrpanda-bamboo/LocalCoder/ci.yml?branch=main&style=flat-square&label=tests"></a>
  <a href="https://github.com/mrpanda-bamboo/LocalCoder/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/mrpanda-bamboo/LocalCoder?style=flat-square"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078d4?style=flat-square">
</p>

<p align="center">
  <img src="docs/assets/demo.gif" alt="LocalCoder finds and fixes a failing test in 10 seconds" width="900"><br>
  <sub>Real time, no cuts: finding and fixing a failing test on an RTX 5090. <a href="docs/assets/demo.mp4">Full video (43 s)</a> also adds a feature with tests.</sub>
</p>

LocalCoder reads your code, edits files, runs commands and tests, searches the web and remembers your sessions, the way cloud coding agents do. The model is **Qwen4-35B-A3B** running on your own graphics card, so your code never leaves your machine.

On an RTX 5090 it writes code at **~620 tokens/s** and reads a 41K-token prompt in **~2 seconds**, using the [Seppia](https://github.com/sfumato-ai/seppia) engine. With LM Studio's default settings the same model runs at ~32 tokens/s. [Benchmarks](docs/benchmarks.md)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Requirements](#requirements)
- [Install](#install)
- [Usage](#usage)
- [Performance](#performance)
- [Documentation](#documentation)
- [Build from source](#build-from-source)
- [Contributing](#contributing)
- [License](#license)

## Features

**Agent**
- Reads, writes and edits files with diffs. Runs shell commands, tests and git, in PowerShell or Git Bash.
- Permission modes: ask before edits, accept edits, plan mode, bypass. Allow and deny rules per tool and command.
- Checkpoints for every turn. Rewind a conversation and undo the file changes made since.
- Subagents, optionally in their own git worktree. Todo lists, plan mode, background shells.
- Skills, slash commands, hooks, plugins and MCP servers, including remote MCP servers with OAuth login.
- Semantic code search over a local embedding index.
- Web search through a local SearXNG instance, with DuckDuckGo as fallback.
- Optional browser automation (Edge or Chrome over CDP) and desktop control. Both ask before every action.

**Desktop app**
- Chats grouped by project. Drag to reorder or to move a chat to another project.
- Side panes for tasks, diffs, a terminal, files, a live preview and a browser.
- Live writing speed while the model answers, and the exact speed under every answer.
- Edit and resend any message. Stop with one click or Esc.
- Voice dictation and read aloud, both running locally (faster-whisper, Piper).
- Remote Control: continue a chat from your phone over the local network, with a QR code.
- Updates itself from GitHub Releases. Checks the SHA-512 of every download.

**Terminal (`lc`)**
- Full-screen terminal UI with the same agent, tools and sessions as the desktop app.
- `lc -p "task"` for scripts and CI, with `--output-format json|stream-json`.
- Resume any session from either front end: `lc --resume <id>`.

**Compatible with existing setups**
- Reads `LOCALCODER.md` and `CLAUDE.md` project instructions, plus skills, plugins and MCP servers from `~/.claude` (read-only).

## Screenshots

<table>
  <tr>
    <td width="60%"><img src="docs/assets/desktop.png" alt="Chat with tool calls and the diff pane"></td>
    <td><img src="docs/assets/settings.png" alt="Model settings with engine and profiles"></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/assets/terminal.png" alt="The lc terminal UI answering a question about the code"></td>
  </tr>
</table>

## Requirements

| | Minimum | Tested |
|---|---|---|
| OS | Windows 10 or 11, x64 | Windows 11 |
| GPU | NVIDIA with 24 GB (RTX 3090 / 4090) | RTX 5090, 32 GB |
| RAM | 32 GB | 64 GB |
| Disk | 60 GB free (model, engine, app) | NVMe SSD |
| Software | [LM Studio](https://lmstudio.ai) 0.4 or newer, a current NVIDIA driver | LM Studio with `lms` on PATH, driver 621.47 |

The default profiles are tuned for a 32 GB card. On 24 GB cards use the `speed` profile (64K context) or lower the context window in Settings.

## Install

1. **Install LM Studio** and download the model. In LM Studio search for `Qwen4-35B-A3B` and pick a `UD-Q4_K_XL` GGUF, or from a terminal:
   ```powershell
   lms get https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF --gguf --select
   ```
2. **Install LocalCoder.** Download `LocalCoder-Setup-<version>.exe` from [Releases](https://github.com/mrpanda-bamboo/LocalCoder/releases/latest) and run it. The installer is not code-signed yet, so Windows SmartScreen asks once: choose *More info → Run anyway*.
3. **Install the fast engine (recommended).** This downloads Seppia (~640 MB) and its DFlash2 drafter (~790 MB) and checks both against their published SHA-256 sums:
   ```powershell
   lc setup seppia
   ```
   Without Seppia, LocalCoder runs the model in LM Studio. That works, but is about 3x slower.
4. Start **LocalCoder** from the Start menu, open a project folder and start chatting. The model loads with the first message.

Optional extras:

```powershell
lc setup searxng   # private web search on 127.0.0.1:8888
lc setup voice     # voice dictation (faster-whisper on the GPU)
lc setup speech    # read aloud (Piper voices)
```

These need [uv](https://docs.astral.sh/uv/) for the Python parts.

## Usage

**Desktop:** open a folder from the composer or from *Projects*, then describe what you want. Useful shortcuts:

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Search chats |
| `Ctrl+Shift+O` | New chat |
| `Ctrl+B` | Toggle sidebar |
| `Ctrl+,` | Settings |
| ``Ctrl+` `` | Terminal pane |
| `Shift+Tab` | Cycle permission modes |
| `Esc` | Stop the answer |

**Terminal:**

```powershell
cd my-project
lc                                   # interactive
lc -p "add input validation to the signup form and run the tests"
lc --resume <session-id>             # continue a chat started anywhere
```

In the terminal UI: `Esc` stops, `Esc Esc` edits an earlier message, `/retry` asks again, `/rewind` also undoes file changes, `/model` switches profile, `/mcp`, `/skills`, `/context`, `/compact` and `/help` do what they say.

## Performance

Measured on one RTX 5090 (32 GB), Windows 11, Qwen4-35B-A3B `UD-Q4_K_XL`, 128K context, median of 3 runs with [`bench/speed.ts`](bench/speed.ts):

| Engine | Prose | Code | Answer after a 41K-token prompt | Prompt reading (41K tokens) |
|---|---:|---:|---:|---:|
| LM Studio, default settings | 31 tok/s | 32 tok/s | 32 tok/s | 29.7 s |
| LM Studio, LocalCoder's tuning | 116 tok/s | 162 tok/s | 102 tok/s | 10.3 s |
| **Seppia + DFlash2 (default)** | **191 tok/s** | **622 tok/s** | **172 tok/s** | **2.1 s** |

The coding benchmark ([`bench/run.ts`](bench/run.ts)) gives the agent six real tasks in throwaway folders (fix a bug, add a feature, rename across files, answer from the code, write a shell report, explain in German) and checks the results automatically. With Seppia it passes **6 of 6 in 25 seconds** in total (LocalCoder 0.2 on LM Studio: 6 of 6 in 138 seconds).

Speculative decoding only drafts tokens ahead; the model checks every token, so answers match what the model would write without it. Why the gap is so large, and how to reproduce the numbers on your machine: [docs/benchmarks.md](docs/benchmarks.md).

## Documentation

| Topic | |
|---|---|
| [Benchmarks](docs/benchmarks.md) | Method, raw numbers, how to run them yourself |
| [Engines](docs/engines.md) | Seppia vs. LM Studio, drafters, fallback, other OpenAI-compatible servers |
| [Configuration](docs/configuration.md) | Settings files, profiles, permissions, hooks, MCP, project instructions |
| [Remote Control](docs/remote-control.md) | Continue a chat from your phone |
| [Architecture](docs/architecture.md) | Packages, agent loop, how the desktop app talks to the core |
| [Changelog](CHANGELOG.md) | What changed in each version |

## Build from source

Needs [Bun](https://bun.sh) 1.4 or newer.

```powershell
git clone https://github.com/mrpanda-bamboo/LocalCoder.git
cd LocalCoder
bun install
bun test                                  # unit tests
bun run typecheck
bun run cli                               # terminal UI from source
cd packages/app; bun x electron .         # desktop app from source
cd packages/app; bun run dist             # dist/installer/LocalCoder-Setup-<version>.exe
```

## Contributing

Bug reports, ideas and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. Security issues go to [SECURITY.md](SECURITY.md), not to public issues.

## Acknowledgements

- [Qwen](https://huggingface.co/Qwen) for Qwen4-35B-A3B, and [Unsloth](https://unsloth.ai) for the GGUF quantizations.
- [Seppia](https://github.com/sfumato-ai/seppia) (BUSL-1.1) and the [DFlash2 drafter](https://huggingface.co/RadixArk/Qwen4-35B-A3B-Dflash2) (Apache-2.0). Both are downloaded from their own sources by `lc setup seppia`; LocalCoder does not redistribute them.
- [LM Studio](https://lmstudio.ai), [SearXNG](https://github.com/searxng/searxng), [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [Piper](https://github.com/rhasspy/piper), [Ink](https://github.com/vadimdemedes/ink), [Electron](https://www.electronjs.org).
- The workflow is inspired by Claude Code. LocalCoder is an independent project and is not affiliated with or endorsed by Anthropic.

## License

[MIT](LICENSE)
