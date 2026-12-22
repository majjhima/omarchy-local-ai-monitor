import { describe, expect, it } from "vitest";
import { defaultPluginConfig } from "../src/config.mjs";
import { redactCommandLine, redactSecretValues } from "../src/hardware/redact.mjs";
import {
  computeCpuPercent,
  parseMeminfo,
  parseProcStatCpu,
  parseProcStatus,
  type RawProcessInfo,
  rollupAndClassifyAiProcesses,
} from "../src/hardware/system.mjs";

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;
const KIB = 1024;

describe("meminfo, cpu stat, and RssAnon parsing", () => {
  it("extracts RssAnon separately from large mmap RssFile in /proc/<pid>/status", () => {
    const statusText = [
      "Name:\tllama",
      "Pid:\t198904",
      "PPid:\t43149",
      "Uid:\t1000\t1000\t1000\t1000",
      "VmRSS:\t108500000 kB",
      "RssAnon:\t465836 kB",
      "RssFile:\t108034164 kB",
    ].join("\n");

    const parsed = parseProcStatus(statusText);
    expect(parsed?.rssAnonBytes).toBe(465836 * KIB);
    expect(parsed?.rssFileBytes).toBe(108034164 * KIB);
    expect(parsed?.vmRssBytes).toBe(108500000 * KIB);
  });

  it("parses /proc/meminfo and computes /proc/stat CPU utilization delta", () => {
    const mem = parseMeminfo(
      [
        "MemTotal:       197132288 kB",
        "MemAvailable:    36700160 kB",
        "SwapTotal:       16777216 kB",
        "SwapFree:        16672384 kB",
      ].join("\n"),
    );
    expect(mem.memTotalBytes).toBe(197132288 * KIB);
    expect(mem.memAvailableBytes).toBe(36700160 * KIB);
    expect(mem.memUsedBytes).toBe((197132288 - 36700160) * KIB);
    expect(mem.swapUsedBytes).toBe((16777216 - 16672384) * KIB);

    const s1 = parseProcStatCpu("cpu  1000 0 500 8500 0 0 0 0 0 0\n", 1000);
    const s2 = parseProcStatCpu("cpu  1250 0 550 9200 0 0 0 0 0 0\n", 2000);
    expect(computeCpuPercent(s1, s2)).toBe(30);
  });
});

describe("child-PID rollup, stray AI discovery, and secret redaction", () => {
  it("rolls up llama serve-child into parent router and surfaces stray AI processes", () => {
    const cfg = defaultPluginConfig();
    const procs: RawProcessInfo[] = [
      {
        pid: 43149,
        ppid: 1,
        name: "llama",
        command: "llama service run --host 127.0.0.1 --port 9931 --api-key super-secret-key",
        vramBytes: 0,
        gttBytes: 0,
        rssAnonBytes: 24 * MIB,
        vmRssBytes: 60 * MIB,
      },
      {
        pid: 198904,
        ppid: 43149,
        name: "llama",
        command: "llama serve-child --port 54487 --alias model-a --hf-token hf_abc123456",
        vramBytes: 30 * MIB,
        gttBytes: 159 * GIB,
        rssAnonBytes: 455 * MIB,
        vmRssBytes: 103 * GIB,
      },
      {
        pid: 70001,
        ppid: 1,
        name: "whisper-server",
        command: "whisper-server --model large-v3.bin --port 8178",
        vramBytes: 16 * MIB,
        gttBytes: 1500 * MIB,
        rssAnonBytes: 200 * MIB,
        vmRssBytes: 600 * MIB,
      },
      {
        pid: 1200,
        ppid: 1,
        name: "Hyprland",
        command: "Hyprland",
        vramBytes: 350 * MIB,
        gttBytes: 200 * MIB,
        rssAnonBytes: 120 * MIB,
        vmRssBytes: 250 * MIB,
      },
      {
        pid: 1201,
        ppid: 1,
        name: "desktop-app",
        command: "desktop-app --type=gpu-process --ozone-platform=wayland",
        vramBytes: 90 * MIB,
        gttBytes: 40 * MIB,
        rssAnonBytes: 60 * MIB,
        vmRssBytes: 110 * MIB,
      },
    ];

    const res = rollupAndClassifyAiProcesses(procs, cfg.endpoints, 64, ["super-secret-key"]);
    expect(res.processes).toHaveLength(2);

    const router = res.processes[0];
    expect(router?.pid).toBe(43149);
    expect(router?.endpointId).toBe("local");
    expect(router?.isStray).toBe(false);
    expect(router?.childCount).toBe(1);
    expect(router?.childPids).toEqual([198904]);
    expect(router?.vramBytes).toBe(30 * MIB);
    expect(router?.gttBytes).toBe(159 * GIB);
    expect(router?.rssAnonBytes).toBe((24 + 455) * MIB);
    expect(router?.command).not.toContain("super-secret-key");
    expect(router?.command).toContain("[REDACTED]");

    const stray = res.processes[1];
    expect(stray?.pid).toBe(70001);
    expect(stray?.isStray).toBe(true);
    expect(stray?.kind).toBe("audio");

    // Hyprland excluded from AI accounting
    expect(res.totalAiVramBytes).toBe((30 + 16) * MIB);
    expect(res.totalAiRssAnonBytes).toBe((24 + 455 + 200) * MIB);
  });

  it("redacts flags, bearer tokens, inline env secrets, and URL credentials", () => {
    const raw =
      "HF_TOKEN=hf_12345 llama-server --api-key=mykey123 --hf-token tok_999 -k shortkey https://alice:pw123@example.test/v1 Bearer eyJhbGciOiJIUzI1NiJ9";
    const redacted = redactSecretValues(raw, ["extraSecret99"]);
    expect(redacted).not.toContain("hf_12345");
    expect(redacted).not.toContain("mykey123");
    expect(redacted).not.toContain("tok_999");
    expect(redacted).not.toContain("shortkey");
    expect(redacted).not.toContain("pw123");
    expect(redacted).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(redactCommandLine("llama --port 9931")).toBe("llama --port 9931");
  });
});
