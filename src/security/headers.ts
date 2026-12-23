import type { Context, ErrorHandler, MiddlewareHandler } from "hono";

const BASE_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "no-referrer"],
  ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
  ["Cross-Origin-Opener-Policy", "same-origin"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
];

const API_HEADERS: ReadonlyArray<readonly [string, string]> = [["Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"]];

const WORKBENCH_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: http://127.0.0.1:* http://localhost:*; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const HSTS = "max-age=31536000; includeSubDomains";

function parseRequestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

export function decodePathname(pathname: string): string | null {
  try {
    const decoded = decodeURIComponent(pathname);
    return decoded.includes("\0") ? null : decoded;
  } catch {
    return null;
  }
}

function isApiPath(url: URL | null): boolean {
  if (url === null) return true;
  const pathname = decodePathname(url.pathname);
  if (pathname === null) return true;
  return (
    pathname === "/health" || pathname === "/api" || pathname.startsWith("/api/") || pathname === "/mcp" || pathname.startsWith("/mcp/")
  );
}

function headersFor(request: Request, response: Response): Array<readonly [string, string]> {
  const url = parseRequestUrl(request);
  const entries = [...BASE_HEADERS];
  if (url?.protocol === "https:") entries.push(["Strict-Transport-Security", HSTS]);
  if (isApiPath(url)) {
    const noTransform = response.headers
      .get("Cache-Control")
      ?.split(",")
      .some((value) => value.trim() === "no-transform");
    entries.push(...API_HEADERS, ["Cache-Control", noTransform ? "no-store, no-transform" : "no-store"]);
  } else {
    entries.push(["Content-Security-Policy", WORKBENCH_CSP]);
  }
  return entries;
}

export function applySecurityHeaders(response: Response, request: Request): Response {
  const entries = headersFor(request, response);
  try {
    for (const [name, value] of entries) response.headers.set(name, value);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    for (const [name, value] of entries) copy.headers.set(name, value);
    return copy;
  }
}

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  c.res = applySecurityHeaders(c.res, c.req.raw);
};

export const genericErrorHandler: ErrorHandler = (error: unknown, c: Context) => {
  console.error("unhandled_error", error instanceof Error ? error.name : "unknown");
  const response = Response.json({ error: "internal_error" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  return applySecurityHeaders(response, c.req.raw);
};
