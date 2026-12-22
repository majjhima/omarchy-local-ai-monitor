import { redactSecretValues } from "../hardware/redact.mjs";
import { emptyMetrics, shortenModelName, } from "../model.mjs";
import { metricBaselineKey, speedCacheKey, updateSpeedCache, } from "../state.mjs";
function asObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v)
        ? v
        : {};
}
function extractCtxFromArgs(args) {
    if (!Array.isArray(args))
        return 0;
    for (let i = 0; i < args.length; i += 1) {
        const token = String(args[i] ?? "");
        if ((token === "--ctx-size" || token === "-c") && i + 1 < args.length) {
            const n = Number(args[i + 1]);
            if (Number.isFinite(n) && n > 0)
                return Math.round(n);
        }
        else if (token.startsWith("--ctx-size=")) {
            const n = Number(token.slice("--ctx-size=".length));
            if (Number.isFinite(n) && n > 0)
                return Math.round(n);
        }
    }
    return 0;
}
function extractCtxFromPreset(preset) {
    if (typeof preset !== "string" || !preset)
        return 0;
    const m = /^\s*ctx-size\s*=\s*(\d+)/m.exec(preset);
    if (!m?.[1])
        return 0;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
function mapStatusValue(raw) {
    switch (String(raw ?? "").toLowerCase()) {
        case "loaded":
            return "loaded";
        case "loading":
            return "loading";
        case "sleeping":
            return "sleeping";
        case "failed":
            return "failed";
        default:
            return "unloaded";
    }
}
function mapSourceValue(raw, isRouter) {
    if (!isRouter)
        return "runtime";
    const val = String(raw ?? "").toLowerCase();
    if (val === "preset")
        return "preset";
    if (val === "cache")
        return "cache";
    return "runtime";
}
function lookupCachedSpeed(speedCache, endpointId, modelId, ctxSize) {
    const exact = speedCache[speedCacheKey(endpointId, modelId, ctxSize)];
    if (exact)
        return exact;
    if (ctxSize > 0) {
        const fallback = speedCache[speedCacheKey(endpointId, modelId, 0)];
        if (fallback)
            return fallback;
    }
    return null;
}
export function parseLlamaModelsResponse(rawJson, endpointId, speedCache) {
    const root = asObj(rawJson);
    const data = Array.isArray(root.data) ? root.data : Array.isArray(rawJson) ? rawJson : [];
    let isRouter = false;
    for (const item of data) {
        const rec = asObj(item);
        const statusObj = asObj(rec.status);
        if (typeof statusObj.value === "string") {
            isRouter = true;
            break;
        }
    }
    const mode = isRouter ? "router" : "standalone";
    const models = [];
    let activeModelId = "";
    for (const item of data) {
        const rec = asObj(item);
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id)
            continue;
        const statusObj = asObj(rec.status);
        const meta = asObj(rec.meta);
        const arch = asObj(rec.architecture);
        const status = isRouter ? mapStatusValue(statusObj.value) : "loaded";
        const metaCtx = Number(meta.n_ctx ?? 0);
        const argsCtx = extractCtxFromArgs(statusObj.args);
        const presetCtx = extractCtxFromPreset(statusObj.preset);
        const fallbackCtx = Number(rec.context_length ?? 0);
        const ctxSize = (Number.isFinite(metaCtx) && metaCtx > 0 ? Math.round(metaCtx) : 0) ||
            argsCtx ||
            presetCtx ||
            (Number.isFinite(fallbackCtx) && fallbackCtx > 0 ? Math.round(fallbackCtx) : 0);
        const params = Number(meta.n_params ?? 0);
        const sizeBytes = Number(meta.size ?? 0);
        const inputModalities = Array.isArray(arch.input_modalities)
            ? arch.input_modalities.map((v) => String(v))
            : ["text"];
        const outputModalities = Array.isArray(arch.output_modalities)
            ? arch.output_modalities.map((v) => String(v))
            : ["text"];
        const sidecars = Array.isArray(rec.sidecars) ? rec.sidecars.map((v) => String(v)) : [];
        if (activeModelId === "" &&
            (status === "loaded" || status === "loading" || status === "sleeping")) {
            activeModelId = id;
        }
        else if (status === "loaded" && activeModelId !== "") {
            const currActive = models.find((m) => m.id === activeModelId);
            if (currActive && currActive.status !== "loaded") {
                activeModelId = id;
            }
        }
        models.push({
            id,
            displayName: shortenModelName(id, 42),
            status,
            ctxSize,
            params: Number.isFinite(params) && params > 0 ? Math.round(params) : 0,
            sizeBytes: Number.isFinite(sizeBytes) && sizeBytes > 0 ? Math.round(sizeBytes) : 0,
            inputModalities,
            outputModalities,
            sidecars,
            source: mapSourceValue(rec.source, isRouter),
            cachedSpeed: lookupCachedSpeed(speedCache, endpointId, id, ctxSize),
        });
    }
    return { mode, models, activeModelId };
}
export function parseLlamaMetricsText(text) {
    const values = new Map();
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]?.trim();
        if (!line || line.startsWith("#"))
            continue;
        // Ignore labeled metrics (like {reason="..."}) when reading scalar counters
        const match = /^(llamacpp:[a-z0-9_]+)\s+([-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/.exec(line);
        if (!match?.[1] || !match[2])
            continue;
        const n = Number(match[2]);
        if (Number.isFinite(n))
            values.set(match[1], n);
    }
    return {
        promptTokensTotal: values.get("llamacpp:prompt_tokens_total") ?? null,
        promptSecondsTotal: values.get("llamacpp:prompt_seconds_total") ?? null,
        tokensPredictedTotal: values.get("llamacpp:tokens_predicted_total") ?? null,
        tokensPredictedSecondsTotal: values.get("llamacpp:tokens_predicted_seconds_total") ?? null,
        promptTokensSeconds: values.get("llamacpp:prompt_tokens_seconds") ?? null,
        predictedTokensSeconds: values.get("llamacpp:predicted_tokens_seconds") ?? null,
        requestsProcessing: Math.max(0, Math.round(values.get("llamacpp:requests_processing") ?? 0)),
        requestsDeferred: Math.max(0, Math.round(values.get("llamacpp:requests_deferred") ?? 0)),
        nTokensMax: Math.max(0, Math.round(values.get("llamacpp:n_tokens_max") ?? 0)),
        kvPreemptions: Math.max(0, Math.round(values.get("llamacpp:kv_preemptions_total") ?? 0)),
    };
}
export function computeMetricsFromPrometheus(parsed, prevBaseline, cachedSpeed, nowMs) {
    let deltaGen = null;
    let deltaPrompt = null;
    const hasCounters = parsed.tokensPredictedTotal !== null &&
        parsed.tokensPredictedSecondsTotal !== null &&
        parsed.promptTokensTotal !== null &&
        parsed.promptSecondsTotal !== null;
    let nextBaseline = null;
    if (hasCounters) {
        nextBaseline = {
            promptTokens: parsed.promptTokensTotal ?? 0,
            promptSeconds: parsed.promptSecondsTotal ?? 0,
            predTokens: parsed.tokensPredictedTotal ?? 0,
            predSeconds: parsed.tokensPredictedSecondsTotal ?? 0,
            tsMs: nowMs,
        };
        if (prevBaseline) {
            const dPredTok = nextBaseline.predTokens - prevBaseline.predTokens;
            const dPredSec = nextBaseline.predSeconds - prevBaseline.predSeconds;
            if (dPredTok > 0 && dPredSec > 0.005) {
                deltaGen = Math.round((dPredTok / dPredSec) * 10) / 10;
            }
            const dPromptTok = nextBaseline.promptTokens - prevBaseline.promptTokens;
            const dPromptSec = nextBaseline.promptSeconds - prevBaseline.promptSeconds;
            if (dPromptTok > 0 && dPromptSec > 0.005) {
                deltaPrompt = Math.round((dPromptTok / dPromptSec) * 10) / 10;
            }
        }
    }
    const cumulativeGen = parsed.tokensPredictedTotal &&
        parsed.tokensPredictedSecondsTotal &&
        parsed.tokensPredictedSecondsTotal > 0
        ? Math.round((parsed.tokensPredictedTotal / parsed.tokensPredictedSecondsTotal) * 10) / 10
        : null;
    const cumulativePrompt = parsed.promptTokensTotal && parsed.promptSecondsTotal && parsed.promptSecondsTotal > 0
        ? Math.round((parsed.promptTokensTotal / parsed.promptSecondsTotal) * 10) / 10
        : null;
    const gaugeGen = parsed.predictedTokensSeconds !== null && parsed.predictedTokensSeconds > 0
        ? Math.round(parsed.predictedTokensSeconds * 10) / 10
        : null;
    const gaugePrompt = parsed.promptTokensSeconds !== null && parsed.promptTokensSeconds > 0
        ? Math.round(parsed.promptTokensSeconds * 10) / 10
        : null;
    const genTokPerSec = deltaGen ?? gaugeGen ?? cumulativeGen ?? cachedSpeed?.lastGenTokPerSec ?? null;
    const promptTokPerSec = deltaPrompt ?? gaugePrompt ?? cumulativePrompt ?? cachedSpeed?.lastPromptTokPerSec ?? null;
    const sampledGenTokPerSec = deltaGen ?? gaugeGen;
    const sampledPromptTokPerSec = deltaPrompt ?? gaugePrompt;
    return {
        metrics: {
            promptTokPerSec,
            genTokPerSec,
            minGenTokPerSec: cachedSpeed?.minGenTokPerSec ?? genTokPerSec,
            avgGenTokPerSec: cachedSpeed?.avgGenTokPerSec ?? genTokPerSec,
            maxGenTokPerSec: cachedSpeed?.maxGenTokPerSec ?? genTokPerSec,
            requestsProcessing: parsed.requestsProcessing,
            requestsDeferred: parsed.requestsDeferred,
            nTokensMax: parsed.nTokensMax,
            kvPreemptions: parsed.kvPreemptions,
        },
        nextBaseline,
        sampledGenTokPerSec,
        sampledPromptTokPerSec,
    };
}
export function parseLlamaSlotsResponse(rawJson) {
    if (!Array.isArray(rawJson))
        return [];
    const slots = [];
    for (let i = 0; i < rawJson.length && slots.length < 32; i += 1) {
        const rec = asObj(rawJson[i]);
        const id = Number(rec.id ?? i);
        const nCtx = Math.max(0, Math.round(Number(rec.n_ctx ?? 0)));
        const nPrompt = Math.max(0, Math.round(Number(rec.n_prompt_tokens ?? 0)));
        const nProc = Math.max(0, Math.round(Number(rec.n_prompt_tokens_processed ?? 0)));
        const nCache = Math.max(0, Math.round(Number(rec.n_prompt_tokens_cache ?? 0)));
        const usedTokens = Math.min(nCtx > 0 ? nCtx : Number.MAX_SAFE_INTEGER, Math.max(nPrompt, nProc + nCache));
        const fillPercent = nCtx > 0 ? Math.min(100, Math.max(0, (usedTokens / nCtx) * 100)) : 0;
        slots.push({
            id: Number.isFinite(id) ? Math.max(0, Math.round(id)) : i,
            nCtx,
            usedTokens,
            fillPercent: Math.round(fillPercent * 10) / 10,
            isProcessing: rec.is_processing === true,
        });
    }
    return slots;
}
function buildAuthHeaders(endpoint) {
    if (!endpoint.apiKey)
        return {};
    return { Authorization: `Bearer ${endpoint.apiKey}` };
}
function deriveLifecycle(models, slots, metrics) {
    if (models.some((m) => m.status === "loading"))
        return "loading";
    const hasLoaded = models.some((m) => m.status === "loaded");
    if (hasLoaded) {
        if (metrics.requestsProcessing > 0 || slots.some((s) => s.isProcessing)) {
            return "generating";
        }
        return "ready";
    }
    if (models.some((m) => m.status === "sleeping"))
        return "sleeping";
    return "idle";
}
export const llamaCppProvider = {
    kind: "llama-cpp",
    async probe(endpoint, ctx) {
        const timeoutMs = endpoint.isLocal ? 2500 : 4500;
        const headers = buildAuthHeaders(endpoint);
        const baseResult = () => ({
            id: endpoint.id,
            name: endpoint.name,
            kind: endpoint.kind,
            baseUrl: endpoint.baseUrl,
            isLocal: endpoint.isLocal,
            reachable: false,
            mode: "router",
            lifecycle: "stopped",
            activeModelId: "",
            models: [],
            slots: [],
            metrics: emptyMetrics(),
            systemdUnit: endpoint.systemdUnit,
            systemdScope: endpoint.systemdScope,
            systemdState: ctx.systemdState,
            unloadBeforeLoad: endpoint.unloadBeforeLoad,
            error: "",
        });
        let modelsRes;
        try {
            modelsRes = await ctx.request({
                method: "GET",
                url: `${endpoint.baseUrl}/v1/models`,
                headers,
                timeoutMs,
                maxBytes: 512 * 1024,
                secrets: ctx.secrets,
            });
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : "Connection failed";
            const isConnRefused = /ECONNREFUSED|ENOENT|timed out|EHOSTUNREACH/i.test(msg);
            return {
                ...baseResult(),
                lifecycle: isConnRefused ? "stopped" : "error",
                error: redactSecretValues(msg, ctx.secrets),
            };
        }
        if (modelsRes.status < 200 || modelsRes.status >= 300) {
            return {
                ...baseResult(),
                lifecycle: "error",
                error: `HTTP ${modelsRes.status} from /v1/models`,
            };
        }
        let parsedModelsJson;
        try {
            parsedModelsJson = JSON.parse(modelsRes.body);
        }
        catch {
            return {
                ...baseResult(),
                lifecycle: "error",
                error: "Malformed JSON from /v1/models",
            };
        }
        const { mode, models, activeModelId } = parseLlamaModelsResponse(parsedModelsJson, endpoint.id, ctx.state.speedCache);
        const activeModel = models.find((m) => m.id === activeModelId) ?? null;
        let slots = [];
        let metrics = emptyMetrics();
        // Sleep-safe probing: only query /metrics & /slots when a model is actively loaded.
        // Never probe sleeping models on idle poll tier.
        if (activeModel && activeModel.status === "loaded") {
            const modelQuery = mode === "router" ? `?model=${encodeURIComponent(activeModel.id)}` : "";
            const [metricsSettled, slotsSettled] = await Promise.allSettled([
                ctx.request({
                    method: "GET",
                    url: `${endpoint.baseUrl}/metrics${modelQuery}`,
                    headers,
                    timeoutMs,
                    maxBytes: 256 * 1024,
                    secrets: ctx.secrets,
                }),
                ctx.request({
                    method: "GET",
                    url: `${endpoint.baseUrl}/slots${modelQuery}`,
                    headers,
                    timeoutMs,
                    maxBytes: 256 * 1024,
                    secrets: ctx.secrets,
                }),
            ]);
            if (slotsSettled.status === "fulfilled" &&
                slotsSettled.value.status >= 200 &&
                slotsSettled.value.status < 300) {
                try {
                    slots = parseLlamaSlotsResponse(JSON.parse(slotsSettled.value.body));
                    if (activeModel.ctxSize === 0 && slots[0] && slots[0].nCtx > 0) {
                        activeModel.ctxSize = slots[0].nCtx;
                    }
                }
                catch {
                    // ignore malformed /slots
                }
            }
            if (metricsSettled.status === "fulfilled" &&
                metricsSettled.value.status >= 200 &&
                metricsSettled.value.status < 300 &&
                metricsSettled.value.body.trim() !== "") {
                const parsedProm = parseLlamaMetricsText(metricsSettled.value.body);
                const bKey = metricBaselineKey(endpoint.id, activeModel.id);
                const prevBaseline = ctx.state.metricBaselines[bKey] ?? null;
                const computed = computeMetricsFromPrometheus(parsedProm, prevBaseline, activeModel.cachedSpeed, ctx.nowMs);
                if (computed.nextBaseline) {
                    ctx.state.metricBaselines[bKey] = computed.nextBaseline;
                }
                const sKey = speedCacheKey(endpoint.id, activeModel.id, activeModel.ctxSize);
                const updatedStats = updateSpeedCache(ctx.state, sKey, computed.sampledGenTokPerSec, computed.sampledPromptTokPerSec, ctx.nowMs);
                if (updatedStats) {
                    activeModel.cachedSpeed = updatedStats;
                    computed.metrics.minGenTokPerSec = updatedStats.minGenTokPerSec;
                    computed.metrics.avgGenTokPerSec = updatedStats.avgGenTokPerSec;
                    computed.metrics.maxGenTokPerSec = updatedStats.maxGenTokPerSec;
                }
                metrics = computed.metrics;
            }
        }
        const lifecycle = deriveLifecycle(models, slots, metrics);
        return {
            id: endpoint.id,
            name: endpoint.name,
            kind: endpoint.kind,
            baseUrl: endpoint.baseUrl,
            isLocal: endpoint.isLocal,
            reachable: true,
            mode,
            lifecycle,
            activeModelId,
            models,
            slots,
            metrics,
            systemdUnit: endpoint.systemdUnit,
            systemdScope: endpoint.systemdScope,
            systemdState: ctx.systemdState,
            unloadBeforeLoad: endpoint.unloadBeforeLoad,
            error: "",
        };
    },
    async loadModel(endpoint, modelId, ctx) {
        const trimmed = modelId.trim();
        if (!trimmed)
            return { ok: false, message: "Missing model id" };
        const headers = buildAuthHeaders(endpoint);
        const timeoutMs = endpoint.isLocal ? 15000 : 20000;
        // Single-model swap safety: unload other loaded/sleeping models before loading target
        if (endpoint.unloadBeforeLoad) {
            try {
                const currentRes = await ctx.request({
                    method: "GET",
                    url: `${endpoint.baseUrl}/v1/models`,
                    headers,
                    timeoutMs: 3000,
                    maxBytes: 512 * 1024,
                    secrets: ctx.secrets,
                });
                if (currentRes.status >= 200 && currentRes.status < 300) {
                    const parsed = parseLlamaModelsResponse(JSON.parse(currentRes.body), endpoint.id, {});
                    if (parsed.mode === "router") {
                        for (const m of parsed.models) {
                            if (m.id !== trimmed &&
                                (m.status === "loaded" || m.status === "sleeping" || m.status === "loading")) {
                                await ctx.request({
                                    method: "POST",
                                    url: `${endpoint.baseUrl}/models/unload`,
                                    headers,
                                    body: JSON.stringify({ model: m.id }),
                                    timeoutMs: 8000,
                                    maxBytes: 64 * 1024,
                                    secrets: ctx.secrets,
                                });
                            }
                        }
                    }
                }
            }
            catch {
                // Best-effort pre-unload; proceed with load
            }
        }
        try {
            const res = await ctx.request({
                method: "POST",
                url: `${endpoint.baseUrl}/models/load`,
                headers,
                body: JSON.stringify({ model: trimmed }),
                timeoutMs,
                maxBytes: 64 * 1024,
                secrets: ctx.secrets,
            });
            if (res.status >= 200 && res.status < 300) {
                return { ok: true, message: `Loading ${shortenModelName(trimmed, 36)}` };
            }
            return { ok: false, message: `Load failed (HTTP ${res.status})` };
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : "Load request failed";
            return { ok: false, message: redactSecretValues(msg, ctx.secrets) };
        }
    },
    async unloadModel(endpoint, modelId, ctx) {
        const headers = buildAuthHeaders(endpoint);
        let targets = modelId.trim() ? [modelId.trim()] : [];
        if (targets.length === 0) {
            try {
                const res = await ctx.request({
                    method: "GET",
                    url: `${endpoint.baseUrl}/v1/models`,
                    headers,
                    timeoutMs: 3000,
                    maxBytes: 512 * 1024,
                    secrets: ctx.secrets,
                });
                if (res.status >= 200 && res.status < 300) {
                    const parsed = parseLlamaModelsResponse(JSON.parse(res.body), endpoint.id, {});
                    targets = parsed.models
                        .filter((m) => m.status === "loaded" || m.status === "sleeping" || m.status === "loading")
                        .map((m) => m.id);
                }
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : "Unable to list loaded models";
                return { ok: false, message: redactSecretValues(msg, ctx.secrets) };
            }
        }
        if (targets.length === 0) {
            return { ok: true, message: "No active model to unload" };
        }
        for (const id of targets) {
            try {
                const res = await ctx.request({
                    method: "POST",
                    url: `${endpoint.baseUrl}/models/unload`,
                    headers,
                    body: JSON.stringify({ model: id }),
                    timeoutMs: 10000,
                    maxBytes: 64 * 1024,
                    secrets: ctx.secrets,
                });
                if (res.status < 200 || res.status >= 300) {
                    return { ok: false, message: `Unload failed (HTTP ${res.status})` };
                }
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : "Unload request failed";
                return { ok: false, message: redactSecretValues(msg, ctx.secrets) };
            }
        }
        return { ok: true, message: `Unloaded ${targets.length} model(s)` };
    },
};
