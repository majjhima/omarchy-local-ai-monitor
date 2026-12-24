# Spec: Local AI Monitor for Omarchy — V1

## Objective

Build a public, MIT-licensed, marketplace-ready Omarchy shell bar-widget plugin (`io.github.majjhima.local-ai-monitor`, display name **Local AI Monitor**) for monitoring GPU/unified memory, system vitals, local AI processes, and local or remote AI inference engines directly in the Omarchy status bar.

V1 ships full native support for **`llama.cpp`** (both router mode and standalone `llama-server` / `llama serve-child`) alongside generic local GPU-compute process discovery, organized behind a clean TypeScript provider interface so additional inference engines (Ollama, vLLM, embedding/audio/vision servers) can be added without changing the UI or collector contract.

### Reference Hardware Profiles

All local hardware telemetry is auto-detected at runtime with zero root privileges and zero manual driver configuration:

1. **Unified-memory AMD APU (minimal BIOS VRAM carveout):** e.g., Strix Halo / Gorgon Halo class desktop APUs with a `512 MiB` VRAM carveout and `~176 GiB` shared GTT (`amdgpu` sysfs + `ttm.pages_limit` + per-process DRM `fdinfo`). VRAM-only monitors misreport loaded models as full or spilled; this plugin surfaces dedicated **VRAM**, shared **GTT**, and the combined **GPU pool (VRAM + GTT)**.
2. **Unified-memory AMD APU (larger VRAM carveout):** e.g., Phoenix / Radeon 780M class laptop APUs with `8 GiB` VRAM and `~46.6 GiB` GTT (`amdgpu` sysfs + DRM `fdinfo`).
3. **Hybrid Intel iGPU + Discrete NVIDIA GPU:** e.g., laptops and desktops pairing an Intel iGPU (`i915`/`xe`) with a discrete NVIDIA GPU (such as an `8 GiB` RTX Mobile or desktop dGPU) queried via `nvidia-smi`, selecting the compute-capable discrete GPU by default while respecting laptop power states.
4. **CPU-only / fallback host:** Displays system CPU/RAM vitals, local AI process `RssAnon`, and inference engine API telemetry cleanly when no supported GPU telemetry source is present.

---

## Architecture & Data Sources

### 1. Local Hardware & Memory Telemetry (Zero Root)

- **AMD APU / dGPU (`amdgpu` sysfs + `/proc/<pid>/fdinfo`):**
  - Auto-discovers `/sys/class/drm/card[0-9]*/device` entries bound to the `amdgpu` kernel driver.
  - Reads dedicated VRAM (`mem_info_vram_used`, `mem_info_vram_total`), shared GTT (`mem_info_gtt_used`, `mem_info_gtt_total`), GPU busy percentage (`gpu_busy_percent`), hwmon temperature (`temp1_input` / `edge` / `junction`), package/PPT power (`power1_average` falling back to `power1_input`), and active graphics clock (`pp_dpm_sclk` active `*` entry or hwmon `freq1_input`).
  - Treats an AMD GPU as **unified memory** when shared GTT is enabled and significant relative to VRAM (e.g., `gtt_total > vram_total` and `gtt_total >= 4 GiB`), reporting both individual `VRAM` / `GTT` figures and the combined `VRAM + GTT` pool.
  - Reads per-process GPU memory from `/proc/<pid>/fdinfo/*` by parsing `drm-driver: amdgpu`, `drm-client-id`, `drm-resident-vram`, and `drm-resident-gtt` (handling `KiB`/`MiB`/`GiB`/`B` suffixes).
  - **Deduplication invariant:** Multiple file descriptors in one process often reference the same DRM client; entries MUST be deduplicated by `(pid, drm-driver, drm-client-id)` before summing.
  - **Resident vs. total invariant:** Uses `drm-resident-vram` and `drm-resident-gtt` (not `drm-total-vram`), because on small-carveout APUs `drm-total-vram` reflects requested placements that have spilled into GTT and would severely double-count memory.
- **Discrete NVIDIA GPU (`nvidia-smi`):**
  - Auto-detected when an NVIDIA device is present and `nvidia-smi` is on `PATH`.
  - Queries GPU stats (`index`, `name`, `uuid`, `memory.used`, `memory.total`, `utilization.gpu`, `temperature.gpu`, `power.draw`, `clocks.current.graphics`) and compute/graphics process allocations (`pid`, `gpu_uuid`, `used_gpu_memory`) with bounded timeouts (`<= 2500ms`).
  - **Laptop power-state awareness:** Skips `nvidia-smi` during idle polling tiers when no model is loaded and no active NVIDIA compute process is detected (or when `/sys/bus/pci/devices/<slot>/power/runtime_status` reports `suspended`), avoiding waking a D3cold discrete GPU.
