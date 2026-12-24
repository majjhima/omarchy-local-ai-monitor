import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  defaultPublicConfig,
  type EndpointKind,
  type HostThresholdDefaults,
  type PublicConfig,
  sanitizePlainText,
} from "./model.mjs";

export interface EndpointConfig {
  id: string;
  name: string;
  kind: EndpointKind;
  baseUrl: string;
  apiKey: string;
  allowInsecureHttp: boolean;
  isLocal: boolean;
  systemdUnit: string;
  systemdScope: "user" | "system";
  unloadBeforeLoad: boolean;
}

export interface PluginConfig {
  endpoints: EndpointConfig[];
  publicConfig: PublicConfig;
}

export interface LoadedConfigResult {
  config: PluginConfig;
  configPath: string;
  warning: string;
  secrets: string[];
  explicitThresholds: Set<string>;
  legacyGpuPercentThresholds: { warn?: number; urgent?: number };
}

const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_ENDPOINTS = 12;
const UNIT_NAME_RE = /^[A-Za-z0-9@._:-]+\.service$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function getDefaultConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".config");
  return join(base, "omarchy-local-ai-monitor", "config.json");
}

export function isValidSystemdUnit(unit: string): boolean {
  if (!unit || unit.length > 128) return false;
  if (unit.startsWith("-") || unit.includes("..")) return false;
  return UNIT_NAME_RE.test(unit);
}

export function validateEndpointUrl(
  rawUrl: string,
  allowInsecureHttp: boolean,
): { ok: true; url: string; isLocal: boolean } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, error: "Empty endpoint URL" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid endpoint URL" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "Endpoint URL must not contain embedded credentials" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Endpoint URL must use http or https" };
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, error: "Endpoint URL must not contain query or fragment" };
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLocal = LOOPBACK_HOSTS.has(hostname);
  if (parsed.protocol === "http:" && !isLocal && !allowInsecureHttp) {
    return {
      ok: false,
      error: "Non-loopback HTTP endpoint requires https:// or allow_insecure_http: true",
    };
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  const normalized = `${parsed.protocol}//${parsed.host}${normalizedPath}`;
  return { ok: true, url: normalized, isLocal };
}

export function defaultPluginConfig(defaultSystemdUnit = ""): PluginConfig {
  return {
    endpoints: [
      {
        id: "local",
        name: "Local llama.cpp",
        kind: "llama-cpp",
        baseUrl: "http://127.0.0.1:9931",
        apiKey: "",
        allowInsecureHttp: false,
        isLocal: true,
        systemdUnit: defaultSystemdUnit,
        systemdScope: "user",
        unloadBeforeLoad: true,
      },
    ],
    publicConfig: defaultPublicConfig(),
  };
}

export function defaultConfigFileTemplate(
  hostThresholds?: HostThresholdDefaults,
  defaultSystemdUnit = "",
): Record<string, unknown> {
  return {
    endpoints: [
      {
        id: "local",
        name: "Local llama.cpp",
        kind: "llama-cpp",
        base_url: "http://127.0.0.1:9931",
        api_key: "",
        allow_insecure_http: false,
        systemd_unit: defaultSystemdUnit,
        systemd_scope: "user",
        unload_before_load: true,
      },
    ],
    display: {
      show_bar_speed: true,
      show_bar_gpu_mem: true,
      show_bar_context: false,
      show_bar_model: false,
      show_swap: true,
    },
    polling: {
      auto_refresh: true,
      poll_fast_sec: 2,
      poll_active_sec: 10,
      poll_idle_sec: 30,
    },
    thresholds: {
      warn_gpu_available_gib: hostThresholds?.warnGpuAvailableGib ?? 8,
      urgent_gpu_available_gib: hostThresholds?.urgentGpuAvailableGib ?? 4,
      warn_ram_available_gib: hostThresholds?.warnRamAvailableGib ?? 12,
      urgent_ram_available_gib: hostThresholds?.urgentRamAvailableGib ?? 4,
      stray_gpu_min_mib: 64,
    },
    tools: {
      terminal_command: "xdg-terminal-exec",
      show_btop: true,
      show_amdgpu_top: true,
    },
  };
}

