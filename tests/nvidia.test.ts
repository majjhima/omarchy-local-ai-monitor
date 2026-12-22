import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectNvidiaPciState,
  parseNvidiaAppsCsv,
  parseNvidiaGpuCsv,
  readNvidiaGpu,
} from "../src/hardware/nvidia.mjs";

const MIB = 1024 * 1024;
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nvidia-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("nvidia-smi CSV parsing and D3cold awareness", () => {
  it("parses RTX discrete GPU telemetry and compute-apps CSV", () => {
    const gpuCsv = "0, NVIDIA GeForce RTX 2070 Super, 6144, 8192, 74, 71, 88.50, 1710\n";
    const gpu = parseNvidiaGpuCsv(gpuCsv);
    expect(gpu).not.toBeNull();
    expect(gpu?.vendor).toBe("nvidia");
    expect(gpu?.unifiedMemory).toBe(false);
    expect(gpu?.vramUsedBytes).toBe(6144 * MIB);
    expect(gpu?.vramTotalBytes).toBe(8192 * MIB);
    expect(gpu?.busyPercent).toBe(74);
    expect(gpu?.tempC).toBe(71);
    expect(gpu?.powerWatts).toBe(88.5);
    expect(gpu?.clockMhz).toBe(1710);

    const appsCsv = "1234, 5120\n5678, [N/A]\n1234, 256\n";
    const apps = parseNvidiaAppsCsv(appsCsv);
    expect(apps.get(1234)).toBe((5120 + 256) * MIB);
    expect(apps.has(5678)).toBe(false);
  });

  it("skips nvidia-smi during idle polling when PCI device is D3cold suspended", () => {
    const pciRoot = makeTempDir();
    const slotDir = join(pciRoot, "0000:01:00.0");
    mkdirSync(join(slotDir, "power"), { recursive: true });
    writeFileSync(join(slotDir, "vendor"), "0x10de\n");
    writeFileSync(join(slotDir, "class"), "0x030000\n");
    writeFileSync(join(slotDir, "power", "runtime_status"), "suspended\n");

    expect(detectNvidiaPciState(pciRoot)).toEqual({ present: true, allSuspended: true });

    const spy = vi.fn(() => {
      throw new Error("should not be called while suspended & idle");
    });
    const res = readNvidiaGpu({ pollTier: "idle", pciRoot, runNvidiaSmi: spy });
    expect(spy).not.toHaveBeenCalled();
    expect(res?.gpu.suspended).toBe(true);
    expect(res?.gpu.vendor).toBe("nvidia");
  });

  it("queries nvidia-smi on active/fast poll tier and degrades cleanly on error", () => {
    const pciRoot = makeTempDir();
    const slotDir = join(pciRoot, "0000:01:00.0");
    mkdirSync(join(slotDir, "power"), { recursive: true });
    writeFileSync(join(slotDir, "vendor"), "0x10de\n");
    writeFileSync(join(slotDir, "class"), "0x030000\n");
    writeFileSync(join(slotDir, "power", "runtime_status"), "active\n");

    const ok = readNvidiaGpu({
      pollTier: "active",
      pciRoot,
      runNvidiaSmi: (args) =>
        args[0]?.includes("query-gpu")
          ? "0, NVIDIA RTX 2070 Super, 4096, 8192, 42, 63, 60.2, 1650\n"
          : "4200, 3800\n",
    });
    expect(ok?.gpu.vramUsedBytes).toBe(4096 * MIB);
    expect(ok?.processVram.get(4200)).toBe(3800 * MIB);

    const fail = readNvidiaGpu({
      pollTier: "active",
      pciRoot,
      runNvidiaSmi: () => {
        throw new Error("ENOENT");
      },
    });
    expect(fail).toBeNull();
  });
});