- **3-Tier Memory Breakdown Bars (`AI` / `Other` / `Free`):**
  - **GPU Memory Bar:**
    - Pool total is `vram_total + gtt_total` on unified-memory AMD APUs (with a sub-caption showing `VRAM` and `GTT` separately), or `vram_total` on discrete GPUs.
    - `AI` = sum of resident GPU memory across configured inference engine processes (including rolled-up children) and recognized stray AI GPU processes, clamped to `gpuUsed`.
    - `Other` = `max(0, gpuUsed - aiGpuUsed)` (desktop compositor, browser, apps).
    - `Free` = `max(0, gpuTotal - gpuUsed)`.
  - **System RAM Bar (`RssAnon` AI RAM Accounting):**
    - Reads `MemTotal`, `MemAvailable`, `SwapTotal`, and `SwapFree` from `/proc/meminfo` (`used = MemTotal - MemAvailable`).
    - Reads **`RssAnon`** (not `VmRSS`) from `/proc/<pid>/status` for each AI process so reclaimable `mmap`-backed files (e.g., large GGUF weights or 100+ GiB `mmap` Engram tables counted under `RssFile`) are never miscounted as RAM pressure.
    - On discrete-GPU or CPU-only hosts: `AI = min(used, sum(ai.rssAnon))`, `Other = max(0, used - AI)`, `Free = MemAvailable`.
    - On unified-memory AMD APUs where kernel-pinned GTT pages consume system RAM outside `MemAvailable`: `AI = min(used, aiGpuGtt + sum(ai.rssAnon))`, `Other = max(0, used - AI)`, `Free = MemAvailable`, with the tooltip/sub-line breaking out `GTT` and `Anon RAM` separately so `AI + Other + Free === MemTotal` always holds without double-counting `mmap` `RssFile`.
- **Proactive Memory Pressure Thresholds (Configurable):**
  - Both GPU pool and System RAM alerts use unified `GiB free` thresholds (`warn_gpu_available_gib`, `urgent_gpu_available_gib`, `warn_ram_available_gib`, `urgent_ram_available_gib`) with host-aware defaults across large/mid unified AMD APUs, discrete GPUs, and CPU-only hosts (and legacy fallback support for `warn_gpu_percent` / `urgent_gpu_percent`).
  - Generic fallback defaults: GPU pool `<= 8 GiB` free (warn) / `<= 4 GiB` free (urgent); System RAM `<= 12 GiB` free (warn) / `<= 4 GiB` free (urgent).
- **System Vitals:**
  - CPU utilization % computed from `/proc/stat` deltas between samples (persisted in lightweight local state so stateless collector invocations can compute accurate CPU % without sleeping).
  - System RAM used / available / total, and optional swap / zram summary when present.
- **Process Discovery, Child-PID Rollup & Secret Redaction:**
  - Scans readable `/proc/<pid>` entries (`status`, `cmdline`, and AMD `fdinfo`) without elevated privileges.
  - **Child-PID rollup:** Groups worker child processes (such as `llama serve-child` spawned by `llama service` or `llama-server`) under their parent server entry via `PPid` lineage and port/alias matching, summing VRAM, GTT, and `RssAnon` into one rollup card.
  - **Stray AI process surfacing:** Surfaces local GPU-compute or recognized AI processes not owned by any configured endpoint (e.g., ad-hoc `llama-cli` / `llama cli`, standalone `llama-server`, `ollama`, `vllm`, `sglang`, `whisper`, `comfyui`, or Python ML/embedding runtimes holding GPU memory above a configurable minimum threshold, default `64 MiB`).
  - **Command-line secret redaction:** Before any process data leaves the collector, redacts values for sensitive flags (`--api-key`, `--hf-token`, `--token`, `--password`, `--secret`, `-k`), `Authorization` / `Bearer` tokens, `KEY=VALUE` env fragments, and URL credentials (`user:pass@host`).

### 2. Inference Engine Telemetry & Controls (Provider Adapter Boundary)

- **Provider Interface (`src/providers/types.mts`):**
  - Every engine backend implements a small, well-typed adapter (`probe`, `loadModel`, `unloadModel`) returning normalized `EndpointSnapshot` objects:
    - Endpoint identity (`id`, `name`, `kind`, `baseUrl`, `isLocal`, `reachable`, `mode`: `"router" | "standalone"`).
    - Lifecycle state: `"stopped" | "idle" | "loading" | "ready" | "sleeping" | "generating" | "error"`.
    - Models list: `id`, `displayName`, `status` (`"loaded" | "loading" | "sleeping" | "unloaded" | "failed"`), `ctxSize`, `params`, `sizeBytes`, `inputModalities`, `outputModalities`, `sidecars`, `source` (`"preset" | "cache" | "runtime"`), and merged `cachedSpeed`.
    - Active slots: `id`, `nCtx`, `usedTokens`, `fillPercent`, `isProcessing`.
    - Live throughput metrics: `promptTokPerSec`, `genTokPerSec`, recent rolling `min`/`avg`/`max` generation `tok/s`, `requestsProcessing`, `requestsDeferred`, `kvPreemptions`.
