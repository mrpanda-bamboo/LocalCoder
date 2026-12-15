# Contributing

Thanks for helping. Small, focused pull requests are the easiest to review.

## Set up

```powershell
git clone https://github.com/mrpanda-bamboo/LocalCoder.git
cd LocalCoder
bun install
bun test
bun run typecheck
```

You need [Bun](https://bun.sh) 1.4 or newer. Most of the code runs without a GPU; the unit tests use a scripted fake model. To try your change with the real model you need LM Studio and the model from the [README](README.md#install).

| Run | Command |
|---|---|
| Terminal UI from source | `bun run cli` |
| Web UI from source | `bun packages/server/src/index.ts --port 7431`, then open http://127.0.0.1:7431 |
| Desktop app from source | `cd packages/app; bun x electron .` |
| Installer | `cd packages/app; bun run dist` |

Set `LOCALCODER_HOME` to a scratch folder to keep test chats and settings away from your own.

## Before you open a pull request

- `bun test` and `bun run typecheck` pass.
- New behavior has a test where that is practical (see `packages/core/test/`).
- If you change speed-relevant code, include `bun bench/speed.ts` numbers from before and after, with your GPU.
- User-facing text is short and plain English.
- One topic per pull request; describe what changes for the user.

## Reporting bugs

Open an issue with the bug template. Include the version (Settings → General, or `lc --version`), your GPU and driver, the engine (`/status` in the terminal UI) and the steps. `/doctor` prints most of that at once. Check logs for private paths before you paste them.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
