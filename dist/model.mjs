// Pure, platform-agnostic data model for Local AI Monitor.
// Compiled into both `dist/model.mjs` (Node ESM) and `Model.js` (QML ES2017 `.pragma library`).
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;
const KIB = 1024;
function asRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value
        : {};
}
function finiteNum(value, fallback) {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
}
function nullableFiniteNum(value) {
    if (value === null || value === undefined || value === "")
        return null;
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : null;
}
function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    if (value < min)
        return min;
    if (value > max)
        return max;
    return value;
}
function nonNeg(value) {
    const n = finiteNum(value, 0);
    return Math.max(n, 0);
}
function str(value, maxLen) {
    if (typeof value !== "string")
        return "";
    return sanitizePlainText(value, maxLen);
}
/**
 * Neutralize markup-shaped strings (HTML/QML rich-text tags, entities, control chars)
 * before passing dynamic values to shared tooltip or notification sinks.
 */
export function sanitizePlainText(input, maxLen = 200) {
    const raw = typeof input === "string" ? input : String(input ?? "");
    let cleaned = "";
    for (let i = 0; i < raw.length; i += 1) {
        const code = raw.charCodeAt(i);
        if (code === 10 || code === 13 || code === 9) {
            cleaned += " ";
        }
        else if (code >= 32 && code !== 127) {
            cleaned += raw.charAt(i);
        }
    }
    cleaned = cleaned
        .replace(/</g, "\u2039")
        .replace(/>/g, "\u203A")
        .replace(/&/g, "+")
        .replace(/\s+/g, " ")
        .trim();
    const limit = maxLen > 0 ? maxLen : 200;
    if (cleaned.length > limit) {
        return `${cleaned.slice(0, Math.max(1, limit - 1)).trimEnd()}\u2026`;
    }
    return cleaned;
}
export function defaultPublicConfig() {
    return {
        showBarSpeed: true,
        showBarGpuMem: true,
        showBarContext: false,
        showBarModel: false,
        showSwap: true,
        autoRefresh: true,
        pollFastSec: 2,
        pollActiveSec: 10,
        pollIdleSec: 30,
        warnGpuAvailableGib: 8,
        urgentGpuAvailableGib: 4,
        warnRamAvailableGib: 12,
        urgentRamAvailableGib: 4,
        strayGpuMinMib: 64,
        terminalCommand: "xdg-terminal-exec",
        showBtop: true,
        showAmdgpuTop: true,
    };
}
export function emptyGpuTelemetry() {
    return {
        vendor: "none",
        name: "",
        driver: "",
        unifiedMemory: false,
        suspended: false,
        vramUsedBytes: 0,
        vramTotalBytes: 0,
        gttUsedBytes: 0,
        gttTotalBytes: 0,
        poolUsedBytes: 0,
        poolTotalBytes: 0,
        aiGpuUsedBytes: 0,
        aiVramUsedBytes: 0,
        aiGttUsedBytes: 0,
        busyPercent: null,
        tempC: null,
        powerWatts: null,
        clockMhz: null,
    };
}
export function emptySystemTelemetry() {
    return {
        cpuPercent: null,
        memTotalBytes: 0,
        memAvailableBytes: 0,
        memUsedBytes: 0,
        swapTotalBytes: 0,
        swapUsedBytes: 0,
        aiRssAnonBytes: 0,
    };
}
export function emptyMetrics() {
    return {
        promptTokPerSec: null,
        genTokPerSec: null,
        minGenTokPerSec: null,
        avgGenTokPerSec: null,
        maxGenTokPerSec: null,
        requestsProcessing: 0,
        requestsDeferred: 0,
        nTokensMax: 0,
        kvPreemptions: 0,
        promptTokensTotal: null,
        tokensPredictedTotal: null,
        kvCacheUsageRatio: null,
        kvCacheTokens: null,
    };
}
export function emptySnapshot() {
    return {
        ok: false,
        fetchedAtMs: 0,
        pollTier: "idle",
        config: defaultPublicConfig(),
        gpu: emptyGpuTelemetry(),
        system: emptySystemTelemetry(),
        endpoints: [],
        processes: [],
        history: [],
        warning: "",
        error: "",
    };
}
function normalizeLifecycle(raw) {
    switch (raw) {
        case "stopped":
        case "idle":
        case "loading":
        case "ready":
        case "sleeping":
        case "generating":
        case "error":
            return raw;
        default:
            return "stopped";
    }
}
function normalizeModelStatus(raw) {
    switch (raw) {
        case "loaded":
        case "loading":
        case "sleeping":
        case "unloaded":
        case "failed":
            return raw;
        default:
            return "unloaded";
    }
}
function normalizeModelSource(raw) {
    switch (raw) {
        case "preset":
        case "cache":
        case "runtime":
            return raw;
        default:
            return "preset";
    }
}
function normalizeSpeedStats(raw) {
    if (!raw || typeof raw !== "object")
        return null;
    const obj = asRecord(raw);
    const lastGen = nullableFiniteNum(obj.lastGenTokPerSec);
    const lastPrompt = nullableFiniteNum(obj.lastPromptTokPerSec);
    const minGen = nullableFiniteNum(obj.minGenTokPerSec);
    const avgGen = nullableFiniteNum(obj.avgGenTokPerSec);
    const maxGen = nullableFiniteNum(obj.maxGenTokPerSec);
    if (lastGen === null && avgGen === null && lastPrompt === null)
        return null;
    return {
        lastGenTokPerSec: lastGen !== null && lastGen >= 0 ? lastGen : null,
        lastPromptTokPerSec: lastPrompt !== null && lastPrompt >= 0 ? lastPrompt : null,
        minGenTokPerSec: minGen !== null && minGen >= 0 ? minGen : null,
        avgGenTokPerSec: avgGen !== null && avgGen >= 0 ? avgGen : null,
        maxGenTokPerSec: maxGen !== null && maxGen >= 0 ? maxGen : null,
        sampleCount: Math.max(0, Math.round(finiteNum(obj.sampleCount, 0))),
        updatedAtMs: Math.max(0, Math.round(finiteNum(obj.updatedAtMs, 0))),
    };
}
function normalizeStringArray(raw, limit, maxLen) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (let i = 0; i < raw.length && out.length < limit; i += 1) {
        const val = str(raw[i], maxLen);
        if (val !== "")
            out.push(val);
    }
    return out;
}
function normalizeModel(raw) {
    const obj = asRecord(raw);
    const id = str(obj.id, 180);
    if (id === "")
        return null;
    const displayName = str(obj.displayName, 140) || shortenModelName(id, 140);
    return {
        id,
        displayName,
        status: normalizeModelStatus(obj.status),
        ctxSize: Math.round(nonNeg(obj.ctxSize)),
        params: Math.round(nonNeg(obj.params)),
        sizeBytes: Math.round(nonNeg(obj.sizeBytes)),
        estimatedMemBytes: Math.round(nonNeg(obj.estimatedMemBytes)),
        observedMemBytes: Math.round(nonNeg(obj.observedMemBytes)),
        isFavorite: obj.isFavorite === true,
        inputModalities: normalizeStringArray(obj.inputModalities, 6, 24),
        outputModalities: normalizeStringArray(obj.outputModalities, 6, 24),
        sidecars: normalizeStringArray(obj.sidecars, 6, 32),
        source: normalizeModelSource(obj.source),
        cachedSpeed: normalizeSpeedStats(obj.cachedSpeed),
    };
}
function normalizeHistorySample(raw) {
    const obj = asRecord(raw);
    const tsMs = Math.round(nonNeg(obj.tsMs));
    if (tsMs <= 0)
        return null;
    const gpuPct = nullableFiniteNum(obj.gpuUsedPercent);
    const ramPct = nullableFiniteNum(obj.ramUsedPercent);
    const genTps = nullableFiniteNum(obj.genTokPerSec);
    const busyPct = nullableFiniteNum(obj.gpuBusyPercent);
    return {
        tsMs,
        gpuUsedPercent: gpuPct !== null ? clamp(gpuPct, 0, 100) : null,
        ramUsedPercent: ramPct !== null ? clamp(ramPct, 0, 100) : null,
        genTokPerSec: genTps !== null && genTps >= 0 ? genTps : null,
        gpuBusyPercent: busyPct !== null ? clamp(busyPct, 0, 100) : null,
    };
}
function normalizeEndpointHistorySample(raw) {
    const obj = asRecord(raw);
    const tsMs = Math.round(nonNeg(obj.tsMs));
    if (tsMs <= 0)
        return null;
    const genTps = nullableFiniteNum(obj.genTokPerSec);
    const ctxPct = nullableFiniteNum(obj.contextFillPercent);
    const latencyMs = nullableFiniteNum(obj.latencyMs);
    return {
        tsMs,
        genTokPerSec: genTps !== null && genTps >= 0 ? genTps : null,
        contextFillPercent: ctxPct !== null ? clamp(ctxPct, 0, 100) : null,
        latencyMs: latencyMs !== null && latencyMs >= 0 ? Math.round(latencyMs) : null,
    };
}
function normalizeSlot(raw) {
    const obj = asRecord(raw);
    const nCtx = Math.round(nonNeg(obj.nCtx));
    const usedTokens = Math.min(nCtx > 0 ? nCtx : Number.MAX_SAFE_INTEGER, Math.round(nonNeg(obj.usedTokens)));
    const fillPercent = nCtx > 0
        ? clamp((usedTokens / nCtx) * 100, 0, 100)
        : clamp(finiteNum(obj.fillPercent, 0), 0, 100);
    return {
        id: Math.max(0, Math.round(finiteNum(obj.id, 0))),
        nCtx,
        usedTokens,
        fillPercent,
        isProcessing: obj.isProcessing === true,
    };
}
function normalizeMetrics(raw) {
    const obj = asRecord(raw);
    const nonNegNullable = (v) => {
        const n = nullableFiniteNum(v);
        return n !== null && n >= 0 ? n : null;
    };
    const kvRatioRaw = nullableFiniteNum(obj.kvCacheUsageRatio);
    const promptTot = nonNegNullable(obj.promptTokensTotal);
    const predTot = nonNegNullable(obj.tokensPredictedTotal);
    const kvTok = nonNegNullable(obj.kvCacheTokens);
    return {
        promptTokPerSec: nonNegNullable(obj.promptTokPerSec),
        genTokPerSec: nonNegNullable(obj.genTokPerSec),
        minGenTokPerSec: nonNegNullable(obj.minGenTokPerSec),
        avgGenTokPerSec: nonNegNullable(obj.avgGenTokPerSec),
        maxGenTokPerSec: nonNegNullable(obj.maxGenTokPerSec),
        requestsProcessing: Math.round(nonNeg(obj.requestsProcessing)),
        requestsDeferred: Math.round(nonNeg(obj.requestsDeferred)),
        nTokensMax: Math.round(nonNeg(obj.nTokensMax)),
        kvPreemptions: Math.round(nonNeg(obj.kvPreemptions)),
        promptTokensTotal: promptTot !== null ? Math.round(promptTot) : null,
        tokensPredictedTotal: predTot !== null ? Math.round(predTot) : null,
        kvCacheUsageRatio: kvRatioRaw !== null ? clamp(kvRatioRaw, 0, 1) : null,
        kvCacheTokens: kvTok !== null ? Math.round(kvTok) : null,
    };
}
function normalizeEndpoint(raw) {
    const obj = asRecord(raw);
    const id = str(obj.id, 64);
    if (id === "")
        return null;
    const modelsRaw = Array.isArray(obj.models) ? obj.models : [];
    const models = [];
    for (let i = 0; i < modelsRaw.length && models.length < 120; i += 1) {
        const m = normalizeModel(modelsRaw[i]);
        if (m)
            models.push(m);
    }
    const slotsRaw = Array.isArray(obj.slots) ? obj.slots : [];
    const slots = [];
    for (let i = 0; i < slotsRaw.length && slots.length < 32; i += 1) {
        slots.push(normalizeSlot(slotsRaw[i]));
    }
    const historyRaw = Array.isArray(obj.history) ? obj.history : [];
    const history = [];
    for (let i = 0; i < historyRaw.length && history.length < 120; i += 1) {
        const h = normalizeEndpointHistorySample(historyRaw[i]);
        if (h)
            history.push(h);
    }
    const isLocal = obj.isLocal !== false;
    const systemdUnit = str(obj.systemdUnit, 128);
    const systemdState = str(obj.systemdState, 32);
    const systemdUnitInstalled = obj.systemdUnitInstalled !== undefined
        ? obj.systemdUnitInstalled === true
        : isLocal && systemdUnit !== "" && systemdState !== "" && systemdState !== "not-found";
    const rawLatency = nullableFiniteNum(obj.latencyMs);
    return {
        id,
        name: str(obj.name, 64) || id,
        kind: "llama-cpp",
        baseUrl: str(obj.baseUrl, 200),
        isLocal,
        reachable: obj.reachable === true,
        mode: obj.mode === "standalone" ? "standalone" : "router",
        lifecycle: normalizeLifecycle(obj.lifecycle),
        activeModelId: str(obj.activeModelId, 180),
        models,
        slots,
        metrics: normalizeMetrics(obj.metrics),
        systemdUnit,
        systemdScope: obj.systemdScope === "system" ? "system" : "user",
        systemdState,
        systemdUnitInstalled,
        unloadBeforeLoad: obj.unloadBeforeLoad !== false,
        latencyMs: rawLatency !== null && rawLatency >= 0 ? Math.round(rawLatency) : null,
        buildInfo: str(obj.buildInfo, 64),
        totalSlots: Math.round(nonNeg(obj.totalSlots)),
        metricsAvailable: typeof obj.metricsAvailable === "boolean" ? obj.metricsAvailable : null,
        slotsAvailable: typeof obj.slotsAvailable === "boolean" ? obj.slotsAvailable : null,
        history,
        error: str(obj.error, 200),
    };
}
function normalizeGpu(raw) {
    const obj = asRecord(raw);
    const vendor = obj.vendor === "amd" || obj.vendor === "nvidia" ? obj.vendor : "none";
    const unifiedMemory = obj.unifiedMemory === true;
    const vramTotalBytes = Math.round(nonNeg(obj.vramTotalBytes));
    const vramUsedBytes = Math.min(vramTotalBytes || Number.MAX_SAFE_INTEGER, Math.round(nonNeg(obj.vramUsedBytes)));
    const gttTotalBytes = Math.round(nonNeg(obj.gttTotalBytes));
    const gttUsedBytes = Math.min(gttTotalBytes || Number.MAX_SAFE_INTEGER, Math.round(nonNeg(obj.gttUsedBytes)));
    const derivedPoolTotal = unifiedMemory ? vramTotalBytes + gttTotalBytes : vramTotalBytes;
    const derivedPoolUsed = unifiedMemory ? vramUsedBytes + gttUsedBytes : vramUsedBytes;
    const poolTotalBytes = nonNeg(obj.poolTotalBytes) > 0 ? Math.round(nonNeg(obj.poolTotalBytes)) : derivedPoolTotal;
    const poolUsedBytes = Math.min(poolTotalBytes || Number.MAX_SAFE_INTEGER, nonNeg(obj.poolUsedBytes) > 0 ? Math.round(nonNeg(obj.poolUsedBytes)) : derivedPoolUsed);
    const aiVramUsedBytes = Math.round(nonNeg(obj.aiVramUsedBytes));
    const aiGttUsedBytes = Math.round(nonNeg(obj.aiGttUsedBytes));
    const aiGpuRaw = Math.round(nonNeg(obj.aiGpuUsedBytes));
    const aiGpuUsedBytes = Math.min(poolUsedBytes, aiGpuRaw > 0 ? aiGpuRaw : aiVramUsedBytes + (unifiedMemory ? aiGttUsedBytes : 0));
    const busy = nullableFiniteNum(obj.busyPercent);
    const temp = nullableFiniteNum(obj.tempC);
    const power = nullableFiniteNum(obj.powerWatts);
    const clock = nullableFiniteNum(obj.clockMhz);
    return {
        vendor,
        name: str(obj.name, 96),
        driver: str(obj.driver, 32),
        unifiedMemory,
        suspended: obj.suspended === true,
        vramUsedBytes,
        vramTotalBytes,
        gttUsedBytes,
        gttTotalBytes,
        poolUsedBytes,
        poolTotalBytes,
        aiGpuUsedBytes,
        aiVramUsedBytes,
        aiGttUsedBytes,
        busyPercent: busy !== null ? clamp(busy, 0, 100) : null,
        tempC: temp !== null ? clamp(temp, -40, 150) : null,
        powerWatts: power !== null && power >= 0 ? power : null,
        clockMhz: clock !== null && clock >= 0 ? Math.round(clock) : null,
    };
}
function normalizeSystem(raw) {
    const obj = asRecord(raw);
    const memTotalBytes = Math.round(nonNeg(obj.memTotalBytes));
    const memAvailableBytes = Math.min(memTotalBytes, Math.round(nonNeg(obj.memAvailableBytes)));
    const memUsedBytes = memTotalBytes > 0
        ? Math.max(0, memTotalBytes - memAvailableBytes)
        : Math.round(nonNeg(obj.memUsedBytes));
    const swapTotalBytes = Math.round(nonNeg(obj.swapTotalBytes));
    const swapUsedBytes = Math.min(swapTotalBytes, Math.round(nonNeg(obj.swapUsedBytes)));
    const cpu = nullableFiniteNum(obj.cpuPercent);
    return {
        cpuPercent: cpu !== null ? clamp(cpu, 0, 100) : null,
        memTotalBytes,
        memAvailableBytes,
        memUsedBytes,
        swapTotalBytes,
        swapUsedBytes,
        aiRssAnonBytes: Math.round(nonNeg(obj.aiRssAnonBytes)),
    };
}
function normalizeProcess(raw) {
    const obj = asRecord(raw);
    const pid = Math.round(finiteNum(obj.pid, 0));
    if (pid <= 0)
        return null;
    const vramBytes = Math.round(nonNeg(obj.vramBytes));
    const gttBytes = Math.round(nonNeg(obj.gttBytes));
    const gpuRaw = Math.round(nonNeg(obj.gpuBytes));
    const childPidsRaw = Array.isArray(obj.childPids) ? obj.childPids : [];
    const childPids = [];
    for (let i = 0; i < childPidsRaw.length && childPids.length < 32; i += 1) {
        const c = Math.round(finiteNum(childPidsRaw[i], 0));
        if (c > 0)
            childPids.push(c);
    }
    return {
        pid,
        name: str(obj.name, 64) || `pid-${pid}`,
        kind: str(obj.kind, 32) || "ai",
        endpointId: str(obj.endpointId, 64),
        isStray: obj.isStray === true,
        childCount: Math.max(childPids.length, Math.round(nonNeg(obj.childCount))),
        childPids,
        vramBytes,
        gttBytes,
        gpuBytes: gpuRaw > 0 ? gpuRaw : vramBytes + gttBytes,
        rssAnonBytes: Math.round(nonNeg(obj.rssAnonBytes)),
        vmRssBytes: Math.round(nonNeg(obj.vmRssBytes)),
        command: str(obj.command, 220),
    };
}
function normalizeConfig(raw) {
    const def = defaultPublicConfig();
    const obj = asRecord(raw);
    return {
        showBarSpeed: obj.showBarSpeed !== undefined ? obj.showBarSpeed === true : def.showBarSpeed,
        showBarGpuMem: obj.showBarGpuMem !== undefined ? obj.showBarGpuMem === true : def.showBarGpuMem,
        showBarContext: obj.showBarContext !== undefined ? obj.showBarContext === true : def.showBarContext,
        showBarModel: obj.showBarModel !== undefined ? obj.showBarModel === true : def.showBarModel,
        showSwap: obj.showSwap !== undefined ? obj.showSwap === true : def.showSwap,
        autoRefresh: obj.autoRefresh !== undefined ? obj.autoRefresh === true : def.autoRefresh,
        pollFastSec: Math.round(clamp(finiteNum(obj.pollFastSec, def.pollFastSec), 1, 30)),
        pollActiveSec: Math.round(clamp(finiteNum(obj.pollActiveSec, def.pollActiveSec), 2, 120)),
        pollIdleSec: Math.round(clamp(finiteNum(obj.pollIdleSec, def.pollIdleSec), 5, 300)),
        warnGpuAvailableGib: clamp(finiteNum(obj.warnGpuAvailableGib, def.warnGpuAvailableGib), 0.25, 512),
        urgentGpuAvailableGib: clamp(finiteNum(obj.urgentGpuAvailableGib, def.urgentGpuAvailableGib), 0.25, 512),
        warnRamAvailableGib: clamp(finiteNum(obj.warnRamAvailableGib, def.warnRamAvailableGib), 0.25, 512),
        urgentRamAvailableGib: clamp(finiteNum(obj.urgentRamAvailableGib, def.urgentRamAvailableGib), 0.25, 512),
        strayGpuMinMib: Math.round(clamp(finiteNum(obj.strayGpuMinMib, def.strayGpuMinMib), 1, 4096)),
        terminalCommand: str(obj.terminalCommand, 96) || def.terminalCommand,
        showBtop: obj.showBtop !== undefined ? obj.showBtop === true : def.showBtop,
        showAmdgpuTop: obj.showAmdgpuTop !== undefined ? obj.showAmdgpuTop === true : def.showAmdgpuTop,
    };
}
export function normalizeSnapshot(raw) {
    const obj = asRecord(raw);
    const endpointsRaw = Array.isArray(obj.endpoints) ? obj.endpoints : [];
    const endpoints = [];
    for (let i = 0; i < endpointsRaw.length && endpoints.length < 16; i += 1) {
        const ep = normalizeEndpoint(endpointsRaw[i]);
        if (ep)
            endpoints.push(ep);
    }
    const procsRaw = Array.isArray(obj.processes) ? obj.processes : [];
    const processes = [];
    for (let i = 0; i < procsRaw.length && processes.length < 32; i += 1) {
        const p = normalizeProcess(procsRaw[i]);
        if (p)
            processes.push(p);
    }
    const historyRaw = Array.isArray(obj.history) ? obj.history : [];
    const history = [];
    for (let i = 0; i < historyRaw.length && history.length < 120; i += 1) {
        const h = normalizeHistorySample(historyRaw[i]);
        if (h)
            history.push(h);
    }
    const pollTier = obj.pollTier === "fast" || obj.pollTier === "active" ? obj.pollTier : "idle";
    return {
        ok: obj.ok === true,
        fetchedAtMs: Math.round(nonNeg(obj.fetchedAtMs)),
        pollTier,
        config: normalizeConfig(obj.config),
        gpu: normalizeGpu(obj.gpu),
        system: normalizeSystem(obj.system),
        endpoints,
        processes,
        history,
        warning: str(obj.warning, 240),
        error: str(obj.error, 240),
    };
}
/**
 * Splits a memory pool cleanly into AI + Other + Free === Total.
 */
