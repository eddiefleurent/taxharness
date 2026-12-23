import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  FORM_8958_FIELDS,
  form8958OtherItemRowFields,
  form8958Triggered,
  mapForm8958Fields,
} from "../../src/export/federal/f8958-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type Form8958Input, type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { COMMUNITY_PROPERTY_STATES } from "../../src/tax/scope-fences.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const HAS_F8958_TEMPLATES = existsSync(resolve(FORMS_DIR, "f1040.pdf")) && existsSync(resolve(FORMS_DIR, "f8958.pdf"));
const NON_COMMUNITY_STATES: readonly StateCode[] = ["NC", "NY", "FL", "GA", "OH", "PA", "VA", "IL", "MA", "CO"];
const SUPPORTED_NO_EXTRA_FENCE_CP_STATES: readonly StateCode[] = ["TX", "WA", "NV"];
const COMMUNITY_PROPERTY_INCOME_TAX_STATES = ["AZ", "CA", "ID", "LA", "NM", "WI"] as const;
const ALL_COMMUNITY_PROPERTY_STATES: readonly StateCode[] = [
  ...COMMUNITY_PROPERTY_INCOME_TAX_STATES,
  ...SUPPORTED_NO_EXTRA_FENCE_CP_STATES,
];
function balancedRow(rng: SeededRng, label: string, minDollars = 0, maxDollars = 200_000) {
  const taxpayerCents = rng.cents(minDollars, maxDollars, true);
  const spouseCents = rng.cents(minDollars, maxDollars, true);
  return { label, totalCents: sumSafeCents([taxpayerCents, spouseCents]), taxpayerCents, spouseCents };
}
function fullBalancedForm8958(rng: SeededRng, wagesTaxpayerCents: number, withheldTaxpayerCents: number): Form8958Input {
  const wagesSpouse = rng.cents(0, 150_000, true);
  const withheldSpouse = rng.cents(0, 40_000, true);
  return {
    spouseAllocationConfirmed: true,
    wages: {
      label: "Employer W-2",
      totalCents: sumSafeCents([wagesTaxpayerCents, wagesSpouse]),
      taxpayerCents: wagesTaxpayerCents,
      spouseCents: wagesSpouse,
    },
    interest: balancedRow(rng, "Savings Bank", 0, 10_000),
    dividends: balancedRow(rng, "Brokerage Dividends", 0, 15_000),
    stateTaxRefund: balancedRow(rng, "State Refund", 0, 5_000),
    selfEmployment: balancedRow(rng, "Consulting", -10_000, 80_000),
    capitalGains: balancedRow(rng, "Capital Assets", -20_000, 60_000),
    pension: balancedRow(rng, "Retirement Plan", 0, 40_000),
    rentsRoyalties: balancedRow(rng, "Rental Property", -15_000, 50_000),
    seTaxDeduction: balancedRow(rng, "Half SE Tax", 0, 8_000),
    seTax: balancedRow(rng, "SE Tax", 0, 16_000),
    taxesWithheld: {
      label: "Federal Withholding",
      totalCents: sumSafeCents([withheldTaxpayerCents, withheldSpouse]),
      taxpayerCents: withheldTaxpayerCents,
      spouseCents: withheldSpouse,
    },
    otherItems: [balancedRow(rng, "Estimated Tax Payments", 0, 20_000), balancedRow(rng, "Unemployment Compensation", 0, 12_000)],
  };
}

function readyMfsCommunityInput(
  state: StateCode,
  wagesCents: number,
  withheldCents: number,
  form8958?: Form8958Input,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfs",
    spouseItemizes: false,
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Employer W-2", state, box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
    ...(form8958 !== undefined && { form8958 }),
  };
}

