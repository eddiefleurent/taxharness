export function formatMoneyDraft(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  if (!Number.isSafeInteger(value)) return (value / 100).toFixed(2);
  const abs = BigInt(Math.abs(value));
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${value < 0 ? "-" : ""}${whole}.${frac}`;
}

export function parseMoneyDraft(
  text: string,
  { signed = false, optional = false }: { signed?: boolean; optional?: boolean } = {},
): { ok: true; value: number | undefined } | { ok: false } {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (optional && cleaned === "") return { ok: true, value: undefined };
  if (!signed && cleaned.startsWith("-")) return { ok: false };
  if (!/^-?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(cleaned)) return { ok: false };
  const negative = cleaned.startsWith("-");
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const [whole = "", fraction = ""] = unsigned.split(".");
  const centsBig = BigInt(whole || "0") * 100n + BigInt(`${fraction}00`.slice(0, 2));
  if (centsBig > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false };
  const cents = Number(centsBig);
  return { ok: true, value: negative && cents !== 0 ? -cents : cents };
}

export function parseOptionalAge(text: string): { ok: true; value: number | undefined } | { ok: false } {
  const raw = text.trim();
  if (raw === "") return { ok: true, value: undefined };
  if (!/^\d+$/.test(raw)) return { ok: false };
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 130) return { ok: false };
  return { ok: true, value: parsed };
}
