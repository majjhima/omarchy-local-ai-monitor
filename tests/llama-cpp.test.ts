import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultPluginConfig } from "../src/config.mjs";
import { type HttpRequester, httpRequest } from "../src/providers/http.mjs";
import {
  computeMetricsFromPrometheus,
  estimateModelMemoryBytes,
  llamaCppProvider,
  parseLlamaMetricsText,
  parseLlamaModelsResponse,
  parseLlamaPropsResponse,
  parseLlamaSlotsResponse,
} from "../src/providers/llama-cpp.mjs";
import { emptyState } from "../src/state.mjs";

const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  }
});

describe("llama.cpp parsers (router & standalone)", () => {
  it("parses router /v1/models with preset ctx-size, modalities, and sidecars", () => {
    const json = {
      data: [
        {
          id: "org/model-a-GGUF:Q4_K_M",
          status: {
            value: "unloaded",
            args: ["llama", "serve-child", "--ctx-size", "65536"],
            preset: "[org/model-a-GGUF:Q4_K_M]\nctx-size = 65536\n",
          },
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
          source: "preset",
          sidecars: ["mmproj"],
        },
        {
          id: "coder-moe",
          status: { value: "loaded", args: ["llama", "serve-child", "--ctx-size", "262144"] },
          meta: { n_ctx: 262144, n_params: 235000000000, size: 144000000000 },
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
          source: "preset",
        },
      ],
    };

    const parsed = parseLlamaModelsResponse(json, "local", {});
    expect(parsed.mode).toBe("router");
    expect(parsed.activeModelId).toBe("coder-moe");
    expect(parsed.models).toHaveLength(2);
    expect(parsed.models[0]?.ctxSize).toBe(65536);
    expect(parsed.models[0]?.sidecars).toEqual(["mmproj"]);
    expect(parsed.models[1]?.status).toBe("loaded");
    expect(parsed.models[1]?.ctxSize).toBe(262144);
    expect(
      estimateModelMemoryBytes({
        id: "org/gemma-3-27b-it-GGUF:Q4_0",
        sizeBytes: 0,
        params: 0,
        ctxSize: 32768,
      }),
    ).toBeGreaterThan(14 * 1024 * 1024 * 1024);
  });

  it("parses standalone /v1/models without status.value", () => {
    const json = { data: [{ id: "my-local-model.gguf", meta: { n_ctx: 32768 } }] };
    const parsed = parseLlamaModelsResponse(json, "local", {});
    expect(parsed.mode).toBe("standalone");
    expect(parsed.activeModelId).toBe("my-local-model.gguf");
    expect(parsed.models[0]?.status).toBe("loaded");
    expect(parsed.models[0]?.source).toBe("runtime");
  });

  it("parses Prometheus /metrics and computes instantaneous delta tok/s", () => {
    const promText = [
      "# HELP llamacpp:prompt_tokens_total Prompt tokens",
      "llamacpp:prompt_tokens_total 26410",
      "llamacpp:prompt_seconds_total 149.655",
      "llamacpp:tokens_predicted_total 4324",
      "llamacpp:tokens_predicted_seconds_total 233.169",
      "llamacpp:prompt_tokens_seconds 176.472",
      "llamacpp:predicted_tokens_seconds 0",
      "llamacpp:requests_processing 1",
      "llamacpp:requests_deferred 0",
      "llamacpp:n_tokens_max 27992",
      "llamacpp:kv_preemptions_total 0",
      "llamacpp:kv_cache_usage_ratio 0.42",
      "llamacpp:kv_cache_tokens 32768",
    ].join("\n");

    const parsed = parseLlamaMetricsText(promText);
    expect(parsed.requestsProcessing).toBe(1);
    expect(parsed.nTokensMax).toBe(27992);
    expect(parsed.kvCacheUsageRatio).toBeCloseTo(0.42, 4);
    expect(parsed.kvCacheTokens).toBe(32768);

    const prev = {
      promptTokens: 25410,
      promptSeconds: 144.655,
      predTokens: 4224,
      predSeconds: 229.169,
      tsMs: 1000,
    };
    const res = computeMetricsFromPrometheus(parsed, prev, null, 3000);
    // delta pred = 100 / 4.0s = 25.0 t/s; delta prompt = 1000 / 5.0s = 200.0 t/s
    expect(res.metrics.genTokPerSec).toBe(25);
    expect(res.metrics.promptTokPerSec).toBe(200);
    expect(res.sampledGenTokPerSec).toBe(25);
    expect(res.metrics.promptTokensTotal).toBe(26410);
    expect(res.metrics.tokensPredictedTotal).toBe(4324);
    expect(res.metrics.kvCacheUsageRatio).toBeCloseTo(0.42, 4);
    expect(res.metrics.kvCacheTokens).toBe(32768);
  });

  it("parses /props build info, slot count, and default context size", () => {
    const props = parseLlamaPropsResponse({
      build_info: "b5412-a1b2c3d",
      total_slots: 4,
      default_generation_settings: { n_ctx: 65536 },
    });
    expect(props).toEqual({
      buildInfo: "b5412-a1b2c3d",
      totalSlots: 4,
      defaultCtx: 65536,
    });
  });

  it("parses /slots context fullness cleanly", () => {
    const slots = parseLlamaSlotsResponse([
      {
        id: 0,
        n_ctx: 393216,
        is_processing: true,
        n_prompt_tokens: 98304,
        n_prompt_tokens_processed: 0,
        n_prompt_tokens_cache: 0,
      },
    ]);
    expect(slots).toHaveLength(1);
    expect(slots[0]?.fillPercent).toBe(25);
    expect(slots[0]?.isProcessing).toBe(true);
  });
});

