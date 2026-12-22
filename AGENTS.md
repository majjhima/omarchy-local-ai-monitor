# Repository Guidelines

Public MIT Omarchy 4.5 / 4.6+ shell bar-widget plugin (`io.github.majjhima.local-ai-monitor`, display name **Local AI Monitor**) for monitoring GPU/unified memory (AMD VRAM + GTT, NVIDIA VRAM), `RssAnon` AI RAM, system vitals, and local AI inference engines (`llama.cpp` router & standalone in V1). See `SPEC.md` for architecture, data sources, and UI details.

## Build & Verification

- Source lives in `src/**/*.mts` (strict TypeScript, zero runtime dependencies, Biome formatting, Vitest tests).
- `pnpm build` emits committed zero-dependency runtime artifacts (`dist/**/*.mjs` and ES2017 `.pragma library` `Model.js`). Keep these committed and in sync so `omarchy plugin add` works directly from git with zero build step and zero `node_modules`.
- Run `pnpm check`, `pnpm qmllint`, and `pnpm dev:install` before finishing changes. Verify visual states offscreen with `omarchy agent look plugin` and regenerate `preview.png` via `pnpm preview` (synthetic data only) when UI layout changes.
- Restart the shell (`omarchy restart shell`) only when asked or after confirming live QML testing in a running session.

## Rules

- **Public repo hygiene:** Never commit personal hostnames, OS usernames, home directory paths, tailnet/VPN domains, IP addresses, or credentials in code, tests, docs, or `preview.png`. Use generic hardware profiles and RFC example addresses only.
- **Configuration & state:** All user configuration lives exclusively in mode-`0600` `${XDG_CONFIG_HOME:-~/.config}/omarchy-local-ai-monitor/config.json` (fail-closed descriptor checks; no env overrides, no `shell.json` widget settings, never read other tools' configs). Speed history and counter deltas live in mode-`0600` `${XDG_STATE_HOME:-~/.local/state}/omarchy-local-ai-monitor/state.json` (atomic writes, never stores secrets).
- **QML & Omarchy compatibility:** Use Qt 6.12-safe qualified imports (`import qs.Commons as Commons`, `import qs.Ui as Ui`), never bare `Color.*` or removed `Color.bg`/`Color.fg`. Use `Commons.Style.space()`, `Commons.Style.duration(ms)`, `Commons.Style.easeOut`, and `Commons.I18n.formatNumber()`. Support both horizontal and vertical bars (`root.vertical`, `root.fixedEdge`, `root.underFullscreen`).
- **UI & shell safety:** Use `PlainText` (`Text.PlainText`) for every text element, `Model.sanitizePlainText(...)` for tooltips and notifications, `Commons.Util.shellQuote(...)` for any `bar.run(...)` call, and `execFile` (no shell interpolation) in Node. Validate `systemd_unit` names strictly and redact secrets from process command lines and errors.
- **Hardware & engine invariants:**
  - On AMD APUs, read both VRAM and GTT (`mem_info_vram_*`, `mem_info_gtt_*`) and per-process `drm-resident-vram` / `drm-resident-gtt` deduplicated by `(pid, drm-driver, drm-client-id)`.
  - Use `RssAnon` (never `VmRSS`) for AI system RAM accounting so `mmap`-backed model files are not miscounted as RAM pressure.
  - Keep background polling adaptive and sleep-safe: never hit inference endpoints or wake sleeping models/dGPUs during idle polls.
- **Marketplace & i18n parity:** Keep `manifest.json`, `README.md`, `LICENSE`, and `preview.png` marketplace-ready at root with zero symlinks, and keep all `i18n/*.json` catalogs in key/placeholder parity with `i18n/en.json` (`tests/i18n.test.ts`).
