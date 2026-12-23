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
import {
  initConfigFile,
  isValidSystemdUnit,
  loadPluginConfig,
  validateEndpointUrl,
} from "../src/config.mjs";
import {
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
  it("falls back cleanly to defaults when config.json does not exist", () => {
    const dir = makeTempDir();
    const res = loadPluginConfig(join(dir, "config.json"));
    expect(res.warning).toBe("");
    expect(res.config.endpoints[0]?.baseUrl).toBe("http://127.0.0.1:9931");
  });

  it("bootstraps mode-0600 config atomically and repairs open permissions without overwriting", () => {
    const dir = makeTempDir();
    const cfgPath = join(dir, "config.json");

    const first = initConfigFile(cfgPath, {
      warnGpuPercent: 90,
      urgentGpuPercent: 96,
      warnRamAvailableGib: 16,
      urgentRamAvailableGib: 8,
    });
    expect(first.created).toBe(true);
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    const seeded = loadPluginConfig(cfgPath);
    expect(seeded.config.publicConfig.warnGpuPercent).toBe(90);
    expect(seeded.config.publicConfig.urgentRamAvailableGib).toBe(8);
    expect(seeded.explicitThresholds.has("urgent_ram_available_gib")).toBe(true);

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
});

describe("state.json speed cache persistence", () => {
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
    saveLocalState(state, statePath);

    const reloaded = loadLocalState(statePath);
    expect(reloaded.speedCache[key]?.avgGenTokPerSec).toBeCloseTo(25.0, 4);
    expect(reloaded.memoryCache[key]?.residentBytes).toBe(131_500_000_000);
    expect(reloaded.favoriteModels).toContain("local::coder-moe:Q4_K_M");
    expect(reloaded.history).toHaveLength(2);
  });
});
