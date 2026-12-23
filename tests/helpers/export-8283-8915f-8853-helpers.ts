import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export { fillAndReadback, HAS_TEMPLATES, loadTemplate } from "./supporting-pdf-readback.js";

export const dollars = (value: number): number => value * 100;

export function parseUsdCents(raw: string | undefined): bigint {
  if (!raw || raw.trim() === "") return 0n;
  const trimmed = raw.trim();
  const negative = trimmed.startsWith("-") || (trimmed.startsWith("(") && trimmed.endsWith(")"));
  const body = trimmed.replace(/[()$,\s-]/g, "");
  const [whole, frac = ""] = body.split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt(frac.padEnd(2, "0").slice(0, 2));
  return negative ? -cents : cents;
}

export function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: dollars(140_000), box2FedWithheldCents: dollars(28_000) }],
    ...overrides,
  };
}