function asObj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function clampNum(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function boolOr(v: unknown, def: boolean): boolean {
  return typeof v === "boolean" ? v : def;
}

function parseConfigJson(
  raw: unknown,
  resolveDefaultSystemdUnit?: () => string,
): {
  config: PluginConfig;
  warnings: string[];
  explicitThresholds: Set<string>;
  legacyGpuPercentThresholds: { warn?: number; urgent?: number };
} {
  const obj = asObj(raw);
  const warnings: string[] = [];
  const def = defaultPluginConfig("");
  const defPub = def.publicConfig;

  const display = asObj(obj.display);
  const polling = asObj(obj.polling);
  const thresholds = asObj(obj.thresholds);
  const tools = asObj(obj.tools);

  const explicitThresholds = new Set<string>();
  const thresholdKeys = [
    "warn_gpu_available_gib",
    "urgent_gpu_available_gib",
    "warn_ram_available_gib",
    "urgent_ram_available_gib",
  ] as const;
  for (const key of thresholdKeys) {
    if (thresholds[key] !== undefined && Number.isFinite(Number(thresholds[key]))) {
      explicitThresholds.add(key);
    }
  }

  const legacyGpuPercentThresholds: { warn?: number; urgent?: number } = {};
  if (
    !explicitThresholds.has("warn_gpu_available_gib") &&
    thresholds.warn_gpu_percent !== undefined &&
    Number.isFinite(Number(thresholds.warn_gpu_percent))
  ) {
    legacyGpuPercentThresholds.warn = clampNum(thresholds.warn_gpu_percent, 85, 50, 99);
  }
  if (
    !explicitThresholds.has("urgent_gpu_available_gib") &&
    thresholds.urgent_gpu_percent !== undefined &&
    Number.isFinite(Number(thresholds.urgent_gpu_percent))
  ) {
    legacyGpuPercentThresholds.urgent = clampNum(thresholds.urgent_gpu_percent, 95, 60, 100);
  }

  const publicConfig: PublicConfig = {
    showBarSpeed: boolOr(display.show_bar_speed, defPub.showBarSpeed),
    showBarGpuMem: boolOr(display.show_bar_gpu_mem, defPub.showBarGpuMem),
    showBarContext: boolOr(display.show_bar_context, defPub.showBarContext),
    showBarModel: boolOr(display.show_bar_model, defPub.showBarModel),
    showSwap: boolOr(display.show_swap, defPub.showSwap),
    autoRefresh: boolOr(polling.auto_refresh, defPub.autoRefresh),
    pollFastSec: Math.round(clampNum(polling.poll_fast_sec, defPub.pollFastSec, 1, 30)),
    pollActiveSec: Math.round(clampNum(polling.poll_active_sec, defPub.pollActiveSec, 2, 120)),
    pollIdleSec: Math.round(clampNum(polling.poll_idle_sec, defPub.pollIdleSec, 5, 300)),
    warnGpuAvailableGib: clampNum(
      thresholds.warn_gpu_available_gib,
      defPub.warnGpuAvailableGib,
      0.25,
      512,
    ),
    urgentGpuAvailableGib: clampNum(
      thresholds.urgent_gpu_available_gib,
      defPub.urgentGpuAvailableGib,
      0.25,
      512,
    ),
    warnRamAvailableGib: clampNum(
      thresholds.warn_ram_available_gib,
      defPub.warnRamAvailableGib,
      0.25,
      512,
    ),
    urgentRamAvailableGib: clampNum(
      thresholds.urgent_ram_available_gib,
      defPub.urgentRamAvailableGib,
      0.25,
      512,
    ),
    strayGpuMinMib: Math.round(
      clampNum(thresholds.stray_gpu_min_mib, defPub.strayGpuMinMib, 1, 4096),
    ),
    terminalCommand:
      typeof tools.terminal_command === "string" && tools.terminal_command.trim() !== ""
        ? sanitizePlainText(tools.terminal_command, 96)
        : defPub.terminalCommand,
    showBtop: boolOr(tools.show_btop, defPub.showBtop),
    showAmdgpuTop: boolOr(tools.show_amdgpu_top, defPub.showAmdgpuTop),
  };

  let endpoints: EndpointConfig[] = [];
  if (Array.isArray(obj.endpoints)) {
    const seenIds = new Set<string>();
    for (let i = 0; i < obj.endpoints.length && endpoints.length < MAX_ENDPOINTS; i += 1) {
      const item = asObj(obj.endpoints[i]);
      const rawId = typeof item.id === "string" ? sanitizePlainText(item.id, 48) : `ep-${i + 1}`;
      const id = rawId.replace(/[^A-Za-z0-9._-]/g, "-") || `ep-${i + 1}`;
      if (seenIds.has(id)) {
        warnings.push(`Duplicate endpoint id "${id}" ignored`);
        continue;
      }
      const allowInsecureHttp = item.allow_insecure_http === true;
      const rawUrl = typeof item.base_url === "string" ? item.base_url : "";
      const urlCheck = validateEndpointUrl(rawUrl, allowInsecureHttp);
      if (!urlCheck.ok) {
        warnings.push(`Endpoint "${id}": ${urlCheck.error}`);
        continue;
      }
      const rawUnit = typeof item.systemd_unit === "string" ? item.systemd_unit.trim() : "";
      let systemdUnit = "";
      if (rawUnit !== "") {
        if (isValidSystemdUnit(rawUnit)) {
          systemdUnit = rawUnit;
        } else {
          warnings.push(`Endpoint "${id}": invalid systemd_unit ignored`);
        }
      }
      const rawKey = typeof item.api_key === "string" ? item.api_key.trim() : "";
      const apiKey = rawKey.startsWith("REPLACE_WITH_") ? "" : rawKey;
      seenIds.add(id);
      endpoints.push({
        id,
        name:
          typeof item.name === "string" && item.name.trim() !== ""
            ? sanitizePlainText(item.name, 64)
            : id,
        kind: "llama-cpp",
        baseUrl: urlCheck.url,
        apiKey,
        allowInsecureHttp,
        isLocal: urlCheck.isLocal,
        systemdUnit,
        systemdScope: item.systemd_scope === "system" ? "system" : "user",
        unloadBeforeLoad: item.unload_before_load !== false,
      });
    }
  } else {
    const unit = resolveDefaultSystemdUnit ? resolveDefaultSystemdUnit() : "";
    endpoints = defaultPluginConfig(unit).endpoints;
  }

  return {
    config: { endpoints, publicConfig },
    warnings,
    explicitThresholds,
    legacyGpuPercentThresholds,
  };
}

function currentUid(): number | null {
  if (typeof process.geteuid === "function") return process.geteuid();
  if (typeof process.getuid === "function") return process.getuid();
  return null;
}

function readBoundedFd(
  fd: number,
  maxBytes: number,
): { ok: true; text: string } | { ok: false; error: string } {
  const buf = Buffer.alloc(maxBytes + 1);
  let total = 0;
  while (total < buf.length) {
    const n = readSync(fd, buf, total, buf.length - total, null);
    if (n <= 0) break;
    total += n;
  }
  if (total > maxBytes) {
    return { ok: false, error: "config.json exceeds 64 KiB size limit" };
  }
  return { ok: true, text: buf.subarray(0, total).toString("utf8") };
}

function readPrivateJsonFile(filePath: string): {
  status: "missing" | "ok" | "unsafe" | "invalid";
  text?: string;
  warning?: string;
} {
  const dir = dirname(filePath);
  const uid = currentUid();

  try {
    const dirStat = lstatSync(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return {
        status: "unsafe",
        warning: "Config directory must be a real directory (no symlinks)",
      };
    }
    if (uid !== null && dirStat.uid !== uid) {
      return { status: "unsafe", warning: "Config directory is not owned by the current user" };
    }
    if ((dirStat.mode & 0o0022) !== 0) {
      return {
        status: "unsafe",
        warning: "Config directory permissions are too open (must not be group/world-writable)",
      };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { status: "missing" };
    return { status: "unsafe", warning: "Unable to inspect config directory" };
  }

  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { status: "missing" };
    if (code === "ELOOP") {
      return { status: "unsafe", warning: "Refusing symlink config.json (must be a regular file)" };
    }
    return { status: "unsafe", warning: "Unable to open config.json safely" };
  }

  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      return { status: "unsafe", warning: "config.json must be a regular file" };
    }
    if (uid !== null && st.uid !== uid) {
      return { status: "unsafe", warning: "config.json must be owned by the current user" };
    }
    if (st.size > MAX_CONFIG_BYTES) {
      return { status: "unsafe", warning: "config.json exceeds 64 KiB size limit" };
    }
    if ((st.mode & 0o7077) !== 0) {
      return {
        status: "unsafe",
        warning: "config.json permissions are too open; run chmod 600 on config.json",
      };
    }
    const readRes = readBoundedFd(fd, MAX_CONFIG_BYTES);
    if (!readRes.ok) {
      return { status: "unsafe", warning: readRes.error };
    }
    return { status: "ok", text: readRes.text };
  } finally {
    closeSync(fd);
  }
}

