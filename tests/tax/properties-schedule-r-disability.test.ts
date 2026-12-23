import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { supportingTransferPairs } from "../../src/export/reconcile/runtime-reconcile-transfer.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040ManualSteps } from "../../src/tax/family-filing-readiness.js";
import { individualBreakAmounts, scheduleThreeCreditsCents } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const disability = (cents: number, owner: "primary" | "spouse" = "primary") => ({
  id: `disability-${owner}`,
  payer: "Employer plan",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: "3",
  disabilityBeforeMinimumRetirementAge: true,
});

const wages = (cents: number, owner: "primary" | "spouse" = "primary") => ({
  id: `w2-${owner}`,
  employer: "Synthetic",
  owner,
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});

const run = (extra: Record<string, unknown>) =>
  calculateReturn({ taxYear: 2025, roundingMode: "cents", state: "none", ...extra } as Parameters<typeof calculateReturn>[0]);

const fed = (extra: Record<string, unknown>) => run(extra).federal;

function amount(text: Record<string, string>, name: string): bigint {
  const raw = text[name];
  if (raw === undefined) return 0n;
  const negative = raw.startsWith("-");
  const [whole, frac = ""] = raw.replace(/^-/, "").replace(/,/g, "").split(".");
  const cents = BigInt(whole!) * 100n + BigInt(frac.padEnd(2, "0"));
  return negative ? -cents : cents;
}

const amtTaxableWages = (cents: number) => ({ ...wages(cents), box1WagesCents: cents });

