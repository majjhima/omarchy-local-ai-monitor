import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  aggregateProcessDrmFdinfo,
  isAmdUnifiedMemory,
  parseDrmSizeToBytes,
  parseFdinfoText,
  parsePpDpmActiveClockMhz,
  readAmdGpuSysfs,
} from "../src/hardware/amdgpu.mjs";

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;
const KIB = 1024;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "amdgpu-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("amdgpu fdinfo parsing and deduplication", () => {
  it("parses drm-resident-vram and drm-resident-gtt while ignoring spilled drm-total-vram", () => {
    const sample = [
      "pos:\t0",
      "drm-driver:\tamdgpu",
      "drm-client-id:\t159",
      "drm-total-gtt:\t888648 KiB",
      "drm-resident-gtt:\t166915916 KiB",
      "drm-total-vram:\t166057876 KiB",
      "drm-resident-vram:\t30608 KiB",
    ].join("\n");

    const parsed = parseFdinfoText(sample);
    expect(parsed).toEqual({
      driver: "amdgpu",
      clientId: "159",
      residentVramBytes: 30608 * KIB,
      residentGttBytes: 166915916 * KIB,
    });
  });

  it("deduplicates multiple FDs sharing the same (driver, drm-client-id)", () => {
    const fdA = [
      "drm-driver:\tamdgpu",
      "drm-client-id:\t159",
      "drm-resident-vram:\t30608 KiB",
      "drm-resident-gtt:\t166915916 KiB",
    ].join("\n");
    const fdB = [
      "drm-driver:\tamdgpu",
      "drm-client-id:\t159",
      "drm-resident-vram:\t30608 KiB",
      "drm-resident-gtt:\t166915916 KiB",
    ].join("\n");
    const fdOtherClient = [
      "drm-driver:\tamdgpu",
      "drm-client-id:\t160",
      "drm-resident-vram:\t1024 KiB",
      "drm-resident-gtt:\t2048 KiB",
    ].join("\n");

    const agg = aggregateProcessDrmFdinfo([fdA, fdB, fdOtherClient], "amdgpu");
    expect(agg.vramBytes).toBe((30608 + 1024) * KIB);
    expect(agg.gttBytes).toBe((166915916 + 2048) * KIB);
  });

  it("parses size units and pp_dpm_sclk active clock", () => {
    expect(parseDrmSizeToBytes("512 MiB")).toBe(512 * MIB);
    expect(parseDrmSizeToBytes("2 GiB")).toBe(2 * GIB);
    expect(parsePpDpmActiveClockMhz("0: 800Mhz \n1: 2650Mhz *\n2: 2900Mhz \n")).toBe(2650);
  });
});

describe("amdgpu sysfs fixtures", () => {
  function writeFakeAmdCard(
    drmRoot: string,
    opts: {
      vramTotal: number;
      vramUsed: number;
      gttTotal: number;
      gttUsed: number;
      busy: number;
      tempMilliC: number;
      powerMicroW: number;
      sclk: string;
    },
  ): void {
    const driversDir = join(drmRoot, "_drivers", "amdgpu");
    const devDir = join(drmRoot, "card1", "device");
    const hwmonDir = join(devDir, "hwmon", "hwmon4");
    mkdirSync(driversDir, { recursive: true });
    mkdirSync(hwmonDir, { recursive: true });
    symlinkSync(driversDir, join(devDir, "driver"));

    writeFileSync(join(devDir, "mem_info_vram_total"), `${opts.vramTotal}\n`);
    writeFileSync(join(devDir, "mem_info_vram_used"), `${opts.vramUsed}\n`);
    writeFileSync(join(devDir, "mem_info_gtt_total"), `${opts.gttTotal}\n`);
    writeFileSync(join(devDir, "mem_info_gtt_used"), `${opts.gttUsed}\n`);
    writeFileSync(join(devDir, "gpu_busy_percent"), `${opts.busy}\n`);
    writeFileSync(join(devDir, "pp_dpm_sclk"), opts.sclk);
    writeFileSync(join(hwmonDir, "temp1_input"), `${opts.tempMilliC}\n`);
    writeFileSync(join(hwmonDir, "power1_average"), `${opts.powerMicroW}\n`);
  }

  it("reads 512 MiB VRAM + 176.6 GiB GTT unified APU fixture accurately", () => {
    const drmRoot = makeTempDir();
    writeFakeAmdCard(drmRoot, {
      vramTotal: 512 * MIB,
      vramUsed: 410 * MIB,
      gttTotal: Math.round(176.6 * GIB),
      gttUsed: Math.round(159.4 * GIB),
      busy: 88,
      tempMilliC: 67000,
      powerMicroW: 92400000,
      sclk: "0: 600Mhz\n1: 2700Mhz *\n",
    });

    const gpu = readAmdGpuSysfs(drmRoot);
    expect(gpu).not.toBeNull();
    expect(gpu?.vendor).toBe("amd");
    expect(gpu?.unifiedMemory).toBe(true);
    expect(gpu?.vramTotalBytes).toBe(512 * MIB);
    expect(gpu?.gttTotalBytes).toBe(Math.round(176.6 * GIB));
    expect(gpu?.poolTotalBytes).toBe(512 * MIB + Math.round(176.6 * GIB));
    expect(gpu?.busyPercent).toBe(88);
    expect(gpu?.tempC).toBe(67);
    expect(gpu?.powerWatts).toBe(92.4);
    expect(gpu?.clockMhz).toBe(2700);
  });

  it("reads 8 GiB VRAM + 46.6 GiB GTT laptop APU fixture as unified memory", () => {
    expect(isAmdUnifiedMemory(8 * GIB, Math.round(46.6 * GIB))).toBe(true);
    expect(isAmdUnifiedMemory(24 * GIB, 16 * GIB)).toBe(false);
  });
});
