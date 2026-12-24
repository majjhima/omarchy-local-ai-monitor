import { describe, expect, it } from "vitest";
import {
  buildPreviewSnapshot,
  buildTooltipText,
  computeGpuBreakdown,
  computeMaxSlotFill,
  computePollTier,
  computeRamBreakdown,
  computeRecommendedPollSec,
  computeThreeTierMemory,
  evaluatePressure,
  evaluateSeverity,
  formatBarLabel,
  formatBytes,
  formatCompactBytes,
  formatContext,
  formatEndpointHost,
  formatModelMemoryLabel,
  formatParamsCount,
  formatTokenCount,
  formatTokPerSec,
  isHttpsEndpoint,
  normalizeSnapshot,
  recommendedThresholdsForHost,
  sanitizePlainText,
  shortenModelName,
  sortModelsForDisplay,
  summarizeEndpointModels,
} from "../src/model.mjs";

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

describe("3-tier memory accounting", () => {
  it("splits total memory into AI + Other + Free === Total with clamping", () => {
    const m = computeThreeTierMemory(100 * GIB, 80 * GIB, 65 * GIB);
    expect(m.aiBytes).toBe(65 * GIB);
    expect(m.otherBytes).toBe(15 * GIB);
    expect(m.freeBytes).toBe(20 * GIB);
    expect(m.aiBytes + m.otherBytes + m.freeBytes).toBe(100 * GIB);
    expect(m.aiPercent).toBeCloseTo(65, 5);
    expect(m.otherPercent).toBeCloseTo(15, 5);
    expect(m.freePercent).toBeCloseTo(20, 5);
  });

  it("clamps AI bytes if they exceed total used bytes", () => {
    const m = computeThreeTierMemory(100 * GIB, 40 * GIB, 60 * GIB);
    expect(m.aiBytes).toBe(40 * GIB);
    expect(m.otherBytes).toBe(0);
    expect(m.freeBytes).toBe(60 * GIB);
  });

  it("computes AMD APU unified VRAM + GTT pool and RAM breakdown without mmap double counting", () => {
    const snap = buildPreviewSnapshot("generating");
    const gpuBreak = computeGpuBreakdown(snap.gpu);
    expect(gpuBreak.hasGpu).toBe(true);
    expect(gpuBreak.unifiedMemory).toBe(true);
    expect(gpuBreak.vram.totalBytes).toBe(512 * MIB);
    expect(gpuBreak.gtt.totalBytes).toBe(Math.round(176.6 * GIB));
    expect(gpuBreak.pool.totalBytes).toBe(gpuBreak.vram.totalBytes + gpuBreak.gtt.totalBytes);
    expect(gpuBreak.pool.aiBytes + gpuBreak.pool.otherBytes + gpuBreak.pool.freeBytes).toBe(
      gpuBreak.pool.totalBytes,
    );

    const ramBreak = computeRamBreakdown(snap.system, snap.gpu);
    expect(ramBreak.unifiedContribution).toBe(true);
    expect(ramBreak.aiGttBytes).toBe(snap.gpu.aiGttUsedBytes);
    expect(ramBreak.aiAnonBytes).toBe(snap.system.aiRssAnonBytes);
    expect(ramBreak.ram.aiBytes + ramBreak.ram.otherBytes + ramBreak.ram.freeBytes).toBe(
      snap.system.memTotalBytes,
    );
  });

  it("computes NVIDIA discrete VRAM and RssAnon-only System RAM breakdown", () => {
    const snap = buildPreviewSnapshot("nvidia");
    const gpuBreak = computeGpuBreakdown(snap.gpu);
    expect(gpuBreak.hasGpu).toBe(true);
    expect(gpuBreak.unifiedMemory).toBe(false);
    expect(gpuBreak.pool.totalBytes).toBe(Math.round(8.0 * GIB));
    expect(gpuBreak.pool.aiBytes).toBe(Math.round(5.4 * GIB));

    const ramBreak = computeRamBreakdown(snap.system, snap.gpu);
    expect(ramBreak.unifiedContribution).toBe(false);
    expect(ramBreak.aiGttBytes).toBe(0);
    expect(ramBreak.ram.aiBytes).toBe(snap.system.aiRssAnonBytes);
  });
});

