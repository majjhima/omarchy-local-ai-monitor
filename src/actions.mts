import { execFileSync } from "node:child_process";
import { type EndpointConfig, isValidSystemdUnit } from "./config.mjs";
import { httpRequest } from "./providers/http.mjs";
import { llamaCppProvider } from "./providers/llama-cpp.mjs";
import type { InferenceProvider, ProviderActionResult } from "./providers/types.mjs";

const PROVIDERS: Record<string, InferenceProvider> = {
  "llama-cpp": llamaCppProvider,
};

export function getProvider(kind: string): InferenceProvider | null {
  return PROVIDERS[kind] ?? null;
}

export function readSystemdUnitState(unit: string, scope: "user" | "system"): string {
  if (!unit || !isValidSystemdUnit(unit)) return "";
  const args = scope === "user" ? ["--user", "is-active", unit] : ["is-active", unit];
  try {
    return execFileSync("systemctl", args, {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    const out = (err as { stdout?: Buffer | string }).stdout;
    if (out) {
      const txt = String(out).trim();
      if (txt) return txt;
    }
    return "inactive";
  }
}

export function runSystemdUnitOp(
  unit: string,
  scope: "user" | "system",
  op: "start" | "stop" | "restart",
): ProviderActionResult {
  if (!unit || !isValidSystemdUnit(unit)) {
    return { ok: false, message: "No valid systemd unit configured" };
  }
  const args = scope === "user" ? ["--user", op, unit] : [op, unit];
  try {
    execFileSync("systemctl", args, {
      encoding: "utf8",
      timeout: 8000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, message: `Unit ${unit}: ${op} succeeded` };
  } catch (err) {
    const stderr = (err as { stderr?: Buffer | string }).stderr;
    const msg = stderr ? String(stderr).trim() : `systemctl ${op} failed`;
    return { ok: false, message: msg.slice(0, 160) };
  }
}

export async function executeEndpointAction(opts: {
  action: string;
  endpoint: EndpointConfig;
  modelId?: string;
  serviceOp?: string;
  secrets: readonly string[];
}): Promise<ProviderActionResult> {
  const provider = getProvider(opts.endpoint.kind);
  if (!provider) return { ok: false, message: `Unsupported provider: ${opts.endpoint.kind}` };

  const ctx = {
    nowMs: Date.now(),
    secrets: opts.secrets,
    request: httpRequest,
  };

  if (opts.action === "load") {
    return provider.loadModel(opts.endpoint, opts.modelId ?? "", ctx);
  }
  if (opts.action === "unload") {
    return provider.unloadModel(opts.endpoint, opts.modelId ?? "", ctx);
  }
  if (opts.action === "free-memory") {
    const unloadRes = await provider.unloadModel(opts.endpoint, "", ctx);
    if (opts.endpoint.isLocal && opts.endpoint.systemdUnit) {
      const stopRes = runSystemdUnitOp(
        opts.endpoint.systemdUnit,
        opts.endpoint.systemdScope,
        "stop",
      );
      if (stopRes.ok) {
        return { ok: true, message: `Stopped ${opts.endpoint.systemdUnit} and freed memory` };
      }
      return unloadRes.ok ? unloadRes : stopRes;
    }
    return unloadRes;
  }
  if (opts.action === "service") {
    if (!opts.endpoint.isLocal) {
      return { ok: false, message: "Service controls are only available for local endpoints" };
    }
    const op = opts.serviceOp;
    if (op !== "start" && op !== "stop" && op !== "restart") {
      return { ok: false, message: "Invalid service operation" };
    }
    return runSystemdUnitOp(opts.endpoint.systemdUnit, opts.endpoint.systemdScope, op);
  }

  return { ok: false, message: `Unknown action: ${opts.action}` };
}