- **`llama.cpp` Provider (`src/providers/llama-cpp.mts`):**
  - Supports **router mode** (`llama service run` / `llama-server --models-preset`, default `http://127.0.0.1:9931`, optional unit `llama-router.service`) and **standalone mode** (`llama-server -m ...`).
  - **`GET /v1/models`:** Detects router mode when model entries include `status.value` (`loaded`, `loading`, `sleeping`, `unloaded`). Measures round-trip `latencyMs`. Extracts configured `ctx-size` from `meta.n_ctx`, `status.args` (`--ctx-size`), or `status.preset`, plus `architecture.input_modalities`, `sidecars`, and `source`.
  - **`GET /props` (standalone) / `GET /props?model=<id>` (router):** Sleep-safe query run alongside `/metrics` and `/slots` only when a model is actively `loaded`; extracts `build_info`, `total_slots`, and fallback `default_generation_settings.n_ctx`.
  - **`GET /metrics` (standalone) / `GET /metrics?model=<id>` (router):** Parses Prometheus text metrics (`llamacpp:prompt_tokens_total`, `llamacpp:prompt_seconds_total`, `llamacpp:tokens_predicted_total`, `llamacpp:tokens_predicted_seconds_total`, `llamacpp:prompt_tokens_seconds`, `llamacpp:predicted_tokens_seconds`, `llamacpp:requests_processing`, `llamacpp:requests_deferred`, `llamacpp:n_tokens_max`, `llamacpp:kv_preemptions_total`, `llamacpp:kv_cache_usage_ratio`, `llamacpp:kv_cache_tokens`). Computes instantaneous interval `tok/s` from counter deltas between polls (falling back to reported averages when counters have not advanced), preserves session token totals, tracks `metricsAvailable` on 403/404/501, and updates rolling recent `min`/`avg`/`max`.
  - **`GET /slots` (standalone) / `GET /slots?model=<id>` (router):** Reads `n_ctx`, `n_prompt_tokens` / `n_prompt_tokens_processed`, and `is_processing` to compute live context fullness % and tracks `slotsAvailable` on 403/404/501.
  - **Lifecycle actions (`POST /models/load`, `POST /models/unload`):**
    - Sends JSON `{"model": "<id>"}` with strict timeout and status validation.
    - **Single-model swap safety:** When switching models on a router endpoint with `unload_before_load` enabled (default `true`), explicitly unloads currently loaded model(s) before issuing `POST /models/load`, and serializes actions in the UI so double-clicks cannot race.
- **Multi-Endpoint Support:**
  - Supports one or more configured endpoints in `config.json` (default: single local `llama.cpp` endpoint at `http://127.0.0.1:9931`; `systemd_unit` defaults to `""` unless `llama-router.service` is detected as `LoadState=loaded`).
  - Optional remote endpoints (non-loopback hosts, e.g., another machine on a LAN or private VPN) allow laptops to inspect and switch models running on a remote workstation with dedicated remote Overview telemetry while hiding local GPU/RAM/Processes UI.
- **Cached per-`(model, ctx)` Speed, Memory, Favorites & Rolling History:**
  - Persisted at `${XDG_STATE_HOME:-~/.local/state}/omarchy-local-ai-monitor/state.json` (atomic temp-file `wx` + `renameSync`, mode `0600`, private directory checks, bounded `<= 256 KiB`).
  - Persists `speedCache` (keyed by `(endpointId, modelId, ctxSize)` storing `last`/`min`/`avg`/`max` `tok/s`, `sampleCount`, `updatedAtMs`), `memoryCache` (observed resident memory per model), `favoriteModels`, local `history` samples, per-endpoint `endpointHistory` samples, prior `/proc/stat` `cpuSample`, and `metricBaselines`.
  - Displayed alongside unloaded models in the model picker so users can see expected speed and memory footprint before loading.
- **Systemd-Aware Service Controls:**
  - Detects unit presence via `systemctl [--user] show -p LoadState -p ActiveState --value <unit>` so uninstalled units (`LoadState !== "loaded"`) do not show inactive service controls, while loaded-but-stopped units remain startable.
  - **Unload action:** Calls provider `unloadModel` via HTTP API and waits until the child process exits before returning.
  - **Free Memory / Stop Unit action:** Unloads active models via API, then stops the configured `systemd_unit` via `systemctl --user stop <unit>` (or `systemctl stop` only if explicitly configured as system scope and permitted; never escalates privileges) so systemd's `Restart=on-failure` does not immediately respawn a killed server.
  - **Start / Restart & Log Viewer:** Configurable systemd unit start/restart, live log viewer (`journalctl --user -u <unit> -f`), and optional system monitor launchers (`btop`, `amdgpu_top`) opened via the user's terminal launcher with `Commons.Util.shellQuote(...)`.

---

## User Experience

### Bar Widget (`BarWidget.qml` + `AiMonitorIcon.qml`)

