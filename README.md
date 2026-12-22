# Local AI Monitor for Omarchy

An [Omarchy](https://omarchy.org/) shell bar-widget plugin (`io.github.majjhima.local-ai-monitor`) for monitoring local AI inference engines alongside unified and discrete GPU memory.

## Goals

- **True AMD APU unified-memory visibility:** Reads both dedicated VRAM and shared **GTT** memory (`amdgpu` sysfs + `/proc/<pid>/fdinfo`) so APUs with small BIOS VRAM carveouts report model memory accurately.
- **Discrete NVIDIA GPU support:** Reads VRAM, per-process compute memory, utilization, temperature, and power via `nvidia-smi`.
- **3-tier memory bars (AI / Other / Free):** Breaks down both GPU memory and System RAM (using `RssAnon` so reclaimable `mmap`-backed model files aren't miscounted as RAM pressure).
- **Engine-agnostic telemetry & controls:** Starts with `llama.cpp` (both router mode and standalone `llama-server` / `llama serve-child`) plus generic local GPU-compute process discovery, behind a provider adapter boundary for future engines (Ollama, vLLM, embedding/audio/vision servers).
- **Lightweight & keyboard-first:** Adaptive polling, right-click quick-unload, cached per-`(model, ctx)` `tok/s` history, systemd-aware unload/stop actions, and full Omarchy theme integration.

## Status

Initial repository scaffold — specification and implementation in progress.

## License

[MIT](LICENSE)
