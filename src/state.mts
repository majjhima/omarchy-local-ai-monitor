import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SpeedStats } from "./model.mjs";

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
  metricBaselines: Record<string, MetricCounterBaseline>;
}

const MAX_STATE_BYTES = 256 * 1024;
const MAX_SPEED_ENTRIES = 200;
const MAX_BASELINE_ENTRIES = 64;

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
    metricBaselines: {},
  };
}

export function speedCacheKey(endpointId: string, modelId: string, ctxSize: number): string {
  return `${endpointId}::${modelId}::${Math.max(0, Math.round(ctxSize))}`;
}

export function metricBaselineKey(endpointId: string, modelId: string): string {
  return `${endpointId}::${modelId}`;
}

export function loadLocalState(statePath = getDefaultStatePath()): LocalStateFile {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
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
    const raw = JSON.parse(readFileSync(fd, "utf8")) as Partial<LocalStateFile>;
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
    metricBaselines: pruneMap(state.metricBaselines, MAX_BASELINE_ENTRIES),
  };
  const dir = dirname(statePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.state-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(pruned)}\n`, { encoding: "utf8", mode: 0o600 });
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