export function computeThreeTierMemory(totalBytes, usedBytes, aiBytes) {
    const total = Math.max(0, totalBytes);
    if (total <= 0) {
        return {
            totalBytes: 0,
            usedBytes: 0,
            aiBytes: 0,
            otherBytes: 0,
            freeBytes: 0,
            aiPercent: 0,
            otherPercent: 0,
            usedPercent: 0,
            freePercent: 100,
        };
    }
    const used = clamp(usedBytes, 0, total);
    const ai = clamp(aiBytes, 0, used);
    const other = Math.max(0, used - ai);
    const free = Math.max(0, total - used);
    const aiPercent = (ai / total) * 100;
    const otherPercent = (other / total) * 100;
    const usedPercent = (used / total) * 100;
    const freePercent = Math.max(0, 100 - usedPercent);
    return {
        totalBytes: total,
        usedBytes: used,
        aiBytes: ai,
        otherBytes: other,
        freeBytes: free,
        aiPercent,
        otherPercent,
        usedPercent,
        freePercent,
    };
}
export function computeGpuBreakdown(gpu) {
    const hasGpu = gpu.vendor !== "none" && gpu.poolTotalBytes > 0;
    return {
        hasGpu,
        unifiedMemory: gpu.unifiedMemory,
        pool: computeThreeTierMemory(gpu.poolTotalBytes, gpu.poolUsedBytes, gpu.aiGpuUsedBytes),
        vram: computeThreeTierMemory(gpu.vramTotalBytes, gpu.vramUsedBytes, gpu.aiVramUsedBytes),
        gtt: computeThreeTierMemory(gpu.gttTotalBytes, gpu.gttUsedBytes, gpu.aiGttUsedBytes),
    };
}
/**
 * Computes System RAM 3-tier breakdown using RssAnon (excluding reclaimable mmap RssFile).
 * On unified-memory AMD APUs, kernel-pinned GTT pages consume system RAM outside MemAvailable,
 * so AI RAM includes aiGttUsedBytes + aiRssAnonBytes (clamped to memUsedBytes).
 */
