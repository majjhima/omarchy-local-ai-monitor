import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSystemdShowOutput } from "../src/actions.mjs";
import {
  defaultPluginConfig,
  initConfigFile,
  isValidSystemdUnit,
  loadPluginConfig,
  validateEndpointUrl,
} from "../src/config.mjs";
import {
  appendEndpointHistorySample,
  appendHistorySample,
  emptyState,
  isFavoriteModel,
  loadLocalState,
  saveLocalState,
  speedCacheKey,
  toggleFavoriteModel,
  updateMemoryCache,
  updateSpeedCache,
} from "../src/state.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "local-ai-monitor-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("URL and systemd unit validators", () => {
  it("allows loopback http/https and enforces https on remote endpoints by default", () => {
    expect(validateEndpointUrl("http://127.0.0.1:9931/", false)).toEqual({
      ok: true,
      url: "http://127.0.0.1:9931",
      isLocal: true,
    });
    expect(validateEndpointUrl("http://localhost:8080", false)).toEqual({
      ok: true,
      url: "http://localhost:8080",
      isLocal: true,
    });
    expect(validateEndpointUrl("https://gpu-host.example.test:9931", false)).toEqual({
      ok: true,
      url: "https://gpu-host.example.test:9931",
      isLocal: false,
    });
    expect(validateEndpointUrl("http://192.0.2.10:9931", false).ok).toBe(false);
    expect(validateEndpointUrl("http://192.0.2.10:9931", true)).toEqual({
      ok: true,
      url: "http://192.0.2.10:9931",
      isLocal: false,
    });
    expect(validateEndpointUrl("https://user:pass@gpu-host.example.test", false).ok).toBe(false);
  });

  it("validates systemd unit names strictly", () => {
    expect(isValidSystemdUnit("llama-router.service")).toBe(true);
    expect(isValidSystemdUnit("llama@9931.service")).toBe(true);
    expect(isValidSystemdUnit("llama-router")).toBe(false);
    expect(isValidSystemdUnit("../evil.service")).toBe(false);
    expect(isValidSystemdUnit("a;rm -rf /.service")).toBe(false);
    expect(isValidSystemdUnit("-flag.service")).toBe(false);
  });
});

describe("config.json fail-closed security and init", () => {
  it("falls back cleanly to defaults with empty systemdUnit when not installed", () => {
    const dir = makeTempDir();
    const res = loadPluginConfig(join(dir, "config.json"));
    expect(res.warning).toBe("");
    expect(res.config.endpoints[0]?.baseUrl).toBe("http://127.0.0.1:9931");
    expect(res.config.endpoints[0]?.systemdUnit).toBe("");
    expect(defaultPluginConfig("llama-router.service").endpoints[0]?.systemdUnit).toBe(
      "llama-router.service",
    );

    const detected = loadPluginConfig(join(dir, "config.json"), {
      resolveDefaultSystemdUnit: () => "llama-router.service",
    });
    expect(detected.config.endpoints[0]?.systemdUnit).toBe("llama-router.service");
  });

  it("parses systemctl show LoadState/ActiveState output accurately", () => {
    expect(parseSystemdShowOutput("not-found\ninactive\n")).toEqual({
      installed: false,
      activeState: "",
    });
    expect(parseSystemdShowOutput("loaded\ninactive\n")).toEqual({
      installed: true,
      activeState: "inactive",
    });
    expect(parseSystemdShowOutput("loaded\nactive\n")).toEqual({
      installed: true,
      activeState: "active",
    });
  });

  it("bootstraps mode-0600 config atomically and repairs open permissions without overwriting", () => {
    const dir = makeTempDir();
    const cfgPath = join(dir, "config.json");

    const first = initConfigFile(cfgPath, {
      warnGpuAvailableGib: 16,
      urgentGpuAvailableGib: 8,
      warnRamAvailableGib: 16,
      urgentRamAvailableGib: 8,
    });
    expect(first.created).toBe(true);
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    const seeded = loadPluginConfig(cfgPath);
    expect(seeded.config.publicConfig.warnGpuAvailableGib).toBe(16);
    expect(seeded.config.publicConfig.urgentGpuAvailableGib).toBe(8);
    expect(seeded.config.publicConfig.urgentRamAvailableGib).toBe(8);
    expect(seeded.explicitThresholds.has("warn_gpu_available_gib")).toBe(true);
    expect(seeded.explicitThresholds.has("urgent_ram_available_gib")).toBe(true);

    // Legacy percent thresholds are preserved in legacyGpuPercentThresholds when GiB keys are omitted
    const legacyPath = join(dir, "legacy.json");
    writeFileSync(
      legacyPath,
      JSON.stringify({
        thresholds: { warn_gpu_percent: 88, urgent_gpu_percent: 96 },
      }),
      { mode: 0o600 },
    );
    const legacy = loadPluginConfig(legacyPath);
    expect(legacy.explicitThresholds.has("warn_gpu_available_gib")).toBe(false);
    expect(legacy.legacyGpuPercentThresholds).toEqual({ warn: 88, urgent: 96 });

    // Simulate user edit + overly open permissions
    const custom = JSON.stringify({
      endpoints: [
        {
          id: "remote",
          name: "Remote GPU",
          base_url: "https://gpu.example.test:9931",
          api_key: "sk-test-secret-1234",
        },
      ],
    });
    writeFileSync(cfgPath, custom, { mode: 0o644 });
    chmodSync(cfgPath, 0o644);

    // Fail-closed read rejects open file without leaking or loading secrets
    const rejected = loadPluginConfig(cfgPath);
    expect(rejected.warning).toContain("chmod 600");
    expect(rejected.secrets).toEqual([]);

    // --init-config repairs mode without overwriting contents
    const second = initConfigFile(cfgPath);
    expect(second.created).toBe(false);
    expect(second.repaired).toBe(true);
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(cfgPath, "utf8")).toBe(custom);

    const accepted = loadPluginConfig(cfgPath);
    expect(accepted.warning).toBe("");
    expect(accepted.config.endpoints[0]?.id).toBe("remote");
    expect(accepted.secrets).toEqual(["sk-test-secret-1234"]);
  });

  it("refuses symlinked config.json fail-closed", () => {
    const dir = makeTempDir();
    const realPath = join(dir, "real.json");
    const linkPath = join(dir, "config.json");
    writeFileSync(realPath, "{}", { mode: 0o600 });
    symlinkSync(realPath, linkPath);

    const res = loadPluginConfig(linkPath);
    expect(res.warning.toLowerCase()).toContain("symlink");
  });

  it("rejects group/world-writable config directories and writable config files without repairing them", () => {
    const dir = makeTempDir();
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        endpoints: [
          {
            id: "remote",
            base_url: "https://gpu.example.test:9931",
            api_key: "sk-test-secret-5678",
          },
        ],
      }),
      { mode: 0o600 },
    );

    // Group/world-writable directory fails closed without reading secrets
    chmodSync(dir, 0o775);
    const badDirRes = loadPluginConfig(cfgPath);
    expect(badDirRes.warning).toContain("group/world-writable");
    expect(badDirRes.secrets).toEqual([]);
    expect(() => initConfigFile(cfgPath)).toThrow(/group\/world-writable/);
    chmodSync(dir, 0o700);

    // Existing group/world-writable config.json is rejected rather than silently repaired
    chmodSync(cfgPath, 0o666);
    const badFileRes = loadPluginConfig(cfgPath);
    expect(badFileRes.warning).toContain("chmod 600");
    expect(badFileRes.secrets).toEqual([]);
    expect(() => initConfigFile(cfgPath)).toThrow(/unsafe writable or special permissions/);
    expect(statSync(cfgPath).mode & 0o777).toBe(0o666);

    // Owned read-only open file (0444) is safely tightened to 0400 without adding write bits
    const roPath = join(dir, "readonly.json");
    writeFileSync(roPath, "{}", { mode: 0o444 });
    chmodSync(roPath, 0o444);
    const roRepair = initConfigFile(roPath);
    expect(roRepair.repaired).toBe(true);
    expect(statSync(roPath).mode & 0o777).toBe(0o400);
  });
});

