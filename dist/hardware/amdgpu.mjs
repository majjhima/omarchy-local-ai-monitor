import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { emptyGpuTelemetry } from "../model.mjs";
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;
const KIB = 1024;
export function parseDrmSizeToBytes(raw) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "0")
        return 0;
    const match = /^(\d+(?:\.\d+)?)\s*([KMG]?i?B)?$/i.exec(trimmed);
    if (!match)
        return 0;
    const val = Number(match[1]);
    if (!Number.isFinite(val) || val <= 0)
        return 0;
    const unit = (match[2] ?? "B").toLowerCase();
    if (unit === "kib" || unit === "kb")
        return Math.round(val * KIB);
    if (unit === "mib" || unit === "mb")
        return Math.round(val * MIB);
    if (unit === "gib" || unit === "gb")
        return Math.round(val * GIB);
    return Math.round(val);
}
/**
 * Parses a single /proc/<pid>/fdinfo/<fd> text.
 * Intentionally uses `drm-resident-vram` and `drm-resident-gtt` (never `drm-total-vram`),
 * because on small-carveout AMD APUs `drm-total-vram` overcounts BOs that spilled to GTT.
 */
export function parseFdinfoText(content) {
    let driver = "";
    let clientId = "";
    let residentVramBytes = 0;
    let residentGttBytes = 0;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line?.startsWith("drm-"))
            continue;
        const colon = line.indexOf(":");
        if (colon < 0)
            continue;
        const key = line.slice(0, colon).trim();
        const val = line.slice(colon + 1).trim();
        if (key === "drm-driver")
            driver = val;
        else if (key === "drm-client-id")
            clientId = val;
        else if (key === "drm-resident-vram")
            residentVramBytes = parseDrmSizeToBytes(val);
        else if (key === "drm-resident-gtt")
            residentGttBytes = parseDrmSizeToBytes(val);
    }
    if (!driver || !clientId)
        return null;
    return { driver, clientId, residentVramBytes, residentGttBytes };
}
/**
 * Aggregates DRM resident VRAM & GTT for one process, deduplicating by (driver, clientId)
 * so multiple file descriptors referencing the same DRM client are never double-counted.
 */
export function aggregateProcessDrmFdinfo(fdContents, driverFilter = "amdgpu") {
    const seen = new Map();
    for (let i = 0; i < fdContents.length; i += 1) {
        const parsed = parseFdinfoText(fdContents[i] ?? "");
        if (!parsed)
            continue;
        if (driverFilter && parsed.driver !== driverFilter)
            continue;
        const key = `${parsed.driver}::${parsed.clientId}`;
        const existing = seen.get(key);
        if (!existing) {
            seen.set(key, {
                vramBytes: parsed.residentVramBytes,
                gttBytes: parsed.residentGttBytes,
            });
        }
        else {
            // Take max in case one fd saw an updated counter
            existing.vramBytes = Math.max(existing.vramBytes, parsed.residentVramBytes);
            existing.gttBytes = Math.max(existing.gttBytes, parsed.residentGttBytes);
        }
    }
    let vramBytes = 0;
    let gttBytes = 0;
    for (const entry of seen.values()) {
        vramBytes += entry.vramBytes;
        gttBytes += entry.gttBytes;
    }
    return { vramBytes, gttBytes };
}
export function parsePpDpmActiveClockMhz(content) {
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]?.trim() ?? "";
        if (!line.endsWith("*"))
            continue;
        const match = /(\d+)\s*mhz/i.exec(line);
        if (match) {
            const mhz = Number(match[1]);
            if (Number.isFinite(mhz) && mhz >= 0)
                return mhz;
        }
    }
    return null;
}
function readOptionalText(path) {
    try {
        return readFileSync(path, "utf8").trim();
    }
    catch {
        return null;
    }
}
function readOptionalInt(path) {
    const text = readOptionalText(path);
    if (text === null)
        return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
}
function readHwmonMetrics(deviceDir) {
    let tempC = null;
    let powerWatts = null;
    let clockMhz = null;
    const hwmonRoot = join(deviceDir, "hwmon");
    let dirs;
    try {
        dirs = readdirSync(hwmonRoot).filter((d) => d.startsWith("hwmon"));
    }
    catch {
        return { tempC, powerWatts, clockMhz };
    }
    for (const d of dirs) {
        const dir = join(hwmonRoot, d);
        if (tempC === null) {
            const milliC = readOptionalInt(join(dir, "temp1_input"));
            if (milliC !== null && milliC > -40000 && milliC < 150000) {
                tempC = Math.round(milliC / 1000);
            }
        }
        if (powerWatts === null) {
            const microW = readOptionalInt(join(dir, "power1_average")) ?? readOptionalInt(join(dir, "power1_input"));
            if (microW !== null && microW >= 0) {
                powerWatts = Math.round((microW / 1_000_000) * 10) / 10;
            }
        }
        if (clockMhz === null) {
            const hz = readOptionalInt(join(dir, "freq1_input"));
            if (hz !== null && hz > 0) {
                clockMhz = Math.round(hz / 1_000_000);
            }
        }
    }
    return { tempC, powerWatts, clockMhz };
}
export function isAmdUnifiedMemory(vramTotalBytes, gttTotalBytes) {
    return gttTotalBytes > vramTotalBytes && gttTotalBytes >= 4 * GIB;
}
/**
 * Discovers and reads AMD GPU telemetry from /sys/class/drm/cardN/device (zero root).
 * Returns null if no amdgpu device is present.
 */
