import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  EndpointHistorySample,
  HistorySample,
  MemoryObservation,
  SpeedStats,
} from "./model.mjs";

export interface CpuCounterSample {
  total: number;
  idle: number;
  tsMs: number;
}

export interface MetricCounterBaseline {
  promptTokens: number;
  promptSeconds: number;
  predTokens: number;
  predSeconds: number;
  tsMs: number;
}

export interface LocalStateFile {
  version: 1;
  cpuSample: CpuCounterSample | null;
  speedCache: Record<string, SpeedStats>;
  memoryCache: Record<string, MemoryObservation>;
  favoriteModels: string[];
  history: HistorySample[];
  endpointHistory: Record<string, EndpointHistorySample[]>;
  metricBaselines: Record<string, MetricCounterBaseline>;
}

const MAX_STATE_BYTES = 256 * 1024;
const MAX_SPEED_ENTRIES = 200;
const MAX_MEMORY_ENTRIES = 200;
const MAX_BASELINE_ENTRIES = 64;
const MAX_FAVORITE_ENTRIES = 100;
const MAX_ENDPOINT_HISTORY_KEYS = 16;
const MAX_HISTORY_SAMPLES = 90;
const MIN_HISTORY_INTERVAL_MS = 1500;

export function getDefaultStatePath(): string {
  const xdg = process.env.XDG_STATE_HOME?.trim();
  const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".local", "state");
  return join(base, "omarchy-local-ai-monitor", "state.json");
}

export function emptyState(): LocalStateFile {
  return {
    version: 1,
    cpuSample: null,
    speedCache: {},
    memoryCache: {},
    favoriteModels: [],
    history: [],
    endpointHistory: {},
    metricBaselines: {},
  };
}

export function speedCacheKey(endpointId: string, modelId: string, ctxSize: number): string {
  return `${endpointId}::${modelId}::${Math.max(0, Math.round(ctxSize))}`;
}

export function favoriteModelKey(endpointId: string, modelId: string): string {
  return `${endpointId}::${modelId}`;
}

export function metricBaselineKey(endpointId: string, modelId: string): string {
  return `${endpointId}::${modelId}`;
}

function currentUid(): number | null {
  if (typeof process.geteuid === "function") return process.geteuid();
  if (typeof process.getuid === "function") return process.getuid();
  return null;
}

