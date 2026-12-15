# Engines

LocalCoder talks to the model through an OpenAI-compatible HTTP API. It starts and stops the engine itself: the model loads with the first message and unloads after 30 minutes without use (`idleUnloadSeconds`), so opening the app costs no graphics memory.

| `engine` | What runs the model | Use it when |
|---|---|---|
| `seppia` (default) | [Seppia](https://github.com/sfumato-ai/seppia) on `127.0.0.1:8003`, LM Studio as fallback | You have an NVIDIA GPU and run Qwen4-35B-A3B. About 3x faster. |
| `lmstudio` | LM Studio's server on `127.0.0.1:1234`, controlled with `lms` | You want another model, or have no NVIDIA GPU |
| `openai` | Any OpenAI-compatible server at `baseUrl` | You run vLLM, llama.cpp's `llama-server`, Ollama or a remote box yourself |

Switch in **Settings → Model → Model engine**, or:

```powershell
lc config set engine lmstudio
```

## Seppia

Seppia is an inference server written for one model family (Qwen4-35B-A3B and Inkling-2-Mini) with CUDA kernels for recent NVIDIA GPUs. It reads the same GGUF file LM Studio downloaded, so the model is on disk only once. Why it is faster: [Benchmarks](benchmarks.md#why-seppia-is-so-much-faster-here).

**Install:** `lc setup seppia` downloads the latest release from GitHub (the CUDA 13.4 build for drivers that support it, the CUDA 12.8 build otherwise) and checks it against the release's `SHA256SUMS.txt`. It then downloads the DFlash2 drafter from Hugging Face at a pinned revision and checks its SHA-256. Everything goes to `~/.localcoder/seppia/`. `lc setup seppia v0.6.4` installs a specific version. The newest installed version is used.

**Licenses:** Seppia is under BUSL-1.1 (free for individuals and companies below USD 1M annual revenue, see its license), DFlash2 under Apache-2.0. LocalCoder does not bundle either; `lc setup seppia` fetches them from their authors.

**What LocalCoder does:**
- Finds the model file through `lms ls` (or `seppia.modelPath`) and starts `seppia serve` with the profile's context length and sampling (temperature 0.6, top-p 0.95, top-k 20 for the default profile). The log goes to `~/.localcoder/seppia/server.log`.
- Reuses a running Seppia with the same settings; a Seppia that something else started on the port is used as it is.
- Unloads the model from LM Studio first, so both never fill the GPU together.
- If Seppia fails to start, LocalCoder switches to LM Studio for the rest of the session and shows the reason in `/status`, `/doctor` and Settings.

**Drafters** (`seppia.drafter`):

| Value | Meaning |
|---|---|
| `auto` (default) | DFlash2 if it is installed, otherwise MTP |
| `dflash2` | Separate 0.8 GB drafter model. Fastest for code |
| `mtp` | The model's own multi-token-prediction heads. No extra download |
| `none` | No speculative decoding. Slightly faster for prose, half the speed for code |

Other options: `seppia.exe` (path to `seppia.exe`), `seppia.port` (default 8003).

## LM Studio

LocalCoder loads the model with `lms load` using the active profile: context length, how much of the model goes to the GPU (`gpu`), one parallel slot (`parallel: 1`, saves about 4 GB compared with LM Studio's default of 4) and multi-token prediction (`mtp: true`). Optionally an LM Studio engine config file (`engineConfigFile`) passes llama.cpp flags such as the KV cache type.

On a 32 GB card the `balanced` profile puts 92% of the model on the GPU. A higher share overflows the graphics memory and Windows then moves memory to system RAM, which is much slower. On 24 GB cards use the `speed` profile or lower `gpu`.

## Other servers

```json
{
  "engine": "openai",
  "baseUrl": "http://127.0.0.1:8080/v1",
  "apiKey": "optional"
}
```

LocalCoder then only sends requests; it does not start or stop anything. The agent's prompts and tool format are tuned for Qwen4. Other models with good tool calling work, but are untested.