describe("Credit for the elderly or disabled (Schedule R)", () => {
  it("matches the IRS worksheet for a single filer age 70 with $15,000 of wages", () => {
    const base = { filingStatus: "single", primaryAge: 70, isoBargainElementCents: 20_000_000, w2s: [amtTaxableWages(1_500_000)] } as const;
    const withCredit = fed({ ...base, scheduleR: {} });
    expect(withCredit.scheduleR).toMatchObject({
      qualifyingFilers: 1,
      initialAmountCents: 500_000,
      reductionCents: 375_000,
      creditBaseCents: 125_000,
      tentativeCreditCents: 18_750,
    });
    expect(withCredit.scheduleRCreditCents).toBe(18_750);
    expect(withCredit.totalTaxCents).toBe(fed(base).totalTaxCents - 18_750);
  });

  it("uses the $7,500 joint initial amount and $10,000 joint AGI threshold when both spouses are 65 or older", () => {
    const federal = fed({
      filingStatus: "mfj",
      primaryAge: 70,
      spouseAge: 68,
      isoBargainElementCents: 20_000_000,
      w2s: [amtTaxableWages(1_500_000)],
      scheduleR: {},
    });
    expect(federal.scheduleR).toMatchObject({
      qualifyingFilers: 2,
      initialAmountCents: 750_000,
      reductionCents: 250_000,
      creditBaseCents: 500_000,
      tentativeCreditCents: 75_000,
    });
    expect(federal.scheduleRCreditCents).toBe(75_000);
  });

  it("counts a spouse under 65 who is disabled with a disability pension toward the joint amount", () => {
    const federal = fed({
      filingStatus: "mfj",
      primaryAge: 70,
      spouseAge: 40,
      isoBargainElementCents: 20_000_000,
      w2s: [amtTaxableWages(1_000_000)],
      form1099Rs: [disability(1_000_000, "spouse")],
      scheduleR: { spouseDisabled: true },
    });
    expect(federal.scheduleR).toMatchObject({ qualifyingFilers: 2, initialAmountCents: 750_000, creditBaseCents: 250_000 });
    expect(federal.scheduleRCreditCents).toBe(37_500);
  });

  it("gives nothing to a filer under 65 who is not disabled, or to MFS filers who lived together", () => {
    const youngWorker = { filingStatus: "single", primaryAge: 40, w2s: [wages(1_650_000)] } as const;
    expect(fed({ ...youngWorker, scheduleR: { primaryDisabled: false } }).totalTaxCents).toBe(fed(youngWorker).totalTaxCents);
    const mfs = { filingStatus: "mfs", primaryAge: 70, w2s: [wages(900_000)] } as const;
    expect(fed({ ...mfs, scheduleR: { livedApartAllYear: false } }).totalTaxCents).toBe(fed(mfs).totalTaxCents);
  });

  it("never lets the credit push tax below zero or raise it", () => {
    runProperty({
      name: "Schedule R credit is bounded by tax",
      runs: 120,
      baseSeed: 0x22_0002,
      generate: (rng) => ({
        age: rng.int(65, 95),
        tenDollarUnits: rng.int(0, 2500),
        nontaxable: rng.int(0, 5000) * 100,
        isoUnits: rng.int(0, 4000),
      }),
      check: ({ age, tenDollarUnits, nontaxable, isoUnits }) => {
        const base = {
          filingStatus: "single",
          primaryAge: age,
          isoBargainElementCents: isoUnits * 10_000,
          w2s: [wages(tenDollarUnits * 1000)],
        } as const;
        const without = fed(base);
        const withCredit = fed({ ...base, scheduleR: { nontaxablePensionAndDisabilityCents: nontaxable * 100 } });
        expect(withCredit.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(withCredit.totalTaxCents).toBeLessThanOrEqual(without.totalTaxCents);
        expect(withCredit.scheduleRCreditCents ?? 0).toBeLessThanOrEqual(without.totalTaxCents);
      },
    });
  });

  it("appears on Schedule 3 line 6d and Form 1040 lines 20 and 24 when the credit is nonzero", () => {
    const draft = {
      taxYear: 2025,
      roundingMode: "cents",
      state: "none",
      filingStatus: "single",
      primaryAge: 70,
      isoBargainElementCents: 20_000_000,
      w2s: [wages(1_500_000)],
      scheduleR: {},
    } as const;
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.scheduleRCreditCents).toBe(18_750);
    expect(scheduleThreeCreditsCents(result.federal)).toBe(18_750);
    const f1040 = mapForm1040Fields(input, result).text;
    const s3 = mapSchedule3Fields(input, result).text;
    expect(amount(s3, SCHEDULE_3_FIELDS.line6dScheduleRCredit)).toBe(18_750n);
    expect(amount(s3, SCHEDULE_3_FIELDS.line7OtherNonrefundableCredits)).toBe(amount(s3, SCHEDULE_3_FIELDS.line8NonrefundableCredits));
    expect(amount(s3, SCHEDULE_3_FIELDS.line8NonrefundableCredits)).toBe(amount(f1040, FORM_1040_FIELDS.line20Schedule3Credits));
    expect(amount(f1040, FORM_1040_FIELDS.line24TotalTax)).toBe(BigInt(result.federal.totalTaxCents));
    expect(amount(f1040, FORM_1040_FIELDS.line22TaxAfterCredits)).toBeGreaterThanOrEqual(0n);
  });

  it("keeps tax non-negative with a prior-year AMT credit alongside Schedule R", () => {
    runProperty({
      name: "Schedule R plus Form 8801 prior-year AMT credit never drives tax negative",
      runs: 80,
      baseSeed: 0x22_0004,
      generate: (rng) => ({ isoUnits: rng.int(1000, 5000), priorUnits: rng.int(0, 3000), wageUnits: rng.int(500, 2000) }),
      check: ({ isoUnits, priorUnits, wageUnits }) => {
        const draft = {
          taxYear: 2025,
          roundingMode: "cents",
          state: "none",
          filingStatus: "single",
          primaryAge: 70,
          isoBargainElementCents: isoUnits * 10_000,
          priorYearAmtCreditCents: priorUnits * 100,
          w2s: [wages(wageUnits * 1000)],
          scheduleR: {},
        } as const;
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const { federal } = result;
        expect(federal.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(federal.priorYearAmtCreditUsedCents).toBeGreaterThanOrEqual(0);
        expect(federal.amtCreditCarryforwardOutCents).toBeGreaterThanOrEqual(0);
        if (federal.priorYearAmtCreditUsedCents > 0) {
          expect(federal.priorYearAmtCreditUsedCents).toBeLessThanOrEqual(priorUnits * 100);
        }
        const f1040 = mapForm1040Fields(input, result).text;
        expect(amount(f1040, FORM_1040_FIELDS.line24TotalTax)).toBe(BigInt(federal.totalTaxCents));
        expect(amount(f1040, FORM_1040_FIELDS.line20Schedule3Credits)).toBe(BigInt(scheduleThreeCreditsCents(federal)));
      },
    });
  });

  it("subtracts Schedule R before the Saver's Credit when the tax limit binds at $300", () => {
    const draft = {
      taxYear: 2025,
      roundingMode: "cents",
      state: "none",
      filingStatus: "single",
      primaryAge: 70,
      isoBargainElementCents: 7_925_383,
      w2s: [wages(1_000_000)],
      scheduleR: {},
      saversCredit: { primary: { contributionsCents: 200_000 } },
    } as const;
    const withoutCredits = fed({ filingStatus: "single", primaryAge: 70, isoBargainElementCents: 7_925_383, w2s: [wages(1_000_000)] });
    expect(withoutCredits.totalTaxCents).toBe(30_000);
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const { federal } = result;
    expect(federal.scheduleR?.tentativeCreditCents).toBeGreaterThan(30_000);
    expect(federal.individualBreaks?.saversCredit?.tentativeCreditCents).toBeGreaterThan(0);
    expect(federal.scheduleRCreditCents).toBe(30_000);
    expect(individualBreakAmounts(federal.individualBreaks).saversCreditCents).toBe(0);
    expect(federal.totalTaxCents).toBe(0);
    const s3 = mapSchedule3Fields(input, result).text;
    expect(amount(s3, SCHEDULE_3_FIELDS.line6dScheduleRCredit)).toBe(30_000n);
    expect(amount(s3, SCHEDULE_3_FIELDS.line4RetirementSavingsCredit)).toBe(0n);
    expect(amount(s3, SCHEDULE_3_FIELDS.line8NonrefundableCredits)).toBe(30_000n);
  });

  it("applies Schedule R ahead of the Saver's Credit across binding and non-binding tax limits", () => {
    runProperty({
      name: "Schedule R is subtracted before the Saver's Credit tax limit",
      runs: 80,
      baseSeed: 0x22_0005,
      generate: (rng) => ({ isoUnits: rng.int(7000, 9000), contributionUnits: rng.int(500, 2000) }),
      check: ({ isoUnits, contributionUnits }) => {
        const draft = {
          taxYear: 2025,
          roundingMode: "cents",
          state: "none",
          filingStatus: "single",
          primaryAge: 70,
          isoBargainElementCents: isoUnits * 1000,
          w2s: [wages(1_000_000)],
          scheduleR: {},
          saversCredit: { primary: { contributionsCents: contributionUnits * 100 } },
        } as const;
        const input = TaxReturnInputSchema.parse(draft);
        const { federal } = calculateReturn(input);
        const savers = federal.individualBreaks?.saversCredit;
        expect(federal.scheduleR?.qualifyingFilers).toBe(1);
        expect(federal.scheduleR?.tentativeCreditCents).toBeGreaterThan(0);
        expect(savers?.ratePercent).toBe(50);
        expect(savers?.tentativeCreditCents).toBeGreaterThan(0);
        const taxBeforeCredits = sumTaxBeforeCredits(federal);
        expect(federal.scheduleRCreditCents).toBe(Math.min(federal.scheduleR!.tentativeCreditCents, taxBeforeCredits));
        expect(savers!.creditCents).toBe(
          Math.min(savers!.tentativeCreditCents, Math.max(0, taxBeforeCredits - (federal.scheduleRCreditCents ?? 0))),
        );
        expect(federal.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("appears on the transfer sheet, reconcile pairs, and filing-readiness steps", () => {
    const draft = {
      taxYear: 2025,
      roundingMode: "cents",
      state: "none",
      filingStatus: "single",
      primaryAge: 70,
      isoBargainElementCents: 20_000_000,
      w2s: [wages(1_500_000)],
      scheduleR: {},
    } as const;
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.scheduleRCreditCents).toBe(18_750);
    const sheet = buildFilingTransferSheet(result);
    expect(sheet).toContainEqual(expect.objectContaining({ form: "Schedule R", line: "(Sch 3 L6d)", amountCents: 18_750 }));
    expect(supportingTransferPairs(result.federal)).toContainEqual(["Schedule R", "(Sch 3 L6d)", 18_750, "schedule_r_mismatch"]);
    const unattached = form1040ManualSteps(0, result.federal);
    expect(unattached).toContainEqual(
      expect.objectContaining({ code: "SCHEDULE_3_LINE_20", message: expect.stringContaining("Schedule R") }),
    );
    const attachedS3 = form1040ManualSteps(0, result.federal, new Set(["f1040s3"]));
    expect(attachedS3).toContainEqual(
      expect.objectContaining({ code: "SCHEDULE_3_LINE_20", message: expect.stringContaining("Schedule R") }),
    );
  });
});

function sumTaxBeforeCredits(federal: ReturnType<typeof fed>): number {
  return federal.totalTaxCents + (federal.scheduleRCreditCents ?? 0) + (federal.individualBreaks?.saversCredit?.creditCents ?? 0);
}

describe("taxable disability pension before minimum retirement age counts as earned income", () => {
  it("earns the same credit as the identical amount received as wages", () => {
    runProperty({
      name: "disability pension earned income matches wages for the EIC",
      runs: 120,
      baseSeed: 0x22_0003,
      generate: (rng) => ({ dollars: rng.int(3000, 60000), children: rng.int(0, 2) }),
      check: ({ dollars, children }) => {
        const eic = { qualifyingChildrenCount: children };
        const common = { filingStatus: "single", primaryAge: 40, earnedIncomeCredit: eic } as const;
        const asPension = fed({ ...common, form1099Rs: [disability(dollars * 100)] });
        const asWages = fed({ ...common, w2s: [wages(dollars * 100)] });
        expect(asPension.earnedIncomeCreditCents).toBe(asWages.earnedIncomeCreditCents);
      },
    });
  });

  it("does not count an ordinary pension, or the same pension left unflagged", () => {
    const common = { filingStatus: "single", primaryAge: 40, earnedIncomeCredit: { qualifyingChildrenCount: 1 } } as const;
    const unflagged = { ...disability(1_500_000), disabilityBeforeMinimumRetirementAge: undefined };
    expect(fed({ ...common, form1099Rs: [unflagged] }).earnedIncomeCreditCents).toBe(0);
    expect(fed({ ...common, form1099Rs: [disability(1_500_000)] }).earnedIncomeCreditCents).toBeGreaterThan(0);
  });

  it("produces the same additional child tax credit as the identical amount received as wages", () => {
    const common = {
      filingStatus: "single",
      primaryAge: 40,
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
      },
    } as const;
    const asPension = fed({ ...common, form1099Rs: [disability(1_200_000)] });
    const asWages = fed({ ...common, w2s: [wages(1_200_000)] });
    expect(asPension.additionalChildTaxCreditCents).toBeGreaterThan(0);
    expect(asPension.additionalChildTaxCreditCents).toBe(asWages.additionalChildTaxCreditCents);
    expect(asPension.dependentCredits.schedule8812?.lines["18a"]).toBe(asWages.dependentCredits.schedule8812?.lines["18a"]);
  });

  it("produces the same dependent care credit as the identical amount received as wages", () => {
    const common = {
      filingStatus: "single",
      primaryAge: 40,
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    } as const;
    const asPension = fed({ ...common, form1099Rs: [disability(2_000_000)] });
    const asWages = fed({ ...common, w2s: [wages(2_000_000)] });
    expect(asPension.form2441?.creditCents ?? 0).toBeGreaterThan(0);
    expect(asPension.form2441?.creditCents).toBe(asWages.form2441?.creditCents);
    expect(asPension.form2441?.primaryEarnedIncomeCents).toBe(asWages.form2441?.primaryEarnedIncomeCents);
  });

  it("counts a spouse disability pension toward the spouse earned income limit on a joint return", () => {
    const common = {
      filingStatus: "mfj",
      primaryAge: 42,
      spouseAge: 40,
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    } as const;
    const asPension = fed({ ...common, w2s: [wages(2_500_000)], form1099Rs: [disability(1_000_000, "spouse")] });
    const asWages = fed({ ...common, w2s: [wages(2_500_000), wages(1_000_000, "spouse")] });
    expect(asPension.form2441?.spouseEarnedIncomeCents).toBe(asWages.form2441?.spouseEarnedIncomeCents);
    expect(asPension.form2441?.creditCents).toBe(asWages.form2441?.creditCents);
  });
});
