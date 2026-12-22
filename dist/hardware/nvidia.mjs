import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyGpuTelemetry } from "../model.mjs";
const MIB = 1024 * 1024;
function parseNullableNumber(raw) {
    if (!raw)
        return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("[") || trimmed.toLowerCase() === "n/a")
        return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
}
/**
 * Parses `nvidia-smi --query-gpu=index,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,clocks.current.graphics --format=csv,noheader,nounits`
 */
export function parseNvidiaGpuCsv(csv) {
    const lines = csv
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    if (lines.length === 0)
        return null;
    let best = null;
    for (const line of lines) {
        const cols = line.split(",").map((c) => c.trim());
        if (cols.length < 4)
            continue;
        const name = cols[1] || "NVIDIA GPU";
        const usedMib = parseNullableNumber(cols[2]) ?? 0;
        const totalMib = parseNullableNumber(cols[3]) ?? 0;
        const busyPercent = parseNullableNumber(cols[4]);
        const tempC = parseNullableNumber(cols[5]);
        const powerWatts = parseNullableNumber(cols[6]);
        const clockMhz = parseNullableNumber(cols[7]);
        const vramUsedBytes = Math.round(Math.max(0, usedMib) * MIB);
        const vramTotalBytes = Math.round(Math.max(0, totalMib) * MIB);
        if (!best || vramTotalBytes > best.vramTotalBytes) {
            best = {
                ...emptyGpuTelemetry(),
                vendor: "nvidia",
                name,
                driver: "nvidia",
                unifiedMemory: false,
                suspended: false,
                vramUsedBytes,
                vramTotalBytes,
                gttUsedBytes: 0,
                gttTotalBytes: 0,
                poolUsedBytes: vramUsedBytes,
                poolTotalBytes: vramTotalBytes,
                busyPercent: busyPercent !== null ? Math.round(busyPercent) : null,
                tempC: tempC !== null ? Math.round(tempC) : null,
                powerWatts: powerWatts !== null ? Math.round(powerWatts * 10) / 10 : null,
                clockMhz: clockMhz !== null ? Math.round(clockMhz) : null,
            };
        }
    }
    return best;
}
/**
 * Parses `nvidia-smi --query-compute-apps=pid,used_gpu_memory --format=csv,noheader,nounits`
 */
export function parseNvidiaAppsCsv(csv) {
    const map = new Map();
    const lines = csv
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    for (const line of lines) {
        const cols = line.split(",").map((c) => c.trim());
        if (cols.length < 2)
            continue;
        const pid = Math.round(Number(cols[0]));
        const usedMib = parseNullableNumber(cols[1]);
        if (!Number.isFinite(pid) || pid <= 0 || usedMib === null)
            continue;
        const bytes = Math.round(Math.max(0, usedMib) * MIB);
        map.set(pid, (map.get(pid) ?? 0) + bytes);
    }
    return map;
}
export function detectNvidiaPciState(pciRoot = "/sys/bus/pci/devices") {
    let dirs;
    try {
        dirs = readdirSync(pciRoot);
    }
    catch {
        return { present: false, allSuspended: false };
    }
    let found = 0;
    let suspended = 0;
    for (const slot of dirs) {
        try {
            const vendor = readFileSync(join(pciRoot, slot, "vendor"), "utf8")
                .trim()
                .toLowerCase();
            if (vendor !== "0x10de")
                continue;
            const cls = readFileSync(join(pciRoot, slot, "class"), "utf8")
                .trim()
                .toLowerCase();
            // Display controller class 0x03xxxx (VGA 0x0300, 3D 0x0302)
            if (!cls.startsWith("0x03"))
                continue;
            found += 1;
            const status = readFileSync(join(pciRoot, slot, "power", "runtime_status"), "utf8")
                .trim()
                .toLowerCase();
            if (status === "suspended")
                suspended += 1;
        }
        catch {
            // ignore unreadable slots
        }
    }
    return { present: found > 0, allSuspended: found > 0 && suspended === found };
}
function defaultRunNvidiaSmi(args) {
    return execFileSync("nvidia-smi", args, {
        encoding: "utf8",
        timeout: 2500,
        maxBuffer: 256 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
    });
}
export function readNvidiaGpu(opts) {
    const pciState = detectNvidiaPciState(opts.pciRoot);
    const hasDevNode = existsSync("/dev/nvidiactl");
    if (!pciState.present && !hasDevNode)
        return null;
    // Never wake a D3cold discrete laptop GPU during idle polling!
    if (opts.pollTier === "idle" && pciState.allSuspended) {
        return {
            gpu: {
                ...emptyGpuTelemetry(),
                vendor: "nvidia",
                name: "NVIDIA Discrete GPU",
                driver: "nvidia",
                unifiedMemory: false,
                suspended: true,
            },
            processVram: new Map(),
        };
    }
    const run = opts.runNvidiaSmi ?? defaultRunNvidiaSmi;
    try {
        const gpuCsv = run([
            "--query-gpu=index,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,clocks.current.graphics",
            "--format=csv,noheader,nounits",
        ]);
        const gpu = parseNvidiaGpuCsv(gpuCsv);
        if (!gpu)
            return null;
        let processVram = new Map();
        try {
            const appsCsv = run([
                "--query-compute-apps=pid,used_gpu_memory",
                "--format=csv,noheader,nounits",
            ]);
            processVram = parseNvidiaAppsCsv(appsCsv);
        }
        catch {
            // compute-apps query can fail on some drivers; keep GPU stats
        }
        return { gpu, processVram };
    }
    catch {
        return null;
    }
}
