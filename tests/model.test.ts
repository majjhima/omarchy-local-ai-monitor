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
  formatModelMemoryLabel,
  formatTokPerSec,
  normalizeSnapshot,
  recommendedThresholdsForHost,
  sanitizePlainText,
  shortenModelName,
  sortModelsForDisplay,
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
    expect(pressure.ramWarn).toBe(true);
    expect(evaluateSeverity(pressureSnap)).toBe("warn");

    pressureSnap.system.memAvailableBytes = Math.round(2.0 * GIB);
    expect(evaluatePressure(pressureSnap).level).toBe("urgent");
    expect(evaluateSeverity(pressureSnap)).toBe("urgent");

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
      warnGpuPercent: 90,
      urgentGpuPercent: 96,
      warnRamAvailableGib: 16,
      urgentRamAvailableGib: 8,
    });

    const midApu = buildPreviewSnapshot("idle");
    expect(recommendedThresholdsForHost(midApu.gpu, 54.6 * GIB)).toEqual({
      warnGpuPercent: 85,
      urgentGpuPercent: 94,
      warnRamAvailableGib: 10,
      urgentRamAvailableGib: 5,
    });

    const nvidia = buildPreviewSnapshot("nvidia");
    expect(recommendedThresholdsForHost(nvidia.gpu, 31.2 * GIB)).toEqual({
      warnGpuPercent: 88,
      urgentGpuPercent: 95,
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
});