describe("Form 8958 community property allocation properties", () => {
  it("enforces exact integer-cent row conservation across all 12 lines", () => {
    runProperty({
      name: "Form 8958 exact row conservation",
      runs: 120,
      baseSeed: 8958_01,
      generate: (rng) => {
        const state = rng.pick(SUPPORTED_NO_EXTRA_FENCE_CP_STATES);
        const wagesDollars = rng.int(10_000, 150_000);
        const wagesCents = wagesDollars * 100;
        const withheldCents = rng.int(Math.ceil(wagesDollars * 0.25), Math.floor(wagesDollars / 3)) * 100;
        const form8958 = fullBalancedForm8958(rng, wagesCents, withheldCents);
        return readyMfsCommunityInput(state, wagesCents, withheldCents, form8958);
      },
      check: (draft) => {
        const result = calculateReturn(draft);
        const f8958 = result.federal.form8958;
        if (!f8958) throw new Error("expected federal.form8958 result");
        expect(f8958.allRowsBalanced).toBe(true);
        expect(f8958.unbalancedLines).toEqual([]);
        expect(f8958.isComplete).toBe(true);
        for (const row of f8958.lines) {
          expect(sumSafeCents([row.taxpayerCents, row.spouseCents])).toBe(row.totalCents);
          expect(row.discrepancyCents).toBe(0);
          expect(row.balanced).toBe(true);
        }
        expect(sumSafeCents([f8958.totalTaxpayerAllocatedCents, f8958.totalSpouseAllocatedCents])).toBe(f8958.totalAmountCents);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "COMMUNITY_PROPERTY_FORM_8958_ATTACH")).toBe(true);

        const readiness = filingReadiness(draft, result);
        expect(readiness.reasons.map((r) => r.code)).not.toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
        expect(readiness.reasons.map((r) => r.code)).not.toContain("COMMUNITY_PROPERTY_FORM_8958_UNBALANCED");
        expect(readiness.status).toBe("ready");
      },
    });
  });

  it("keeps draft readiness with COMMUNITY_PROPERTY_FORM_8958_UNBALANCED when any row differs by even 1 cent", () => {
    const lineKeys = [
      "wages",
      "interest",
      "dividends",
      "stateTaxRefund",
      "selfEmployment",
      "capitalGains",
      "pension",
      "rentsRoyalties",
      "seTaxDeduction",
      "seTax",
      "taxesWithheld",
    ] as const;

    runProperty({
      name: "Form 8958 unbalanced rows stay draft",
      runs: 100,
      baseSeed: 8958_02,
      generate: (rng) => {
        const state = rng.pick(SUPPORTED_NO_EXTRA_FENCE_CP_STATES);
        const wagesCents = rng.int(10_000, 120_000) * 100;
        const withheldCents = rng.int(1_000, 25_000) * 100;
        const form8958 = fullBalancedForm8958(rng, wagesCents, withheldCents);
        const delta = rng.pick([-1, 1, -100, 100, rng.int(2, 50_000)]);
        const corruptOther = rng.bool(0.2);
        if (corruptOther && form8958.otherItems?.[0]) {
          form8958.otherItems[0].spouseCents = sumSafeCents([form8958.otherItems[0].spouseCents, delta]);
          return { draft: readyMfsCommunityInput(state, wagesCents, withheldCents, form8958), expectedLine: 12 };
        }
        const keyIndex = rng.int(0, lineKeys.length - 1);
        const key = lineKeys[keyIndex]!;
        const row = form8958[key]!;
        row.spouseCents = sumSafeCents([row.spouseCents, delta]);
        return { draft: readyMfsCommunityInput(state, wagesCents, withheldCents, form8958), expectedLine: keyIndex + 1 };
      },
      check: ({ draft, expectedLine }) => {
        const result = calculateReturn(draft);
        const f8958 = result.federal.form8958;
        expect(f8958?.allRowsBalanced).toBe(false);
        expect(f8958?.isComplete).toBe(false);
        expect(f8958?.unbalancedLines).toContain(expectedLine);
        expect(result.warnings.some((w) => w.code === "COMMUNITY_PROPERTY_FORM_8958_ATTACH")).toBe(false);

        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("COMMUNITY_PROPERTY_FORM_8958_UNBALANCED");
      },
    });
  });

  it("never allows empty or unconfirmed form8958 to bypass COMMUNITY_PROPERTY_FORM_8958_REQUIRED", () => {
    expect(ALL_COMMUNITY_PROPERTY_STATES).toHaveLength(COMMUNITY_PROPERTY_STATES.length);
    for (const state of ALL_COMMUNITY_PROPERTY_STATES) {
      const base: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "mfs",
        spouseItemizes: false,
        roundingMode: "wholeDollar",
        state,
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", state, box1WagesCents: 60_000_00, box2FedWithheldCents: 8_000_00 }],
      };
      for (const form8958 of [
        {},
        { spouseAllocationConfirmed: true },
        {
          spouseAllocationConfirmed: false,
          wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
          taxesWithheld: { totalCents: 16_000_00, taxpayerCents: 8_000_00, spouseCents: 8_000_00 },
        },
      ]) {
        const draft: TaxReturnInputDraft = { ...base, form8958 };
        const readiness = filingReadiness(draft, calculateReturn(draft));
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
      }
      const completeDraft: TaxReturnInputDraft = {
        ...base,
        form8958: {
          spouseAllocationConfirmed: true,
          wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
          taxesWithheld: { totalCents: 16_000_00, taxpayerCents: 8_000_00, spouseCents: 8_000_00 },
          ...(COMMUNITY_PROPERTY_INCOME_TAX_STATES.some((code) => code === state)
            ? { stateWithholding: { [state]: { totalCents: 0, taxpayerCents: 0, spouseCents: 0 } } }
            : {}),
        },
      };
      const completeReadiness = filingReadiness(completeDraft, calculateReturn(completeDraft));
      expect(completeReadiness.reasons.map((r) => r.code)).not.toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
      expect(completeReadiness.status).toBe("ready");
    }
  });

  it("rejects zeroed or mismatched taxpayer allocations on reported W-2, withholding, and state tax refund categories", () => {
    const base = readyMfsCommunityInput("TX", 60_000_00, 8_000_00);

    const zeroedWagesDraft: TaxReturnInputDraft = {
      ...base,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 0, taxpayerCents: 0, spouseCents: 0 },
        taxesWithheld: { totalCents: 16_000_00, taxpayerCents: 8_000_00, spouseCents: 8_000_00 },
      },
    };
    const zeroedWagesResult = calculateReturn(zeroedWagesDraft);
    expect(zeroedWagesResult.federal.form8958?.allRowsBalanced).toBe(true);
    expect(zeroedWagesResult.federal.form8958?.coversReportedIncome).toBe(false);
    expect(zeroedWagesResult.federal.form8958?.missingReportedCategories).toContain("wages");
    expect(zeroedWagesResult.federal.form8958?.isComplete).toBe(false);
    const zeroedWagesReadiness = filingReadiness(zeroedWagesDraft, zeroedWagesResult);
    expect(zeroedWagesReadiness.status).toBe("draft");
    expect(zeroedWagesReadiness.reasons.map((r) => r.code)).toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");

    const mismatchedWithholdingDraft: TaxReturnInputDraft = {
      ...base,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        taxesWithheld: { totalCents: 10_000_00, taxpayerCents: 5_000_00, spouseCents: 5_000_00 },
      },
    };
    const mismatchedWithholdingResult = calculateReturn(mismatchedWithholdingDraft);
    expect(mismatchedWithholdingResult.federal.form8958?.coversReportedIncome).toBe(false);
    expect(mismatchedWithholdingResult.federal.form8958?.missingReportedCategories).toContain("taxesWithheld");
    expect(filingReadiness(mismatchedWithholdingDraft, mismatchedWithholdingResult).status).toBe("draft");

    const stateRefundBase: TaxReturnInputDraft = {
      ...base,
      priorYearStateRefundWorksheet: { itemizedDeductions: true, saltPaidCents: 4_000_00, itemizedExcessOverStandardCents: 2_000_00 },
      form1099Gs: [
        { id: "g-ref", owner: "primary", box1UnemploymentCents: 0, box2StateLocalRefundCents: 1_200_00, box4FederalWithholdingCents: 0 },
      ],
    };
    const missingStateRefundDraft: TaxReturnInputDraft = {
      ...stateRefundBase,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        taxesWithheld: { totalCents: 16_000_00, taxpayerCents: 8_000_00, spouseCents: 8_000_00 },
      },
    };
    const missingStateRefundResult = calculateReturn(missingStateRefundDraft);
    expect(missingStateRefundResult.federal.form8958?.missingReportedCategories).toContain("stateTaxRefund");
    expect(missingStateRefundResult.federal.form8958?.isComplete).toBe(false);
    expect(filingReadiness(missingStateRefundDraft, missingStateRefundResult).status).toBe("draft");

    const coveredStateRefundDraft: TaxReturnInputDraft = {
      ...stateRefundBase,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        stateTaxRefund: { totalCents: 2_400_00, taxpayerCents: 1_200_00, spouseCents: 1_200_00 },
        taxesWithheld: { totalCents: 16_000_00, taxpayerCents: 8_000_00, spouseCents: 8_000_00 },
      },
    };
    const coveredStateRefundResult = calculateReturn(coveredStateRefundDraft);
    expect(coveredStateRefundResult.federal.form8958?.missingReportedCategories).toEqual([]);
    expect(coveredStateRefundResult.federal.form8958?.isComplete).toBe(true);
    expect(filingReadiness(coveredStateRefundDraft, coveredStateRefundResult).status).toBe("ready");
  });

  it("requires Line 12 otherItems to cover unemployment, gambling, and other reported income outside lines 1-8", () => {
    const base = readyMfsCommunityInput("TX", 60_000_00, 9_000_00);
    const otherIncomeDraft: TaxReturnInputDraft = {
      ...base,
      form1099Gs: [{ id: "g-unemp", owner: "primary", box1UnemploymentCents: 4_500_00, box4FederalWithholdingCents: 0 }],
      gamblingWinningsCents: 2_500_00,
      additionalIncomeCents: 1_000_00,
    };

    const uncoveredDraft: TaxReturnInputDraft = {
      ...otherIncomeDraft,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        taxesWithheld: { totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
      },
    };
    const uncoveredResult = calculateReturn(uncoveredDraft);
    expect(uncoveredResult.federal.form8958?.coversReportedIncome).toBe(false);
    expect(uncoveredResult.federal.form8958?.missingReportedCategories).toContain("otherItems");
    expect(uncoveredResult.federal.form8958?.isComplete).toBe(false);
    const uncoveredReadiness = filingReadiness(uncoveredDraft, uncoveredResult);
    expect(uncoveredReadiness.status).toBe("draft");
    expect(uncoveredReadiness.reasons.map((r) => r.code)).toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");

    const zeroOtherItemsDraft: TaxReturnInputDraft = {
      ...otherIncomeDraft,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        taxesWithheld: { totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
        otherItems: [{ label: "Unemployment", totalCents: 0, taxpayerCents: 0, spouseCents: 0 }],
      },
    };
    const zeroOtherResult = calculateReturn(zeroOtherItemsDraft);
    expect(zeroOtherResult.federal.form8958?.missingReportedCategories).toContain("otherItems");
    expect(filingReadiness(zeroOtherItemsDraft, zeroOtherResult).status).toBe("draft");

    const coveredDraft: TaxReturnInputDraft = {
      ...otherIncomeDraft,
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        taxesWithheld: { totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
        otherItems: [
          { label: "Unemployment Compensation", totalCents: 9_000_00, taxpayerCents: 4_500_00, spouseCents: 4_500_00 },
          { label: "Gambling and Other Income", totalCents: 7_000_00, taxpayerCents: 3_500_00, spouseCents: 3_500_00 },
        ],
      },
    };
    const coveredResult = calculateReturn(coveredDraft);
    expect(coveredResult.federal.form8958?.missingReportedCategories).toEqual([]);
    expect(coveredResult.federal.form8958?.coversReportedIncome).toBe(true);
    expect(coveredResult.federal.form8958?.isComplete).toBe(true);
    expect(filingReadiness(coveredDraft, coveredResult).status).toBe("ready");
  });

  it("ignores stale populated form8958 on Single, MFJ, and non-community-property MFS returns", () => {
    const staleForm8958: Form8958Input = {
      spouseAllocationConfirmed: true,
      wages: { label: "Employer W-2", totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
      taxesWithheld: { label: "Federal Withholding", totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
    };

    const cases: Array<{ filingStatus: "single" | "mfj" | "mfs"; state: StateCode }> = [
      { filingStatus: "single", state: "TX" },
      { filingStatus: "mfj", state: "CA" },
      { filingStatus: "mfs", state: "NY" },
    ];

    for (const { filingStatus, state } of cases) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus,
        ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
        roundingMode: "wholeDollar",
        state,
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Co", state, box1WagesCents: 60_000_00, box2FedWithheldCents: 9_000_00 }],
        form8958: staleForm8958,
      };
      const parsed = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(parsed);
      expect(result.federal.form8958).toBeUndefined();
      expect(form8958Triggered(parsed, result)).toBe(false);
      expect(result.warnings.some((w) => w.code === "COMMUNITY_PROPERTY_FORM_8958_ATTACH")).toBe(false);

      const readiness = filingReadiness(draft, result);
      expect(readiness.status).toBe("ready");
      expect(readiness.reasons.map((r) => r.code)).not.toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
      expect(readiness.reasons.map((r) => r.code)).not.toContain("COMMUNITY_PROPERTY_FORM_8958_UNBALANCED");
      expect(readiness.manualSteps.map((s) => s.code)).not.toContain("FORM_8958_ATTACHMENT_REQUIRED");
    }

    runProperty({
      name: "Non-MFS or non-community-property states ignore populated form8958",
      runs: 80,
      baseSeed: 8958_03,
      generate: (rng) => {
        const isNonMfs = rng.bool();
        const filingStatus = isNonMfs ? rng.pick(["single", "mfj", "hoh"] as const) : ("mfs" as const);
        const state = isNonMfs
          ? rng.pick([...SUPPORTED_NO_EXTRA_FENCE_CP_STATES, ...NON_COMMUNITY_STATES])
          : rng.pick(NON_COMMUNITY_STATES);
        const wagesCents = rng.int(10_000, 120_000) * 100;
        const withheldCents = rng.int(1_000, 20_000) * 100;
        return {
          taxYear: 2025 as const,
          filingStatus,
          roundingMode: "wholeDollar" as const,
          state,
          federalDependentCredits: { dependents: [] },
          w2s: [
            { id: "w1", owner: "primary" as const, employer: "Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents },
          ],
          ...(rng.bool(0.75) && { form8958: fullBalancedForm8958(rng, wagesCents, withheldCents) }),
        };
      },
      check: (draft) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        expect(result.federal.form8958).toBeUndefined();
        expect(form8958Triggered(parsed, result)).toBe(false);
        expect(result.warnings.some((w) => w.code === "COMMUNITY_PROPERTY_FORM_8958_ATTACH")).toBe(false);
        const readiness = filingReadiness(draft, result);
        const codes = readiness.reasons.map((r) => r.code);
        expect(codes).not.toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
        expect(codes).not.toContain("COMMUNITY_PROPERTY_FORM_8958_UNBALANCED");
        expect(readiness.manualSteps.map((s) => s.code)).not.toContain("FORM_8958_ATTACHMENT_REQUIRED");
      },
    });
  });

  it.skipIf(!HAS_F8958_TEMPLATES)("fills every mapped line 1-12 field on the official f8958.pdf AcroForm", async () => {
    const draft = readyMfsCommunityInput("TX", 60_000_00, 9_000_00, {
      spouseAllocationConfirmed: true,
      wages: { label: "Acme West", totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
      interest: { label: "Pacific Bank", totalCents: 2_000_00, taxpayerCents: 1_000_00, spouseCents: 1_000_00 },
      dividends: { label: "Index Fund", totalCents: 4_000_00, taxpayerCents: 2_000_00, spouseCents: 2_000_00 },
      stateTaxRefund: { label: "State Refund", totalCents: 800_00, taxpayerCents: 400_00, spouseCents: 400_00 },
      selfEmployment: { label: "Consulting", totalCents: 20_000_00, taxpayerCents: 10_000_00, spouseCents: 10_000_00 },
      capitalGains: { label: "Brokerage", totalCents: 6_000_00, taxpayerCents: 3_000_00, spouseCents: 3_000_00 },
      pension: { label: "Pension Plan", totalCents: 12_000_00, taxpayerCents: 6_000_00, spouseCents: 6_000_00 },
      rentsRoyalties: { label: "Rental Duplex", totalCents: 10_000_00, taxpayerCents: 5_000_00, spouseCents: 5_000_00 },
      seTaxDeduction: { label: "Half SE Tax", totalCents: 1_412_00, taxpayerCents: 706_00, spouseCents: 706_00 },
      seTax: { label: "SE Tax", totalCents: 2_824_00, taxpayerCents: 1_412_00, spouseCents: 1_412_00 },
      taxesWithheld: { label: "Federal Withholding", totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
      otherItems: [
        { label: "Estimated Tax Payments", totalCents: 4_000_00, taxpayerCents: 2_000_00, spouseCents: 2_000_00 },
        { label: "Unemployment Compensation", totalCents: 3_000_00, taxpayerCents: 1_500_00, spouseCents: 1_500_00 },
      ],
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(form8958Triggered(input, result)).toBe(true);

    const mapped = mapForm8958Fields(input, result);
    expect(mapped.divergence).toBeUndefined();

    const templates: OfficialIrsTemplates = {
      f1040: new Uint8Array(readFileSync(resolve(FORMS_DIR, "f1040.pdf"))),
      f8958: new Uint8Array(readFileSync(resolve(FORMS_DIR, "f8958.pdf"))),
    };
    const filled = await fillOfficialIrsForms(input, result, templates);
    const f8958Pdf = filled.forms.f8958;
    if (!f8958Pdf) throw new Error("expected filled f8958 PDF");
    expect(f8958Pdf.byteLength).toBeGreaterThan(0);

    const loaded = await PDFDocument.load(f8958Pdf, { parseSpeed: ParseSpeeds.Fastest });
    const acro = loaded.getForm();
    const mode = result.federal.roundingMode;
    const f8958 = result.federal.form8958!;

    let otherIdx = 0;
    for (const row of f8958.lines) {
      const fields = row.key === "otherItems" ? form8958OtherItemRowFields(otherIdx++) : FORM_8958_FIELDS[row.key];
      expect(acro.getTextField(fields.description).getText()).toBe(row.label);
      expect(acro.getTextField(fields.total).getText()).toBe(formatIrsDollarString(row.totalCents, mode));
      expect(acro.getTextField(fields.taxpayer).getText()).toBe(formatIrsDollarString(row.taxpayerCents, mode));
      expect(acro.getTextField(fields.spouse).getText()).toBe(formatIrsDollarString(row.spouseCents, mode));
    }
  });

  it("reaches filing-ready status with exact-cent state withholding conservation across all nine community-property states", () => {
    runProperty({
      name: "All nine community-property states reach ready with exact-cent state withholding splits",
      runs: 90,
      baseSeed: 8958_04,
      generate: (rng) => {
        const state = rng.pick(ALL_COMMUNITY_PROPERTY_STATES);
        const wagesCents = rng.int(20_000, 120_000) * 100;
        const fedWithheldCents = rng.int(Math.ceil((wagesCents / 100) * 0.25), Math.floor(wagesCents / 300)) * 100;
        const reportedStateWhCents = rng.int(0, 8_000) * 100;
        const mode = rng.pick(["explicit", "community_ownership", "separate_zero_spouse"] as const);
        const isIncomeTaxCp = COMMUNITY_PROPERTY_INCOME_TAX_STATES.some((code) => code === state);

        let expectedTotalCents = 0;
        let expectedTaxpayerCents = 0;
        let expectedSpouseCents = 0;
        let stateWithholding: Form8958Input["stateWithholding"];

        if (isIncomeTaxCp) {
          const cpCode = state;
          if (mode === "explicit") {
            expectedTotalCents = sumSafeCents([reportedStateWhCents, rng.int(0, 900_000)]);
            expectedTaxpayerCents = rng.int(0, expectedTotalCents);
            expectedSpouseCents = sumSafeCents([expectedTotalCents, -expectedTaxpayerCents]);
            stateWithholding = {
              [cpCode]: { totalCents: expectedTotalCents, taxpayerCents: expectedTaxpayerCents, spouseCents: expectedSpouseCents },
            };
          } else if (mode === "community_ownership") {
            const communityCents = sumSafeCents([reportedStateWhCents, rng.int(1, 1_500_001)]);
            const spouseHalf = Math.trunc(communityCents / 2);
            expectedTaxpayerCents = sumSafeCents([communityCents, -spouseHalf]);
            expectedSpouseCents = spouseHalf;
            expectedTotalCents = communityCents;
            stateWithholding = { [cpCode]: { ownershipItems: [{ ownership: "community", amountCents: communityCents }] } };
          } else {
            expectedTaxpayerCents = reportedStateWhCents;
            expectedSpouseCents = rng.bool(0.3) ? 0 : rng.int(1, 900_000);
            expectedTotalCents = sumSafeCents([expectedTaxpayerCents, expectedSpouseCents]);
            const items = [{ ownership: "taxpayer" as const, amountCents: expectedTaxpayerCents }];
            stateWithholding = { [cpCode]: { ownershipItems: [...items, { ownership: "spouse", amountCents: expectedSpouseCents }] } };
          }
        }

        const form8958: Form8958Input = {
          spouseAllocationConfirmed: true,
          wages: { totalCents: sumSafeCents([wagesCents, wagesCents]), taxpayerCents: wagesCents, spouseCents: wagesCents },
          taxesWithheld: {
            totalCents: sumSafeCents([fedWithheldCents, fedWithheldCents]),
            taxpayerCents: fedWithheldCents,
            spouseCents: fedWithheldCents,
          },
          ...(stateWithholding ? { stateWithholding } : {}),
        };
        const draft: TaxReturnInputDraft = {
          ...readyMfsCommunityInput(state, wagesCents, fedWithheldCents, form8958),
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer W-2",
              state,
              box1WagesCents: wagesCents,
              box2FedWithheldCents: fedWithheldCents,
              box16StateWagesCents: wagesCents,
              box17StateWithheldCents: reportedStateWhCents,
            },
          ],
        };
        return { draft, isIncomeTaxCp, reportedStateWhCents, expectedTotalCents, expectedTaxpayerCents, expectedSpouseCents };
      },
      check: ({ draft, isIncomeTaxCp, reportedStateWhCents, expectedTotalCents, expectedTaxpayerCents, expectedSpouseCents }) => {
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(draft.w2s?.[0]?.box17StateWithheldCents).toBe(reportedStateWhCents);
        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("ready");
        expect(readiness.reasons).toEqual([]);

        if (isIncomeTaxCp) {
          expect(sumSafeCents([expectedTaxpayerCents, expectedSpouseCents])).toBe(expectedTotalCents);
          expect(result.state.withholdingCents).toBe(expectedDollars(expectedTaxpayerCents));
          expect(result.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(false);
          expect(result.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_ATTACH")).toBe(true);
          expect(result.state.lines.some((l) => l.line === "CP")).toBe(true);
        }
      },
    });
  });

  it("keeps draft readiness with STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED when state withholding is missing or off by 1 cent", () => {
    for (const state of COMMUNITY_PROPERTY_INCOME_TAX_STATES) {
      const wagesCents = 80_000_00;
      const fedWithheldCents = 22_000_00;
      const baseForm: Form8958Input = {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 160_000_00, taxpayerCents: wagesCents, spouseCents: wagesCents },
        taxesWithheld: { totalCents: 44_000_00, taxpayerCents: fedWithheldCents, spouseCents: fedWithheldCents },
      };

      const missingDraft = readyMfsCommunityInput(state, wagesCents, fedWithheldCents, baseForm);
      const missingResult = calculateReturn(missingDraft);
      expect(missingResult.invariants).toEqual([]);
      expect(missingResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(true);
      expect(missingResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_ATTACH")).toBe(false);
      const missingReadiness = filingReadiness(missingDraft, missingResult);
      expect(missingReadiness.status).toBe("draft");
      expect(missingReadiness.reasons.map((r) => r.code)).toContain("STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED");

      for (const delta of [-1, 1] as const) {
        const offByOneDraft = readyMfsCommunityInput(state, wagesCents, fedWithheldCents, {
          ...baseForm,
          stateWithholding: { [state]: { totalCents: 6_000_00, taxpayerCents: 3_000_00, spouseCents: 3_000_00 + delta } },
        });
        const offResult = calculateReturn(offByOneDraft);
        expect(offResult.invariants).toEqual([]);
        expect(offResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(true);
        const offReadiness = filingReadiness(offByOneDraft, offResult);
        expect(offReadiness.status).toBe("draft");
        expect(offReadiness.reasons.map((r) => r.code)).toContain("STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED");
      }

      const unconfirmedDraft = readyMfsCommunityInput(state, wagesCents, fedWithheldCents, {
        ...baseForm,
        spouseAllocationConfirmed: false,
        stateWithholding: { [state]: { totalCents: 6_000_00, taxpayerCents: 3_000_00, spouseCents: 3_000_00 } },
      });
      const unconfirmedReadiness = filingReadiness(unconfirmedDraft, calculateReturn(unconfirmedDraft));
      expect(unconfirmedReadiness.status).toBe("draft");
      expect(unconfirmedReadiness.reasons.map((r) => r.code)).toContain("STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED");
    }
  });
});

function expectedDollars(cents: number): number {
  return Math.round(cents / 100) * 100;
}
