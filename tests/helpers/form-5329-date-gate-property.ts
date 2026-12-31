import { expect } from "vitest";
import { sanitizeDiagnostics } from "../../src/mcp/core/sanitize.js";
import { dedupeExtractedRecords, form1099RDedupKey } from "../../src/pipeline/dedupe.js";
import { Form1099RSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { TaxYear } from "../../src/tax/core/tax-year.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "./property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

type DateSlot = "missing" | "early_year" | "on_cutoff" | "dec30" | "dec31" | "next_year";

function dateForSlot(taxYear: TaxYear, slot: DateSlot): string | undefined {
  if (slot === "missing") return undefined;
  if (slot === "early_year") return `${taxYear}-06-15`;
  if (slot === "on_cutoff") return `${taxYear}-12-29`;
  if (slot === "dec30") return `${taxYear}-12-30`;
  if (slot === "dec31") return `${taxYear}-12-31`;
  return `${taxYear + 1}-01-05`;
}

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    primaryAge: 45,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 12_000_00 }],
    ...overrides,
  };
}

export function runForm5329DateGatePropertyTests(): void {
  runProperty({
    name: "form-5329-statutory-effective-date-gates-2022-2026",
    runs: 250,
    baseSeed: 5329_2022,
    generate: (rng) => ({
      taxYear: TAX_YEARS[rng.int(0, TAX_YEARS.length - 1)]!,
      kind: (["code01_ps25_under50", "code01_ps25_blank_age", "code01_ps_age50", "code01_rule55", "code20", "code24"] as const)[
        rng.int(0, 5)
      ]!,
      slot: (["missing", "early_year", "on_cutoff", "dec30", "dec31", "next_year"] as const)[rng.int(0, 5)]!,
      grossCents: rng.int(1_000, 15_000) * 100,
      isSimple: rng.bool(),
    }),
    check: ({ taxYear, kind, slot, grossCents, isSimple }) => {
      const distributionDate = dateForSlot(taxYear, slot);
      const isPostCutoffInTaxYear = slot === "dec30" || slot === "dec31";
      const useSimple = kind === "code20" && isSimple;
      const primaryAge =
        kind === "code01_ps25_blank_age" ? undefined : kind === "code01_ps_age50" ? 50 : kind === "code01_rule55" ? 55 : 45;
      const code = kind === "code20" ? "20" : kind === "code24" ? "24" : "01";
      const formDraft = {
        id: "r-date-gate",
        payer: "Plan Custodian",
        box1GrossDistributionCents: grossCents,
        box2aTaxableAmountCents: grossCents,
        box7DistributionCode: useSimple ? "S" : "1",
        iraSepSimple: useSimple,
        earlyDistributionExceptionCode: code,
        ...(distributionDate ? { distributionDate } : {}),
        ...(kind === "code01_ps25_under50" || kind === "code01_ps25_blank_age"
          ? { isPublicSafetyEmployee: true, publicSafetyYearsOfService: 25 }
          : {}),
        ...(kind === "code01_ps_age50" ? { isPublicSafetyEmployee: true, publicSafetyYearsOfService: 10 } : {}),
      } as const;

      const parsed = TaxReturnInputSchema.parse(baseDraft({ taxYear, primaryAge, form1099Rs: [formDraft] }));
      const result = calculateReturn(parsed);
      expect(result.invariants).toEqual([]);

      let expectedExcluded = 0;
      let expectedWarningCode: string | undefined;
      let expectedCutoffText: string | undefined;

      if (kind === "code01_ps_age50" || kind === "code01_rule55") {
        expectedExcluded = grossCents;
      } else if (kind === "code01_ps25_under50" || kind === "code01_ps25_blank_age") {
        if (taxYear >= 2023 || (taxYear === 2022 && isPostCutoffInTaxYear)) {
          expectedExcluded = grossCents;
        } else {
          expectedWarningCode = "FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE";
          expectedCutoffText = "December 29, 2022";
        }
      } else if (kind === "code20") {
        if (taxYear >= 2023 || (taxYear === 2022 && isPostCutoffInTaxYear)) {
          expectedExcluded = grossCents;
        } else {
          expectedWarningCode = "FORM_5329_CODE_20_DATE_INELIGIBLE";
          expectedCutoffText = "December 29, 2022";
        }
      } else {
        if (taxYear === 2026) {
          expectedExcluded = Math.min(grossCents, 2_600_00);
        } else if (taxYear === 2025 && isPostCutoffInTaxYear) {
          expectedExcluded = Math.min(grossCents, 2_500_00);
        } else {
          expectedWarningCode = "FORM_5329_CODE_24_YEAR_INELIGIBLE";
          expectedCutoffText = "December 29, 2025";
        }
      }

      const expectedSubject = grossCents - expectedExcluded;
      const expectedPenalty = useSimple ? Math.floor(expectedSubject / 4) : Math.floor(expectedSubject / 10);
      expect(result.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(expectedExcluded);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(expectedPenalty);

      if (expectedWarningCode) {
        const warning = result.warnings.find((w) => w.code === expectedWarningCode);
        expect(warning?.message).toContain(expectedCutoffText!);
        if (slot === "missing" && ((taxYear === 2022 && kind !== "code24") || (taxYear === 2025 && kind === "code24"))) {
          expect(warning?.message).toContain("distributionDate");
          const sanitized = sanitizeDiagnostics(result.warnings, (message) => message);
          const sanitizedWarning = sanitized.find((w) => w.code === expectedWarningCode);
          expect(sanitizedWarning?.message).toContain("distributionDate");
        }
      } else {
        expect(
          result.warnings.some(
            (w) =>
              w.code === "FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE" ||
              w.code === "FORM_5329_CODE_20_DATE_INELIGIBLE" ||
              w.code === "FORM_5329_CODE_24_YEAR_INELIGIBLE",
          ),
        ).toBe(false);
      }
    },
  });

  const blankAgePs252022 = calculateReturn(
    TaxReturnInputSchema.parse(
      baseDraft({
        taxYear: 2022,
        primaryAge: undefined,
        form1099Rs: [
          {
            id: "r-ps25-blank-age",
            payer: "Fire Pension",
            box1GrossDistributionCents: 10_000_00,
            box2aTaxableAmountCents: 10_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "01",
            isPublicSafetyEmployee: true,
            publicSafetyYearsOfService: 25,
            distributionDate: "2022-06-15",
          },
        ],
      }),
    ),
  );
  expect(blankAgePs252022.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(0);
  expect(blankAgePs252022.federal.earlyDistributionPenaltyCents).toBe(1_000_00);
  expect(blankAgePs252022.warnings.some((w) => w.code === "FORM_5329_CODE_01_PUBLIC_SAFETY_DATE_INELIGIBLE")).toBe(true);

  const wrongYearCode24 = calculateReturn(
    TaxReturnInputSchema.parse(
      baseDraft({
        taxYear: 2025,
        primaryAge: 45,
        form1099Rs: [
          {
            id: "r-c24-2026-date",
            payer: "401k",
            box1GrossDistributionCents: 2_500_00,
            box2aTaxableAmountCents: 2_500_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "24",
            distributionDate: "2026-01-05",
          },
        ],
      }),
    ),
  );
  expect(wrongYearCode24.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(0);
  expect(wrongYearCode24.federal.earlyDistributionPenaltyCents).toBe(250_00);
  expect(wrongYearCode24.warnings.some((w) => w.code === "FORM_5329_CODE_24_YEAR_INELIGIBLE")).toBe(true);

  const missingDateCode24 = calculateReturn(
    TaxReturnInputSchema.parse(
      baseDraft({
        taxYear: 2025,
        primaryAge: 45,
        form1099Rs: [
          {
            id: "r-c24-missing-date",
            payer: "401k",
            box1GrossDistributionCents: 2_500_00,
            box2aTaxableAmountCents: 2_500_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "24",
          },
        ],
      }),
    ),
  );
  const sanitizedCode24 = sanitizeDiagnostics(missingDateCode24.warnings, (message) => message).find(
    (w) => w.code === "FORM_5329_CODE_24_YEAR_INELIGIBLE",
  );
  expect(sanitizedCode24?.message).toContain("distributionDate");

  expect(
    Form1099RSchema.safeParse({ id: "bad-date", payer: "Custodian", box1GrossDistributionCents: 1_000_00, distributionDate: "2022-02-30" })
      .success,
  ).toBe(false);

  const dec29 = Form1099RSchema.parse({
    id: "r-dec29",
    payer: "Custodian",
    box1GrossDistributionCents: 5_000_00,
    box7DistributionCode: "1",
    earlyDistributionExceptionCode: "20",
    distributionDate: "2022-12-29",
  });
  const dec30 = Form1099RSchema.parse({
    id: "r-dec30",
    payer: "Custodian",
    box1GrossDistributionCents: 5_000_00,
    box7DistributionCode: "1",
    earlyDistributionExceptionCode: "20",
    distributionDate: "2022-12-30",
  });
  expect(form1099RDedupKey(dec29)).not.toBe(form1099RDedupKey(dec30));
  const deduped = dedupeExtractedRecords({
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [dec29, dec30],
    form1099Necs: [],
    form1099Miscs: [],
    form3921s: [],
    form3922s: [],
    form1098s: [],
    form1099Gs: [],
    form1099Ks: [],
    formW2Gs: [],
    form1098Es: [],
    form1099Qs: [],
    form1099SAs: [],
    ssa1099s: [],
  });
  expect(deduped.form1099Rs).toHaveLength(2);
  expect(deduped.duplicatesDropped).toBe(0);
}