- **Toolbar icon (`AiMonitorIcon.qml`):** Crisp monochrome vector icon rendered via `Ui.BarIconButton.iconComponent`, scaling optically to `Commons.Style.bar.iconCanvas` and adapting to `barForeground`, `accent`, `warning`, and `urgent` across every Omarchy theme.
- **Horizontal bar readout (compact & configurable):**
  - Reflects the primary active endpoint and local GPU/memory state without visual clutter:
    - **Generating:** Live generation `tok/s` + GPU memory (e.g., `24.5 t/s · 167G`) and optional context fill %.
    - **Loading:** Compact loading badge (`Loading…` / spinner state) + GPU memory.
    - **Ready / Sleeping:** Active model short label (opt-in) + GPU memory (and optional context fill %).
    - **Idle / Stopped:** Calm icon-only (or optional GPU memory %) when nothing is loaded.
  - All metric segments are individually toggleable in `config.json` (`show_bar_speed`, `show_bar_gpu_mem`, `show_bar_context`, `show_bar_model`).
- **Vertical bar (`root.vertical`):** Compact icon-only button sized to `barSize` with zero overflow, respecting `root.fixedEdge` and `root.underFullscreen`.
- **Distinct lifecycle states & semantic theming:**
  - `stopped`, `idle`, `loading`, `ready`, `sleeping`, `generating`, `error`.
  - `active: true` (urgent color) on memory pressure urgent threshold or endpoint/action error; dimmed/warning cue on warning threshold or sleeping state; accent highlight while actively generating.
- **Hover tooltip:** Sanitized plain-text summary (state, active model, live/cached `tok/s`, GPU VRAM+GTT or NVIDIA VRAM, RAM available, context fullness).
- **Mouse shortcuts:**
  - **Left-click:** Toggle the detail `Ui.KeyboardPanel` popup (`PopupPanel.qml`).
  - **Middle-click:** Force an immediate refresh.

### Detail Popup (`PopupPanel.qml` / `Ui.KeyboardPanel` + `PopupContent.qml`)

- **Header:** Icon, title (**Local AI Monitor**), lifecycle state pill, endpoint selector chips (shown when multiple endpoints are configured), manual refresh button, and config editor button.
- **Tabs:**
  1. **`Overview` (default):**
     - **Active Engine & Throughput card:** Active model name, preset `ctx-size`, input/output modalities, live prompt & generation `tok/s` (plus recent `min`/`avg`/`max`), active slot context fill bar (`used / n_ctx`), and quick **Unload** (or **Start Service** when a local installed unit is stopped).
     - **Remote Endpoint card (remote endpoints only):** Clean host, `HTTPS`/`HTTP` transport badge, `/v1/models` RTT latency (`ms`), loaded/sleeping/loading model inventory counts, slot capacity, `build_info` from `/props`, and capability warnings when `/metrics` or `/slots` are disabled.
     - **Slots & Session card (both local and remote when reachable with an active model):** Active/queued request counts, per-slot occupancy bars when multiple slots exist, session token totals (`prompt` / `gen`), KV cache usage %, KV preemptions (when `> 0`), and active model parameter count / memory footprint.
     - **GPU Memory card (local endpoints only, 3-tier bar):** `AI / Other / Free` stacked progress bar with `GiB free` warn/urgent threshold lines and `Ui.PanelToolTip` hover tooltips; on AMD APUs shows combined `VRAM + GTT` pool with dedicated `VRAM` and shared `GTT` sub-lines; on NVIDIA shows dedicated `VRAM`; plus GPU busy %, temperature, power (W), and clock (MHz).
     - **System Memory & CPU card (local endpoints only, 3-tier bar):** `AI / Other / Free` stacked RAM bar (`RssAnon`-accurate) with `GiB free` warn/urgent threshold lines and hover tooltips, CPU %, and optional swap/zram readout.
     - **Activity History (local) / Remote Activity (remote):** 5-minute rolling `SparklineGraph` tiles with explicit visual gaps — `GPU Mem`, `System RAM`, and `Gen Speed` for local endpoints; `Gen Speed`, `Context %`, and `Latency ms` for remote endpoints.
  2. **`Models (N)`:**
     - Scrollable, keyboard-navigable list of all models from the selected endpoint (loaded/loading/sleeping pinned first, then favorites `★`, then preset models, then cached models).
     - Each row displays favorite toggle (`★`/`☆`), model display name, observed or estimated memory footprint, configured `ctx-size`, modality badges (`text`, `image`, `audio`, `video`), cached `(model, ctx)` `tok/s` when unloaded, and 1-click **Load** / **Switch** / **Unload** button.
     - Context-aware hint line omits `l logs` when no installed systemd unit is present.
  3. **`Processes (N)` (local endpoints only; hidden when a remote endpoint is active):**
     - Local AI & GPU-compute process table with child-PID rollup (parent server + worker count, resident VRAM/GTT, `RssAnon`, redacted command line) and highlighted badge for stray AI processes outside configured endpoints.
     - Service & diagnostic controls: systemd `Start` / `Stop` / `Restart` and **View Logs** (`journalctl`) gated on `LoadState=loaded`, plus **Open Config** and optional **btop** / **amdgpu_top** launchers.
