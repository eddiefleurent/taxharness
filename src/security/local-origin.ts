import { isLoopbackUrl } from "./loopback.js";

const CSRF_HEADER = "x-taxharness-request";

const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function forbidden(error: string): Response {
  return Response.json({ error }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function matchesExpectedPort(raw: string, expectedPort: number | undefined): boolean {
  if (expectedPort === undefined) return true;
  const parsed = parseUrl(raw);
  if (!parsed) return false;
  const effectivePort = parsed.port !== "" ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  return effectivePort === expectedPort;
}

export function localHostGuard(request: Request, expectedPort?: number): Response | null {
  const host = request.headers.get("host");
  if (!host || /[/?#@\\\s]/.test(host)) return forbidden("local_host_forbidden");
  const candidate = `http://${host}`;
  if (!isLoopbackUrl(candidate) || !matchesExpectedPort(candidate, expectedPort)) return forbidden("local_host_forbidden");
  return null;
}

export function localApiGuard(request: Request, expectedPort?: number): Response | null {
  const blockedHost = localHostGuard(request, expectedPort);
  if (blockedHost) return blockedHost;
  const origin = request.headers.get("origin");
  if (origin !== null && (!isLoopbackUrl(origin) || !matchesExpectedPort(origin, expectedPort))) {
    return forbidden("local_origin_forbidden");
  }
  if (MUTATING_METHODS.has(request.method.toUpperCase()) && request.headers.get(CSRF_HEADER) !== "1") {
    return forbidden("csrf_header_required");
  }
  return null;
}