describe("pressure, severity, and adaptive polling", () => {
  it("flags memory pressure warnings and urgent states accurately", () => {
    const okSnap = buildPreviewSnapshot("generating");
    expect(evaluatePressure(okSnap).level).toBe("ok");
    expect(evaluateSeverity(okSnap)).toBe("active");

    const pressureSnap = buildPreviewSnapshot("pressure");
    const pressure = evaluatePressure(pressureSnap);
    expect(pressure.level).toBe("warn");
    expect(pressure.gpuWarn).toBe(true);
    expect(pressure.gpuUrgent).toBe(false);
    expect(pressure.gpuAvailableGib).toBeCloseTo(11.7, 0);
    expect(pressure.ramWarn).toBe(true);
    expect(evaluateSeverity(pressureSnap)).toBe("warn");

    pressureSnap.gpu.gttUsedBytes = Math.round(170.0 * GIB);
    pressureSnap.gpu.poolUsedBytes = pressureSnap.gpu.vramUsedBytes + pressureSnap.gpu.gttUsedBytes;
    const gpuUrgentP = evaluatePressure(pressureSnap);
    expect(gpuUrgentP.gpuUrgent).toBe(true);
    expect(gpuUrgentP.level).toBe("urgent");
    expect(evaluateSeverity(pressureSnap)).toBe("urgent");

    const ramUrgentSnap = buildPreviewSnapshot("pressure");
    ramUrgentSnap.system.memAvailableBytes = Math.round(2.0 * GIB);
    expect(evaluatePressure(ramUrgentSnap).ramUrgent).toBe(true);
    expect(evaluatePressure(ramUrgentSnap).level).toBe("urgent");
    expect(evaluateSeverity(ramUrgentSnap)).toBe("urgent");

    // Regression: configured urgent_ram_available_gib above 10% of total RAM must be honored directly
    const highThresholdSnap = buildPreviewSnapshot("generating");
    highThresholdSnap.config.warnRamAvailableGib = 23;
    highThresholdSnap.config.urgentRamAvailableGib = 23;
    highThresholdSnap.system.memAvailableBytes = Math.round(22.0 * GIB);
    const highP = evaluatePressure(highThresholdSnap);
    expect(highP.ramUrgent).toBe(true);
    expect(highP.level).toBe("urgent");
    expect(evaluateSeverity(highThresholdSnap)).toBe("urgent");
  });

  it("computes dynamic host-aware threshold defaults across APU, discrete NVIDIA, and CPU hosts", () => {
    const largeApu = buildPreviewSnapshot("generating");
    expect(recommendedThresholdsForHost(largeApu.gpu, 188 * GIB)).toEqual({
      warnGpuAvailableGib: 16,
      urgentGpuAvailableGib: 8,
      warnRamAvailableGib: 16,
      urgentRamAvailableGib: 8,
    });

    const midApu = buildPreviewSnapshot("idle");
    expect(recommendedThresholdsForHost(midApu.gpu, 54.6 * GIB)).toEqual({
      warnGpuAvailableGib: 8,
      urgentGpuAvailableGib: 4,
      warnRamAvailableGib: 10,
      urgentRamAvailableGib: 5,
    });

    const nvidia = buildPreviewSnapshot("nvidia");
    expect(recommendedThresholdsForHost(nvidia.gpu, 31.2 * GIB)).toEqual({
      warnGpuAvailableGib: 1,
      urgentGpuAvailableGib: 0.5,
      warnRamAvailableGib: 8,
      urgentRamAvailableGib: 4,
    });
  });

  it("selects fast polling when popup is open or generating, active when ready, idle when unloaded", () => {
    const genSnap = buildPreviewSnapshot("generating");
    expect(computePollTier(genSnap, false)).toBe("fast");
    expect(computeRecommendedPollSec(genSnap, false)).toBe(2);

    const readySnap = buildPreviewSnapshot("amd-apu");
    expect(computePollTier(readySnap, false)).toBe("active");
    expect(computeRecommendedPollSec(readySnap, false)).toBe(10);
    expect(computeRecommendedPollSec(readySnap, true)).toBe(2);

    const idleSnap = buildPreviewSnapshot("idle");
    expect(computePollTier(idleSnap, false)).toBe("idle");
    expect(computeRecommendedPollSec(idleSnap, false)).toBe(30);
  });
});