- **Keyboard-first navigation (while popup is open):**
  - `Tab` / `Shift+Tab` (and `Backtab`): cycle configured endpoints.
  - `Left` / `Right` (routed through `Commons.Util.readingKey(event)` for RTL compatibility): switch between available tabs.
  - `Up` / `Down` (and `j` / `k`): move selection across models when on the **Models** tab.
  - `Enter` / `Space`: load/switch to the selected model (or unload if already active) on the **Models** tab.
  - `f`: toggle favorite (`★`) on the selected model on the **Models** tab.
  - `u`: unload active model.
  - `r`: refresh immediately.
  - `l`: open service logs in terminal (when an installed systemd unit is configured).
  - `Escape`: close popup.
- **Footer:** Locale-formatted last-updated timestamp (`Qt.locale(Commons.I18n.formatLocale)`), active endpoint host, and sanitized error/warning banner (e.g., endpoint unreachable, memory pressure warning, or unsafe `config.json` permissions).

### Adaptive Polling & Idle Preservation

To protect laptop battery life and avoid resetting `llama.cpp`'s `--sleep-idle-seconds` timer:

- **Fast tier (`poll_fast_sec`, default `2s`):** Active only when the popup is open OR an endpoint state is `generating` or `loading`.
- **Active tier (`poll_active_sec`, default `10s`):** Popup closed, at least one model is `loaded` (`ready`) or an active local AI GPU process is running.
- **Idle tier (`poll_idle_sec`, default `30s`):** Popup closed AND no model is loaded (`idle`, `stopped`, or `sleeping`).
- **Sleep-safe probing:** Polling NEVER invokes inference endpoints (`/v1/chat/completions`, `/v1/completions`, `/v1/embeddings`). When a model reports `status.value === "sleeping"`, the collector skips `/slots` and `/metrics` queries for that model while the popup is closed.
- **Visibility gating:** All background polling pauses automatically when `root.underFullscreen`, `bar.barHidden`, `bar.sessionLocked`, or `!autoRefresh`.

---

## Configuration & State

### Config File (`config.json`)

All user configuration lives exclusively in a single mode-`0600` JSON file at:
`${XDG_CONFIG_HOME:-~/.config}/omarchy-local-ai-monitor/config.json`

No environment variable overrides, no `shell.json` widget settings, and never reads other tools' config files.

```json
{
  "endpoints": [
    {
      "id": "local",
      "name": "Local llama.cpp",
      "kind": "llama-cpp",
      "base_url": "http://127.0.0.1:9931",
      "api_key": "",
      "allow_insecure_http": false,
      "systemd_unit": "llama-router.service",
      "systemd_scope": "user",
      "unload_before_load": true
    }
  ],
  "display": {
    "show_bar_speed": true,
    "show_bar_gpu_mem": true,
    "show_bar_context": false,
    "show_bar_model": false,
    "show_swap": true
  },
  "polling": {
    "auto_refresh": true,
    "poll_fast_sec": 2,
    "poll_active_sec": 10,
    "poll_idle_sec": 30
  },
  "thresholds": {
    "warn_gpu_available_gib": 8,
    "urgent_gpu_available_gib": 4,
    "warn_ram_available_gib": 12,
    "urgent_ram_available_gib": 4,
    "stray_gpu_min_mib": 64
  },
  "tools": {
    "terminal_command": "xdg-terminal-exec",
    "show_btop": true,
    "show_amdgpu_top": true
  }
}
```

- **Default zero-config operation:** If `config.json` does not exist yet, the plugin runs out of the box with the default local `llama.cpp` endpoint (`http://127.0.0.1:9931`; `systemd_unit` auto-detected only if `llama-router.service` is `LoadState=loaded`, otherwise `""`) and auto-detected local GPU/RAM telemetry — no mandatory setup step required.
- **Bootstrap & live reload:** Clicking **Open Config** runs `node dist/collect.mjs --init-config && omarchy-launch-editor <configPath>`. `BarWidget.qml` watches `config.json` via `FileView { watchChanges: true; preload: false }` so edits reload automatically without ever loading secret API keys into QML memory.
- **Fail-closed descriptor verification:** Before reading any bytes from `config.json`, the collector verifies the config directory via `lstatSync` (real non-symlink directory, owned by current effective UID, not group/world-writable `(mode & 0o0022) === 0`) and opens `config.json` with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, then checks `fstatSync` for regular file, current effective UID ownership, size `<= 64 KiB`, and private permissions `(mode & 0o7077) === 0`, reading bounded chunks from the same descriptor. Unsafe files fail closed with an actionable warning (`chmod 600`); `--init-config` validates the directory, creates missing files atomically (`wx`, mode `0600`), rejects existing group/world-writable or special-mode files, and safely tightens owned read-open files (`0644 -> 0600`, `0444 -> 0400`) via `fchmodSync` without overwriting user content.

### State Cache (`state.json`)

- Stored at `${XDG_STATE_HOME:-~/.local/state}/omarchy-local-ai-monitor/state.json` (mode `0600`, fail-closed private directory & descriptor checks, atomic `wx` temp-file + rename, bounded `<= 256 KiB`).
- Persists `speedCache`, `memoryCache`, `favoriteModels`, local `history`, per-endpoint `endpointHistory`, previous `/proc/stat` `cpuSample`, and previous `/metrics` `metricBaselines` for accurate delta computation across collector runs.
- Never stores API keys or unredacted command lines.

