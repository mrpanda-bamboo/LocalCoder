# Benchmarks

All numbers on this page come from one machine:

| | |
|---|---|
| GPU | NVIDIA GeForce RTX 5090, 32 GB, driver 621.47 (CUDA 13.5) |
| CPU / RAM | AMD Ryzen 7 9800X3D, 64 GB DDR5 |
| Disk | NVMe SSD |
| OS | Windows 11 |
| Model | Qwen4-35B-A3B, `UD-Q4_K_XL` GGUF (2 shards, 37 GB), 128K context |
| Engines | Seppia 0.6.4, LM Studio with its bundled llama.cpp (CUDA 12) |
| Date | 2026-12-15 |

Your numbers will differ with another GPU, driver or engine version. The scripts below let you measure your own.

## Generation speed

[`bench/speed.ts`](../bench/speed.ts) streams chat completions the way LocalCoder does. Speed is completion tokens divided by the time after the first token; the time to the first token is reported separately as prompt reading. Three runs per case, median shown, thinking off, temperature 0.6, top-p 0.95, top-k 20.

| Engine and settings | Prose | Code | Answer after a 41K-token prompt | Time to first token at 41K |
|---|---:|---:|---:|---:|
| LM Studio, default load settings (4 slots, no MTP) | 31 | 32 | 32 | 29.7 s |
| LM Studio, LocalCoder `balanced` profile (92% on GPU, 1 slot, MTP) | 116 | 162 | 102 | 10.3 s |
| Seppia, no drafter | 235 | 294 | 199 | 2.0 s |
| Seppia + native MTP drafter | 203 | 564 | 203 | 2.8 s |
| **Seppia + DFlash2 drafter (LocalCoder default)** | **191** | **622** | **172** | **2.1 s** |

Tokens per second. Raw results: [`docs/benchmarks/`](benchmarks/).

What the cases are:
- **Prose:** "Explain in about 400 words how a combustion engine works." (600 tokens max)
- **Code:** "Write a complete Python LRU cache class with unit tests." (1,200 tokens max)
- **Long context:** about 41,000 tokens of generated source lines, then "Summarize in 300 words what this code does." The lines change on every run, so no prompt cache helps.

How to read it:
- Drafters guess several tokens ahead and the model verifies them in one pass. Code is predictable, so the guesses are often right: DFlash2 doubles code speed. For prose the guesses miss more often, and the drafter can cost a little. LocalCoder spends most of its time on code and tool calls, so DFlash2 is the default. Choose another with `seppia.drafter` in the settings ([Engines](engines.md)).
- Speculative decoding does not change the output: every drafted token is checked by the model itself.
- The run-to-run spread is about ±15% for Seppia (see the `runs` arrays in the raw files).

### Why Seppia is so much faster here

Qwen4-35B-A3B carries a 20.5-billion-parameter per-layer n-gram embedding table, about 11 GB of the GGUF file. The table is only looked up, a few rows per token, and needs no compute. LM Studio keeps it in graphics memory like everything else, so on a 32 GB card some compute layers have to move to the CPU, and the GPU waits for them on every token. Seppia keeps the table in system RAM and streams the rows it needs over PCIe, which leaves room for every compute layer on the GPU. It also has CUDA kernels written for this one model and for FP8 on recent NVIDIA GPUs.

The LM Studio default is slower still because it reserves four parallel slots (about 4 GB more) and does not use the model's built-in multi-token prediction.

## Coding benchmark

[`bench/run.ts`](../bench/run.ts) gives the full agent six tasks, each in a fresh folder with a git repository, and checks the result with code, not by asking a model:

| Task | What the agent has to do | Check |
|---|---|---|
| `bugfix-python` | Find and fix the bug in a `median()` function; do not change the checks | `check.py` passes and is unchanged |
| `feature-ts` | Add `Cart.applyDiscount(code)` so a Bun test file passes | `bun test` passes, the test file is unchanged |
| `rename-multifile` | Rename `fetchUser` to `loadUser` in definition, imports and calls, then run the program | No `fetchUser` left, `loadUser` is exported |
| `search-answer` | "In which file is the retry delay defined, and what is its value?" | The answer names `net.ts` and 1500 ms |
| `shell-report` | Write `report.md` with every `.ts` file under `src/` and its line count, largest first | The table rows match exactly |
| `german-explain` | Explain a `debounce()` function in German and name its bug | The answer is German and mentions the missing `clearTimeout` |

Results with Seppia + DFlash2 (2026-12-15): **6 of 6 passed, 25 seconds in total** (8, 3, 5, 2, 4, 3 s). The same tasks with LocalCoder 0.2 on LM Studio (2026-12-12): 6 of 6 passed in 138 seconds.

## Run them yourself

```powershell
bun install
# speed: start LocalCoder once (or Seppia / LM Studio), then
bun bench/speed.ts                                  # LocalCoder's engine
bun bench/speed.ts --url http://127.0.0.1:1234/v1   # LM Studio
bun bench/speed.ts --runs 5 --label "my GPU" --json my-results.json
# coding tasks (uses the engine from your settings)
bun bench/run.ts
bun bench/run.ts rename                             # only tasks whose id contains "rename"
```

Results you can share are welcome in a [discussion or issue](https://github.com/mrpanda-bamboo/LocalCoder/issues) with your GPU, driver and engine version.
