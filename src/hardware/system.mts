import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EndpointConfig } from "../config.mjs";
import type { AiProcessEntry, SystemTelemetry } from "../model.mjs";
import type { CpuCounterSample } from "../state.mjs";
import { aggregateProcessDrmFdinfo } from "./amdgpu.mjs";
import { redactSecretValues } from "./redact.mjs";

const KIB = 1024;
const MIB = 1024 * 1024;

export interface ParsedMeminfo {
  memTotalBytes: number;
  memAvailableBytes: number;
  memUsedBytes: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
}

export interface ParsedProcStatus {
  name: string;
  pid: number;
  ppid: number;
  uid: number | null;
  vmRssBytes: number;
  rssAnonBytes: number;
  rssFileBytes: number;
}

export interface RawProcessInfo {
  pid: number;
  ppid: number;
  name: string;
  command: string;
  vramBytes: number;
  gttBytes: number;
  rssAnonBytes: number;
  vmRssBytes: number;
}

const KNOWN_AI_PATTERNS: Array<{ re: RegExp; kind: string }> = [
  { re: /\b(?:llama-server|llama-cli|llama-bench|llama)\b/i, kind: "llama-cpp" },
  { re: /\bollama\b/i, kind: "ollama" },
  { re: /\b(?:vllm|sglang|lmdeploy|tabbyapi|koboldcpp)\b/i, kind: "llm" },
  { re: /\b(?:whisper|faster-whisper|piper|kokoro)\b/i, kind: "audio" },
  { re: /\b(?:comfyui|stable-diffusion|diffusers|flux)\b/i, kind: "vision" },
  { re: /\b(?:text-embeddings|tei|bge-|rerank|torch|transformers)\b/i, kind: "ml" },
];

const DESKTOP_IGNORE_RE =
  /^(?:Hyprland|Xwayland|quickshell|omarchy-shell|firefox|chromium|chrome|brave|electron|code|cursor|zed|t3code|obsidian|discord|slack|spotify|kitty|alacritty|ghostty|foot|wezterm|waybar|mako|swaync|walker|rofi|fuzzel|hyprlock|swaybg|xdg-desktop-portal|pipewire|wireplumber|kwin|gnome-shell|plasmashell|mpv|vlc|steam|gamescope)$/i;

const DESKTOP_CMDLINE_IGNORE_RE =
  /(?:--type=(?:gpu-process|renderer|utility)|--ozone-platform|\/electron\/|\/chromium\/)/i;

export function parseMeminfo(content: string): ParsedMeminfo {
  const values: Record<string, number> = {};
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const match = /^([A-Za-z0-9_()]+):\s+(\d+)\s*kB/i.exec(line);
    if (match?.[1] && match[2]) {
      values[match[1]] = Number(match[2]) * KIB;
    }
  }
  const memTotalBytes = values.MemTotal ?? 0;
  const memAvailableBytes = Math.min(
    memTotalBytes,
    values.MemAvailable ?? (values.MemFree ?? 0) + (values.Cached ?? 0) + (values.Buffers ?? 0),
  );
  const memUsedBytes = Math.max(0, memTotalBytes - memAvailableBytes);
  const swapTotalBytes = values.SwapTotal ?? 0;
  const swapFreeBytes = Math.min(swapTotalBytes, values.SwapFree ?? 0);
  const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
  return {
    memTotalBytes,
    memAvailableBytes,
    memUsedBytes,
    swapTotalBytes,
    swapUsedBytes,
  };
}

export function parseProcStatCpu(content: string, nowMs: number): CpuCounterSample | null {
  const firstLine = content.split("\n")[0] ?? "";
  if (!firstLine.startsWith("cpu ")) return null;
  const parts = firstLine
    .slice(4)
    .trim()
    .split(/\s+/)
    .map((p) => Number(p))
    .filter((n) => Number.isFinite(n));
  if (parts.length < 4) return null;
  let total = 0;
  for (let i = 0; i < parts.length; i += 1) {
    total += parts[i] ?? 0;
  }
  const idle = (parts[3] ?? 0) + (parts[4] ?? 0); // idle + iowait
  return { total, idle, tsMs: nowMs };
}