export function loadPluginConfig(
  configPath = getDefaultConfigPath(),
  opts: { resolveDefaultSystemdUnit?: () => string } = {},
): LoadedConfigResult {
  const read = readPrivateJsonFile(configPath);
  if (read.status === "missing") {
    const unit = opts.resolveDefaultSystemdUnit ? opts.resolveDefaultSystemdUnit() : "";
    return {
      config: defaultPluginConfig(unit),
      configPath,
      warning: "",
      secrets: [],
      explicitThresholds: new Set(),
      legacyGpuPercentThresholds: {},
    };
  }
  if (read.status !== "ok" || read.text === undefined) {
    const unit = opts.resolveDefaultSystemdUnit ? opts.resolveDefaultSystemdUnit() : "";
    return {
      config: defaultPluginConfig(unit),
      configPath,
      warning: read.warning ?? "Unsafe config.json ignored",
      secrets: [],
      explicitThresholds: new Set(),
      legacyGpuPercentThresholds: {},
    };
  }
  try {
    const parsed = JSON.parse(read.text) as unknown;
    const { config, warnings, explicitThresholds, legacyGpuPercentThresholds } = parseConfigJson(
      parsed,
      opts.resolveDefaultSystemdUnit,
    );
    const secrets = config.endpoints.map((ep) => ep.apiKey).filter((k) => k.length > 0);
    return {
      config,
      configPath,
      warning: warnings.join("; "),
      secrets,
      explicitThresholds,
      legacyGpuPercentThresholds,
    };
  } catch {
    const unit = opts.resolveDefaultSystemdUnit ? opts.resolveDefaultSystemdUnit() : "";
    return {
      config: defaultPluginConfig(unit),
      configPath,
      warning: "Malformed JSON in config.json; using defaults",
      secrets: [],
      explicitThresholds: new Set(),
      legacyGpuPercentThresholds: {},
    };
  }
}

