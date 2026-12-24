import { execFileSync } from "node:child_process";
import { isValidSystemdUnit } from "./config.mjs";
import { httpRequest } from "./providers/http.mjs";
import { llamaCppProvider } from "./providers/llama-cpp.mjs";
const PROVIDERS = {
    "llama-cpp": llamaCppProvider,
};
export function getProvider(kind) {
    return PROVIDERS[kind] ?? null;
}
export function parseSystemdShowOutput(output) {
    const lines = output.split(/\r?\n/);
    const loadState = (lines[0] ?? "").trim();
    const activeState = (lines[1] ?? "").trim();
    const installed = loadState === "loaded";
    return {
        installed,
        activeState: installed ? activeState || "inactive" : "",
    };
}
export function readSystemdUnitInfo(unit, scope) {
    if (!unit || !isValidSystemdUnit(unit))
        return { installed: false, activeState: "" };
    const args = scope === "user"
        ? ["--user", "show", "-p", "LoadState", "-p", "ActiveState", "--value", unit]
        : ["show", "-p", "LoadState", "-p", "ActiveState", "--value", unit];
    try {
        const out = execFileSync("systemctl", args, {
            encoding: "utf8",
            timeout: 1500,
            stdio: ["ignore", "pipe", "pipe"],
        });
        return parseSystemdShowOutput(out);
    }
    catch {
        return { installed: false, activeState: "" };
    }
}
export function readSystemdUnitState(unit, scope) {
    return readSystemdUnitInfo(unit, scope).activeState;
}
export function runSystemdUnitOp(unit, scope, op) {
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
    }
    catch (err) {
        const stderr = err.stderr;
        const msg = stderr ? String(stderr).trim() : `systemctl ${op} failed`;
        return { ok: false, message: msg.slice(0, 160) };
    }
}
export async function executeEndpointAction(opts) {
    const provider = getProvider(opts.endpoint.kind);
    if (!provider)
        return { ok: false, message: `Unsupported provider: ${opts.endpoint.kind}` };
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
            const stopRes = runSystemdUnitOp(opts.endpoint.systemdUnit, opts.endpoint.systemdScope, "stop");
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
        if (!readSystemdUnitInfo(opts.endpoint.systemdUnit, opts.endpoint.systemdScope).installed) {
            return { ok: false, message: "Systemd unit is not installed" };
        }
        return runSystemdUnitOp(opts.endpoint.systemdUnit, opts.endpoint.systemdScope, op);
    }
    return { ok: false, message: `Unknown action: ${opts.action}` };
}
