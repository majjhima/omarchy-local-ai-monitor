// Command-line and error secret redaction utilities.

const FLAG_NAMES =
  "(?:--api[-_]?key|--hf[-_]?token|--token|--auth[-_]?token|--access[-_]?token|--password|--passwd|--secret|--bearer|-k)";

const FLAG_EQUALS_RE = new RegExp(`(${FLAG_NAMES})=([^\\s'"]+|'[^']*'|"[^"]*")`, "gi");
const FLAG_SPACE_RE = new RegExp(`(${FLAG_NAMES})\\s+([^\\s'"]+|'[^']*'|"[^"]*")`, "gi");
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const ENV_SECRET_RE =
  /\b([A-Z0-9_]*(?:API_KEY|HF_TOKEN|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD|PASSWD))=([^\s'"]+|'[^']*'|"[^"]*")/g;
const URL_CREDS_RE = /\b(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi;

export function redactCommandLine(cmd: string): string {
  if (!cmd) return "";
  let out = cmd;
  out = out.replace(URL_CREDS_RE, "$1***:***@");
  out = out.replace(FLAG_EQUALS_RE, "$1=[REDACTED]");
  out = out.replace(FLAG_SPACE_RE, "$1 [REDACTED]");
  out = out.replace(BEARER_RE, "$1 [REDACTED]");
  out = out.replace(ENV_SECRET_RE, "$1=[REDACTED]");
  return out;
}

export function redactSecretValues(text: string, secrets: readonly string[]): string {
  let out = redactCommandLine(text);
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 4 && out.includes(trimmed)) {
      out = out.split(trimmed).join("[REDACTED]");
    }
  }
  return out;
}
