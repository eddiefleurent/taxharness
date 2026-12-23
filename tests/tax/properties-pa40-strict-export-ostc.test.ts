import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import { mapPa40Fields, PA_40_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import type { OfficialStateTemplates } from "../../src/export/states/state-acroform-registry.js";
import { otherStateCreditCentsOf } from "../../src/export/states/state-field-map-kit.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const hasRealAssets =
  (["f1040", "f1040sb", "f1040sd", "f8949"] as const).every((k) => existsSync(resolve(FORMS_DIR, `${k}.pdf`))) &&
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS.every((k) => existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));

function loadTemplates(): OfficialIrsTemplates {
  const stateTemplates: OfficialStateTemplates = {};
  for (const k of OFFICIAL_STATE_FORM_TEMPLATE_KEYS) {
    stateTemplates[k] = readFileSync(resolve(FORMS_DIR, "states", `${k}.pdf`));
  }
  return {
    f1040: readFileSync(resolve(FORMS_DIR, "f1040.pdf")),
    f1040sb: readFileSync(resolve(FORMS_DIR, "f1040sb.pdf")),
    f1040sd: readFileSync(resolve(FORMS_DIR, "f1040sd.pdf")),
    f8949: readFileSync(resolve(FORMS_DIR, "f8949.pdf")),
    stateTemplates,
  };
}

function paDraft(otherState: FilingStateCode | undefined, wagesCents: number, sourceCents: number): TaxReturnInputDraft {
  const w2s = [
    {
      id: "w1",
      owner: "primary" as const,
      employer: "Acme Corp",
      box1WagesCents: wagesCents,
      box2FedWithheldCents: Math.round(wagesCents * 0.18),
      state: "PA",
      box16StateWagesCents: wagesCents - sourceCents,
      box17StateWithheldCents: Math.round((wagesCents - sourceCents) * 0.0307),
    },
    ...(otherState
      ? [
          {
            id: "w2",
            owner: "primary" as const,
            employer: "Other State Co",
            box1WagesCents: 0,
            box2FedWithheldCents: 0,
            state: otherState,
            box16StateWagesCents: sourceCents,
            box17StateWithheldCents: Math.round(sourceCents * 0.04),
          },
        ]
      : []),
  ];
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "PA",
    roundingMode: "wholeDollar",
    w2s,
    ...(otherState
      ? {
          partYearStates: [
            { state: "PA" as const, residency: "full_year" as const },
            { state: otherState, residency: "nonresident" as const, stateSourceIncomeCents: sourceCents },
          ],
        }
      : {}),
  };
}

async function pa40Values(pdf: Uint8Array): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) {
    if (field instanceof PDFTextField && field.getName().startsWith("pa_40.")) values[field.getName().slice(6)] = field.getText() ?? "";
  }
  return values;
}

const dollars = (text: string | undefined): number => Number(text === undefined || text === "" ? "0" : text);
const whole = (cents: number): number => Math.round(cents / 100);
const flatTax = (taxableCents: number): number => Math.round((whole(taxableCents) * 307) / 10_000);

function paOf(draft: TaxReturnInputDraft): {
  input: TaxReturnInputDraft;
  s: StateReturnResult;
  result: ReturnType<typeof calculateReturn>;
} {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const s = result.stateReturns?.find((row) => row.code === "PA") ?? result.state;
  if (s?.code !== "PA") throw new Error("missing PA return");
  return { input, s, result };
}

const SCENARIOS = [
  { name: "partial OSTC", other: "NY", wages: 120_000_00, source: 30_000_00, expect: "partial" },
  { name: "positive OSTC", other: "CA", wages: 90_000_00, source: 60_000_00, expect: "partial" },
  { name: "OSTC covers all PA tax", other: "CA", wages: 400_000_00, source: 400_000_00, expect: "full" },
  { name: "zero OSTC", other: undefined, wages: 90_000_00, source: 0, expect: "none" },
] as const;

describe.skipIf(!hasRealAssets)("PA-40 strict PDF export with other-state tax credit", () => {
  for (const sc of SCENARIOS) {
    it(`${sc.name}: strict export reconciles and Line 12 is gross`, async () => {
      const { input, s, result } = paOf(paDraft(sc.other, sc.wages, sc.source));
      const ostc = otherStateCreditCentsOf(s);
      if (sc.expect === "none") expect(ostc).toBe(0);
      else expect(ostc).toBeGreaterThan(0);
      if (sc.expect === "full") expect(s.totalTaxCents).toBe(0);
      if (sc.expect === "partial") expect(s.totalTaxCents).toBeGreaterThan(0);

      const mapped = mapPa40Fields(input, s, result);
      const F = PA_40_FIELDS;
      const filled = await fillOfficialIrsForms(input, result, loadTemplates(), { strict: true, flatten: false });
      expect(filled.stateExports?.find((e) => e.code === "PA")?.tier).toBe("official");
      const values = await pa40Values(filled.pdf);
      for (const [name, expected] of Object.entries(mapped.text)) expect(values[name], `pa_40.${name}`).toBe(expected);

      const gross = flatTax(s.taxableIncomeCents);
      expect(dollars(values[F.taxLiability])).toBe(gross);
      expect(dollars(values[F.residentCredit])).toBe(whole(ostc));
      const payments = sumSafeCents([
        whole(s.withholdingCents),
        whole(s.estimatedPaymentsCents),
        whole(s.refundableCreditsCents ?? 0),
        whole(ostc),
      ]);
      expect(dollars(values[F.totalPayments])).toBe(payments);
      expect(dollars(values[F.taxDue])).toBe(Math.max(0, gross - payments));
      expect(dollars(values[F.overpayment])).toBe(Math.max(0, payments - gross));
      expect(dollars(values[F.totalDue])).toBe(dollars(values[F.taxDue]));
      expect(dollars(values[F.refund])).toBe(dollars(values[F.overpayment]));
      expect(whole(s.amountOwedCents)).toBe(dollars(values[F.taxDue]));
      expect(whole(s.refundCents)).toBe(dollars(values[F.overpayment]));
    }, 60_000);
  }

  it("flattened strict export also succeeds with positive OSTC", async () => {
    const { input, result } = paOf(paDraft("NY", 120_000_00, 30_000_00));
    const filled = await fillOfficialIrsForms(input, result, loadTemplates(), { strict: true, flatten: true });
    expect(filled.stateExports?.find((e) => e.code === "PA")?.tier).toBe("official");
  }, 60_000);

  it("part-year PA return with OSTC passes strict export and keeps balance identity", async () => {
    const base = paDraft("NY", 120_000_00, 60_000_00);
    const draft: TaxReturnInputDraft = {
      ...base,
      partYearStates: [
        {
          state: "PA",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-09-30",
          residentDays: 273,
          apportionmentRatio: 0.75,
        },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 60_000_00 },
      ],
    };
    const { input, s, result } = paOf(draft);
    const ostc = otherStateCreditCentsOf(s);
    expect(ostc).toBeGreaterThan(0);
    const filled = await fillOfficialIrsForms(input, result, loadTemplates(), { strict: true, flatten: false });
    const values = await pa40Values(filled.pdf);
    const F = PA_40_FIELDS;
    expect(dollars(values[F.residentCredit])).toBe(whole(ostc));
    const gross = dollars(values[F.taxLiability]);
    const payments = dollars(values[F.totalPayments]);
    expect(whole(s.amountOwedCents)).toBe(Math.max(0, gross - payments));
    expect(whole(s.refundCents)).toBe(Math.max(0, payments - gross));
  }, 60_000);
});
