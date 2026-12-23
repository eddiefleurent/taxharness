import { describe, expect, it } from "vitest";
import { ExtractedW2Schema } from "../../src/ai/extracted.js";
import { mapForm1040Fields, mapSchedule8812Fields } from "../../src/export/federal/irs-field-maps.js";
import type { FederalDependent, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
const wage = (box1WagesCents: number) => ({
  id: "synthetic-w2",
  owner: "primary" as const,
  employer: "Synthetic employer",
  box1WagesCents,
  box2FedWithheldCents: 0,
});
const draft = (wages: number, count = 1): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [wage(wages)],
  federalDependentCredits: {
    dependents: Array<FederalDependent>(count).fill(child),
    primaryTin: "work_ssn",
    spouseTin: "work_ssn",
    specialSituations: false,
  },
});
const readiness = (input: TaxReturnInputDraft) => familyFilingReadiness(input, calculateReturn(input));
const reviewEic = (input: TaxReturnInputDraft) => readiness(input).reasons.some((reason) => reason.code === "EARNED_INCOME_CREDIT_REVIEW");

describe("2025 family filing readiness", () => {
  it("keeps IRS table amounts and explicitly marks rate-based estimates", () => {
    const irsRows = [226, 229, 231, 234, 236, 239, 241, 244, 246, 249];
    runProperty({
      name: "IRS 2025 tax table rows versus cents rate",
      runs: 100,
      baseSeed: 881210,
      generate: (rng) => ({ row: rng.int(0, irsRows.length - 1), offset: rng.int(0, 24) }),
      check: ({ row, offset }) => {
        const taxableDollars = 2250 + 25 * row + offset;
        const filing = draft((15750 + taxableDollars) * 100);
        const estimate = { ...filing, roundingMode: "cents" as const };
        const filedResult = calculateReturn(filing).federal;
        expect(filedResult.incomeTaxCents).toBe(irsRows[row]! * 100);
        expect(filedResult.childTaxCreditAndOdcCents).toBe(irsRows[row]! * 100);
        expect(calculateReturn(estimate).federal.incomeTaxCents).toBe(taxableDollars * 10);
        expect(readiness(estimate).reasons.map((item) => item.code)).toContain("CENTS_ESTIMATE");
        expect(readiness(filing).reasons.map((item) => item.code)).not.toContain("CENTS_ESTIMATE");
      },
    });
    const singleParent = draft(1_800_000);
    expect(calculateReturn(singleParent).federal.refundOrOwedCents).toBe(170_000);
    expect(reviewEic(singleParent)).toBe(true);
  });

  it("uses IRS income and investment boundaries for a targeted EIC review", () => {
    const limits = { single: [19104, 50434, 57310, 61555], mfj: [26214, 57554, 64430, 68675] };
    runProperty({
      name: "EIC known income limits by filing status and possible child count",
      runs: 200,
      baseSeed: 881211,
      generate: (rng) => ({ filingStatus: rng.pick(["single", "mfj"] as const), count: rng.int(0, 5), delta: rng.int(-10, 10) }),
      check: ({ filingStatus, count, delta }) => {
        const limit = limits[filingStatus][Math.min(count, 3)]!;
        expect(reviewEic({ ...draft((limit + delta) * 100, count), filingStatus })).toBe(delta < 0);
        const income = draft(100_000, count);
        const investments = { id: "synthetic-int", payer: "Synthetic bank", box1InterestCents: 1_195_000 + delta * 100 };
        expect(reviewEic({ ...income, filingStatus, form1099Ints: [investments] })).toBe(delta <= 0);
        expect(reviewEic({ ...draft(0, count), filingStatus })).toBe(false);
        const ineligible = { ...income.federalDependentCredits, primaryTin: "none" as const };
        expect(reviewEic({ ...income, filingStatus, federalDependentCredits: ineligible })).toBe(false);
      },
    });
    expect(reviewEic({ ...draft(1_800_000, 0), filingStatus: "mfs" })).toBe(false);
    expect(reviewEic({ ...draft(1_800_000), filingStatus: "mfs" })).toBe(true);
    expect(
      reviewEic({
        ...draft(5_043_400),
        form1099Ints: [{ id: "synthetic-int", payer: "Synthetic bank", box1InterestCents: 0, box2EarlyWithdrawalPenaltyCents: 100_000 }],
      }),
    ).toBe(false);
  });

  it("exposes completion items without making a computed balance provisional", () => {
    runProperty({
      name: "dependent fields, continuation, Schedule 8812 identity and Schedule 3",
      runs: 150,
      baseSeed: 881212,
      generate: (rng) => ({ count: rng.int(0, 7), ftc: rng.int(0, 300) }),
      check: ({ count, ftc }) => {
        const input = {
          ...draft(9_000_000, count),
          form1099Divs: [
            { id: "synthetic-div", payer: "Synthetic broker", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: ftc * 100 },
          ],
        };
        const result = calculateReturn(input);
        const { reasons, manualSteps } = familyFilingReadiness(input, result);
        const codes = manualSteps.map((step) => step.code);
        expect(reasons).toEqual([]);
        expect(codes.includes("FORM_1040_DEPENDENT_DETAILS")).toBe(count > 0);
        expect(codes.includes("FORM_1040_DEPENDENT_CONTINUATION")).toBe(count > 4);
        expect(codes.includes("SCHEDULE_8812_IDENTITY")).toBe(count > 0);
        expect(codes.includes("SCHEDULE_3_LINE_20")).toBe(ftc > 0);
        const mappedWarnings = [...mapForm1040Fields(input, result).warnings, ...mapSchedule8812Fields(result.federal).warnings];
        expect(mappedWarnings).toEqual(manualSteps.map((step) => step.message));
      },
    });
  });

  it("uses raw positive code II as special-case evidence for the included taxpayer", () => {
    runProperty({
      name: "Box 12 code II detection before whole-dollar rounding",
      runs: 150,
      baseSeed: 881213,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        filingStatus: rng.pick(["single", "mfj"] as const),
        owner: rng.pick(["primary", "spouse"] as const),
        code: rng.pick([" II ", "ii", "I", "D"]),
        amountCents: rng.pick([0, 1, rng.int(2, 500_000)]),
      }),
      check: ({ roundingMode, filingStatus, owner, code, amountCents }) => {
        const input = {
          ...draft(9_000_000),
          roundingMode,
          filingStatus,
          w2s: [wage(9_000_000), { ...wage(0), id: "w2-second", owner, box12: [{ code, amountCents }] }],
        };
        const detects = code.trim().toUpperCase() === "II" && amountCents > 0 && (owner === "primary" || filingStatus === "mfj");
        const result = calculateReturn(input);
        expect(result.federal.dependentCredits.finding?.code === "medicaid_waiver").toBe(detects);
        expect(familyFilingReadiness(input, result).reasons.filter((reason) => /MEDICAID_WAIVER/.test(reason.code))).toHaveLength(
          Number(detects),
        );
        expect(
          readiness({ ...input, federalDependentCredits: { dependents: [] } }).reasons.some(
            (reason) => reason.code === "MEDICAID_WAIVER_REVIEW",
          ),
        ).toBe(detects);
      },
    });
  });

  it("accepts only positive code II as an alternative to the federal wage and withholding boxes", () => {
    runProperty({
      name: "code II-only W-2 with blank or printed-zero wage boxes",
      runs: 100,
      baseSeed: 881215,
      generate: (rng) => ({
        code: rng.pick(["II", "ii", "DD", "I"]),
        amountCents: rng.pick([0, rng.int(1, 500_000)]),
        wages: rng.pick([null, 0]),
      }),
      check: ({ code, amountCents, wages }) => {
        const parsed = ExtractedW2Schema.safeParse({ ...wage(0), box1WagesCents: wages, box12: [{ code, amountCents }] });
        expect(parsed.success).toBe(code.toUpperCase() === "II" && amountCents > 0);
        if (parsed.success) expect(parsed.data.box1WagesCents).toBe(wages);
      },
    });
  });
});
