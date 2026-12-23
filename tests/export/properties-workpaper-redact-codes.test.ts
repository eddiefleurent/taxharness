import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildWorkpaperBundle } from "../../src/export/workpaper/workpaper-bundle.js";
import { isReturnInputRedacted, redactReturnInput } from "../../src/export/workpaper/workpaper-redact.js";
import { verifyWorkpaperBundle } from "../../src/export/workpaper/workpaper-verify.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

type WageCodes = Pick<NonNullable<TaxReturnInputDraft["w2s"]>[number], "box12" | "box14Items">;

const base = { taxYear: 2025, filingStatus: "single", roundingMode: "cents" } as const;
const wageReturn = (codes: WageCodes): TaxReturnInputDraft => ({
  ...base,
  state: "NY",
  w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 900_000, ...codes }],
});
const pensionReturn = (box7DistributionCode: string): TaxReturnInputDraft => ({
  ...base,
  state: "none",
  form1099Rs: [{ id: "r", payer: "Plan", box1GrossDistributionCents: 1_000_000, box7DistributionCode }],
});

function redactedBundle(draft: TaxReturnInputDraft): string {
  const built = buildWorkpaperBundle(draft, { mode: "redacted" });
  if (!built.ok) throw new Error(built.error);
  expect(verifyWorkpaperBundle(built.zip).ok).toBe(true);
  return JSON.stringify(redactReturnInput(TaxReturnInputSchema.parse(draft)).value);
}

describe("redacted workpaper codes", () => {
  it("Property: free-text box 12, box 14, and box 7 codes leave a redacted bundle that passes verification", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^ZQ[A-Z]{6,12}$/), (secret) => {
        expect(redactedBundle(wageReturn({ box12: [{ code: secret, amountCents: 100 }] }))).not.toContain(secret);
        expect(redactedBundle(wageReturn({ box14Items: [{ code: secret, amountCents: 100 }] }))).not.toContain(secret);
        expect(redactedBundle(pensionReturn(secret))).not.toContain(secret);
      }),
      { numRuns: 10 },
    );
  });

  it("keeps every New York taxable box 14 spelling so the redacted bundle still reproduces the return", () => {
    for (const code of [
      "414H",
      "414(h)",
      "414(h) SUB",
      "IRC125S",
      "NYC125",
      "NYC IRC 125",
      "NYC125 TAXABLE",
      "NY414",
      "NY 414(h)",
      "125",
      "SDI/414H",
    ]) {
      expect(redactedBundle(wageReturn({ box14Items: [{ code, amountCents: 100_000 }] }))).toContain(JSON.stringify(code));
    }
  });

  it("drops private text attached to a New York taxable box 14 code without changing the calculation", () => {
    for (const code of ["Jane Roe/414H", "NYC125 TAXABLE JANE ROE"]) {
      expect(redactedBundle(wageReturn({ box14Items: [{ code, amountCents: 100_000 }] }))).not.toMatch(/roe/i);
    }
  });

  it("does not let non-Latin text ride along with an allowlisted box 14 code", () => {
    const raw = { w2s: [{ box14Items: [{ code: "SDI 山田太郎" }] }] };
    expect(isReturnInputRedacted(raw)).toBe(false);
    const { value } = redactReturnInput(raw);
    expect(JSON.stringify(value)).not.toContain("山田");
    expect(isReturnInputRedacted(value)).toBe(true);
  });

  it("keeps IRS code vocabularies intact", () => {
    const box12 = "A B C D E F G H J K L M N P Q R S T V W Y Z AA BB DD EE FF GG HH II".split(" ").map((code) => ({ code }));
    const form1099Rs = ["7", "G", "1B", "4G", "7Y", "Y4", "1 B", "1,B", "8/1", "PJ"].map((box7DistributionCode) => ({
      box7DistributionCode,
    }));
    const endingHoldings = [..."ABCDEFGH"].map((code) => ({ code }));
    const safe = { w2s: [{ box12 }], form1099Rs, opportunityZones: { endingHoldings } };
    expect(redactReturnInput(safe).value).toEqual(safe);
    expect(isReturnInputRedacted(safe)).toBe(true);
  });
});