export function computeCpuPercent(
  prev: CpuCounterSample | null,
  curr: CpuCounterSample | null,
): number | null {
  if (!prev || !curr) return null;
  const totalDelta = curr.total - prev.total;
  const idleDelta = curr.idle - prev.idle;
  if (totalDelta <= 0 || idleDelta < 0) return null;
  const busy = ((totalDelta - idleDelta) / totalDelta) * 100;
  return Math.round(Math.min(100, Math.max(0, busy)) * 10) / 10;
}

/**
 * Parses /proc/<pid>/status, extracting `RssAnon` separately from `VmRSS` and `RssFile`
 * so reclaimable mmap-backed model files are never miscounted as anonymous RAM pressure.
 */
export function parseProcStatus(content: string): ParsedProcStatus | null {
  let name = "";
  let pid = 0;
  let ppid = 0;
  let uid: number | null = null;
  let vmRssBytes = 0;
  let rssAnonBytes = 0;
  let rssFileBytes = 0;

  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key === "Name") name = val;
    else if (key === "Pid") pid = Number(val) || 0;
    else if (key === "PPid") ppid = Number(val) || 0;
    else if (key === "Uid") {
      const first = Number(val.split(/\s+/)[0]);
      if (Number.isFinite(first)) uid = first;
    } else if (key === "VmRSS") {
      const kb = Number(val.split(/\s+/)[0]);
      if (Number.isFinite(kb) && kb > 0) vmRssBytes = kb * KIB;
    } else if (key === "RssAnon") {
      const kb = Number(val.split(/\s+/)[0]);
      if (Number.isFinite(kb) && kb > 0) rssAnonBytes = kb * KIB;
    } else if (key === "RssFile") {
      const kb = Number(val.split(/\s+/)[0]);
      if (Number.isFinite(kb) && kb > 0) rssFileBytes = kb * KIB;
    }
  }
  if (pid <= 0) return null;
  return { name, pid, ppid, uid, vmRssBytes, rssAnonBytes, rssFileBytes };
}

function classifyAiProcess(
  proc: RawProcessInfo,
  strayGpuMinBytes: number,
): { matched: boolean; kind: string } {
  const gpuBytes = proc.vramBytes + proc.gttBytes;
  if (DESKTOP_IGNORE_RE.test(proc.name) || DESKTOP_CMDLINE_IGNORE_RE.test(proc.command)) {
    return { matched: false, kind: "" };
  }
  // Ignore shells/editors unless they actually hold significant compute GPU memory
  if (/^(?:bash|zsh|fish|sh|node|pnpm|git|rg|grep|jq|curl)$/i.test(proc.name)) {
    return { matched: false, kind: "" };
  }
  const haystack = `${proc.name} ${proc.command}`;
  for (const pat of KNOWN_AI_PATTERNS) {
    if (pat.re.test(haystack)) {
      return { matched: true, kind: pat.kind };
    }
  }
  if (gpuBytes >= strayGpuMinBytes) {
    return { matched: true, kind: "gpu-compute" };
  }
  return { matched: false, kind: "" };
}

function extractPortFromCommand(command: string): number | null {
  const m = /(?:--port|-p)(?:=|\s+)(\d{2,5})\b/.exec(command);
  if (!m?.[1]) return null;
  const port = Number(m[1]);
  return Number.isFinite(port) && port > 0 && port <= 65535 ? port : null;
}

function matchLocalEndpointId(command: string, endpoints: readonly EndpointConfig[]): string {
  const port = extractPortFromCommand(command);
  if (port === null) return "";
  for (const ep of endpoints) {
    if (!ep.isLocal) continue;
    try {
      const u = new URL(ep.baseUrl);
      const epPort = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
      if (epPort === port) return ep.id;
    } catch {
      // ignore invalid URL
    }
  }
  return "";
}

/**
 * Pure process classification, child-PID rollup, endpoint matching, and secret redaction.
 * Rolls up worker child processes (e.g. `llama serve-child` under `llama service`) into
 * their parent server entry so memory is accurately totaled without duplicate rows.
 */
