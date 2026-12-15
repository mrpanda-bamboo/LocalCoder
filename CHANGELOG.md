# Changelog

All notable changes. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [Semantic Versioning](https://semver.org).

## [0.4.0] - unreleased

First public release.

### Added
- `lc setup seppia` installs the Seppia engine and the DFlash2 drafter, checked against their published SHA-256 sums.
- `bench/speed.ts` measures generation speed against any OpenAI-compatible server.
- Settings show the detected GPU instead of fixed hardware names.

### Changed
- Model profiles are named by what they do, without numbers from one machine.
- The LM Studio `balanced` profile puts 92% of the model on the GPU (was 94%), which left too little room on a 32 GB card for long prompts.
- Updates come from the releases of this repository.

## [0.3.3] - 2026-12-15

### Added
- `lc`: Esc Esc edits an earlier message; `/edit` and `/retry`.
- Move a chat to another project from the chat menu.
- Chats started in the terminal show up in the desktop app's sidebar.

### Fixed
- The project list survives parallel writes (atomic JSON writes) and folders on unplugged drives.

## [0.3.2] - 2026-12-15

### Added
- Seppia engine, about 3x faster than LM Studio for this model, with LM Studio as automatic fallback.
- Engine switch in Settings.

### Fixed
- Stop works right after sending, also while the model is still loading.

## [0.3.1] - 2026-12-13

### Changed
- LM Studio profiles tuned: one parallel slot and multi-token prediction, about 110 tokens/s instead of 42.

### Added
- Live writing speed while the model answers.

## [0.3.0] - 2026-12-13

### Added
- Folded code blocks; chats and projects in the sidebar keep their order and can be dragged.

## [0.2.x] - 2026-12-12 to 2026-12-13

### Added
- Self-update from a configurable address with SHA-512 checks.
- Coding benchmark (`bench/run.ts`).
- Live voice dictation, read aloud with Piper voices, a shared admin shell, image paste.
- Edit and resend messages, retry after errors, 128K context in every profile.

### Security
- The local server refuses cross-site and DNS-rebinding requests (before, any web page could reach the terminal and chat endpoints).
- Phone access is limited to the chat's own project folder.
- Electron fuses hardened (no RunAsNode, no `NODE_OPTIONS`, no `--inspect`, asar integrity); IPC answers only the app's own origin.
- Content-Security-Policy for the app page.

## [0.1.0] - 2026-12-11

### Added
- Core agent with tools, permissions, hooks, MCP, sessions and checkpoints; terminal UI.
- Desktop server, web UI and Electron app with a Windows installer.
- SearXNG web search, voice dictation, semantic code search, browser and desktop tools, subagents in git worktrees.
- Remote Control from the phone.