export function readAmdGpuSysfs(drmRoot = "/sys/class/drm") {
    let entries;
    try {
        entries = readdirSync(drmRoot).filter((name) => /^card\d+$/.test(name));
    }
    catch {
        return null;
    }
    let best = null;
    let bestScore = -1;
    for (const card of entries) {
        const devDir = join(drmRoot, card, "device");
        let driverName = "";
        try {
            driverName = basename(readlinkSync(join(devDir, "driver")));
        }
        catch {
            continue;
        }
        if (driverName !== "amdgpu")
            continue;
        const vramTotalBytes = readOptionalInt(join(devDir, "mem_info_vram_total")) ?? 0;
        const vramUsedBytes = readOptionalInt(join(devDir, "mem_info_vram_used")) ?? 0;
        const gttTotalBytes = readOptionalInt(join(devDir, "mem_info_gtt_total")) ?? 0;
        const gttUsedBytes = readOptionalInt(join(devDir, "mem_info_gtt_used")) ?? 0;
        const busyPercent = readOptionalInt(join(devDir, "gpu_busy_percent"));
        const hwmon = readHwmonMetrics(devDir);
        const dpmText = readOptionalText(join(devDir, "pp_dpm_sclk"));
        const clockMhz = (dpmText ? parsePpDpmActiveClockMhz(dpmText) : null) ?? hwmon.clockMhz;
        const unifiedMemory = isAmdUnifiedMemory(vramTotalBytes, gttTotalBytes);
        const poolTotalBytes = unifiedMemory ? vramTotalBytes + gttTotalBytes : vramTotalBytes;
        const poolUsedBytes = unifiedMemory ? vramUsedBytes + gttUsedBytes : vramUsedBytes;
        const productName = readOptionalText(join(devDir, "product_name"));
        const name = productName || (unifiedMemory ? "AMD Radeon Unified APU" : "AMD Radeon GPU");
        const score = poolTotalBytes;
        if (score > bestScore) {
            bestScore = score;
            best = {
                ...emptyGpuTelemetry(),
                vendor: "amd",
                name,
                driver: "amdgpu",
                unifiedMemory,
                suspended: false,
                vramUsedBytes,
                vramTotalBytes,
                gttUsedBytes,
                gttTotalBytes,
                poolUsedBytes,
                poolTotalBytes,
                busyPercent,
                tempC: hwmon.tempC,
                powerWatts: hwmon.powerWatts,
                clockMhz,
            };
        }
    }
    return best;
}