---

## Tech Stack

- **Host runtime:** Omarchy 4.5 / 4.6+ running Quickshell on Qt 6.12+.
- **UI layer:** QML (`AiMonitorIcon.qml`, `BarWidget.qml`, `PopupPanel.qml`, `PopupContent.qml`, `PlainText.qml`, `SparklineGraph.qml`) using `Ui.BarWidget`, `Ui.BarIconButton`, `Ui.KeyboardPanel`, `Ui.PanelToolTip`, `Commons.Color`, `Commons.Style`, `Commons.I18n`, `Commons.Translations`, `Commons.Util`, `QtQuick.Shapes`, and `Quickshell.Io`.
- **Collector & pure logic (100% TypeScript, zero runtime dependencies):**
  - Source authored in strict TypeScript under `src/*.mts`.
  - Compiled by `pnpm build` (`tsc -p tsconfig.build.json && node scripts/emit-qml-model.mjs`) into committed zero-dependency runtime artifacts:
    - `Model.js`: ES2017 `.pragma library` for QML formatting, normalization, severity, tooltips, sanitization, and synthetic preview snapshots.
    - `dist/*.mjs`: Node 22+ ESM modules using only Node built-ins (`node:fs`, `node:http`, `node:https`, `node:child_process`, `node:os`, `node:path`, `node:url`).
  - Zero `node_modules` required at runtime so `omarchy plugin add` works directly from git.
- **Dev toolchain:** `pnpm`, `@biomejs/biome` (lint & format), `typescript` (strict typecheck & emit), and `vitest` (unit tests).
- **Localization:** Flat JSON catalogs under `i18n/` (`en.json` baseline, extensible to all Omarchy locales) loaded live through `Commons.Translations`, verified for key/placeholder parity by `tests/i18n.test.ts`.

---

## Commands

```bash
# Install dev dependencies
pnpm install --ignore-scripts

# Full local quality gate (Biome lint + TS typecheck + Vitest + build runtime JS)
pnpm check

# Individual dev targets
pnpm lint           # biome check .
pnpm format         # biome format --write .
pnpm typecheck      # tsc --noEmit
pnpm test           # vitest run
pnpm build          # tsc -p tsconfig.build.json && node scripts/emit-qml-model.mjs
pnpm qmllint        # scripts/qmllint.sh: qmllint with temp `qs` import root
pnpm preview        # scripts/preview.sh [state] [tab] [out]: offscreen render from synthetic data to preview.png
pnpm clean          # rm -rf dist Model.js coverage
pnpm dev:install    # pnpm check + clean copy to ~/.config/omarchy/plugins/<id> + validate + rescan
pnpm dev:uninstall  # disable + remove local install dir + rescan

# Offscreen Omarchy bar visual verification
omarchy agent look plugin ~/.config/omarchy/plugins/io.github.majjhima.local-ai-monitor --set previewState=generating
omarchy agent look plugin ~/.config/omarchy/plugins/io.github.majjhima.local-ai-monitor --set previewState=amd-apu
omarchy agent look plugin ~/.config/omarchy/plugins/io.github.majjhima.local-ai-monitor --set previewState=nvidia
omarchy agent look plugin ~/.config/omarchy/plugins/io.github.majjhima.local-ai-monitor --set previewState=pressure
omarchy agent look plugin ~/.config/omarchy/plugins/io.github.majjhima.local-ai-monitor --set previewState=remote
```

---

## Project Structure

Repository root is directly marketplace-ready (zero symlinks; `node_modules/` and `coverage/` gitignored; `dist/` and `Model.js` committed):

