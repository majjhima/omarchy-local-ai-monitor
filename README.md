# Local AI Monitor for Omarchy

![Local AI Monitor preview](preview.png)

An [Omarchy](https://omarchy.org/) shell bar-widget plugin (`io.github.majjhima.local-ai-monitor`) for monitoring local AI inference engines alongside AMD APU unified memory (VRAM + GTT), discrete NVIDIA VRAM, `RssAnon`-accurate AI RAM, and local GPU compute processes.

## Features

- **True AMD APU unified-memory visibility (`amdgpu` sysfs + DRM `fdinfo`):** Reads both dedicated VRAM and shared **GTT** memory (`mem_info_vram_*`, `mem_info_gtt_*`) plus per-process `drm-resident-vram` / `drm-resident-gtt` deduplicated by `(pid, drm-driver, drm-client-id)`. Works accurately on both small BIOS carveout APUs (e.g., `512 MiB` VRAM + `176 GiB` GTT) and larger carveout APUs (e.g., `8 GiB` VRAM + `46 GiB` GTT).
- **Discrete NVIDIA GPU support (`nvidia-smi`):** Reads VRAM used/total, per-process compute memory, utilization, temperature, power, and graphics clock — while skipping idle probes when a laptop dGPU is D3cold-suspended.
- **3-tier memory bars (`AI / Other / Free`):** Splits both GPU memory and System RAM cleanly into AI, desktop/other, and free tiers, using `/proc/<pid>/status` **`RssAnon`** (never `VmRSS`) so reclaimable `mmap`-backed model files are not miscounted as RAM pressure.
- **Native `llama.cpp` router & standalone support:**
  - Auto-detects router mode (`llama service run` / `llama-server --models-preset`, default `http://127.0.0.1:9931`) and standalone `llama-server`.
  - Shows live prompt and generation `tok/s` (plus recent `min / avg / max`) from `/metrics`, active slot context fullness from `/slots`, and preset `ctx-size` / modalities from `/v1/models`.
  - Persists per-`(model, ctx)` speed history, favorite pins (`★`), and remembered resident memory sizes locally so unloaded models show expected `tok/s` and estimated/remembered RAM before loading.
  - 1-click **Load / Switch / Unload** with single-model swap safety (`unload_before_load`, waiting for child exit before loading), plus systemd **Start / Stop / Restart** service controls on the Processes tab.
- **Rolling Activity History & Remote Endpoint Mode:** 5-minute rolling sparklines for GPU memory %, System RAM %, and generation `tok/s` on local endpoints — and dedicated **Remote Endpoint** and **Remote Activity** (gen speed, context %, latency ms) cards when a remote endpoint is selected (hiding local GPU/RAM cards and the Processes tab). **Slots & Session** (per-slot bars, active/queued counts, session token totals, KV cache/preemptions) is shown for both local and remote endpoints whenever a model is loaded.
- **Threshold visibility:** Memory cards display warning and urgent threshold lines (in unified `GiB free`) with hover tooltips.
- **Process rollup & stray AI visibility:** Rolls up worker child processes (such as `llama serve-child`) under their parent server card, surfaces stray local AI/GPU compute processes, and redacts sensitive CLI flags/tokens automatically.
- **Adaptive, sleep-safe polling:** Polls quickly (`2s`) only when the popup is open or a model is loading/generating; slows to `10s` when ready and `30s` when idle; never hits inference endpoints or wakes sleeping models (`--sleep-idle-seconds`); pauses automatically when fullscreen, bar hidden, or session locked.
- **Keyboard-first popup & full Omarchy theming:** Supports horizontal and vertical bars, live Omarchy theme colors, motion settings, and localization via `Commons.Translations`.

## Installation

Requires Omarchy 4.5 / 4.6+ and Node.js 22+ (no build step or `node_modules` required at runtime):

```bash
omarchy plugin add https://github.com/majjhima/omarchy-local-ai-monitor
omarchy bar put io.github.majjhima.local-ai-monitor --section right
```

To remove:

```bash
omarchy plugin remove io.github.majjhima.local-ai-monitor
```

## Configuration

The plugin runs out of the box with zero configuration against a local `llama.cpp` server on `http://127.0.0.1:9931`. `systemd_unit` defaults to `""` unless `llama-router.service` is installed (`LoadState=loaded`) in your user systemd session, so fresh installs without a service do not show inactive service controls.

To customize endpoints (including optional remote LAN/VPN hosts), display toggles, polling tiers, or memory pressure thresholds, click the gear icon in the popup (or **Config** in the Processes tab) to initialize and edit:

```text
${XDG_CONFIG_HOME:-~/.config}/omarchy-local-ai-monitor/config.json
```

Example configuration (mode `0600`):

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
    },
    {
      "id": "workstation",
      "name": "Remote GPU",
      "kind": "llama-cpp",
      "base_url": "https://gpu-host.example.test:9931",
      "api_key": "",
      "allow_insecure_http": false,
      "systemd_unit": "",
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

Speed history, remembered model memory sizes, favorites, rolling history samples, and counter baselines are stored separately in mode-`0600` `${XDG_STATE_HOME:-~/.local/state}/omarchy-local-ai-monitor/state.json` (never stores credentials).

### Threshold Options & Host-Aware Defaults

When `config.json` does not exist yet (or omits a threshold key), the plugin automatically selects sensible defaults based on your detected GPU topology and total RAM — and initializes new `config.json` files (`--init-config`) with those host-appropriate values. Any value you explicitly set in `config.json` always takes precedence.

- `warn_gpu_available_gib` / `urgent_gpu_available_gib`: Available GPU memory / unified pool (GiB) thresholds at or below which warning / urgent highlights trigger. (Legacy `warn_gpu_percent` / `urgent_gpu_percent` keys remain supported as a fallback when the GiB keys are omitted.)
- `warn_ram_available_gib` / `urgent_ram_available_gib`: Available System RAM (GiB) thresholds at or below which warning / urgent alerts trigger.
- `stray_gpu_min_mib`: Minimum GPU memory (MiB, default `64`) required before an unrecognized non-desktop process (outside known AI names like `llama`, `ollama`, `vllm`, `whisper`, etc.) is surfaced as a **Stray** GPU-compute process on the Processes tab.

Recommended baselines (assuming a typical desktop with a browser and editor running):

| Host profile                                                    | `warn_gpu_available_gib` | `urgent_gpu_available_gib` | `warn_ram_available_gib` | `urgent_ram_available_gib` | Reasoning                                                                                                                                             |
| --------------------------------------------------------------- | -----------------------: | -------------------------: | -----------------------: | -------------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Large unified AMD APU** (`>= 120 GiB` RAM, e.g. 128–192 GiB)  |                     `16` |                        `8` |                     `16` |                        `8` | Keeps 16/8 GiB headroom for other services, browser/IDE spikes, and avoids evicting hot `mmap` weights or hitting swap/zram.                          |
| **Mid-size unified AMD APU** (`40–119 GiB` RAM, e.g. 48–64 GiB) |                      `8` |                        `4` |                     `10` |                        `5` | Balances large GTT model allocations against desktop headroom without premature alerts.                                                               |
| **Discrete GPU** (e.g. 8 GiB / 12–16 GiB / 24 GiB VRAM)         |              `1 / 2 / 3` |            `0.5 / 1 / 1.5` |               `8` / `12` |                  `4` / `6` | Discrete VRAM is packed tightly by design and does not draw from System RAM, so RAM pressure is purely OS + apps + `RssAnon` (`12/6` at `>= 48 GiB`). |

## Launching CLI Agent Harnesses with the Active Model

If you run `llama.cpp` in router mode and switch models from the bar widget, you can launch CLI agent harnesses such as `omp`, `pi`, or other tools that accept `--model` directly against whichever model is currently `loaded` instead of their last-used model.

Example shell function (adjust the provider name and endpoint URL to match your harness config):

```bash
omp-local() {
  local active
  active=$(curl -sf --max-time 2 http://127.0.0.1:9931/v1/models \
    | jq -r '.data[] | select(.status.value == "loaded") | .id' \
    | head -n 1)
  if [[ -n "$active" ]]; then
    omp --model="local-llama/$active" "$@"
  else
    omp "$@"
  fi
}
```

The same pattern works with `pi` (e.g., `pi --model="local-llama/$active" "$@"`) and other CLI agent harnesses, and can point at a remote HTTPS router endpoint (`https://gpu-host.example.test:9931/v1/models`) from laptops. Because `GET /v1/models` is read-only, checking the active model will not trigger `--models-autoload`.

## Shortcuts

- **Bar widget:**
  - **Left-click:** Toggle detail popup
  - **Middle-click:** Force refresh
- **Popup keyboard shortcuts:**
  - `Tab` / `Shift+Tab`: Switch between configured endpoints
  - `←` / `→`: Switch between **Overview**, **Models**, and **Processes** tabs
  - `↑` / `↓` or `j` / `k`: Navigate models (on the **Models** tab)
  - `Enter` / `Space`: Load, switch to, or unload the selected model
  - `f`: Toggle favorite (`★`) on the selected model
  - `u`: Unload active model
  - `r`: Refresh immediately
  - `l`: Open systemd unit logs (`journalctl`) in terminal (when an installed unit is configured)
  - `Esc`: Close popup

## Security & Privacy Disclosure

- **Zero root privileges:** Reads standard Linux `/sys/class/drm`, `/proc`, and optional `nvidia-smi` / `systemctl --user`.
- **Fail-closed config security:** Verifies `config.json` is a regular, user-owned, mode-`0600` file (no symlinks, `<= 64 KiB`) before reading any bytes; secrets are never loaded into QML memory, printed in logs, or saved to `state.json`.
- **Strict network boundaries:** Only contacts endpoints explicitly listed in `config.json` (default `http://127.0.0.1:9931`). Remote endpoints require `https://` unless `"allow_insecure_http": true` is explicitly set; HTTP `3xx` redirects are refused so bearer tokens can never be forwarded; all responses are timeout- and size-bounded.
- **UI & command safety:** Every QML text element enforces `Text.PlainText`, tooltip/notification sinks are sanitized against markup, CLI process lines have secrets redacted, `systemd_unit` names are strictly validated, and all terminal launches use `Commons.Util.shellQuote`.

## Development

```bash
pnpm install --ignore-scripts
pnpm check          # Biome lint + TypeScript typecheck + Vitest + build dist/ & Model.js
pnpm qmllint        # Lint *.qml against installed Omarchy shell modules
pnpm preview        # Render synthetic preview.png offscreen (no host data or network)
pnpm dev:install    # Build, clean-install to ~/.config/omarchy/plugins/, validate, and rescan
```

See [SPEC.md](SPEC.md) for the full technical specification.

## License

[MIT](LICENSE)