export function rollupAndClassifyAiProcesses(
  rawProcs: readonly RawProcessInfo[],
  endpoints: readonly EndpointConfig[],
  strayGpuMinMib: number,
  secrets: readonly string[] = [],
): {
  processes: AiProcessEntry[];
  totalAiRssAnonBytes: number;
  totalAiVramBytes: number;
  totalAiGttBytes: number;
} {
  const strayGpuMinBytes = Math.max(1, strayGpuMinMib) * MIB;
  const byPid = new Map<number, RawProcessInfo>();
  for (const p of rawProcs) byPid.set(p.pid, p);

  const matchedPids = new Map<number, string>();
  for (const p of rawProcs) {
    const cls = classifyAiProcess(p, strayGpuMinBytes);
    if (cls.matched) matchedPids.set(p.pid, cls.kind);
  }

  // Find root AI ancestor for each matched process (e.g., llama serve-child -> llama service)
  const rootOf = (pid: number): number => {
    let curr = pid;
    const visited = new Set<number>([curr]);
    while (true) {
      const info = byPid.get(curr);
      if (!info || info.ppid <= 1 || visited.has(info.ppid)) break;
      if (!matchedPids.has(info.ppid)) break;
      curr = info.ppid;
      visited.add(curr);
    }
    return curr;
  };

  const groups = new Map<number, RawProcessInfo[]>();
  for (const pid of matchedPids.keys()) {
    const root = rootOf(pid);
    const list = groups.get(root);
    const info = byPid.get(pid);
    if (!info) continue;
    if (list) list.push(info);
    else groups.set(root, [info]);
  }

  const processes: AiProcessEntry[] = [];
  let totalAiRssAnonBytes = 0;
  let totalAiVramBytes = 0;
  let totalAiGttBytes = 0;

  for (const [rootPid, members] of groups.entries()) {
    const root = byPid.get(rootPid) ?? members[0];
    if (!root) continue;
    let vramBytes = 0;
    let gttBytes = 0;
    let rssAnonBytes = 0;
    let vmRssBytes = 0;
    const childPids: number[] = [];
    let endpointId = matchLocalEndpointId(root.command, endpoints);

    for (const m of members) {
      vramBytes += m.vramBytes;
      gttBytes += m.gttBytes;
      rssAnonBytes += m.rssAnonBytes;
      vmRssBytes += m.vmRssBytes;
      if (m.pid !== root.pid) {
        childPids.push(m.pid);
        if (!endpointId) {
          endpointId = matchLocalEndpointId(m.command, endpoints);
        }
      }
    }

    const gpuBytes = vramBytes + gttBytes;
    const kind = matchedPids.get(root.pid) ?? "ai";

    // Skip trivial non-endpoint matches that use neither GPU nor meaningful anonymous RAM
    if (!endpointId && gpuBytes < 4 * MIB && rssAnonBytes < 32 * MIB) {
      continue;
    }

    totalAiRssAnonBytes += rssAnonBytes;
    totalAiVramBytes += vramBytes;
    totalAiGttBytes += gttBytes;

    processes.push({
      pid: root.pid,
      name: root.name,
      kind,
      endpointId,
      isStray: endpointId === "",
      childCount: childPids.length,
      childPids,
      vramBytes,
      gttBytes,
      gpuBytes,
      rssAnonBytes,
      vmRssBytes,
      command: redactSecretValues(root.command, secrets),
    });
  }

  processes.sort((a, b) => {
    if (a.isStray !== b.isStray) return a.isStray ? 1 : -1;
    return b.gpuBytes + b.rssAnonBytes - (a.gpuBytes + a.rssAnonBytes);
  });

  return {
    processes,
    totalAiRssAnonBytes,
    totalAiVramBytes,
    totalAiGttBytes,
  };
}