export function initConfigFile(
  configPath = getDefaultConfigPath(),
  hostThresholds?: HostThresholdDefaults,
  defaultSystemdUnit = "",
): {
  created: boolean;
  repaired: boolean;
  path: string;
} {
  const dir = dirname(configPath);
  const uid = currentUid();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dirStat = lstatSync(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error("Config directory must be a real directory (no symlinks)");
  }
  if (uid !== null && dirStat.uid !== uid) {
    throw new Error("Config directory is not owned by the current user");
  }
  if ((dirStat.mode & 0o0022) !== 0) {
    throw new Error("Config directory permissions are too open (must not be group/world-writable)");
  }

  const content = `${JSON.stringify(defaultConfigFileTemplate(hostThresholds, defaultSystemdUnit), null, 2)}\n`;
  try {
    writeFileSync(configPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    return { created: true, repaired: false, path: configPath };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }

  // File exists: safely verify regular file & ownership, reject writable/special modes,
  // and tighten owned read-open modes (e.g. 0644 -> 0600, 0444 -> 0400).
  const fd = openSync(configPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error("Existing config.json is not a regular file");
    }
    if (uid !== null && st.uid !== uid) {
      throw new Error("Existing config.json is not owned by the current user");
    }
    if ((st.mode & 0o7022) !== 0) {
      throw new Error(
        "Existing config.json has unsafe writable or special permissions; inspect and chmod 600 manually",
      );
    }
    if ((st.mode & 0o0055) !== 0) {
      const targetMode = st.mode & 0o0600 || 0o0600;
      fchmodSync(fd, targetMode);
      return { created: false, repaired: true, path: configPath };
    }
    return { created: false, repaired: false, path: configPath };
  } finally {
    closeSync(fd);
  }
}
