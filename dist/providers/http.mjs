import http from "node:http";
import https from "node:https";
import { redactSecretValues } from "../hardware/redact.mjs";
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 3500;
export function httpRequest(opts) {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    const secrets = opts.secrets ?? [];
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = new URL(opts.url);
        }
        catch {
            reject(new Error("Invalid request URL"));
            return;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            reject(new Error("Unsupported protocol"));
            return;
        }
        const transport = parsed.protocol === "https:" ? https : http;
        const headers = {
            Accept: "application/json, text/plain;q=0.9",
            ...(opts.headers ?? {}),
        };
        if (opts.body !== undefined) {
            headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
            headers["Content-Length"] = String(Buffer.byteLength(opts.body, "utf8"));
        }
        let settled = false;
        const fail = (err) => {
            if (settled)
                return;
            settled = true;
            reject(new Error(redactSecretValues(err.message, secrets)));
        };
        const req = transport.request(parsed, {
            method: opts.method,
            headers,
            timeout: timeoutMs,
        }, (res) => {
            const status = res.statusCode ?? 0;
            // Never follow redirects so Authorization headers cannot be forwarded
            if (status >= 300 && status < 400) {
                res.resume();
                req.destroy();
                fail(new Error(`Redirect refused (HTTP ${status})`));
                return;
            }
            const chunks = [];
            let total = 0;
            res.on("data", (chunk) => {
                total += chunk.length;
                if (total > maxBytes) {
                    res.destroy();
                    req.destroy();
                    fail(new Error(`Response exceeded ${maxBytes} byte cap`));
                    return;
                }
                chunks.push(chunk);
            });
            res.on("end", () => {
                if (settled)
                    return;
                settled = true;
                resolve({
                    status,
                    body: Buffer.concat(chunks).toString("utf8"),
                });
            });
            res.on("error", (err) => fail(err));
        });
        req.on("timeout", () => {
            req.destroy();
            fail(new Error(`Request timed out after ${timeoutMs}ms`));
        });
        req.on("error", (err) => fail(err));
        if (opts.body !== undefined) {
            req.write(opts.body);
        }
        req.end();
    });
}