```text
omarchy-local-ai-monitor/
├── manifest.json                 # Omarchy schemaVersion: 1 plugin manifest
├── AiMonitorIcon.qml             # Monochrome vector toolbar icon
├── BarWidget.qml                 # Entry point: bar button, FileView watcher, adaptive timers, lazy PopupPanel loader
├── PopupPanel.qml                # Lazy-loaded Ui.KeyboardPanel wrapper for reliable keyboard focus & offscreen previews
├── PopupContent.qml              # Overview (local & remote), Models (N), and Processes (N) views + keyboard navigation
├── PlainText.qml                 # Reusable Text wrapper enforcing textFormat: Text.PlainText
├── SparklineGraph.qml            # Rolling Canvas sparkline component with explicit gap rendering
├── Model.js                      # Committed ES2017 .pragma library build of src/model.mts
├── dist/                         # Committed zero-dep Node ESM build of src/**/*.mts
├── examples/
│   ├── llama-router.service      # Optional user systemd unit starter template
│   └── models.ini                # Optional llama.cpp router preset starter template
├── src/
│   ├── model.mts                 # Pure TS snapshot schema, 3-tier memory math, formatting, severity, sanitization, previews
│   ├── config.mts                # Mode-0600 config.json validation, defaults, --init-config, URL & unit validators
│   ├── state.mts                 # Atomic state.json persistence for (model, ctx) speed cache & counter deltas
│   ├── hardware/
│   │   ├── amdgpu.mts            # amdgpu sysfs (VRAM + GTT + busy + temp + power + clocks) & fdinfo parser
│   │   ├── nvidia.mts            # nvidia-smi GPU & compute-apps parser with idle/D3cold awareness
│   │   ├── system.mts            # /proc/meminfo, /proc/stat CPU delta, /proc/<pid> RssAnon & child-PID rollup
│   │   └── redact.mts            # Command-line and error secret redaction
│   ├── providers/
│   │   ├── types.mts             # Engine-agnostic InferenceProvider interface
│   │   ├── http.mts              # Safe node:http/https client (loopback/HTTPS policy, no redirects, timeouts, caps)
│   │   └── llama-cpp.mts         # llama.cpp router & standalone provider (/v1/models, /metrics, /slots, load/unload)
│   ├── actions.mts               # Model load/switch/unload and systemd-aware service control
│   └── collect.mts               # CLI entrypoint invoked by QML Process
├── scripts/
│   ├── emit-qml-model.mjs        # Downlevels src/model.mts to ES2017 .pragma library Model.js
│   ├── qmllint.sh                # qmllint against the installed Omarchy shell's qs.* modules
│   └── preview.sh                # Offscreen bar + popup render from synthetic data (zero host/network access)
├── i18n/
│   └── en.json                   # English catalog (+ optional additional Omarchy language catalogs)
├── tests/
│   ├── model.test.ts             # 3-tier memory math, formatting, severity, tooltips, markup sanitization
│   ├── config-state.test.ts      # Mode-0600 config security, URL/unit validation, atomic state cache
│   ├── amdgpu.test.ts            # AMD VRAM+GTT sysfs + fdinfo deduplication (small & large carveout fixtures)
│   ├── nvidia.test.ts            # nvidia-smi GPU & compute-apps parsing + D3cold/missing-binary fallback
│   ├── system-procs.test.ts      # RssAnon vs VmRSS/mmap, child-PID rollup, stray AI discovery, secret redaction
│   ├── llama-cpp.test.ts         # Router & standalone /v1/models, /metrics delta tok/s, /slots, sleep-safe polling
│   └── i18n.test.ts              # Catalog key, non-empty value, and placeholder parity tests
├── .github/workflows/ci.yml      # CI: pnpm check + committed build artifact drift check
├── package.json                  # pnpm scripts + devDependencies only
├── pnpm-lock.yaml                # Reproducible lockfile
├── tsconfig.json                 # Strict TypeScript config (typecheck)
├── tsconfig.build.json           # Build config emitting dist/**/*.mjs
├── tsconfig.qml.json             # ES2017 build of src/model.mts wrapped into Model.js
├── biome.json                    # Biome lint/format config
├── vitest.config.ts              # Vitest config
├── SPEC.md                       # Living specification
├── AGENTS.md                     # Repository guidelines for agents
├── preview.png                   # Synthetic marketplace screenshot preview
├── README.md                     # Install, config, usage, security & privacy disclosure, development
├── LICENSE                       # MIT license
└── .gitignore                    # Excludes node_modules/, coverage/, logs, .env*
```

---

## Code Style & Security Invariants

### QML Conventions (Omarchy 4.5 / 4.6+ & Qt 6.12)

- Always qualify imports: `import qs.Commons as Commons` and `import qs.Ui as Ui`. Never use unqualified `Color.*` or legacy `Color.bg` / `Color.fg`.
- Use `root.bar ? root.bar.barForeground : Commons.Color.foreground`, `Commons.Color.popups.*`, `Commons.Color.accent`, `Commons.Color.warning`, `Commons.Color.urgent`, `Commons.Color.muted`.
- Use `Commons.Style.space()`, `Commons.Style.font.*`, `Commons.Style.duration(ms)`, `Commons.Style.easeOut`, and `Commons.I18n.formatNumber()` for layout, motion, and localized numbers.
- Enforce `textFormat: Text.PlainText` on every `Text` element via `PlainText.qml`. Sanitize dynamic strings passed to `tooltipText` or notifications with `Model.sanitizePlainText(...)` and quote shell arguments with `Commons.Util.shellQuote(...)`.
- Never access Omarchy host internals, spawn a second `quickshell` process, or hardcode machine-specific paths/hostnames.

### TypeScript & Collector Security Invariants

- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`).
- Zero runtime dependencies (Node built-ins only); Biome formatting (2-space indent, double quotes, semicolons, 100-char line width).
- **Network policy:**
  - Loopback endpoints (`127.0.0.1`, `localhost`, `[::1]`) may use `http://` or `https://`.
  - Non-loopback endpoints require `https://` unless the user explicitly sets `"allow_insecure_http": true` on that endpoint.
  - Rejects URLs containing embedded userinfo, rejects all HTTP `3xx` redirects (preventing `Authorization` header leakage), enforces hard request timeouts and response size caps (`512 KiB` max).