export function computeRamBreakdown(system, gpu) {
    const unifiedContribution = gpu.vendor === "amd" && gpu.unifiedMemory && gpu.aiGttUsedBytes > 0;
    const aiGttBytes = unifiedContribution ? gpu.aiGttUsedBytes : 0;
    const aiAnonBytes = Math.max(0, system.aiRssAnonBytes);
    const aiTotal = aiGttBytes + aiAnonBytes;
    return {
        ram: computeThreeTierMemory(system.memTotalBytes, system.memUsedBytes, aiTotal),
        aiGttBytes,
        aiAnonBytes,
        unifiedContribution,
    };
}
export function selectEndpoint(endpoints, selectedId) {
    if (!endpoints || typeof endpoints.length !== "number" || endpoints.length === 0)
        return null;
    if (selectedId) {
        for (let i = 0; i < endpoints.length; i += 1) {
            const ep = endpoints[i];
            if (ep && ep.id === selectedId)
                return ep;
        }
    }
    return endpoints[0] ?? null;
}
export function selectPrimaryModel(endpoint) {
    if (!endpoint || endpoint.models.length === 0)
        return null;
    if (endpoint.activeModelId !== "") {
        for (let i = 0; i < endpoint.models.length; i += 1) {
            const m = endpoint.models[i];
            if (m && m.id === endpoint.activeModelId)
                return m;
        }
    }
    const priority = ["loaded", "loading", "sleeping"];
    for (let p = 0; p < priority.length; p += 1) {
        for (let i = 0; i < endpoint.models.length; i += 1) {
            const m = endpoint.models[i];
            if (m && m.status === priority[p])
                return m;
        }
    }
    return null;
}
export function sortModelsForDisplay(models) {
    const statusRank = (s) => {
        switch (s) {
            case "loaded":
                return 0;
            case "loading":
                return 1;
            case "sleeping":
                return 2;
            case "failed":
                return 3;
            default:
                return 4;
        }
    };
    const sourceRank = (s) => {
        switch (s) {
            case "runtime":
                return 0;
            case "preset":
                return 1;
            default:
                return 2;
        }
    };
    const copy = [];
    if (models && typeof models.length === "number") {
        for (let i = 0; i < models.length; i += 1) {
            const m = models[i];
            if (m)
                copy.push(m);
        }
    }
    return copy.sort((a, b) => {
        const sr = statusRank(a.status) - statusRank(b.status);
        if (sr !== 0)
            return sr;
        if (a.isFavorite !== b.isFavorite)
            return a.isFavorite ? -1 : 1;
        const srcR = sourceRank(a.source) - sourceRank(b.source);
        if (srcR !== 0)
            return srcR;
        return a.displayName.localeCompare(b.displayName);
    });
}
export function computeMaxSlotFill(endpoint) {
    if (!endpoint || endpoint.slots.length === 0) {
        return { usedTokens: 0, nCtx: 0, fillPercent: 0, activeSlots: 0, totalSlots: 0 };
    }
    let best = endpoint.slots[0];
    let activeSlots = 0;
    for (let i = 0; i < endpoint.slots.length; i += 1) {
        const slot = endpoint.slots[i];
        if (!slot)
            continue;
        if (slot.isProcessing)
            activeSlots += 1;
        if (!best || (slot.isProcessing && !best.isProcessing) || slot.fillPercent > best.fillPercent) {
            best = slot;
        }
    }
    return {
        usedTokens: best ? best.usedTokens : 0,
        nCtx: best ? best.nCtx : 0,
        fillPercent: best ? best.fillPercent : 0,
        activeSlots,
        totalSlots: endpoint.slots.length,
    };
}
/**
 * Selects sensible default GPU and System RAM warning/urgent thresholds (in GiB free)
 * based on the detected host hardware profile (used when config.json does not exist or omits a field).
 */
