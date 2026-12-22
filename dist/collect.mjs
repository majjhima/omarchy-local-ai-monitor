import { pathToFileURL } from "node:url";
import { executeEndpointAction, getProvider, readSystemdUnitState } from "./actions.mjs";
import { initConfigFile, loadPluginConfig } from "./config.mjs";
import { readAmdGpuSysfs } from "./hardware/amdgpu.mjs";
import { readNvidiaGpu } from "./hardware/nvidia.mjs";
import { redactSecretValues } from "./hardware/redact.mjs";
import { readSystemVitals, rollupAndClassifyAiProcesses, scanLocalProcProcesses, } from "./hardware/system.mjs";
import { emptyGpuTelemetry, normalizeSnapshot, } from "./model.mjs";
import { httpRequest } from "./providers/http.mjs";
import { loadLocalState, saveLocalState } from "./state.mjs";
export function parseCliArgs(argv) {
    let initConfig = false;
    let pollTier = "active";
    let action = "";
    let endpointId = "";
    let modelId = "";
    let serviceOp = "";
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i] ?? "";
        if (arg === "--init-config") {
            initConfig = true;
        }
        else if (arg.startsWith("--mode=")) {
            const m = arg.slice("--mode=".length);
            if (m === "fast" || m === "active" || m === "idle")
                pollTier = m;
        }
        else if (arg.startsWith("--action=")) {
            action = arg.slice("--action=".length);
        }
        else if (arg.startsWith("--endpoint=")) {
            endpointId = arg.slice("--endpoint=".length);
        }
        else if (arg.startsWith("--model=")) {
            modelId = arg.slice("--model=".length);
        }
        else if (arg.startsWith("--op=")) {
            serviceOp = arg.slice("--op=".length);
        }
    }
    return { initConfig, pollTier, action, endpointId, modelId, serviceOp };
}
export async function collectSnapshot(pollTier) {
    const nowMs = Date.now();
    const loadedCfg = loadPluginConfig();
    const cfg = loadedCfg.config;
    const state = loadLocalState();
    // 1. Hardware GPU detection: prefer discrete NVIDIA if present, else AMD sysfs
    const nvidiaRes = readNvidiaGpu({ pollTier });
    const amdGpu = nvidiaRes ? null : readAmdGpuSysfs();
    const gpu = nvidiaRes?.gpu ?? amdGpu ?? emptyGpuTelemetry();
    // 2. Local AI & GPU compute process scan + child-PID rollup
    const rawProcs = scanLocalProcProcesses({
        readAmdFdinfo: gpu.vendor === "amd",
        ...(nvidiaRes ? { nvidiaProcessVram: nvidiaRes.processVram } : {}),
    });
    const procSummary = rollupAndClassifyAiProcesses(rawProcs, cfg.endpoints, cfg.publicConfig.strayGpuMinMib, loadedCfg.secrets);
    // Attribute AI GPU usage onto the GPU telemetry record
    gpu.aiVramUsedBytes = Math.min(gpu.vramUsedBytes, procSummary.totalAiVramBytes);
    gpu.aiGttUsedBytes = gpu.unifiedMemory
        ? Math.min(gpu.gttUsedBytes, procSummary.totalAiGttBytes)
        : 0;
    gpu.aiGpuUsedBytes = Math.min(gpu.poolUsedBytes, gpu.aiVramUsedBytes + (gpu.unifiedMemory ? gpu.aiGttUsedBytes : 0));
    // 3. System vitals (/proc/meminfo + /proc/stat CPU delta + RssAnon AI RAM)
    const vitals = readSystemVitals({
        prevCpuSample: state.cpuSample,
        nowMs,
        aiRssAnonBytes: procSummary.totalAiRssAnonBytes,
    });
    state.cpuSample = vitals.nextCpuSample;
    // 4. Probe all configured inference endpoints concurrently
    const endpointPromises = cfg.endpoints.map(async (ep) => {
        const provider = getProvider(ep.kind);
        const systemdState = ep.isLocal && ep.systemdUnit ? readSystemdUnitState(ep.systemdUnit, ep.systemdScope) : "";
        if (!provider) {
            return {
                id: ep.id,
                name: ep.name,
                kind: ep.kind,
                baseUrl: ep.baseUrl,
                isLocal: ep.isLocal,
                reachable: false,
                mode: "router",
                lifecycle: "error",
                activeModelId: "",
                models: [],
                slots: [],
                metrics: {
                    promptTokPerSec: null,
                    genTokPerSec: null,
                    minGenTokPerSec: null,
                    avgGenTokPerSec: null,
                    maxGenTokPerSec: null,
                    requestsProcessing: 0,
                    requestsDeferred: 0,
                    nTokensMax: 0,
                    kvPreemptions: 0,
                },
                systemdUnit: ep.systemdUnit,
                systemdScope: ep.systemdScope,
                systemdState,
                unloadBeforeLoad: ep.unloadBeforeLoad,
                error: `Unsupported provider: ${ep.kind}`,
            };
        }
        return provider.probe(ep, {
            pollTier,
            nowMs,
            state,
            secrets: loadedCfg.secrets,
            systemdState,
            request: httpRequest,
        });
    });
    const endpoints = await Promise.all(endpointPromises);
    // 5. Persist updated speed cache & counter baselines atomically (best-effort)
    try {
        saveLocalState(state);
    }
    catch {
        // Non-fatal if state dir is read-only
    }
    return normalizeSnapshot({
        ok: true,
        fetchedAtMs: nowMs,
        pollTier,
        config: cfg.publicConfig,
        gpu,
        system: vitals.system,
        endpoints,
        processes: procSummary.processes,
        warning: loadedCfg.warning,
        error: "",
    });
}
async function main() {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.initConfig) {
        const res = initConfigFile();
        process.stdout.write(`${JSON.stringify({ ok: true, ...res })}\n`);
        return;
    }
    if (args.action !== "") {
        const loadedCfg = loadPluginConfig();
        const ep = loadedCfg.config.endpoints.find((e) => e.id === args.endpointId) ??
            loadedCfg.config.endpoints[0];
        if (!ep) {
            process.stdout.write(`${JSON.stringify({ ok: false, message: "No matching endpoint configured" })}\n`);
            return;
        }
        const res = await executeEndpointAction({
            action: args.action,
            endpoint: ep,
            modelId: args.modelId,
            serviceOp: args.serviceOp,
            secrets: loadedCfg.secrets,
        });
        process.stdout.write(`${JSON.stringify({
            ok: res.ok,
            message: redactSecretValues(res.message, loadedCfg.secrets),
        })}\n`);
        return;
    }
    const snapshot = await collectSnapshot(args.pollTier);
    process.stdout.write(`${JSON.stringify(snapshot)}\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((err) => {
        const msg = err instanceof Error ? err.message : "Collector error";
        process.stdout.write(`${JSON.stringify(normalizeSnapshot({
            ok: false,
            fetchedAtMs: Date.now(),
            error: msg,
        }))}\n`);
        process.exitCode = 1;
    });
}