- **Process & shell safety:**
  - Uses `execFile` / `execFileSync` (never shell string interpolation) inside the Node collector for `nvidia-smi` and `systemctl`.
  - Validates `systemd_unit` names against `^[A-Za-z0-9@._:-]+\.service$` before invoking `systemctl` or opening `journalctl`.
  - Redacts all secrets from command lines, API errors, stdout, and stderr.

---

## Testing Strategy

1. **Pure model & UI safety (`tests/model.test.ts`):** 3-tier GPU and RAM bar math (unified AMD APU + discrete NVIDIA + CPU-only), `RssAnon` non-double-counting, threshold severity, bar label formatting per lifecycle state, tooltip assembly, and HTML/rich-text markup neutralization.
2. **Hardware collectors (`tests/amdgpu.test.ts`, `tests/nvidia.test.ts`, `tests/system-procs.test.ts`):** Fixtures covering small-carveout AMD APU (`512 MiB` VRAM + `176.6 GiB` GTT), larger-carveout AMD APU (`8 GiB` VRAM + `46.6 GiB` GTT), DRM `fdinfo` client-ID deduplication, `nvidia-smi` output and D3cold/missing-driver handling, `RssAnon` vs `VmRSS` with large `mmap` `RssFile`, `llama serve-child` parent rollup, stray AI process detection, and command-line secret redaction.
3. **Engine provider (`tests/llama-cpp.test.ts`):** Router mode and standalone mode `/v1/models` parsing, `/metrics` Prometheus parsing and delta `tok/s` calculation, `/slots` context fullness, `sleeping` state skipping active probes, single-model swap `unload -> load` ordering, and HTTP redirect/size-cap/timeout rejection.
4. **Config & state (`tests/config-state.test.ts`):** Mode-`0600` fail-closed descriptor validation, symlink rejection, `--init-config` atomic creation and permission repair, URL/unit validation, and atomic `(model, ctx)` speed cache persistence.
5. **Localization parity (`tests/i18n.test.ts`):** Verifies all `i18n/*.json` catalogs share identical keys, non-empty values, and matching `%1`–`%4` placeholders with `i18n/en.json`.
6. **Static, visual & live runtime verification:** `pnpm check`, `pnpm qmllint`, `pnpm preview`, `pnpm dev:install` (`omarchy plugin validate` + `omarchy-shell shell rescanPlugins`), and `omarchy agent look plugin` across states (`idle`, `generating`, `amd-apu`, `nvidia`, `pressure`, `error`).

---

## Boundaries

- **Always:**
  - Keep `dist/**/*.mjs` and `Model.js` in sync with `src/**/*.mts` via `pnpm build` and verify zero runtime `node_modules` imports.
  - Keep all repository files, fixtures, screenshots, and docs completely generic — never commit personal hostnames, OS usernames, local filesystem paths, tailnet domains, or credentials.
  - Validate and bound all external HTTP responses, sysfs/proc files, and untrusted strings before display.
  - Run `pnpm check`, `pnpm qmllint`, and `omarchy plugin validate` before finishing.
- **Ask first:**
  - Enabling/restarting live shell services (`omarchy plugin enable`, `omarchy restart shell`).
  - Adding runtime dependencies or committing/pushing to git.
- **Never:**
  - Store API keys in `shell.json`, `manifest.json`, `state.json`, or repository files.
  - Ship symlinks or `node_modules/` in the installed plugin folder or git repository.
  - Wake a sleeping model or trigger inference requests during background polling.
  - No sudo, pkexec, or setuid helpers are ever used, and untrusted data is never interpolated into shell commands.

---

## Success Criteria

1. `pnpm check` (`biome check`, `tsc --noEmit`, `vitest run`, `pnpm build`) passes with zero errors, and `git diff --exit-code -- dist Model.js` is clean in CI.
2. `pnpm qmllint` exits `0` with zero errors across all `*.qml` files.
3. `pnpm dev:install` installs a zero-symlink clean copy at `~/.config/omarchy/plugins/io.github.majjhima.local-ai-monitor/`, passes `omarchy plugin validate`, and registers via `omarchy-shell shell rescanPlugins`.
4. `omarchy agent look plugin` and `pnpm preview` render clean, theme-faithful bar and popup states with zero QML runtime errors and zero live host/network access.
5. Accurately reports AMD APU VRAM + GTT, discrete NVIDIA VRAM, `RssAnon` AI RAM, child-PID rollups, stray AI processes, and `llama.cpp` router/standalone model & throughput telemetry across all reference hardware profiles.
6. Keyboard navigation (`Tab` endpoints, `←`/`→` tabs, `↑`/`↓`/`j`/`k` models), favorites, cached per-`(model, ctx)` speeds, adaptive polling, remote endpoint overview, and systemd-aware unload/stop all function reliably without resetting idle sleep timers.

---

## Out of Scope (V1)

- Built-in Hugging Face model downloader or model cache manager.
- `models.ini` / `presets.ini` editor or launch-flag builder.
- Sandbox / chat CLI inside the popup.
- Native Ollama / vLLM / TGI HTTP API providers (the provider interface and generic stray GPU-process visibility ship in V1; additional engine adapters are planned for V2).
- Root or privileged system-service management (no sudo or pkexec is required).