export function recommendedThresholdsForHost(gpu, memTotalBytes) {
    const totalRamGib = memTotalBytes > 0 ? memTotalBytes / GIB : 0;
    if (gpu.vendor !== "none" && gpu.unifiedMemory) {
        if (totalRamGib >= 120) {
            return {
                warnGpuAvailableGib: 16,
                urgentGpuAvailableGib: 8,
                warnRamAvailableGib: 16,
                urgentRamAvailableGib: 8,
            };
        }
        if (totalRamGib >= 40) {
            return {
                warnGpuAvailableGib: 8,
                urgentGpuAvailableGib: 4,
                warnRamAvailableGib: 10,
                urgentRamAvailableGib: 5,
            };
        }
        const poolGib = gpu.poolTotalBytes > 0 ? gpu.poolTotalBytes / GIB : totalRamGib;
        const warnGpu = poolGib > 0 ? Math.max(2, Math.round(poolGib * 0.15)) : 4;
        const urgentGpu = poolGib > 0 ? Math.max(1, Math.round(poolGib * 0.08)) : 2;
        const warnRam = totalRamGib > 0 ? Math.max(4, Math.round(totalRamGib * 0.25)) : 8;
        const urgentRam = totalRamGib > 0 ? Math.max(2, Math.round(totalRamGib * 0.12)) : 4;
        return {
            warnGpuAvailableGib: warnGpu,
            urgentGpuAvailableGib: urgentGpu,
            warnRamAvailableGib: warnRam,
            urgentRamAvailableGib: urgentRam,
        };
    }
    if (gpu.vendor !== "none") {
        // Discrete GPU (VRAM does not draw from System RAM)
        const poolGib = gpu.poolTotalBytes / GIB;
        const warnGpu = poolGib >= 20 ? 3 : poolGib >= 12 ? 2 : 1;
        const urgentGpu = poolGib >= 20 ? 1.5 : poolGib >= 12 ? 1 : 0.5;
        return {
            warnGpuAvailableGib: warnGpu,
            urgentGpuAvailableGib: urgentGpu,
            warnRamAvailableGib: totalRamGib >= 48 ? 12 : 8,
            urgentRamAvailableGib: totalRamGib >= 48 ? 6 : 4,
        };
    }
    // CPU-only / fallback host
    const warnRam = totalRamGib >= 48 ? 12 : totalRamGib > 0 ? Math.max(4, Math.round(totalRamGib * 0.25)) : 8;
    const urgentRam = totalRamGib >= 48 ? 6 : totalRamGib > 0 ? Math.max(2, Math.round(totalRamGib * 0.12)) : 4;
    return {
        warnGpuAvailableGib: 2,
        urgentGpuAvailableGib: 1,
        warnRamAvailableGib: warnRam,
        urgentRamAvailableGib: urgentRam,
    };
}
export function evaluatePressure(snapshot) {
    const cfg = snapshot.config;
    const gpuPool = computeGpuBreakdown(snapshot.gpu).pool;
    const gpuActive = snapshot.gpu.vendor !== "none" && !snapshot.gpu.suspended;
    const gpuTotalGib = gpuActive ? gpuPool.totalBytes / GIB : 0;
    const gpuAvailableGib = gpuTotalGib > 0 ? gpuPool.freeBytes / GIB : 0;
    const gpuPercent = gpuActive ? gpuPool.usedPercent : 0;
    const totalRamGib = snapshot.system.memTotalBytes / GIB;
    const ramAvailableGib = snapshot.system.memAvailableBytes / GIB;
    const effectiveGpuWarnGib = gpuTotalGib > 0 ? Math.min(cfg.warnGpuAvailableGib, gpuTotalGib) : cfg.warnGpuAvailableGib;
    const effectiveGpuUrgentGib = gpuTotalGib > 0 ? Math.min(cfg.urgentGpuAvailableGib, gpuTotalGib) : cfg.urgentGpuAvailableGib;
    const effectiveRamWarnGib = totalRamGib > 0 ? Math.min(cfg.warnRamAvailableGib, totalRamGib) : cfg.warnRamAvailableGib;
    const effectiveRamUrgentGib = totalRamGib > 0 ? Math.min(cfg.urgentRamAvailableGib, totalRamGib) : cfg.urgentRamAvailableGib;
    const gpuUrgent = gpuTotalGib > 0 && gpuAvailableGib <= effectiveGpuUrgentGib;
    const gpuWarn = !gpuUrgent && gpuTotalGib > 0 && gpuAvailableGib <= effectiveGpuWarnGib;
    const ramUrgent = totalRamGib > 0 && ramAvailableGib <= effectiveRamUrgentGib;
    const ramWarn = !ramUrgent && totalRamGib > 0 && ramAvailableGib <= effectiveRamWarnGib;
    let level = "ok";
    if (gpuUrgent || ramUrgent)
        level = "urgent";
    else if (gpuWarn || ramWarn)
        level = "warn";
    const reasons = [];
    if (gpuUrgent || gpuWarn) {
        reasons.push(`GPU ${gpuAvailableGib.toFixed(1)} GiB free`);
    }
    if (ramUrgent || ramWarn) {
        reasons.push(`RAM ${ramAvailableGib.toFixed(1)} GiB free`);
    }
    return {
        level,
        gpuPercent,
        gpuAvailableGib,
        ramAvailableGib,
        gpuWarn,
        gpuUrgent,
        ramWarn,
        ramUrgent,
        reason: reasons.join(", "),
    };
}
export function evaluateSeverity(snapshot, selectedEndpointId) {
    if (snapshot.error !== "")
        return "error";
    const ep = selectEndpoint(snapshot.endpoints, selectedEndpointId);
    if (ep && !ep.isLocal) {
        if (ep.lifecycle === "error")
            return "error";
        if (ep.lifecycle === "generating" || ep.lifecycle === "loading")
            return "active";
        return "ok";
    }
    const pressure = evaluatePressure(snapshot);
    if (pressure.level === "urgent")
        return "urgent";
    if (ep && ep.lifecycle === "error")
        return "error";
    if (pressure.level === "warn")
        return "warn";
    if (ep && (ep.lifecycle === "generating" || ep.lifecycle === "loading"))
        return "active";
    return "ok";
}
export function computeRecommendedPollSec(snapshot, popupOpen, selectedEndpointId) {
    const cfg = snapshot.config;
    if (popupOpen)
        return cfg.pollFastSec;
    const ep = selectEndpoint(snapshot.endpoints, selectedEndpointId);
    if (ep && (ep.lifecycle === "generating" || ep.lifecycle === "loading")) {
        return cfg.pollFastSec;
    }
    if (ep && !ep.isLocal) {
        return ep.lifecycle === "ready" ? cfg.pollActiveSec : cfg.pollIdleSec;
    }
    let hasActiveProc = false;
    if (snapshot.processes && typeof snapshot.processes.length === "number") {
        for (let i = 0; i < snapshot.processes.length; i += 1) {
            const p = snapshot.processes[i];
            if (p && (p.gpuBytes > 0 || p.rssAnonBytes > 64 * MIB)) {
                hasActiveProc = true;
                break;
            }
        }
    }
    const anyActive = (ep !== null && ep.lifecycle === "ready") || hasActiveProc;
    if (anyActive)
        return cfg.pollActiveSec;
    return cfg.pollIdleSec;
}
export function computePollTier(snapshot, popupOpen, selectedEndpointId) {
    if (popupOpen)
        return "fast";
    const ep = selectEndpoint(snapshot.endpoints, selectedEndpointId);
    if (ep && (ep.lifecycle === "generating" || ep.lifecycle === "loading"))
        return "fast";
    if (ep && !ep.isLocal) {
        return ep.lifecycle === "ready" ? "active" : "idle";
    }
    let hasGpuProc = false;
    if (snapshot.processes && typeof snapshot.processes.length === "number") {
        for (let i = 0; i < snapshot.processes.length; i += 1) {
            const p = snapshot.processes[i];
            if (p && p.gpuBytes > 0) {
                hasGpuProc = true;
                break;
            }
        }
    }
    if ((ep !== null && ep.lifecycle === "ready") || hasGpuProc) {
        return "active";
    }
    return "idle";
}
export function formatBytes(bytes, decimals = 1) {
    const safe = Math.max(0, finiteNum(bytes, 0));
    if (safe >= GIB) {
        const val = safe / GIB;
        return `${val >= 100 ? val.toFixed(0) : val.toFixed(decimals)} GiB`;
    }
    if (safe >= MIB) {
        const val = safe / MIB;
        return `${val >= 100 ? val.toFixed(0) : val.toFixed(decimals)} MiB`;
    }
    if (safe >= KIB) {
        return `${Math.round(safe / KIB)} KiB`;
    }
    return `${Math.round(safe)} B`;
}
export function formatCompactBytes(bytes) {
    const safe = Math.max(0, finiteNum(bytes, 0));
    if (safe >= GIB) {
        const val = safe / GIB;
        return `${val >= 10 ? Math.round(val) : val.toFixed(1)}G`;
    }
    if (safe >= MIB) {
        return `${Math.round(safe / MIB)}M`;
    }
    return `${Math.round(safe / KIB)}K`;
}
export function formatContext(tokens) {
    const n = Math.max(0, Math.round(finiteNum(tokens, 0)));
    if (n <= 0)
        return "--";
    if (n >= 1000000) {
        const m = n / 1000000;
        return `${Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1)}M`;
    }
    if (n >= 1024) {
        const k = n / 1024;
        return `${k >= 10 ? Math.round(k) : k.toFixed(1)}K`;
    }
    return String(n);
}
export function formatTokPerSec(val) {
    if (val === null || !Number.isFinite(val) || val <= 0)
        return "--";
    return `${val >= 100 ? Math.round(val) : val.toFixed(1)} t/s`;
}
export function formatModelMemoryLabel(model) {
    if (!model)
        return "";
    if (model.observedMemBytes > 0)
        return formatBytes(model.observedMemBytes);
    if (model.estimatedMemBytes > 0)
        return `~${formatBytes(model.estimatedMemBytes)}`;
    return "";
}
export function formatEndpointHost(baseUrl) {
    const clean = typeof baseUrl === "string" ? baseUrl.trim() : "";
    if (clean === "")
        return "";
    const m = /^https?:\/\/([^/?#]+)/i.exec(clean);
    if (m?.[1])
        return sanitizePlainText(m[1], 96);
    return sanitizePlainText(clean, 96);
}
export function isHttpsEndpoint(baseUrl) {
    return typeof baseUrl === "string" && /^https:\/\//i.test(baseUrl.trim());
}
export function formatTokenCount(tokens) {
    if (tokens === null || !Number.isFinite(tokens) || tokens < 0)
        return "--";
    if (tokens >= 1000000) {
        return `${(tokens / 1000000).toFixed(1)}M`;
    }
    if (tokens >= 1000) {
        const k = tokens / 1000;
        return `${tokens >= 100000 ? Math.round(k) : k.toFixed(1)}K`;
    }
    return String(Math.round(tokens));
}
export function formatParamsCount(params) {
    const n = finiteNum(params, 0);
    if (n <= 0)
        return "";
    if (n >= 1000000000) {
        const b = n / 1000000000;
        return `${b >= 10 || Math.abs(b - Math.round(b)) < 0.05 ? Math.round(b) : b.toFixed(1)}B`;
    }
    if (n >= 1000000) {
        return `${Math.round(n / 1000000)}M`;
    }
    return "";
}
export function summarizeEndpointModels(endpoint) {
    const summary = { total: 0, loaded: 0, loading: 0, sleeping: 0, unloaded: 0, failed: 0 };
    if (!endpoint?.models || typeof endpoint.models.length !== "number") {
        return summary;
    }
    summary.total = endpoint.models.length;
    for (let i = 0; i < endpoint.models.length; i += 1) {
        const m = endpoint.models[i];
        if (!m)
            continue;
        if (m.status === "loaded")
            summary.loaded += 1;
        else if (m.status === "loading")
            summary.loading += 1;
        else if (m.status === "sleeping")
            summary.sleeping += 1;
        else if (m.status === "failed")
            summary.failed += 1;
        else
            summary.unloaded += 1;
    }
    return summary;
}
export function shortenModelName(id, maxLen = 28) {
    const clean = sanitizePlainText(id, 180);
    if (clean === "")
        return "";
    const slashIdx = clean.lastIndexOf("/");
    let short = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
    short = short.replace(/-GGUF(?=:|$)/i, "");
    if (short.length > maxLen) {
        return `${short.slice(0, Math.max(1, maxLen - 1)).trimEnd()}\u2026`;
    }
    return short;
}
export function formatBarLabel(snapshot, opts = {}) {
    const cfg = snapshot.config;
    const showSpeed = opts.showBarSpeed !== undefined ? opts.showBarSpeed : cfg.showBarSpeed;
    const showGpuMem = opts.showBarGpuMem !== undefined ? opts.showBarGpuMem : cfg.showBarGpuMem;
    const showContext = opts.showBarContext !== undefined ? opts.showBarContext : cfg.showBarContext;
    const showModel = opts.showBarModel !== undefined ? opts.showBarModel : cfg.showBarModel;
    const ep = selectEndpoint(snapshot.endpoints, opts.selectedEndpointId);
    const primary = selectPrimaryModel(ep);
    const isRemote = ep !== null && !ep.isLocal;
    const parts = [];
    if (ep && ep.lifecycle === "generating") {
        if (showSpeed && ep.metrics.genTokPerSec !== null && ep.metrics.genTokPerSec > 0) {
            parts.push(formatTokPerSec(ep.metrics.genTokPerSec));
        }
        if (isRemote) {
            if (showModel && primary) {
                parts.push(shortenModelName(primary.displayName, 16));
            }
        }
        else if (showGpuMem && snapshot.gpu.poolTotalBytes > 0) {
            parts.push(formatCompactBytes(snapshot.gpu.poolUsedBytes));
        }
        if (showContext) {
            const fill = computeMaxSlotFill(ep);
            if (fill.nCtx > 0)
                parts.push(`${Math.round(fill.fillPercent)}%`);
        }
        return parts.join(" · ");
    }
    if (ep && ep.lifecycle === "loading") {
        parts.push("Loading…");
        if (!isRemote && showGpuMem && snapshot.gpu.poolTotalBytes > 0) {
            parts.push(formatCompactBytes(snapshot.gpu.poolUsedBytes));
        }
        return parts.join(" · ");
    }
    if (ep && (ep.lifecycle === "ready" || ep.lifecycle === "sleeping")) {
        if (showModel && primary) {
            parts.push(shortenModelName(primary.displayName, 16));
        }
        if (!isRemote && showGpuMem && snapshot.gpu.poolTotalBytes > 0) {
            parts.push(formatCompactBytes(snapshot.gpu.poolUsedBytes));
        }
        if (showContext) {
            const fill = computeMaxSlotFill(ep);
            if (fill.nCtx > 0)
                parts.push(`${Math.round(fill.fillPercent)}%`);
        }
        return parts.join(" · ");
    }
    if (isRemote) {
        return "";
    }
    // Calm idle / stopped state: show GPU memory only if pressure warning or active stray AI GPU usage
    const pressure = evaluatePressure(snapshot);
    if (showGpuMem &&
        snapshot.gpu.poolTotalBytes > 0 &&
        (pressure.level !== "ok" || snapshot.gpu.aiGpuUsedBytes > 0)) {
        return formatCompactBytes(snapshot.gpu.poolUsedBytes);
    }
    return "";
}
export function buildTooltipText(snapshot, opts = {}) {
    const ep = selectEndpoint(snapshot.endpoints, opts.selectedEndpointId);
    const primary = selectPrimaryModel(ep);
    const isRemote = ep !== null && !ep.isLocal;
    const lines = [];
    if (ep) {
        const state = ep.lifecycle.toUpperCase();
        const modelPart = primary ? ` · ${primary.displayName}` : "";
        lines.push(`${ep.name}: ${state}${modelPart}`);
        if (ep.metrics.genTokPerSec !== null && ep.metrics.genTokPerSec > 0) {
            const promptPart = ep.metrics.promptTokPerSec !== null && ep.metrics.promptTokPerSec > 0
                ? ` (prompt ${formatTokPerSec(ep.metrics.promptTokPerSec)})`
                : "";
            lines.push(`Speed: ${formatTokPerSec(ep.metrics.genTokPerSec)}${promptPart}`);
        }
        const fill = computeMaxSlotFill(ep);
        if (fill.nCtx > 0) {
            lines.push(`Context: ${formatContext(fill.usedTokens)} / ${formatContext(fill.nCtx)} (${Math.round(fill.fillPercent)}%)`);
        }
        if (isRemote) {
            const host = formatEndpointHost(ep.baseUrl);
            if (host !== "")
                lines.push(`Host: ${host}`);
            if (ep.latencyMs !== null)
                lines.push(`Latency: ${ep.latencyMs} ms`);
        }
    }
    if (!isRemote) {
        if (snapshot.gpu.vendor !== "none" && snapshot.gpu.poolTotalBytes > 0) {
            if (snapshot.gpu.unifiedMemory) {
                lines.push(`GPU Pool: ${formatBytes(snapshot.gpu.poolUsedBytes)} / ${formatBytes(snapshot.gpu.poolTotalBytes)} (VRAM ${formatBytes(snapshot.gpu.vramUsedBytes)} + GTT ${formatBytes(snapshot.gpu.gttUsedBytes)})`);
            }
            else {
                lines.push(`VRAM: ${formatBytes(snapshot.gpu.vramUsedBytes)} / ${formatBytes(snapshot.gpu.vramTotalBytes)}`);
            }
        }
        if (snapshot.system.memTotalBytes > 0) {
            lines.push(`RAM: ${formatBytes(snapshot.system.memUsedBytes)} / ${formatBytes(snapshot.system.memTotalBytes)} (${formatBytes(snapshot.system.memAvailableBytes)} free)`);
        }
    }
    if (snapshot.warning !== "")
        lines.push(`Note: ${snapshot.warning}`);
    if (snapshot.error !== "")
        lines.push(`Error: ${snapshot.error}`);
    return sanitizePlainText(lines.join(" | "), 300);
}
function buildSyntheticHistory(nowMs, gpuBase, ramBase, tpsBase) {
    const samples = [];
    // Earlier cluster (4.5m -> 2.8m ago), then an intentional 70s gap, then live cluster (1.5m -> now)
    const earlierCount = 12;
    for (let i = 0; i < earlierCount; i += 1) {
        const tsMs = nowMs - (270 - i * 8) * 1000;
        const wave = Math.sin(i * 0.7) * 2.2;
        samples.push({
            tsMs,
            gpuUsedPercent: clamp(Math.round((gpuBase - 6 + wave) * 10) / 10, 2, 99),
            ramUsedPercent: clamp(Math.round((ramBase - 4 + wave * 0.6) * 10) / 10, 5, 99),
            genTokPerSec: tpsBase > 0 ? (i >= 4 && i <= 9 ? Math.round((tpsBase * 0.9 + wave) * 10) / 10 : 0) : null,
            gpuBusyPercent: tpsBase > 0 ? (i >= 4 && i <= 9 ? 82 : 6) : 3,
        });
    }
    const recentCount = 18;
    for (let i = 0; i < recentCount; i += 1) {
        const tsMs = nowMs - (90 - i * 5) * 1000;
        const wave = Math.cos(i * 0.55) * 1.8;
        samples.push({
            tsMs,
            gpuUsedPercent: clamp(Math.round((gpuBase + wave * 0.8) * 10) / 10, 2, 99),
            ramUsedPercent: clamp(Math.round((ramBase + wave * 0.5) * 10) / 10, 5, 99),
            genTokPerSec: tpsBase > 0 ? (i >= 6 ? Math.round((tpsBase + wave) * 10) / 10 : 0) : null,
            gpuBusyPercent: tpsBase > 0 ? (i >= 6 ? 90 : 8) : 4,
        });
    }
    return samples;
}
function buildSyntheticEndpointHistory(nowMs, tpsBase, ctxBase, latencyBase) {
    const samples = [];
    const earlierCount = 12;
    for (let i = 0; i < earlierCount; i += 1) {
        const tsMs = nowMs - (270 - i * 8) * 1000;
        const wave = Math.sin(i * 0.7) * 2.2;
        samples.push({
            tsMs,
            genTokPerSec: tpsBase > 0 ? (i >= 4 && i <= 9 ? Math.round((tpsBase * 0.9 + wave) * 10) / 10 : 0) : null,
            contextFillPercent: ctxBase > 0 ? clamp(Math.round((ctxBase - 8 + wave) * 10) / 10, 0, 100) : null,
            latencyMs: Math.max(1, Math.round(latencyBase + wave)),
        });
    }
    const recentCount = 18;
    for (let i = 0; i < recentCount; i += 1) {
        const tsMs = nowMs - (90 - i * 5) * 1000;
        const wave = Math.cos(i * 0.55) * 1.8;
        samples.push({
            tsMs,
            genTokPerSec: tpsBase > 0 ? (i >= 6 ? Math.round((tpsBase + wave) * 10) / 10 : 0) : null,
            contextFillPercent: ctxBase > 0 ? clamp(Math.round((ctxBase + wave) * 10) / 10, 0, 100) : null,
            latencyMs: Math.max(1, Math.round(latencyBase + Math.abs(wave * 1.4))),
        });
    }
    return samples;
}
/**
 * Pure synthetic snapshots for offscreen visual tests and marketplace preview.png.
 * Zero live host data, hostnames, paths, or network calls.
 */
export function buildPreviewSnapshot(state, nowMs = 1797930000000) {
    const cfg = defaultPublicConfig();
    if (state === "remote") {
        return normalizeSnapshot({
            ok: true,
            fetchedAtMs: nowMs,
            pollTier: "fast",
            config: cfg,
            gpu: {
                vendor: "amd",
                name: "Radeon 780M Integrated Graphics",
                driver: "amdgpu",
                unifiedMemory: true,
                suspended: false,
                vramUsedBytes: Math.round(1.1 * GIB),
                vramTotalBytes: Math.round(8.0 * GIB),
                gttUsedBytes: Math.round(1.3 * GIB),
                gttTotalBytes: Math.round(46.6 * GIB),
                poolUsedBytes: Math.round(2.4 * GIB),
                poolTotalBytes: Math.round(54.6 * GIB),
                aiGpuUsedBytes: 0,
                aiVramUsedBytes: 0,
                aiGttUsedBytes: 0,
                busyPercent: 4,
                tempC: 44,
                powerWatts: 8.2,
                clockMhz: 800,
            },
            system: {
                cpuPercent: 9,
                memTotalBytes: Math.round(54.6 * GIB),
                memAvailableBytes: Math.round(41.2 * GIB),
                memUsedBytes: Math.round(13.4 * GIB),
                swapTotalBytes: Math.round(16.0 * GIB),
                swapUsedBytes: 0,
                aiRssAnonBytes: 0,
            },
            endpoints: [
                {
                    id: "workstation",
                    name: "Remote GPU",
                    kind: "llama-cpp",
                    baseUrl: "https://gpu-host.example.test:9931",
                    isLocal: false,
                    reachable: true,
                    mode: "router",
                    lifecycle: "generating",
                    activeModelId: "coder-moe-235b:Q4_K_M",
                    models: [
                        {
                            id: "coder-moe-235b:Q4_K_M",
                            displayName: "Coder MoE 235B (Q4_K_M)",
                            status: "loaded",
                            ctxSize: 262144,
                            params: 235000000000,
                            sizeBytes: Math.round(134.8 * GIB),
                            estimatedMemBytes: Math.round(145.0 * GIB),
                            observedMemBytes: 0,
                            isFavorite: true,
                            inputModalities: ["text"],
                            outputModalities: ["text"],
                            sidecars: [],
                            source: "preset",
                            cachedSpeed: {
                                lastGenTokPerSec: 34.8,
                                lastPromptTokPerSec: 418.2,
                                minGenTokPerSec: 30.2,
                                avgGenTokPerSec: 33.9,
                                maxGenTokPerSec: 37.5,
                                sampleCount: 19,
                                updatedAtMs: nowMs,
                            },
                        },
                        {
                            id: "vision-chat-32b:Q6_K",
                            displayName: "Vision Chat 32B (Q6_K)",
                            status: "unloaded",
                            ctxSize: 131072,
                            params: 32000000000,
                            sizeBytes: Math.round(26.4 * GIB),
                            estimatedMemBytes: Math.round(28.5 * GIB),
                            observedMemBytes: 0,
                            isFavorite: false,
                            inputModalities: ["text", "image"],
                            outputModalities: ["text"],
                            sidecars: ["mmproj"],
                            source: "preset",
                            cachedSpeed: null,
                        },
                    ],
                    slots: [
                        {
                            id: 0,
                            nCtx: 131072,
                            usedTokens: 44564,
                            fillPercent: 34.0,
                            isProcessing: true,
                        },
                        {
                            id: 1,
                            nCtx: 131072,
                            usedTokens: 16384,
                            fillPercent: 12.5,
                            isProcessing: false,
                        },
                    ],
                    metrics: {
                        promptTokPerSec: 418.2,
                        genTokPerSec: 34.8,
                        minGenTokPerSec: 30.2,
                        avgGenTokPerSec: 33.9,
                        maxGenTokPerSec: 37.5,
                        requestsProcessing: 1,
                        requestsDeferred: 0,
                        nTokensMax: 44564,
                        kvPreemptions: 0,
                        promptTokensTotal: 48200,
                        tokensPredictedTotal: 6410,
                        kvCacheUsageRatio: 0.34,
                        kvCacheTokens: 60948,
                    },
                    systemdUnit: "",
                    systemdScope: "user",
                    systemdState: "",
                    systemdUnitInstalled: false,
                    unloadBeforeLoad: true,
                    latencyMs: 14,
                    buildInfo: "b5412-a1b2c3d",
                    totalSlots: 2,
                    metricsAvailable: true,
                    slotsAvailable: true,
                    history: buildSyntheticEndpointHistory(nowMs, 34.8, 34.0, 14),
                    error: "",
                },
                {
                    id: "local",
                    name: "Local llama.cpp",
                    kind: "llama-cpp",
                    baseUrl: "http://127.0.0.1:9931",
                    isLocal: true,
                    reachable: false,
                    mode: "router",
                    lifecycle: "stopped",
                    activeModelId: "",
                    models: [],
                    slots: [],
                    metrics: emptyMetrics(),
                    systemdUnit: "",
                    systemdScope: "user",
                    systemdState: "",
                    systemdUnitInstalled: false,
                    unloadBeforeLoad: true,
                    latencyMs: null,
                    buildInfo: "",
                    totalSlots: 0,
                    metricsAvailable: null,
                    slotsAvailable: null,
                    history: [],
                    error: "",
                },
            ],
            processes: [],
            history: [],
            warning: "",
            error: "",
        });
    }
    if (state === "nvidia") {
        return normalizeSnapshot({
            ok: true,
            fetchedAtMs: nowMs,
            pollTier: "active",
            config: cfg,
            gpu: {
                vendor: "nvidia",
                name: "RTX 2070 Super Mobile",
                driver: "nvidia",
                unifiedMemory: false,
                suspended: false,
                vramUsedBytes: Math.round(6.2 * GIB),
                vramTotalBytes: Math.round(8.0 * GIB),
                gttUsedBytes: 0,
                gttTotalBytes: 0,
                poolUsedBytes: Math.round(6.2 * GIB),
                poolTotalBytes: Math.round(8.0 * GIB),
                aiGpuUsedBytes: Math.round(5.4 * GIB),
                aiVramUsedBytes: Math.round(5.4 * GIB),
                aiGttUsedBytes: 0,
                busyPercent: 64,
                tempC: 69,
                powerWatts: 82.4,
                clockMhz: 1680,
            },
            system: {
                cpuPercent: 28,
                memTotalBytes: Math.round(31.2 * GIB),
                memAvailableBytes: Math.round(18.6 * GIB),
                memUsedBytes: Math.round(12.6 * GIB),
                swapTotalBytes: Math.round(15.6 * GIB),
                swapUsedBytes: Math.round(0.2 * GIB),
                aiRssAnonBytes: Math.round(0.7 * GIB),
            },
            endpoints: [
                {
                    id: "local",
                    name: "Local llama.cpp",
                    kind: "llama-cpp",
                    baseUrl: "http://127.0.0.1:9931",
                    isLocal: true,
                    reachable: true,
                    mode: "router",
                    lifecycle: "ready",
                    activeModelId: "qwen3-8b-instruct:Q4_K_M",
                    models: [
                        {
                            id: "qwen3-8b-instruct:Q4_K_M",
                            displayName: "Qwen3 8B Instruct (Q4_K_M)",
                            status: "loaded",
                            ctxSize: 32768,
                            params: 8190000000,
                            sizeBytes: Math.round(5.1 * GIB),
                            inputModalities: ["text"],
                            outputModalities: ["text"],
                            sidecars: [],
                            source: "preset",
                            cachedSpeed: {
                                lastGenTokPerSec: 68.4,
                                lastPromptTokPerSec: 912.0,
                                minGenTokPerSec: 61.2,
                                avgGenTokPerSec: 66.8,
                                maxGenTokPerSec: 71.5,
                                sampleCount: 14,
                                updatedAtMs: nowMs - 120000,
                            },
                        },
                        {
                            id: "gemma-3-12b-it:Q4_0",
                            displayName: "Gemma 3 12B IT (Q4_0)",
                            status: "unloaded",
                            ctxSize: 16384,
                            params: 12000000000,
                            sizeBytes: Math.round(6.8 * GIB),
                            inputModalities: ["text", "image"],
                            outputModalities: ["text"],
                            sidecars: ["mmproj"],
                            source: "preset",
                            cachedSpeed: {
                                lastGenTokPerSec: 44.2,
                                lastPromptTokPerSec: 640.0,
                                minGenTokPerSec: 40.5,
                                avgGenTokPerSec: 43.7,
                                maxGenTokPerSec: 46.1,
                                sampleCount: 6,
                                updatedAtMs: nowMs - 3600000,
                            },
                        },
                    ],
                    slots: [
                        {
                            id: 0,
                            nCtx: 32768,
                            usedTokens: 11240,
                            fillPercent: 34.3,
                            isProcessing: false,
                        },
                    ],
                    metrics: {
                        promptTokPerSec: 912.0,
                        genTokPerSec: 68.4,
                        minGenTokPerSec: 61.2,
                        avgGenTokPerSec: 66.8,
                        maxGenTokPerSec: 71.5,
                        requestsProcessing: 0,
                        requestsDeferred: 0,
                        nTokensMax: 11240,
                        kvPreemptions: 0,
                    },
                    systemdUnit: "llama-router.service",
                    systemdScope: "user",
                    systemdState: "active",
                    systemdUnitInstalled: true,
                    unloadBeforeLoad: true,
                    latencyMs: 4,
                    buildInfo: "b5412-a1b2c3d",
                    totalSlots: 1,
                    metricsAvailable: true,
                    slotsAvailable: true,
                    history: buildSyntheticEndpointHistory(nowMs, 68.4, 34.3, 4),
                    error: "",
                },
            ],
            processes: [
                {
                    pid: 4120,
                    name: "llama",
                    kind: "llama-cpp",
                    endpointId: "local",
                    isStray: false,
                    childCount: 1,
                    childPids: [4188],
                    vramBytes: Math.round(5.4 * GIB),
                    gttBytes: 0,
                    gpuBytes: Math.round(5.4 * GIB),
                    rssAnonBytes: Math.round(0.7 * GIB),
                    vmRssBytes: Math.round(1.9 * GIB),
                    command: "llama service run --host 127.0.0.1 --port 9931 --metrics",
                },
            ],
            warning: "",
            error: "",
        });
    }
    if (state === "pressure") {
        const base = buildPreviewSnapshot("generating", nowMs);
        base.gpu.gttUsedBytes = Math.round(165.0 * GIB);
        base.gpu.poolUsedBytes = base.gpu.vramUsedBytes + base.gpu.gttUsedBytes;
        base.gpu.aiGttUsedBytes = Math.round(160.0 * GIB);
        base.gpu.aiGpuUsedBytes = base.gpu.aiVramUsedBytes + base.gpu.aiGttUsedBytes;
        base.system.memAvailableBytes = Math.round(10.5 * GIB);
        base.system.memUsedBytes = base.system.memTotalBytes - base.system.memAvailableBytes;
        base.warning = "Unified GPU pool has 11.7 GiB free and available RAM below 16 GiB";
        return normalizeSnapshot(base);
    }
    if (state === "idle") {
        return normalizeSnapshot({
            ok: true,
            fetchedAtMs: nowMs,
            pollTier: "idle",
            config: cfg,
            gpu: {
                vendor: "amd",
                name: "Radeon 780M Integrated Graphics",
                driver: "amdgpu",
                unifiedMemory: true,
                suspended: false,
                vramUsedBytes: Math.round(0.9 * GIB),
                vramTotalBytes: Math.round(8.0 * GIB),
                gttUsedBytes: Math.round(1.1 * GIB),
                gttTotalBytes: Math.round(46.6 * GIB),
                poolUsedBytes: Math.round(2.0 * GIB),
                poolTotalBytes: Math.round(54.6 * GIB),
                aiGpuUsedBytes: 0,
                aiVramUsedBytes: 0,
                aiGttUsedBytes: 0,
                busyPercent: 2,
                tempC: 41,
                powerWatts: 7.5,
                clockMhz: 800,
            },
            system: {
                cpuPercent: 6,
                memTotalBytes: Math.round(54.6 * GIB),
                memAvailableBytes: Math.round(44.2 * GIB),
                memUsedBytes: Math.round(10.4 * GIB),
                swapTotalBytes: Math.round(16.0 * GIB),
                swapUsedBytes: 0,
                aiRssAnonBytes: 0,
            },
            endpoints: [
                {
                    id: "local",
                    name: "Local llama.cpp",
                    kind: "llama-cpp",
                    baseUrl: "http://127.0.0.1:9931",
                    isLocal: true,
                    reachable: true,
                    mode: "router",
                    lifecycle: "idle",
                    activeModelId: "",
                    models: [
                        {
                            id: "gemma-3-27b-it:Q4_0",
                            displayName: "Gemma 3 27B IT (Q4_0)",
                            status: "unloaded",
                            ctxSize: 65536,
                            params: 27000000000,
                            sizeBytes: Math.round(16.2 * GIB),
                            inputModalities: ["text", "image"],
                            outputModalities: ["text"],
                            sidecars: ["mmproj"],
                            source: "preset",
                            cachedSpeed: {
                                lastGenTokPerSec: 18.4,
                                lastPromptTokPerSec: 245.0,
                                minGenTokPerSec: 17.2,
                                avgGenTokPerSec: 18.1,
                                maxGenTokPerSec: 19.3,
                                sampleCount: 9,
                                updatedAtMs: nowMs - 1800000,
                            },
                        },
                    ],
                    slots: [],
                    metrics: emptyMetrics(),
                    systemdUnit: "llama-router.service",
                    systemdScope: "user",
                    systemdState: "active",
                    systemdUnitInstalled: true,
                    unloadBeforeLoad: true,
                    latencyMs: 4,
                    buildInfo: "b5412-a1b2c3d",
                    totalSlots: 1,
                    metricsAvailable: true,
                    slotsAvailable: true,
                    history: buildSyntheticEndpointHistory(nowMs, 68.4, 34.3, 4),
                    error: "",
                },
            ],
            processes: [],
            warning: "",
            error: "",
        });
    }
    if (state === "error") {
        return normalizeSnapshot({
            ok: false,
            fetchedAtMs: nowMs,
            pollTier: "idle",
            config: cfg,
            gpu: emptyGpuTelemetry(),
            system: {
                cpuPercent: 11,
                memTotalBytes: Math.round(32.0 * GIB),
                memAvailableBytes: Math.round(24.5 * GIB),
                memUsedBytes: Math.round(7.5 * GIB),
                swapTotalBytes: 0,
                swapUsedBytes: 0,
                aiRssAnonBytes: 0,
            },
            endpoints: [
                {
                    id: "local",
                    name: "Local llama.cpp",
                    kind: "llama-cpp",
                    baseUrl: "http://127.0.0.1:9931",
                    isLocal: true,
                    reachable: false,
                    mode: "router",
                    lifecycle: "stopped",
                    activeModelId: "",
                    models: [],
                    slots: [],
                    metrics: emptyMetrics(),
                    systemdUnit: "llama-router.service",
                    systemdScope: "user",
                    systemdState: "inactive",
                    systemdUnitInstalled: true,
                    unloadBeforeLoad: true,
                    latencyMs: null,
                    buildInfo: "",
                    totalSlots: 0,
                    metricsAvailable: null,
                    slotsAvailable: null,
                    history: [],
                    error: "Connection refused on http://127.0.0.1:9931",
                },
            ],
            processes: [],
            warning: "",
            error: "Local llama.cpp endpoint unreachable",
        });
    }
    // Default: "generating" / "amd-apu" (Unified AMD APU with 512 MiB VRAM + 176.6 GiB GTT)
    const isGenerating = state !== "amd-apu";
    return normalizeSnapshot({
        ok: true,
        fetchedAtMs: nowMs,
        pollTier: isGenerating ? "fast" : "active",
        config: {
            ...cfg,
            warnGpuAvailableGib: 16,
            urgentGpuAvailableGib: 8,
            warnRamAvailableGib: 16,
            urgentRamAvailableGib: 8,
        },
        gpu: {
            vendor: "amd",
            name: "Radeon 8065S Unified APU",
            driver: "amdgpu",
            unifiedMemory: true,
            suspended: false,
            vramUsedBytes: Math.round(418 * MIB),
            vramTotalBytes: Math.round(512 * MIB),
            gttUsedBytes: Math.round(138.4 * GIB),
            gttTotalBytes: Math.round(176.6 * GIB),
            poolUsedBytes: Math.round(418 * MIB) + Math.round(138.4 * GIB),
            poolTotalBytes: Math.round(512 * MIB) + Math.round(176.6 * GIB),
            aiGpuUsedBytes: Math.round(32 * MIB) + Math.round(134.8 * GIB),
            aiVramUsedBytes: Math.round(32 * MIB),
            aiGttUsedBytes: Math.round(134.8 * GIB),
            busyPercent: isGenerating ? 92 : 4,
            tempC: isGenerating ? 68 : 47,
            powerWatts: isGenerating ? 94.5 : 18.2,
            clockMhz: isGenerating ? 2650 : 800,
        },
        system: {
            cpuPercent: isGenerating ? 19 : 7,
            memTotalBytes: Math.round(188.0 * GIB),
            memAvailableBytes: Math.round(34.6 * GIB),
            memUsedBytes: Math.round(153.4 * GIB),
            swapTotalBytes: Math.round(16.0 * GIB),
            swapUsedBytes: Math.round(0.1 * GIB),
            aiRssAnonBytes: Math.round(1.4 * GIB),
        },
        endpoints: [
            {
                id: "local",
                name: "Local llama.cpp",
                kind: "llama-cpp",
                baseUrl: "http://127.0.0.1:9931",
                isLocal: true,
                reachable: true,
                mode: "router",
                lifecycle: isGenerating ? "generating" : "ready",
                activeModelId: "coder-moe-235b:Q4_K_M",
                models: [
                    {
                        id: "coder-moe-235b:Q4_K_M",
                        displayName: "Coder MoE 235B (Q4_K_M)",
                        status: "loaded",
                        ctxSize: 262144,
                        params: 235000000000,
                        sizeBytes: Math.round(134.8 * GIB),
                        estimatedMemBytes: Math.round(145.0 * GIB),
                        observedMemBytes: Math.round(135.9 * GIB),
                        isFavorite: true,
                        inputModalities: ["text"],
                        outputModalities: ["text"],
                        sidecars: [],
                        source: "preset",
                        cachedSpeed: {
                            lastGenTokPerSec: 26.4,
                            lastPromptTokPerSec: 312.5,
                            minGenTokPerSec: 22.8,
                            avgGenTokPerSec: 25.9,
                            maxGenTokPerSec: 29.1,
                            sampleCount: 28,
                            updatedAtMs: nowMs,
                        },
                    },
                    {
                        id: "vision-chat-32b:Q6_K",
                        displayName: "Vision Chat 32B (Q6_K)",
                        status: "unloaded",
                        ctxSize: 131072,
                        params: 32000000000,
                        sizeBytes: Math.round(26.4 * GIB),
                        estimatedMemBytes: Math.round(28.5 * GIB),
                        observedMemBytes: Math.round(29.8 * GIB),
                        isFavorite: true,
                        inputModalities: ["text", "image"],
                        outputModalities: ["text"],
                        sidecars: ["mmproj"],
                        source: "preset",
                        cachedSpeed: {
                            lastGenTokPerSec: 41.2,
                            lastPromptTokPerSec: 528.0,
                            minGenTokPerSec: 38.4,
                            avgGenTokPerSec: 40.8,
                            maxGenTokPerSec: 43.1,
                            sampleCount: 11,
                            updatedAtMs: nowMs - 7200000,
                        },
                    },
                    {
                        id: "embed-large-v2:F16",
                        displayName: "Embed Large v2 (F16)",
                        status: "unloaded",
                        ctxSize: 8192,
                        params: 560000000,
                        sizeBytes: Math.round(1.1 * GIB),
                        estimatedMemBytes: Math.round(1.3 * GIB),
                        observedMemBytes: 0,
                        isFavorite: false,
                        inputModalities: ["text"],
                        outputModalities: ["embedding"],
                        sidecars: [],
                        source: "cache",
                        cachedSpeed: null,
                    },
                ],
                slots: [
                    {
                        id: 0,
                        nCtx: 262144,
                        usedTokens: 74200,
                        fillPercent: 28.3,
                        isProcessing: isGenerating,
                    },
                ],
                metrics: {
                    promptTokPerSec: 312.5,
                    genTokPerSec: 26.4,
                    minGenTokPerSec: 22.8,
                    avgGenTokPerSec: 25.9,
                    maxGenTokPerSec: 29.1,
                    requestsProcessing: isGenerating ? 1 : 0,
                    requestsDeferred: 0,
                    nTokensMax: 74200,
                    kvPreemptions: 0,
                    promptTokensTotal: 38420,
                    tokensPredictedTotal: 4910,
                    kvCacheUsageRatio: 0.283,
                    kvCacheTokens: 74200,
                },
                systemdUnit: "llama-router.service",
                systemdScope: "user",
                systemdState: "active",
                systemdUnitInstalled: true,
                unloadBeforeLoad: true,
                latencyMs: 3,
                buildInfo: "b5412-a1b2c3d",
                totalSlots: 1,
                metricsAvailable: true,
                slotsAvailable: true,
                history: buildSyntheticEndpointHistory(nowMs, isGenerating ? 26.4 : 0, 28.3, 3),
                error: "",
            },
        ],
        processes: [
            {
                pid: 43149,
                name: "llama",
                kind: "llama-cpp",
                endpointId: "local",
                isStray: false,
                childCount: 1,
                childPids: [43210],
                vramBytes: Math.round(32 * MIB),
                gttBytes: Math.round(134.8 * GIB),
                gpuBytes: Math.round(32 * MIB) + Math.round(134.8 * GIB),
                rssAnonBytes: Math.round(1.1 * GIB),
                vmRssBytes: Math.round(6.4 * GIB),
                command: "llama service run --host 127.0.0.1 --port 9931 --metrics",
            },
            {
                pid: 51820,
                name: "whisper-server",
                kind: "audio",
                endpointId: "",
                isStray: true,
                childCount: 0,
                childPids: [],
                vramBytes: Math.round(12 * MIB),
                gttBytes: Math.round(1.6 * GIB),
                gpuBytes: Math.round(12 * MIB) + Math.round(1.6 * GIB),
                rssAnonBytes: Math.round(0.3 * GIB),
                vmRssBytes: Math.round(0.9 * GIB),
                command: "whisper-server --model ggml-large-v3-turbo.bin --port 8178",
            },
        ],
        history: buildSyntheticHistory(nowMs, 78.5, 81.6, isGenerating ? 26.4 : 0),
        warning: "",
        error: "",
    });
}