function isSafePrivateDir(dir: string, uid: number | null): boolean {
  try {
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    if (uid !== null && st.uid !== uid) return false;
    if ((st.mode & 0o0022) !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

function readBoundedFd(fd: number, maxBytes: number): string | null {
  const buf = Buffer.alloc(maxBytes + 1);
  let total = 0;
  while (total < buf.length) {
    const n = readSync(fd, buf, total, buf.length - total, null);
    if (n <= 0) break;
    total += n;
  }
  if (total > maxBytes) return null;
  return buf.subarray(0, total).toString("utf8");
}

export function loadLocalState(statePath = getDefaultStatePath()): LocalStateFile {
  const uid = currentUid();
  if (!isSafePrivateDir(dirname(statePath), uid)) {
    return emptyState();
  }
  let fd: number;
  try {
    fd = openSync(statePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return emptyState();
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_STATE_BYTES) return emptyState();
    if (uid !== null && st.uid !== uid) return emptyState();
    if ((st.mode & 0o7077) !== 0) return emptyState();
    const text = readBoundedFd(fd, MAX_STATE_BYTES);
    if (text === null) return emptyState();
    const raw = JSON.parse(text) as Partial<LocalStateFile>;
    if (!raw || typeof raw !== "object" || raw.version !== 1) return emptyState();
    return {
      version: 1,
      cpuSample:
        raw.cpuSample &&
        typeof raw.cpuSample.total === "number" &&
        typeof raw.cpuSample.idle === "number"
          ? raw.cpuSample
          : null,
      speedCache:
        raw.speedCache && typeof raw.speedCache === "object" && !Array.isArray(raw.speedCache)
          ? raw.speedCache
          : {},
      memoryCache:
        raw.memoryCache && typeof raw.memoryCache === "object" && !Array.isArray(raw.memoryCache)
          ? raw.memoryCache
          : {},
      favoriteModels: Array.isArray(raw.favoriteModels)
        ? raw.favoriteModels
            .filter((v): v is string => typeof v === "string" && v.trim() !== "")
            .slice(0, MAX_FAVORITE_ENTRIES)
        : [],
      history: Array.isArray(raw.history)
        ? raw.history
            .filter(
              (h): h is HistorySample =>
                Boolean(h) && typeof h === "object" && typeof h.tsMs === "number" && h.tsMs > 0,
            )
            .slice(-MAX_HISTORY_SAMPLES)
        : [],
      endpointHistory: normalizeEndpointHistoryMap(raw.endpointHistory),
      metricBaselines:
        raw.metricBaselines &&
        typeof raw.metricBaselines === "object" &&
        !Array.isArray(raw.metricBaselines)
          ? raw.metricBaselines
          : {},
    };
  } catch {
    return emptyState();
  } finally {
    closeSync(fd);
  }
}

export function toggleFavoriteModel(
  state: LocalStateFile,
  endpointId: string,
  modelId: string,
): boolean {
  const key = favoriteModelKey(endpointId, modelId);
  const idx = state.favoriteModels.indexOf(key);
  if (idx >= 0) {
    state.favoriteModels.splice(idx, 1);
    return false;
  }
  state.favoriteModels.unshift(key);
  if (state.favoriteModels.length > MAX_FAVORITE_ENTRIES) {
    state.favoriteModels.length = MAX_FAVORITE_ENTRIES;
  }
  return true;
}

export function isFavoriteModel(
  state: LocalStateFile,
  endpointId: string,
  modelId: string,
): boolean {
  return state.favoriteModels.includes(favoriteModelKey(endpointId, modelId));
}

export function updateMemoryCache(
  state: LocalStateFile,
  key: string,
  gpuBytes: number,
  anonBytes: number,
  nowMs: number,
): MemoryObservation | null {
  const safeGpu = Math.max(0, Math.round(gpuBytes));
  const safeAnon = Math.max(0, Math.round(anonBytes));
  const residentBytes = safeGpu + safeAnon;
  if (residentBytes <= 0) return state.memoryCache[key] ?? null;
  const obs: MemoryObservation = {
    residentBytes,
    gpuBytes: safeGpu,
    anonBytes: safeAnon,
    updatedAtMs: nowMs,
  };
  state.memoryCache[key] = obs;
  return obs;
}

export function appendHistorySample(state: LocalStateFile, sample: HistorySample): void {
  const last = state.history[state.history.length - 1];
  if (last && sample.tsMs - last.tsMs < MIN_HISTORY_INTERVAL_MS) {
    // Replace very recent sample instead of duplicating rapid refreshes
    state.history[state.history.length - 1] = sample;
    return;
  }
  state.history.push(sample);
  if (state.history.length > MAX_HISTORY_SAMPLES) {
    state.history.splice(0, state.history.length - MAX_HISTORY_SAMPLES);
  }
}

export function appendEndpointHistorySample(
  state: LocalStateFile,
  endpointId: string,
  sample: EndpointHistorySample,
): void {
  const id = endpointId.trim();
  if (!id) return;
  let list = state.endpointHistory[id];
  if (!Array.isArray(list)) {
    list = [];
    state.endpointHistory[id] = list;
  }
  const last = list[list.length - 1];
  if (last && sample.tsMs - last.tsMs < MIN_HISTORY_INTERVAL_MS) {
    list[list.length - 1] = sample;
    return;
  }
  list.push(sample);
  if (list.length > MAX_HISTORY_SAMPLES) {
    list.splice(0, list.length - MAX_HISTORY_SAMPLES);
  }
}

function normalizeEndpointHistoryMap(raw: unknown): Record<string, EndpointHistorySample[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, EndpointHistorySample[]> = {};
  for (const [id, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !Array.isArray(list)) continue;
    out[id] = list
      .filter(
        (h): h is EndpointHistorySample =>
          Boolean(h) && typeof h === "object" && typeof h.tsMs === "number" && h.tsMs > 0,
      )
      .slice(-MAX_HISTORY_SAMPLES);
  }
  return out;
}

function pruneEndpointHistory(
  map: Record<string, EndpointHistorySample[]>,
): Record<string, EndpointHistorySample[]> {
  const entries = Object.entries(map).map(
    ([id, list]) => [id, list.slice(-MAX_HISTORY_SAMPLES)] as const,
  );
  if (entries.length <= MAX_ENDPOINT_HISTORY_KEYS) {
    const out: Record<string, EndpointHistorySample[]> = {};
    for (const [id, list] of entries) out[id] = list;
    return out;
  }
  entries.sort((a, b) => {
    const ta = a[1][a[1].length - 1]?.tsMs ?? 0;
    const tb = b[1][b[1].length - 1]?.tsMs ?? 0;
    return tb - ta;
  });
  const out: Record<string, EndpointHistorySample[]> = {};
  for (let i = 0; i < MAX_ENDPOINT_HISTORY_KEYS; i += 1) {
    const entry = entries[i];
    if (entry) out[entry[0]] = entry[1];
  }
  return out;
}

export function updateSpeedCache(
  state: LocalStateFile,
  key: string,
  genTokPerSec: number | null,
  promptTokPerSec: number | null,
  nowMs: number,
): SpeedStats | null {
  const validGen =
    genTokPerSec !== null && Number.isFinite(genTokPerSec) && genTokPerSec > 0
      ? genTokPerSec
      : null;
  const validPrompt =
    promptTokPerSec !== null && Number.isFinite(promptTokPerSec) && promptTokPerSec > 0
      ? promptTokPerSec
      : null;
  const existing = state.speedCache[key] ?? null;
  if (validGen === null && validPrompt === null) {
    return existing;
  }

  let next: SpeedStats;
  if (!existing) {
    next = {
      lastGenTokPerSec: validGen,
      lastPromptTokPerSec: validPrompt,
      minGenTokPerSec: validGen,
      avgGenTokPerSec: validGen,
      maxGenTokPerSec: validGen,
      sampleCount: validGen !== null ? 1 : 0,
      updatedAtMs: nowMs,
    };
  } else {
    const prevCount = Math.max(0, existing.sampleCount);
    let minGen = existing.minGenTokPerSec;
    let avgGen = existing.avgGenTokPerSec;
    let maxGen = existing.maxGenTokPerSec;
    let sampleCount = prevCount;
    if (validGen !== null) {
      sampleCount = Math.min(prevCount + 1, 50);
      minGen = minGen !== null ? Math.min(minGen, validGen) : validGen;
      maxGen = maxGen !== null ? Math.max(maxGen, validGen) : validGen;
      avgGen =
        avgGen !== null && prevCount > 0
          ? (avgGen * Math.min(prevCount, 49) + validGen) / sampleCount
          : validGen;
    }
    next = {
      lastGenTokPerSec: validGen ?? existing.lastGenTokPerSec,
      lastPromptTokPerSec: validPrompt ?? existing.lastPromptTokPerSec,
      minGenTokPerSec: minGen,
      avgGenTokPerSec: avgGen,
      maxGenTokPerSec: maxGen,
      sampleCount,
      updatedAtMs: nowMs,
    };
  }

  state.speedCache[key] = next;
  return next;
}

function pruneMap<T extends { updatedAtMs?: number; tsMs?: number }>(
  map: Record<string, T>,
  limit: number,
): Record<string, T> {
  const entries = Object.entries(map);
  if (entries.length <= limit) return map;
  entries.sort((a, b) => {
    const ta = a[1].updatedAtMs ?? a[1].tsMs ?? 0;
    const tb = b[1].updatedAtMs ?? b[1].tsMs ?? 0;
    return tb - ta;
  });
  const out: Record<string, T> = {};
  for (let i = 0; i < limit; i += 1) {
    const entry = entries[i];
    if (entry) out[entry[0]] = entry[1];
  }
  return out;
}

export function saveLocalState(state: LocalStateFile, statePath = getDefaultStatePath()): void {
  const pruned: LocalStateFile = {
    version: 1,
    cpuSample: state.cpuSample,
    speedCache: pruneMap(state.speedCache, MAX_SPEED_ENTRIES),
    memoryCache: pruneMap(state.memoryCache, MAX_MEMORY_ENTRIES),
    favoriteModels: state.favoriteModels.slice(0, MAX_FAVORITE_ENTRIES),
    history: state.history.slice(-MAX_HISTORY_SAMPLES),
    endpointHistory: pruneEndpointHistory(state.endpointHistory),
    metricBaselines: pruneMap(state.metricBaselines, MAX_BASELINE_ENTRIES),
  };
  const dir = dirname(statePath);
  const uid = currentUid();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isSafePrivateDir(dir, uid)) {
    throw new Error("State directory is not a private user-owned directory");
  }
  const tmpPath = join(dir, `.state-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(pruned)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    renameSync(tmpPath, statePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}
