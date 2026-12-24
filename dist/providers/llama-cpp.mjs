import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { redactSecretValues } from "../hardware/redact.mjs";
import { emptyMetrics, shortenModelName, } from "../model.mjs";
import { favoriteModelKey, metricBaselineKey, speedCacheKey, updateSpeedCache, } from "../state.mjs";
const QUANT_BPW = [
    { re: /\bIQ1_S\b/i, bpw: 1.6 },
    { re: /\bIQ1_M\b/i, bpw: 1.8 },
    { re: /\bIQ2_XXS\b/i, bpw: 2.15 },
    { re: /\bIQ2_XS\b/i, bpw: 2.4 },
    { re: /\bIQ2_S\b/i, bpw: 2.6 },
    { re: /\bIQ2_M\b/i, bpw: 2.8 },
    { re: /\bQ2_K/i, bpw: 2.85 },
    { re: /\bIQ3_XXS\b/i, bpw: 3.15 },
    { re: /\bIQ3_XS\b/i, bpw: 3.4 },
    { re: /\bIQ3_S\b/i, bpw: 3.6 },
    { re: /\bIQ3_M\b/i, bpw: 3.8 },
    { re: /\bQ3_K/i, bpw: 3.6 },
    { re: /\bIQ4_XS\b/i, bpw: 4.35 },
    { re: /\bIQ4_NL\b/i, bpw: 4.6 },
    { re: /\bQ4_0\b/i, bpw: 4.6 },
    { re: /\bQ4_K/i, bpw: 4.9 },
    { re: /\bQ5_0\b/i, bpw: 5.55 },
    { re: /\bQ5_K/i, bpw: 5.75 },
    { re: /\bQ6_K/i, bpw: 6.65 },
    { re: /\bQ8_0\b/i, bpw: 8.55 },
    { re: /\b(?:BF16|F16)\b/i, bpw: 16.0 },
    { re: /\bF32\b/i, bpw: 32.0 },
];
function asObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v)
        ? v
        : {};
}
function extractArgValue(args, flags) {
    if (!Array.isArray(args))
        return "";
    for (let i = 0; i < args.length; i += 1) {
        const token = String(args[i] ?? "");
        for (const flag of flags) {
            if (token === flag && i + 1 < args.length) {
                return String(args[i + 1] ?? "").trim();
            }
            if (token.startsWith(`${flag}=`)) {
                return token.slice(flag.length + 1).trim();
            }
        }
    }
    return "";
}
function extractCtxFromArgs(args) {
    const raw = extractArgValue(args, ["--ctx-size", "-c"]);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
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
function statGgufPathSize(filePath) {
    if (!filePath?.endsWith(".gguf"))
        return 0;
    try {
        const st = statSync(filePath);
        if (!st.isFile())
            return 0;
        // Detect multi-shard GGUF files like model-00001-of-00004.gguf
        const base = basename(filePath);
        const shardMatch = /^(.*?)-\d{5}-of-\d{5}\.gguf$/i.exec(base);
        if (shardMatch?.[1]) {
            const prefix = `${shardMatch[1]}-`;
            const dir = dirname(filePath);
            let total = 0;
            for (const name of readdirSync(dir)) {
                if (name.startsWith(prefix) && name.endsWith(".gguf")) {
                    try {
                        const sst = statSync(join(dir, name));
                        if (sst.isFile())
                            total += sst.size;
                    }
                    catch {
                        // ignore missing shard
                    }
                }
            }
            if (total > 0)
                return total;
        }
        return st.size;
    }
    catch {
        return 0;
    }
}
function statHfCacheRepoSize(hfRepo) {
    const trimmed = hfRepo.trim();
    if (!trimmed)
        return 0;
    const [repoPart, quantPart] = trimmed.split(":");
    if (!repoPart?.includes("/"))
        return 0;
    const safeRepo = repoPart.replace(/[^A-Za-z0-9._/-]/g, "");
    const parts = safeRepo.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1])
        return 0;
    const hfHome = process.env.HF_HOME?.trim() || join(homedir(), ".cache", "huggingface");
    const snapRoot = join(hfHome, "hub", `models--${parts[0]}--${parts[1]}`, "snapshots");
    let snapDirs;
    try {
        snapDirs = readdirSync(snapRoot);
    }
    catch {
        return 0;
    }
    const quantLower = (quantPart ?? "").toLowerCase();
    for (const snap of snapDirs) {
        const snapDir = join(snapRoot, snap);
        let entries;
        try {
            entries = readdirSync(snapDir);
        }
        catch {
            continue;
        }
        const ggufs = [];
        for (const entry of entries) {
            const full = join(snapDir, entry);
            if (entry.toLowerCase().endsWith(".gguf")) {
                ggufs.push({ name: entry, full });
            }
            else {
                // Handle quant subdirectories (e.g. IQ2_XXS/*.gguf)
                try {
                    if (statSync(full).isDirectory()) {
                        for (const sub of readdirSync(full)) {
                            if (sub.toLowerCase().endsWith(".gguf")) {
                                ggufs.push({ name: `${entry}/${sub}`, full: join(full, sub) });
                            }
                        }
                    }
                }
                catch {
                    // ignore
                }
            }
        }
        if (ggufs.length === 0)
            continue;
        const matched = ggufs.filter((g) => {
            const lower = g.name.toLowerCase();
            if (lower.includes("mmproj"))
                return true;
            if (!quantLower)
                return true;
            return lower.includes(quantLower);
        });
        const list = matched.length > 0 ? matched : ggufs;
        let total = 0;
        for (const item of list) {
            try {
                const st = statSync(item.full);
                if (st.isFile())
                    total += st.size;
            }
            catch {
                // ignore
            }
        }
        if (total > 0)
            return total;
    }
    return 0;
}
export function estimateModelMemoryBytes(opts) {
    const overheadFactor = opts.ctxSize >= 131072 ? 1.12 : 1.08;
    if (opts.sizeBytes > 0) {
        return Math.round(opts.sizeBytes * overheadFactor);
    }
    if (opts.isLocal) {
        const modelPath = extractArgValue(opts.args, ["--model", "-m"]);
        if (modelPath) {
            const fileSize = statGgufPathSize(modelPath);
            if (fileSize > 0)
                return Math.round(fileSize * overheadFactor);
        }
        const hfRepo = extractArgValue(opts.args, ["--hf-repo", "-hf"]);
        if (hfRepo) {
            const repoSize = statHfCacheRepoSize(hfRepo);
            if (repoSize > 0)
                return Math.round(repoSize * overheadFactor);
        }
    }
    // Fallback: estimate from parameter count & quantization tag in model ID / hf-repo
    const hfRepo = extractArgValue(opts.args, ["--hf-repo", "-hf"]);
    const text = `${opts.id} ${hfRepo}`;
    let params = opts.params;
    if (params <= 0) {
        const paramMatch = /(?:^|[^0-9])(\d+(?:\.\d+)?)\s*b(?:[^a-z]|$)/i.exec(text);
        if (paramMatch?.[1]) {
            const b = Number(paramMatch[1]);
            if (Number.isFinite(b) && b >= 0.1 && b <= 2000) {
                params = b * 1_000_000_000;
            }
        }
    }
    if (params <= 0)
        return 0;
    let bpw = 4.9; // default ~Q4_K_M
    for (const q of QUANT_BPW) {
        if (q.re.test(text)) {
            bpw = q.bpw;
            break;
        }
    }
    return Math.round(params * (bpw / 8) * overheadFactor);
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
function lookupObservedMemory(memoryCache, endpointId, modelId, ctxSize) {
    const exact = memoryCache[speedCacheKey(endpointId, modelId, ctxSize)];
    if (exact && exact.residentBytes > 0)
        return exact.residentBytes;
    if (ctxSize > 0) {
        const fallback = memoryCache[speedCacheKey(endpointId, modelId, 0)];
        if (fallback && fallback.residentBytes > 0)
            return fallback.residentBytes;
    }
    return 0;
}
export function parseLlamaModelsResponse(rawJson, endpointId, speedCache, opts = {}) {
    const root = asObj(rawJson);
    const data = Array.isArray(root.data) ? root.data : Array.isArray(rawJson) ? rawJson : [];
    const memoryCache = opts.memoryCache ?? {};
    const favSet = new Set(opts.favoriteModels ?? []);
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
        const paramsNum = Number(meta.n_params ?? 0);
        const params = Number.isFinite(paramsNum) && paramsNum > 0 ? Math.round(paramsNum) : 0;
        const sizeNum = Number(meta.size ?? 0);
        const sizeBytes = Number.isFinite(sizeNum) && sizeNum > 0 ? Math.round(sizeNum) : 0;
        const observedMemBytes = lookupObservedMemory(memoryCache, endpointId, id, ctxSize);
        const estimatedMemBytes = estimateModelMemoryBytes({
            id,
            sizeBytes,
            params,
            ctxSize,
            args: statusObj.args,
            isLocal: opts.isLocal === true,
        });
        const isFavorite = favSet.has(favoriteModelKey(endpointId, id));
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
            displayName: shortenModelName(id, 140),
            status,
            ctxSize,
            params,
            sizeBytes,
            estimatedMemBytes,
            observedMemBytes,
            isFavorite,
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
        kvCacheUsageRatio: values.has("llamacpp:kv_cache_usage_ratio")
            ? Math.max(0, Math.min(1, values.get("llamacpp:kv_cache_usage_ratio") ?? 0))
            : null,
        kvCacheTokens: values.has("llamacpp:kv_cache_tokens")
            ? Math.max(0, Math.round(values.get("llamacpp:kv_cache_tokens") ?? 0))
            : null,
    };
}
export function parseLlamaPropsResponse(rawJson) {
    const root = asObj(rawJson);
    const rawBuild = typeof root.build_info === "string" ? root.build_info.trim() : "";
    const totalSlotsRaw = Number(root.total_slots ?? 0);
    const genSettings = asObj(root.default_generation_settings);
    const defaultCtxRaw = Number(genSettings.n_ctx ?? 0);
    return {
        buildInfo: rawBuild.slice(0, 64),
        totalSlots: Number.isFinite(totalSlotsRaw) && totalSlotsRaw > 0 ? Math.round(totalSlotsRaw) : 0,
        defaultCtx: Number.isFinite(defaultCtxRaw) && defaultCtxRaw > 0 ? Math.round(defaultCtxRaw) : 0,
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
            promptTokensTotal: parsed.promptTokensTotal !== null && parsed.promptTokensTotal >= 0
                ? Math.round(parsed.promptTokensTotal)
                : null,
            tokensPredictedTotal: parsed.tokensPredictedTotal !== null && parsed.tokensPredictedTotal >= 0
                ? Math.round(parsed.tokensPredictedTotal)
                : null,
            kvCacheUsageRatio: parsed.kvCacheUsageRatio,
            kvCacheTokens: parsed.kvCacheTokens,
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
function extractHttpErrorDetail(body, status, prefix) {
    try {
        const parsed = JSON.parse(body);
        const msg = typeof parsed?.error === "string"
            ? parsed.error
            : typeof parsed?.error?.message === "string"
                ? parsed.error.message
                : "";
        if (msg.trim())
            return `${prefix} (HTTP ${status}): ${msg.trim()}`;
    }
    catch {
        // ignore non-JSON body
    }
    return `${prefix} (HTTP ${status})`;
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
 * Waits until llama.cpp router actually finishes exiting unloaded child process(es)
 * and marks them as `"unloaded"` in `/v1/models`, freeing `--models-max` slots cleanly.
 */
async function waitUntilModelsUnloaded(endpoint, modelIds, ctx, maxWaitMs = 10000) {
    if (modelIds.length === 0)
        return true;
    const targets = new Set(modelIds);
    const headers = buildAuthHeaders(endpoint);
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
        try {
            const res = await ctx.request({
                method: "GET",
                url: `${endpoint.baseUrl}/v1/models`,
                headers,
                timeoutMs: 2500,
                maxBytes: 512 * 1024,
                secrets: ctx.secrets,
            });
            if (res.status >= 200 && res.status < 300) {
                const parsed = parseLlamaModelsResponse(JSON.parse(res.body), endpoint.id, {});
                const stillActive = parsed.models.some((m) => targets.has(m.id) &&
                    (m.status === "loaded" || m.status === "loading" || m.status === "sleeping"));
                if (!stillActive)
                    return true;
            }
        }
        catch {
            // keep polling until deadline
        }
        await sleep(150);
    }
    return false;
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
            systemdUnitInstalled: ctx.systemdUnitInstalled,
            unloadBeforeLoad: endpoint.unloadBeforeLoad,
            latencyMs: null,
            buildInfo: "",
            totalSlots: 0,
            metricsAvailable: null,
            slotsAvailable: null,
            history: [],
            error: "",
        });
        let modelsRes;
        let latencyMs = null;
        try {
            const t0 = Date.now();
            modelsRes = await ctx.request({
                method: "GET",
                url: `${endpoint.baseUrl}/v1/models`,
                headers,
                timeoutMs,
                maxBytes: 512 * 1024,
                secrets: ctx.secrets,
            });
            latencyMs = Math.max(0, Date.now() - t0);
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
        const { mode, models, activeModelId } = parseLlamaModelsResponse(parsedModelsJson, endpoint.id, ctx.state.speedCache, {
            memoryCache: ctx.state.memoryCache,
            favoriteModels: ctx.state.favoriteModels,
            isLocal: endpoint.isLocal,
        });
        const activeModel = models.find((m) => m.id === activeModelId) ?? null;
        let slots = [];
        let metrics = emptyMetrics();
        let buildInfo = "";
        let propsTotalSlots = 0;
        let metricsAvailable = null;
        let slotsAvailable = null;
        // Sleep-safe probing: only query /metrics, /slots & /props when a model is actively loaded.
        if (activeModel && activeModel.status === "loaded") {
            const modelQuery = mode === "router" ? `?model=${encodeURIComponent(activeModel.id)}` : "";
            const [metricsSettled, slotsSettled, propsSettled] = await Promise.allSettled([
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
                ctx.request({
                    method: "GET",
                    url: `${endpoint.baseUrl}/props${modelQuery}`,
                    headers,
                    timeoutMs,
                    maxBytes: 256 * 1024,
                    secrets: ctx.secrets,
                }),
            ]);
            if (propsSettled.status === "fulfilled") {
                if (propsSettled.value.status >= 200 && propsSettled.value.status < 300) {
                    try {
                        const parsedProps = parseLlamaPropsResponse(JSON.parse(propsSettled.value.body));
                        buildInfo = parsedProps.buildInfo;
                        propsTotalSlots = parsedProps.totalSlots;
                        if (activeModel.ctxSize === 0 && parsedProps.defaultCtx > 0) {
                            activeModel.ctxSize = parsedProps.defaultCtx;
                        }
                    }
                    catch {
                        // ignore malformed /props
                    }
                }
            }
            if (slotsSettled.status === "fulfilled") {
                const st = slotsSettled.value.status;
                if (st >= 200 && st < 300) {
                    slotsAvailable = true;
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
                else if (st === 403 || st === 404 || st === 501) {
                    slotsAvailable = false;
                }
            }
            if (metricsSettled.status === "fulfilled") {
                const st = metricsSettled.value.status;
                if (st >= 200 && st < 300) {
                    metricsAvailable = true;
                    if (metricsSettled.value.body.trim() !== "") {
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
                else if (st === 403 || st === 404 || st === 501) {
                    metricsAvailable = false;
                }
            }
        }
        const totalSlots = propsTotalSlots > 0 ? propsTotalSlots : slots.length;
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
            systemdUnitInstalled: ctx.systemdUnitInstalled,
            unloadBeforeLoad: endpoint.unloadBeforeLoad,
            latencyMs,
            buildInfo,
            totalSlots,
            metricsAvailable,
            slotsAvailable,
            history: [],
            error: "",
        };
    },
    async loadModel(endpoint, modelId, ctx) {
        const trimmed = modelId.trim();
        if (!trimmed)
            return { ok: false, message: "Missing model id" };
        const headers = buildAuthHeaders(endpoint);
        const timeoutMs = endpoint.isLocal ? 15000 : 20000;
        // Single-model swap safety: unload other loaded/sleeping models and WAIT until
        // llama.cpp confirms the old child has exited so --models-max 1 never returns HTTP 500.
        if (endpoint.unloadBeforeLoad) {
            const unloadedIds = [];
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
                                const uRes = await ctx.request({
                                    method: "POST",
                                    url: `${endpoint.baseUrl}/models/unload`,
                                    headers,
                                    body: JSON.stringify({ model: m.id }),
                                    timeoutMs: 8000,
                                    maxBytes: 64 * 1024,
                                    secrets: ctx.secrets,
                                });
                                if (uRes.status >= 200 && uRes.status < 300) {
                                    unloadedIds.push(m.id);
                                }
                            }
                        }
                    }
                }
            }
            catch {
                // Best-effort pre-unload; proceed with load
            }
            if (unloadedIds.length > 0) {
                await waitUntilModelsUnloaded(endpoint, unloadedIds, ctx, 10000);
            }
        }
        // Retry briefly if router is still finishing child teardown ("model limit reached")
        for (let attempt = 0; attempt < 4; attempt += 1) {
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
                const detail = extractHttpErrorDetail(res.body, res.status, "Load failed");
                if (res.status === 500 && /model limit reached/i.test(res.body) && attempt < 3) {
                    await sleep(300);
                    continue;
                }
                return { ok: false, message: redactSecretValues(detail, ctx.secrets) };
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : "Load request failed";
                return { ok: false, message: redactSecretValues(msg, ctx.secrets) };
            }
        }
        return { ok: false, message: "Load failed: model slot remained busy" };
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
                    return {
                        ok: false,
                        message: redactSecretValues(extractHttpErrorDetail(res.body, res.status, "Unload failed"), ctx.secrets),
                    };
                }
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : "Unload request failed";
                return { ok: false, message: redactSecretValues(msg, ctx.secrets) };
            }
        }
        // Wait for router child process to actually exit so subsequent refresh never
        // sees stale "loaded" status and triggers --models-autoload via /metrics or /slots.
        await waitUntilModelsUnloaded(endpoint, targets, ctx, 10000);
        return { ok: true, message: `Unloaded ${shortenModelName(targets[0] ?? "", 36)}` };
    },
};