describe("formatting, sorting, and UI safety", () => {
  it("formats bar labels cleanly per lifecycle state and display toggles", () => {
    const genSnap = buildPreviewSnapshot("generating");
    expect(formatBarLabel(genSnap)).toBe("26.4 t/s · 139G");
    expect(formatBarLabel(genSnap, { showBarContext: true })).toBe("26.4 t/s · 139G · 28%");
    expect(formatBarLabel(genSnap, { showBarSpeed: false, showBarGpuMem: true })).toBe("139G");

    const idleSnap = buildPreviewSnapshot("idle");
    expect(formatBarLabel(idleSnap)).toBe("");
  });

  it("neutralizes markup-shaped inputs for tooltips and untrusted fields", () => {
    const evil = '<img src="https://example.invalid/t.png"><b>model</b> & "test"\nline2';
    const safe = sanitizePlainText(evil, 120);
    expect(safe).not.toContain("<");
    expect(safe).not.toContain(">");
    expect(safe).not.toContain("&");
    expect(safe).not.toContain("\n");

    const snap = normalizeSnapshot({
      ok: true,
      fetchedAtMs: 1000,
      endpoints: [
        {
          id: "local",
          name: "<script>alert(1)</script>",
          reachable: true,
          lifecycle: "ready",
          activeModelId: "<img src=x>",
          models: [{ id: "<img src=x>", status: "loaded" }],
        },
      ],
    });
    const tip = buildTooltipText(snap);
    expect(tip).not.toContain("<");
    expect(tip).not.toContain(">");
  });

  it("sorts loaded models first, then favorites, then preset and cached unloaded models", () => {
    const snap = buildPreviewSnapshot("generating");
    const ep = snap.endpoints[0];
    expect(ep).toBeDefined();
    const reversed = [...(ep?.models ?? [])].reverse();
    const sorted = sortModelsForDisplay(reversed);
    expect(sorted[0]?.status).toBe("loaded");
    expect(sorted[1]?.isFavorite).toBe(true);
    expect(sorted[2]?.isFavorite).toBe(false);
    expect(formatModelMemoryLabel(sorted[0] ?? null)).toBe("136 GiB");
    expect(formatModelMemoryLabel(sorted[2] ?? null)).toBe("~1.3 GiB");
  });

  it("formats bytes, context sizes, tok/s, and shortened model names", () => {
    expect(formatBytes(512 * MIB)).toBe("512 MiB");
    expect(formatBytes(176.6 * GIB)).toBe("177 GiB");
    expect(formatBytes(8.5 * GIB)).toBe("8.5 GiB");
    expect(formatCompactBytes(138.8 * GIB)).toBe("139G");
    expect(formatContext(393216)).toBe("384K");
    expect(formatContext(1048576)).toBe("1.0M");
    expect(formatTokPerSec(24.56)).toBe("24.6 t/s");
    expect(shortenModelName("org/My-Model-27B-GGUF:Q4_K_M", 30)).toBe("My-Model-27B:Q4_K_M");
    expect(computeMaxSlotFill(buildPreviewSnapshot("generating").endpoints[0] ?? null).nCtx).toBe(
      262144,
    );
  });

  it("isolates remote endpoints from local GPU/RAM bar, tooltip, severity, and poll logic", () => {
    const snap = buildPreviewSnapshot("remote");
    // Simulate high local GPU/RAM pressure — must NOT leak onto an active remote endpoint
    snap.gpu.poolUsedBytes = snap.gpu.poolTotalBytes;
    snap.system.memAvailableBytes = Math.round(1.0 * GIB);
    snap.system.memUsedBytes = snap.system.memTotalBytes - snap.system.memAvailableBytes;

    expect(evaluateSeverity(snap, "workstation")).toBe("active");
    expect(formatBarLabel(snap, { selectedEndpointId: "workstation" })).toBe("34.8 t/s");
    expect(
      formatBarLabel(snap, {
        selectedEndpointId: "workstation",
        showBarModel: true,
        showBarContext: true,
      }),
    ).toBe("34.8 t/s · Coder MoE 235B… · 34%");

    const tip = buildTooltipText(snap, { selectedEndpointId: "workstation" });
    expect(tip).toContain("Host: gpu-host.example.test:9931");
    expect(tip).toContain("Latency: 14 ms");
    expect(tip).not.toContain("GPU Pool:");
    expect(tip).not.toContain("RAM:");

    const remoteEp = snap.endpoints[0];
    expect(remoteEp).toBeDefined();
    if (!remoteEp) return;
    remoteEp.lifecycle = "ready";
    snap.processes = [
      {
        pid: 99,
        name: "whisper-server",
        kind: "audio",
        endpointId: "",
        isStray: true,
        childCount: 0,
        childPids: [],
        vramBytes: 2 * GIB,
        gttBytes: 0,
        gpuBytes: 2 * GIB,
        rssAnonBytes: 512 * MIB,
        vmRssBytes: 1 * GIB,
        command: "whisper-server",
      },
    ];
    expect(computePollTier(snap, false, "workstation")).toBe("active");
    remoteEp.lifecycle = "idle";
    expect(computePollTier(snap, false, "workstation")).toBe("idle");
    expect(computeRecommendedPollSec(snap, false, "workstation")).toBe(30);
  });

  it("formats remote helpers and normalizes systemdUnitInstalled fallback cleanly", () => {
    expect(formatEndpointHost("https://gpu-host.example.test:9931/v1")).toBe(
      "gpu-host.example.test:9931",
    );
    expect(isHttpsEndpoint("https://gpu-host.example.test:9931")).toBe(true);
    expect(isHttpsEndpoint("http://192.0.2.10:9931")).toBe(false);
    expect(formatTokenCount(48200)).toBe("48.2K");
    expect(formatTokenCount(1250000)).toBe("1.3M");
    expect(formatParamsCount(235_000_000_000)).toBe("235B");
    expect(formatParamsCount(560_000_000)).toBe("560M");
    expect(summarizeEndpointModels(buildPreviewSnapshot("remote").endpoints[0] ?? null)).toEqual({
      total: 2,
      loaded: 1,
      loading: 0,
      sleeping: 0,
      unloaded: 1,
      failed: 0,
    });

    const explicitFalse = normalizeSnapshot({
      ok: true,
      fetchedAtMs: 1000,
      endpoints: [
        {
          id: "local",
          isLocal: true,
          systemdUnit: "llama-router.service",
          systemdState: "inactive",
          systemdUnitInstalled: false,
        },
      ],
    });
    expect(explicitFalse.endpoints[0]?.systemdUnitInstalled).toBe(false);

    const legacyNotFound = normalizeSnapshot({
      ok: true,
      fetchedAtMs: 1000,
      endpoints: [
        {
          id: "local",
          isLocal: true,
          systemdUnit: "llama-router.service",
          systemdState: "not-found",
        },
      ],
    });
    expect(legacyNotFound.endpoints[0]?.systemdUnitInstalled).toBe(false);

    const legacyLoaded = normalizeSnapshot({
      ok: true,
      fetchedAtMs: 1000,
      endpoints: [
        {
          id: "local",
          isLocal: true,
          systemdUnit: "llama-router.service",
          systemdState: "inactive",
        },
      ],
    });
    expect(legacyLoaded.endpoints[0]?.systemdUnitInstalled).toBe(true);
  });
});