describe("state.json speed cache persistence", () => {
  it("ignores overly open state.json fail-closed", () => {
    const dir = makeTempDir();
    const statePath = join(dir, "state.json");
    const state = emptyState();
    state.favoriteModels.push("local::model-a");
    saveLocalState(state, statePath);
    chmodSync(statePath, 0o644);
    expect(loadLocalState(statePath).favoriteModels).toEqual([]);
  });
  it("tracks per-(endpoint, model, ctx) rolling min/avg/max speeds and persists atomically", () => {
    const dir = makeTempDir();
    const statePath = join(dir, "state.json");
    const state = emptyState();
    const key = speedCacheKey("local", "coder-moe:Q4_K_M", 262144);

    updateSpeedCache(state, key, 20.0, 280.0, 1000);
    updateSpeedCache(state, key, 30.0, 320.0, 2000);
    const stats = updateSpeedCache(state, key, 25.0, null, 3000);

    expect(stats?.minGenTokPerSec).toBe(20.0);
    expect(stats?.maxGenTokPerSec).toBe(30.0);
    expect(stats?.avgGenTokPerSec).toBeCloseTo(25.0, 4);
    expect(stats?.lastGenTokPerSec).toBe(25.0);
    expect(stats?.lastPromptTokPerSec).toBe(320.0);
    expect(stats?.sampleCount).toBe(3);

    saveLocalState(state, statePath);
    expect(statSync(statePath).mode & 0o777).toBe(0o600);

    expect(toggleFavoriteModel(state, "local", "coder-moe:Q4_K_M")).toBe(true);
    expect(isFavoriteModel(state, "local", "coder-moe:Q4_K_M")).toBe(true);
    updateMemoryCache(state, key, 130_000_000_000, 1_500_000_000, 3000);
    appendHistorySample(state, {
      tsMs: 1000,
      gpuUsedPercent: 72.5,
      ramUsedPercent: 80.1,
      genTokPerSec: 25.0,
      gpuBusyPercent: 88,
    });
    appendHistorySample(state, {
      tsMs: 90000,
      gpuUsedPercent: 75.0,
      ramUsedPercent: 81.0,
      genTokPerSec: 27.2,
      gpuBusyPercent: 91,
    });
    appendEndpointHistorySample(state, "workstation", {
      tsMs: 1000,
      genTokPerSec: 32.0,
      contextFillPercent: 20.5,
      latencyMs: 14,
    });
    appendEndpointHistorySample(state, "workstation", {
      tsMs: 5000,
      genTokPerSec: 34.5,
      contextFillPercent: 25.0,
      latencyMs: 16,
    });
    saveLocalState(state, statePath);

    const reloaded = loadLocalState(statePath);
    expect(reloaded.speedCache[key]?.avgGenTokPerSec).toBeCloseTo(25.0, 4);
    expect(reloaded.memoryCache[key]?.residentBytes).toBe(131_500_000_000);
    expect(reloaded.favoriteModels).toContain("local::coder-moe:Q4_K_M");
    expect(reloaded.history).toHaveLength(2);
    expect(reloaded.endpointHistory.workstation).toHaveLength(2);
    expect(reloaded.endpointHistory.workstation?.[1]?.latencyMs).toBe(16);
  });
});