function readProcessFdinfoDrm(procDir: string): { vramBytes: number; gttBytes: number } {
  const fdinfoDir = join(procDir, "fdinfo");
  let fds: string[];
  try {
    fds = readdirSync(fdinfoDir);
  } catch {
    return { vramBytes: 0, gttBytes: 0 };
  }
  const contents: string[] = [];
  // Bound fd scan per process so pathological FD tables never stall polling
  const limit = Math.min(fds.length, 512);
  for (let i = 0; i < limit; i += 1) {
    const fd = fds[i];
    if (!fd) continue;
    try {
      const txt = readFileSync(join(fdinfoDir, fd), "utf8");
      if (txt.includes("drm-driver:")) {
        contents.push(txt);
      }
    } catch {
      // fd closed or unreadable
    }
  }
  if (contents.length === 0) return { vramBytes: 0, gttBytes: 0 };
  return aggregateProcessDrmFdinfo(contents, "amdgpu");
}

export function scanLocalProcProcesses(opts: {
  procRoot?: string;
  readAmdFdinfo: boolean;
  nvidiaProcessVram?: Map<number, number>;
}): RawProcessInfo[] {
  const procRoot = opts.procRoot ?? "/proc";
  const myUid = typeof process.getuid === "function" ? process.getuid() : null;
  let pids: string[];
  try {
    pids = readdirSync(procRoot).filter((d) => /^\d+$/.test(d));
  } catch {
    return [];
  }

  const out: RawProcessInfo[] = [];
  for (let i = 0; i < pids.length; i += 1) {
    const pidStr = pids[i];
    if (!pidStr) continue;
    const pidDir = join(procRoot, pidStr);
    let statusText: string;
    try {
      statusText = readFileSync(join(pidDir, "status"), "utf8");
    } catch {
      continue;
    }
    const status = parseProcStatus(statusText);
    if (!status) continue;
    let command = "";
    try {
      command = readFileSync(join(pidDir, "cmdline"), "utf8").replace(/\0+/g, " ").trim();
    } catch {
      command = status.name;
    }
    if (!command) command = status.name;

    let vramBytes = opts.nvidiaProcessVram?.get(status.pid) ?? 0;
    let gttBytes = 0;

    // Only scan fdinfo for current user's processes (other UIDs are EACCES anyway)
    // and only when AMD GPU is active & process isn't a known ignored desktop binary
    if (
      opts.readAmdFdinfo &&
      (myUid === null || status.uid === myUid) &&
      !DESKTOP_IGNORE_RE.test(status.name)
    ) {
      const drm = readProcessFdinfoDrm(pidDir);
      vramBytes += drm.vramBytes;
      gttBytes += drm.gttBytes;
    }

    out.push({
      pid: status.pid,
      ppid: status.ppid,
      name: status.name,
      command,
      vramBytes,
      gttBytes,
      rssAnonBytes: status.rssAnonBytes,
      vmRssBytes: status.vmRssBytes,
    });
  }
  return out;
}

export function readSystemVitals(opts: {
  procRoot?: string;
  prevCpuSample: CpuCounterSample | null;
  nowMs: number;
  aiRssAnonBytes: number;
}): { system: SystemTelemetry; nextCpuSample: CpuCounterSample | null } {
  const procRoot = opts.procRoot ?? "/proc";
  let mem: ParsedMeminfo = {
    memTotalBytes: 0,
    memAvailableBytes: 0,
    memUsedBytes: 0,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  };
  try {
    mem = parseMeminfo(readFileSync(join(procRoot, "meminfo"), "utf8"));
  } catch {
    // ignore
  }
  let nextCpuSample: CpuCounterSample | null = null;
  try {
    nextCpuSample = parseProcStatCpu(readFileSync(join(procRoot, "stat"), "utf8"), opts.nowMs);
  } catch {
    // ignore
  }
  const cpuPercent = computeCpuPercent(opts.prevCpuSample, nextCpuSample);
  return {
    system: {
      cpuPercent,
      memTotalBytes: mem.memTotalBytes,
      memAvailableBytes: mem.memAvailableBytes,
      memUsedBytes: mem.memUsedBytes,
      swapTotalBytes: mem.swapTotalBytes,
      swapUsedBytes: mem.swapUsedBytes,
      aiRssAnonBytes: opts.aiRssAnonBytes,
    },
    nextCpuSample,
  };
}
