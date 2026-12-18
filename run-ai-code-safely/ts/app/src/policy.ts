// Validates a POST /run body before anything touches Render. Everything the guest gets (code, files,
// egress rules, time) passes through here, so the limits live in one place and are easy to audit.
import type { SandboxNetworkPolicy } from "@renderinc/sdk";

export const LANGUAGES = ["python"] as const;
export const MAX_CODE_BYTES = 64 * 1024;
export const MAX_FILES = 8;
export const MAX_FILES_TOTAL_BYTES = 1024 * 1024;
export const MAX_FILE_NAME_LENGTH = 128;
export const MAX_ALLOW_HOSTS = 10;
export const MIN_TIMEOUT_SECONDS = 1;
export const MAX_TIMEOUT_SECONDS = 60;
export const DEFAULT_TIMEOUT_SECONDS = 10;

export type Egress = "deny-all" | { allow: string[] };
export type InputFile = { path: string; content: string };

export type RunRequest = {
  language: (typeof LANGUAGES)[number];
  code: string;
  /** Placed at /in/<path> in the sandbox. */
  files: InputFile[];
  egress: Egress;
  timeoutSeconds: number;
};

/** A bad request. The server turns it into a 400 with this message. */
export class ValidationError extends Error {}

const KEYS = new Set(["language", "code", "files", "egress", "timeoutSeconds"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

export function parseRunRequest(body: unknown): RunRequest {
  if (!isObject(body)) throw new ValidationError("body must be a JSON object");
  // Unknown fields are rejected rather than ignored: a typo like "timeout" would otherwise run with
  // the default and look like it worked.
  for (const key of Object.keys(body)) {
    if (!KEYS.has(key)) throw new ValidationError(`unknown field "${key}"`);
  }

  const { language, code } = body;
  if (!LANGUAGES.includes(language as RunRequest["language"])) {
    throw new ValidationError(`language must be one of: ${LANGUAGES.join(", ")}`);
  }
  if (typeof code !== "string" || code.length === 0) throw new ValidationError("code must be a non-empty string");
  if (bytes(code) > MAX_CODE_BYTES) throw new ValidationError(`code must be at most ${MAX_CODE_BYTES} bytes`);

  return {
    language: language as RunRequest["language"],
    code,
    files: parseFiles(body.files),
    egress: parseEgress(body.egress),
    timeoutSeconds: parseTimeout(body.timeoutSeconds),
  };
}

function parseFiles(files: unknown): InputFile[] {
  if (files === undefined) return [];
  if (!Array.isArray(files)) throw new ValidationError("files must be an array of { path, content }");
  if (files.length > MAX_FILES) throw new ValidationError(`files can hold at most ${MAX_FILES} entries`);
  const seen = new Set<string>();
  let total = 0;
  return files.map((file, i) => {
    if (!isObject(file) || typeof file.path !== "string" || typeof file.content !== "string") {
      throw new ValidationError(`files[${i}] must be { path: string, content: string }`);
    }
    checkFileName(file.path, i);
    if (seen.has(file.path)) throw new ValidationError(`files[${i}].path "${file.path}" is listed twice`);
    seen.add(file.path);
    total += bytes(file.content);
    if (total > MAX_FILES_TOTAL_BYTES) {
      throw new ValidationError(`files must total at most ${MAX_FILES_TOTAL_BYTES} bytes`);
    }
    return { path: file.path, content: file.content };
  });
}

/**
 * A plain file name, like `input.csv`: no slashes, so no absolute paths, no `..` and no way to
 * write outside /in/. The name goes into a shell-free API call, but keeping it boring also keeps it
 * safe to show in logs and error messages.
 */
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

function checkFileName(path: string, i: number): void {
  if (path.length > MAX_FILE_NAME_LENGTH || !FILE_NAME.test(path) || path.includes("..")) {
    throw new ValidationError(
      `files[${i}].path must be a plain file name like "input.csv" ` +
        `(letters, digits, ".", "_", "-"; no "/" or ".."; at most ${MAX_FILE_NAME_LENGTH} characters)`,
    );
  }
}

function parseEgress(egress: unknown): Egress {
  if (egress === undefined || egress === "deny-all") return "deny-all";
  if (!isObject(egress) || !Array.isArray(egress.allow) || Object.keys(egress).length !== 1) {
    throw new ValidationError('egress must be "deny-all" or { "allow": ["host", ...] }');
  }
  const allow = egress.allow;
  if (allow.length === 0) throw new ValidationError('egress.allow is empty; use "deny-all" to block everything');
  if (allow.length > MAX_ALLOW_HOSTS)
    throw new ValidationError(`egress.allow can hold at most ${MAX_ALLOW_HOSTS} hosts`);
  const seen = new Set<string>();
  for (const host of allow) {
    checkHost(host);
    if (seen.has(host)) throw new ValidationError(`egress.allow lists "${host}" twice`);
    seen.add(host);
  }
  return { allow: allow as string[] };
}

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A bare hostname (`pypi.org`) or a leftmost wildcard (`*.githubusercontent.com`). No scheme, port
 * or path: the policy matches hostnames only, and the API admits HTTPS by default. Lowercase only,
 * so what you allow is exactly what the API matches. At least two labels, and the last one isn't
 * numeric, which rules out `*`, `*.com`, `localhost` and IP addresses.
 */
export function checkHost(host: unknown): void {
  if (typeof host !== "string") throw new ValidationError("egress.allow entries must be strings");
  const fail = (why: string) => {
    throw new ValidationError(`egress.allow host "${host}" is invalid: ${why}`);
  };
  if (/[:/]/.test(host)) fail("use a bare hostname, without a scheme, port or path");
  if (host.length > 253) fail("longer than 253 characters");
  const labels = host.split(".");
  const [first, ...rest] = labels;
  const named = first === "*" ? rest : labels;
  if (host.includes("*") && (first !== "*" || rest.some((label) => label.includes("*")))) {
    fail('a wildcard is only allowed as the whole leftmost label, like "*.example.com"');
  }
  if (named.length < 2) fail(first === "*" ? "a wildcard needs a domain under it, like *.example.com" : "not a domain");
  for (const label of named) {
    if (!LABEL.test(label)) fail("labels are lowercase letters, digits and inner hyphens, 1 to 63 characters each");
  }
  if (/^[0-9]+$/.test(named.at(-1) ?? "")) fail("IP addresses aren't allowed; use a hostname");
}

/** The SDK's network policy for an egress setting. */
export function networkPolicy(egress: Egress): SandboxNetworkPolicy {
  if (egress === "deny-all") return { type: "deny-all" };
  return { type: "allow-list", rules: egress.allow.map((domain) => ({ domain, protocol: "https" })) };
}

function parseTimeout(value: unknown): number {
  if (value === undefined) return DEFAULT_TIMEOUT_SECONDS;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < MIN_TIMEOUT_SECONDS ||
    value > MAX_TIMEOUT_SECONDS
  ) {
    throw new ValidationError(
      `timeoutSeconds must be a whole number from ${MIN_TIMEOUT_SECONDS} to ${MAX_TIMEOUT_SECONDS}`,
    );
  }
  return value;
}
