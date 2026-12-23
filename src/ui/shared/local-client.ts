function withHeaders(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  headers.set("X-TaxHarness-Request", "1");
  return { credentials: "same-origin", ...init, headers };
}

export async function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(input, withHeaders(init));
  return response;
}

export function postJson(input: string, body: unknown, send: typeof apiFetch = apiFetch, signal?: AbortSignal): Promise<Response> {
  return send(input, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

export async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function extractErrorCode(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  try {
    const error = Object.hasOwn(body, "error") && "error" in body ? body.error : undefined;
    return typeof error === "string" && error.length > 0 ? error : undefined;
  } catch {
    return undefined;
  }
}

function extractErrorMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body) || !Object.hasOwn(body, "message") || !("message" in body))
    return undefined;
  const message = body.message;
  return typeof message === "string" && message.length > 0 && message.length <= 400 ? message : undefined;
}

export async function readErrorDetail(response: Response): Promise<{ code: string | undefined; message: string | undefined }> {
  const body = await readJsonBody(response);
  return { code: extractErrorCode(body), message: extractErrorMessage(body) };
}

export async function readErrorCode(response: Response): Promise<string | undefined> {
  return extractErrorCode(await readJsonBody(response));
}

export async function formatApiError(response: Response, messages: Readonly<Record<string, string>>, fallback: string): Promise<string> {
  const code = await readErrorCode(response);
  const message = code && Object.hasOwn(messages, code) ? messages[code] : undefined;
  return message ?? fallback;
}

const EVENTS_REOPEN_MS = 5_000;

function parseEventData(raw: unknown): unknown {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function subscribeEvents(path: string, onData: (data: unknown) => void): () => void {
  if (typeof EventSource === "undefined") return () => undefined;
  let source: EventSource | null = null;
  let reopen: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(reopen);
    source?.close();
    source = null;
  };
  const open = () => {
    close();
    if (document.visibilityState === "hidden") return;
    const current = new EventSource(path);
    source = current;
    current.onmessage = (event) => onData(parseEventData(event.data));
    current.onerror = () => {
      if (source === current && current.readyState === 2) reopen = setTimeout(open, EVENTS_REOPEN_MS);
    };
  };
  document.addEventListener("visibilitychange", open);
  open();
  return () => {
    document.removeEventListener("visibilitychange", open);
    close();
  };
}