describe("llama.cpp provider probing, sleep safety, and swap ordering", () => {
  it("skips /metrics and /slots when model is sleeping (sleep-safe polling)", async () => {
    const ep = defaultPluginConfig().endpoints[0];
    expect(ep).toBeDefined();
    if (!ep) return;

    const calls: string[] = [];
    const mockReq: HttpRequester = async (opts) => {
      calls.push(`${opts.method} ${opts.url}`);
      return {
        status: 200,
        body: JSON.stringify({
          data: [{ id: "sleepy-model", status: { value: "sleeping" } }],
        }),
      };
    };

    const snap = await llamaCppProvider.probe(ep, {
      pollTier: "idle",
      nowMs: 5000,
      state: emptyState(),
      secrets: [],
      systemdState: "active",
      systemdUnitInstalled: true,
      request: mockReq,
    });

    expect(snap.lifecycle).toBe("sleeping");
    expect(snap.systemdUnitInstalled).toBe(true);
    expect(calls).toEqual(["GET http://127.0.0.1:9931/v1/models"]);
  });

  it("queries /props when loaded, records latencyMs, and marks 501 /metrics or /slots unavailable", async () => {
    const ep = defaultPluginConfig().endpoints[0];
    expect(ep).toBeDefined();
    if (!ep) return;

    const mockReq: HttpRequester = async (opts) => {
      if (opts.url.includes("/v1/models")) {
        return {
          status: 200,
          body: JSON.stringify({
            data: [{ id: "active-model", status: { value: "loaded" } }],
          }),
        };
      }
      if (opts.url.includes("/props")) {
        return {
          status: 200,
          body: JSON.stringify({
            build_info: "b6001-deadbeef",
            total_slots: 2,
            default_generation_settings: { n_ctx: 32768 },
          }),
        };
      }
      return { status: 501, body: JSON.stringify({ error: { message: "disabled" } }) };
    };

    const snap = await llamaCppProvider.probe(ep, {
      pollTier: "fast",
      nowMs: 5000,
      state: emptyState(),
      secrets: [],
      systemdState: "",
      systemdUnitInstalled: false,
      request: mockReq,
    });

    expect(snap.reachable).toBe(true);
    expect(snap.latencyMs).not.toBeNull();
    expect(snap.buildInfo).toBe("b6001-deadbeef");
    expect(snap.totalSlots).toBe(2);
    expect(snap.models[0]?.ctxSize).toBe(32768);
    expect(snap.metricsAvailable).toBe(false);
    expect(snap.slotsAvailable).toBe(false);
    expect(snap.systemdUnitInstalled).toBe(false);
  });

  it("unloads currently loaded model, waits until unloaded, then loads target model cleanly", async () => {
    const ep = defaultPluginConfig().endpoints[0];
    expect(ep).toBeDefined();
    if (!ep) return;

    const sequence: Array<{ method: string; url: string; body?: string }> = [];
    let unloadCalled = false;
    let pollAfterUnload = 0;

    const mockReq: HttpRequester = async (opts) => {
      sequence.push({
        method: opts.method,
        url: opts.url,
        ...(opts.body !== undefined ? { body: opts.body } : {}),
      });
      if (opts.url.endsWith("/models/unload")) {
        unloadCalled = true;
        return { status: 200, body: JSON.stringify({ success: true }) };
      }
      if (opts.url.endsWith("/v1/models")) {
        if (!unloadCalled) {
          return {
            status: 200,
            body: JSON.stringify({
              data: [
                { id: "model-old", status: { value: "loaded" } },
                { id: "model-new", status: { value: "unloaded" } },
              ],
            }),
          };
        }
        pollAfterUnload += 1;
        return {
          status: 200,
          body: JSON.stringify({
            data: [
              { id: "model-old", status: { value: pollAfterUnload >= 2 ? "unloaded" : "loaded" } },
              { id: "model-new", status: { value: "unloaded" } },
            ],
          }),
        };
      }
      return { status: 200, body: JSON.stringify({ success: true }) };
    };

    const res = await llamaCppProvider.loadModel(ep, "model-new", {
      nowMs: 1000,
      secrets: [],
      request: mockReq,
    });

    expect(res.ok).toBe(true);
    expect(sequence.map((s) => `${s.method} ${new URL(s.url).pathname}`)).toEqual([
      "GET /v1/models",
      "POST /models/unload",
      "GET /v1/models",
      "GET /v1/models",
      "POST /models/load",
    ]);
    expect(sequence[1]?.body).toBe(JSON.stringify({ model: "model-old" }));
    expect(sequence[4]?.body).toBe(JSON.stringify({ model: "model-new" }));
  });
});

describe("httpRequest security invariants", () => {
  it("refuses HTTP 3xx redirects and enforces response byte caps", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "http://127.0.0.1/elsewhere" });
        res.end();
        return;
      }
      if (req.url === "/huge") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("x".repeat(4096));
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    await expect(
      httpRequest({
        method: "GET",
        url: `http://127.0.0.1:${port}/redirect`,
        headers: { Authorization: "Bearer super-secret" },
        secrets: ["super-secret"],
      }),
    ).rejects.toThrow(/Redirect refused/i);

    await expect(
      httpRequest({
        method: "GET",
        url: `http://127.0.0.1:${port}/huge`,
        maxBytes: 1024,
      }),
    ).rejects.toThrow(/byte cap/i);

    vi.restoreAllMocks();
  });
});
