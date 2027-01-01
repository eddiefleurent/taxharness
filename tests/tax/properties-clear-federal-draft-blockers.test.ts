import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const child = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };

function wage(box1WagesCents: number, extra: Record<string, unknown> = {}) {
  return { id: "w1", employer: "Synthetic employer", owner: "primary" as const, box1WagesCents, box2FedWithheldCents: 0, ...extra };
}

function dependentDraft(wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [wage(wagesCents)],
    federalDependentCredits: { dependents: [child], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
    ...extra,
  };
}

describe("clearing federal draft blockers with explicit elections", () => {
  it("property: disability code 3 blocks only when before-minimum-retirement-age is undefined", () => {
    runProperty({
      name: "disability pension review election",
      runs: 120,
      baseSeed: 20250101,
      generate: (rng) => ({
        flag: rng.pick([undefined, true, false] as const),
        ira: rng.pick([false, true] as const),
        code: rng.pick(["3", "7", "31"] as const),
        amountCents: rng.pick([0, dollars(6_000)]),
      }),
      check: ({ flag, ira, code, amountCents }) => {
        const form = {
          id: "r1",
          payer: "Employer plan",
          owner: "primary" as const,
          box1GrossDistributionCents: amountCents,
          box2aTaxableAmountCents: amountCents,
          box7DistributionCode: code,
          iraSepSimple: ira,
          ...(flag === undefined ? {} : { disabilityBeforeMinimumRetirementAge: flag }),
        };
        const input = dependentDraft(0, { form1099Rs: [form] });
        const result = calculateReturn(input);
        const blocks = !ira && !code.startsWith("S") && flag === undefined && code.startsWith("3") && amountCents > 0;
        expect(result.warnings.some((w) => w.code === "DISABILITY_PENSION_REVIEW")).toBe(blocks);
        expect(filingReadiness(input, result).reasons.some((r) => r.code === "DISABILITY_PENSION_REVIEW")).toBe(blocks);
        const lines = result.federal.dependentCredits.schedule8812?.lines;
        if (lines && amountCents > 0 && code.startsWith("3") && !ira) {
          expect(lines["18a"]).toBe(flag === true ? amountCents : 0);
        }
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: Medicaid waiver II blocks only when election is undefined and otherwise moves earned income", () => {
    runProperty({
      name: "medicaid waiver election",
      runs: 120,
      baseSeed: 20250102,
      generate: (rng) => ({
        election: rng.pick([undefined, true, false] as const),
        wagesCents: rng.pick([dollars(5_000), dollars(20_000)]),
        waiverCents: rng.pick([0, dollars(5_000)]),
      }),
      check: ({ election, wagesCents, waiverCents }) => {
        const input = dependentDraft(wagesCents, {
          w2s: [wage(wagesCents, { box12: [{ code: "II", amountCents: waiverCents }] })],
          ...(election === undefined ? {} : { includeMedicaidWaiverInEarnedIncome: election }),
          earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        });
        const result = calculateReturn(input);
        const blocks = election === undefined && waiverCents > 0;
        expect(result.federal.dependentCredits.finding?.code === "medicaid_waiver").toBe(blocks);
        const familyReasons = familyFilingReadiness(input, result).reasons.map((r) => r.code);
        expect(familyReasons.some((code) => code.includes("MEDICAID_WAIVER"))).toBe(blocks);
        expect(filingReadiness(input, result).reasons.some((r) => r.code.includes("MEDICAID_WAIVER"))).toBe(blocks);
        const lines = result.federal.dependentCredits.schedule8812?.lines;
        if (!blocks && lines) {
          expect(lines["18a"]).toBe(wagesCents + (election === true ? waiverCents : 0));
        }
        expect(result.invariants).toEqual([]);
      },
    });
    const withWaiver = (election: boolean) =>
      calculateReturn(
        dependentDraft(dollars(5_000), {
          w2s: [wage(dollars(5_000), { box12: [{ code: "II", amountCents: dollars(5_000) }] })],
          includeMedicaidWaiverInEarnedIncome: election,
          earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        }),
      );
    expect(withWaiver(true).federal.earnedIncomeCreditCents).toBeGreaterThan(withWaiver(false).federal.earnedIncomeCreditCents);
    expect(withWaiver(true).federal.earnedIncomeCredit?.effectiveEarnedIncomeCents).toBe(dollars(10_000));
    expect(withWaiver(false).federal.earnedIncomeCredit?.effectiveEarnedIncomeCents).toBe(dollars(5_000));
  });

  it("property: combat pay Q counts on Schedule 8812 lines 18a/18b only when elected and preserves nonrefundable CTC when omitted", () => {
    runProperty({
      name: "combat pay election",
      runs: 120,
      baseSeed: 20250103,
      generate: (rng) => ({
        election: rng.pick([undefined, true, false] as const),
        wagesCents: rng.pick([dollars(5_000), dollars(20_000)]),
        combatCents: rng.pick([0, dollars(4_000)]),
      }),
      check: ({ election, wagesCents, combatCents }) => {
        const input = dependentDraft(wagesCents, {
          w2s: [wage(wagesCents, { box12: [{ code: "Q", amountCents: combatCents }] })],
          ...(election === undefined ? {} : { includeCombatPayInEarnedIncome: election }),
        });
        const result = calculateReturn(input);
        const blocks = election === undefined && combatCents > 0;
        if (blocks) {
          expect(result.federal.dependentCredits.finding?.message).toMatch(/Combat pay/);
          expect(result.federal.dependentCredits.additionalChildTaxCreditCents).toBe(0);
          const baselineFalse = calculateReturn(
            dependentDraft(wagesCents, {
              w2s: [wage(wagesCents, { box12: [{ code: "Q", amountCents: combatCents }] })],
              includeCombatPayInEarnedIncome: false,
            }),
          );
          expect(result.federal.dependentCredits.childTaxCreditAndOdcCents).toBe(
            baselineFalse.federal.dependentCredits.childTaxCreditAndOdcCents,
          );
          const lines = result.federal.dependentCredits.schedule8812?.lines;
          expect(lines?.[14]).toBe(baselineFalse.federal.dependentCredits.childTaxCreditAndOdcCents);
          expect(lines?.["18a"]).toBeUndefined();
          expect(lines?.["18b"]).toBeUndefined();
          expect(lines?.[27]).toBeUndefined();
        } else {
          expect(result.federal.dependentCredits.finding).toBeUndefined();
          const expectedCombat = election === true ? combatCents : 0;
          const lines = result.federal.dependentCredits.schedule8812?.lines;
          if (lines) {
            expect(lines["18b"]).toBe(expectedCombat);
            expect(lines["18a"]).toBe(wagesCents + expectedCombat);
          }
        }
        expect(result.invariants).toEqual([]);
      },
    });
    const eicWith = (top: boolean, nested: boolean) =>
      calculateReturn(
        dependentDraft(dollars(5_000), {
          w2s: [wage(dollars(5_000), { box12: [{ code: "Q", amountCents: dollars(5_000) }] })],
          includeCombatPayInEarnedIncome: top,
          earnedIncomeCredit: { qualifyingChildrenCount: 1, electNontaxableCombatPay: nested },
        }),
      );
    expect(eicWith(true, false).federal.earnedIncomeCredit?.effectiveEarnedIncomeCents).toBe(dollars(10_000));
    expect(eicWith(false, true).federal.earnedIncomeCredit?.effectiveEarnedIncomeCents).toBe(dollars(5_000));
    expect(eicWith(true, false).federal.earnedIncomeCreditCents).toBeGreaterThan(eicWith(false, true).federal.earnedIncomeCreditCents);
    expect(eicWith(true, false).federal.dependentCredits.schedule8812?.lines["18a"]).toBe(dollars(10_000));
    expect(eicWith(false, true).federal.dependentCredits.schedule8812?.lines["18a"]).toBe(dollars(5_000));
    expect(eicWith(true, false).federal.dependentCredits.schedule8812?.lines["18b"]).toBe(dollars(5_000));
    expect(eicWith(false, true).federal.dependentCredits.schedule8812?.lines["18b"]).toBe(0);
    const electedInput = dependentDraft(dollars(5_000), {
      w2s: [wage(dollars(5_000), { box12: [{ code: "Q", amountCents: dollars(5_000) }] })],
      includeCombatPayInEarnedIncome: true,
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
    });
    const electedResult = calculateReturn(electedInput);
    expect(mapForm1040Fields(electedInput, electedResult).text[FORM_1040_FIELDS.line1iCombatPayElection]).toBe(
      formatIrsDollarString(dollars(5_000), "cents"),
    );
    const notElectedInput = dependentDraft(dollars(5_000), {
      w2s: [wage(dollars(5_000), { box12: [{ code: "Q", amountCents: dollars(5_000) }] })],
      includeCombatPayInEarnedIncome: false,
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
    });
    expect(
      mapForm1040Fields(notElectedInput, calculateReturn(notElectedInput)).text[FORM_1040_FIELDS.line1iCombatPayElection],
    ).toBeUndefined();
  });

  it("computes taxable 1099-G refunds under the Pub 525 tax-benefit worksheet and clears the warning only when confirmed", () => {
    const base = (extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [wage(dollars(40_000))],
      federalDependentCredits: { dependents: [], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
      ...extra,
    });
    const withRefund = (box2: number, extra: Partial<TaxReturnInputDraft> = {}) =>
      base({
        form1099Gs: [
          { id: "g1", owner: "primary", box1UnemploymentCents: 0, box2StateLocalRefundCents: box2, box4FederalWithholdingCents: 0 },
        ],
        ...extra,
      });
    const baseline = calculateReturn(base());

    const unconfirmed = calculateReturn(withRefund(dollars(3_000)));
    expect(unconfirmed.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(true);
    expect(unconfirmed.federal.otherIncomeCents).toBe(baseline.federal.otherIncomeCents);
    expect(unconfirmed.federal.taxableStateTaxRefundCents ?? 0).toBe(0);

    const noBenefit = calculateReturn(withRefund(dollars(3_000), { priorYearItemizedDeductions: false }));
    expect(noBenefit.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(false);
    expect(noBenefit.federal.otherIncomeCents).toBe(baseline.federal.otherIncomeCents);
    expect(noBenefit.federal.taxableStateTaxRefundCents ?? 0).toBe(0);

    const cases: Array<{ box2: number; saltPaid: number; saltCap: number; excess: number; taxable: number }> = [
      { box2: 200_000, saltPaid: 1_200_000, saltCap: 1_000_000, excess: 500_000, taxable: 0 },
      { box2: 300_000, saltPaid: 1_200_000, saltCap: 1_000_000, excess: 500_000, taxable: 100_000 },
      { box2: 300_000, saltPaid: 900_000, saltCap: 1_000_000, excess: 80_000, taxable: 80_000 },
      { box2: 300_000, saltPaid: 900_000, saltCap: 1_000_000, excess: 500_000, taxable: 300_000 },
      { box2: 300_000, saltPaid: 1_050_000, saltCap: 1_000_000, excess: 500_000, taxable: 250_000 },
    ];
    for (const c of cases) {
      const result = calculateReturn(
        withRefund(c.box2, {
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: c.saltPaid,
          priorYearSaltCapCents: c.saltCap,
          priorYearItemizedExcessOverStandardCents: c.excess,
        }),
      );
      expect(result.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(false);
      expect(result.federal.taxableStateTaxRefundCents ?? 0).toBe(c.taxable);
      expect(result.federal.otherIncomeCents).toBe(baseline.federal.otherIncomeCents + c.taxable);
      expect(result.federal.agiCents).toBe(baseline.federal.agiCents + c.taxable);
      expect(result.invariants).toEqual([]);
    }

    const nested = calculateReturn(
      withRefund(dollars(3_000), {
        priorYearStateRefundWorksheet: {
          itemizedDeductions: true,
          saltPaidCents: 900_000,
          saltCapCents: 1_000_000,
          itemizedExcessOverStandardCents: 80_000,
        },
      }),
    );
    expect(nested.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(false);
    expect(nested.federal.taxableStateTaxRefundCents).toBe(80_000);

    const partial = calculateReturn(withRefund(dollars(3_000), { priorYearItemizedDeductions: true, priorYearSaltPaidCents: 900_000 }));
    expect(partial.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(true);
    expect(partial.federal.otherIncomeCents).toBe(baseline.federal.otherIncomeCents);

    const noSaltPaid = calculateReturn(
      withRefund(dollars(3_000), { priorYearItemizedDeductions: true, priorYearItemizedExcessOverStandardCents: 500_000 }),
    );
    expect(noSaltPaid.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(true);
    expect(noSaltPaid.federal.taxableStateTaxRefundCents ?? 0).toBe(0);

    const defaultCap = calculateReturn(
      withRefund(300_000, {
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: 1_200_000,
        priorYearItemizedExcessOverStandardCents: 500_000,
      }),
    );
    expect(defaultCap.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(false);
    expect(defaultCap.federal.taxableStateTaxRefundCents).toBe(100_000);

    const defaultCapMfs = calculateReturn(
      withRefund(300_000, {
        filingStatus: "mfs",
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: 700_000,
        priorYearItemizedExcessOverStandardCents: 500_000,
      }),
    );
    expect(defaultCapMfs.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(false);
    expect(defaultCapMfs.federal.taxableStateTaxRefundCents).toBe(100_000);

    const obbbaNoCap = calculateReturn(
      withRefund(300_000, {
        taxYear: 2026,
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: 1_200_000,
        priorYearItemizedExcessOverStandardCents: 500_000,
      }),
    );
    expect(obbbaNoCap.warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(true);
    expect(obbbaNoCap.federal.taxableStateTaxRefundCents ?? 0).toBe(0);

    const s1Input = TaxReturnInputSchema.parse(
      withRefund(300_000, {
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: 900_000,
        priorYearSaltCapCents: 1_000_000,
        priorYearItemizedExcessOverStandardCents: 80_000,
      }),
    );
    const s1Result = calculateReturn(s1Input);
    const s1 = mapSchedule1Fields(s1Input, s1Result);
    expect(s1.text[SCHEDULE_1_FIELDS.line1TaxableStateTaxRefunds]).toBe(formatIrsDollarString(80_000, "cents"));
    expect(s1.text[SCHEDULE_1_FIELDS.line8zOtherIncome]).toBeUndefined();
    expect(s1.text[SCHEDULE_1_FIELDS.line9TotalOtherIncome]).toBeUndefined();
    expect(s1.text[SCHEDULE_1_FIELDS.line10AdditionalIncome]).toBe(formatIrsDollarString(80_000, "cents"));
  });

  it("excludes spouse forms on MFS/QSS from disability, 1099-G, and W-2 Box 12 reviews", () => {
    const base = (extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "cents",
      state: "none",
      w2s: [wage(0)],
      federalDependentCredits: { dependents: [], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
      ...extra,
    });
    const spouseDisability = base({
      form1099Rs: [
        {
          id: "r1",
          payer: "Employer plan",
          owner: "spouse",
          box1GrossDistributionCents: dollars(6_000),
          box2aTaxableAmountCents: dollars(6_000),
          box7DistributionCode: "3",
          iraSepSimple: false,
        },
      ],
    });
    expect(calculateReturn(spouseDisability).warnings.some((w) => w.code === "DISABILITY_PENSION_REVIEW")).toBe(false);
    const primaryDisability = base({
      form1099Rs: [
        {
          id: "r1",
          payer: "Employer plan",
          owner: "primary",
          box1GrossDistributionCents: dollars(6_000),
          box2aTaxableAmountCents: dollars(6_000),
          box7DistributionCode: "3",
          iraSepSimple: false,
        },
      ],
    });
    expect(calculateReturn(primaryDisability).warnings.some((w) => w.code === "DISABILITY_PENSION_REVIEW")).toBe(true);

    const spouse1099G = base({
      form1099Gs: [
        { id: "g1", owner: "spouse", box1UnemploymentCents: 0, box2StateLocalRefundCents: dollars(1_000), box4FederalWithholdingCents: 0 },
      ],
    });
    expect(calculateReturn(spouse1099G).warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(false);
    const primary1099G = base({
      form1099Gs: [
        { id: "g1", owner: "primary", box1UnemploymentCents: 0, box2StateLocalRefundCents: dollars(1_000), box4FederalWithholdingCents: 0 },
      ],
    });
    expect(calculateReturn(primary1099G).warnings.some((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(true);

    const qssSpouseWaiver = dependentDraft(dollars(5_000), {
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      w2s: [
        wage(dollars(5_000)),
        {
          id: "w2",
          employer: "Spouse employer",
          owner: "spouse" as const,
          box1WagesCents: 0,
          box2FedWithheldCents: 0,
          box12: [{ code: "II", amountCents: dollars(5_000) }],
        },
      ],
    });
    const qssResult = calculateReturn(qssSpouseWaiver);
    expect(qssResult.federal.dependentCredits.finding?.code).not.toBe("medicaid_waiver");
    expect(familyFilingReadiness(qssSpouseWaiver, qssResult).reasons.map((r) => r.code)).not.toContain("MEDICAID_WAIVER_REVIEW");
    const mfjSpouseWaiver = dependentDraft(dollars(5_000), {
      filingStatus: "mfj",
      w2s: [
        wage(dollars(5_000)),
        {
          id: "w2",
          employer: "Spouse employer",
          owner: "spouse" as const,
          box1WagesCents: 0,
          box2FedWithheldCents: 0,
          box12: [{ code: "II", amountCents: dollars(5_000) }],
        },
      ],
    });
    expect(calculateReturn(mfjSpouseWaiver).federal.dependentCredits.finding?.code).toBe("medicaid_waiver");
  });

  it("property: NY MCTMT fence code matches the zone review warning", () => {
    runProperty({
      name: "NY MCTMT fence alignment",
      runs: 40,
      baseSeed: 20250104,
      generate: (rng) => ({ seCents: rng.pick([dollars(20_000), dollars(80_000)]), zone: rng.pick([undefined, "none", "zone1"] as const) }),
      check: ({ seCents, zone }) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "NY",
          federalDependentCredits: { dependents: [], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
          w2s: [wage(dollars(90_000))],
          scheduleCNetProfitCents: seCents,
          ...(zone === undefined ? {} : { nyLocalResidency: { mctmtZone: zone } }),
        };
        const result = calculateReturn(input);
        const readiness = filingReadiness(input, result);
        const warningCodes = result.warnings.map((w) => w.code);
        const reasonCodes = readiness.reasons.map((r) => r.code);
        expect(warningCodes).not.toContain("NY_MCTMT_NOT_CALCULATED");
        expect(reasonCodes).not.toContain("NY_MCTMT_NOT_CALCULATED");
        expect(readiness.manualSteps.map((s) => s.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
        const fires = zone === undefined && seCents === dollars(80_000);
        expect(warningCodes.includes("NY_MCTMT_ZONE_REVIEW")).toBe(fires);
        expect(reasonCodes.includes("NY_MCTMT_ZONE_REVIEW")).toBe(fires);
        expect(readiness.manualSteps.map((s) => s.code).includes("NY_MCTMT_ZONE_REVIEW")).toBe(fires);
        if (fires) {
          expect(readiness.reasons.find((r) => r.code === "NY_MCTMT_ZONE_REVIEW")?.message).toMatch(/mctmtZone/);
        }
        if (warningCodes.includes("NY_MCTMT_ZONE_REVIEW")) {
          expect(reasonCodes).toContain("NY_MCTMT_ZONE_REVIEW");
          expect(readiness.manualSteps.map((s) => s.code)).toContain("NY_MCTMT_ZONE_REVIEW");
        }
      },
    });
  });

  it("property: Form 1099-G state refund blocks readiness until confirmed and enforces 2026 OBBBA SALT cap floor", () => {
    function pub525Oracle(params: {
      taxYear: 2025 | 2026;
      filingStatus: "single" | "mfj" | "mfs" | "hoh";
      box2Cents: number;
      itemized: boolean | undefined;
      saltPaidCents: number | undefined;
      saltCapCents: number | undefined;
      excessCents: number | undefined;
    }): { confirmed: boolean; missing2026Cap: boolean; taxableCents: number } {
      const floorCents = params.filingStatus === "mfs" ? dollars(5_000) : dollars(10_000);
      if (params.itemized === false) return { confirmed: true, missing2026Cap: false, taxableCents: 0 };
      if (params.itemized !== true || params.saltPaidCents === undefined || params.excessCents === undefined) {
        return { confirmed: false, missing2026Cap: false, taxableCents: 0 };
      }
      if (params.taxYear === 2026 && params.saltCapCents === undefined && params.saltPaidCents > floorCents) {
        return { confirmed: false, missing2026Cap: true, taxableCents: 0 };
      }
      const effectiveCap = params.saltCapCents ?? floorCents;
      const disallowedSalt = Math.max(0, params.saltPaidCents - effectiveCap);
      const refundReducingDeduction = Math.max(0, params.box2Cents - disallowedSalt);
      const taxableCents = Math.min(refundReducingDeduction, params.excessCents);
      return { confirmed: true, missing2026Cap: false, taxableCents };
    }

    runProperty({
      name: "1099-G Pub 525 refund readiness and 2026 OBBBA SALT cap floor",
      runs: 160,
      baseSeed: 20260109,
      generate: (rng) => {
        const taxYear = rng.pick([2025, 2026] as const);
        const filingStatus = rng.pick(["single", "mfj", "mfs", "hoh"] as const);
        const itemized = rng.pick([undefined, false, true] as const);
        const floor = filingStatus === "mfs" ? 5_000 : 10_000;
        const saltPaidCents = rng.pick([undefined, dollars(floor - 2_000), dollars(floor), dollars(floor + 2_000), dollars(25_000)]);
        const saltCapCents = rng.pick([undefined, dollars(floor), dollars(floor * 2), dollars(floor * 4)]);
        const excessCents = rng.pick([undefined, dollars(800), dollars(5_000)]);
        const box2Cents = dollars(rng.int(500, 4_000));
        return { taxYear, filingStatus, itemized, saltPaidCents, saltCapCents, excessCents, box2Cents };
      },
      check: (c) => {
        const input: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          ...(c.filingStatus === "mfs" ? { spouseItemizes: false } : {}),
          ...(c.filingStatus === "hoh" ? { reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] } : {}),
          roundingMode: "wholeDollar",
          state: "none",
          w2s: [wage(dollars(100_000), { box2FedWithheldCents: dollars(25_000) })],
          federalDependentCredits: { dependents: [], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
          form1099Gs: [
            {
              id: "g1",
              owner: "primary",
              box1UnemploymentCents: 0,
              box2StateLocalRefundCents: c.box2Cents,
              box3RefundYear: c.taxYear - 1,
              box4FederalWithholdingCents: 0,
            },
          ],
          ...(c.itemized === undefined ? {} : { priorYearItemizedDeductions: c.itemized }),
          ...(c.saltPaidCents === undefined ? {} : { priorYearSaltPaidCents: c.saltPaidCents }),
          ...(c.saltCapCents === undefined ? {} : { priorYearSaltCapCents: c.saltCapCents }),
          ...(c.excessCents === undefined ? {} : { priorYearItemizedExcessOverStandardCents: c.excessCents }),
        };
        const expected = pub525Oracle(c);
        const result = calculateReturn(input);
        const readiness = filingReadiness(input, result);
        const plan = buildFilingPlan(input, result);
        const refundWarning = result.warnings.find((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW");

        expect(result.invariants).toEqual([]);
        expect(result.federal.taxableStateTaxRefundCents ?? 0).toBe(expected.taxableCents);
        expect(Boolean(refundWarning)).toBe(!expected.confirmed);
        expect(readiness.status).toBe(expected.confirmed ? "ready" : "draft");
        expect(readiness.reasons.some((r) => r.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(!expected.confirmed);
        expect(readiness.manualSteps.some((s) => s.code === "FORM_1099G_STATE_REFUND_REVIEW")).toBe(!expected.confirmed);
        expect(plan.readyToFile).toBe(expected.confirmed);
        if (refundWarning) {
          if (expected.missing2026Cap) {
            expect(refundWarning.message).toContain("priorYearSaltCapCents");
            expect(refundWarning.message).toContain("OBBBA");
          } else {
            expect(refundWarning.message).not.toContain("priorYearSaltCapCents");
          }
        }
      },
    });

    const base2026: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [wage(dollars(100_000), { box2FedWithheldCents: dollars(25_000) })],
      federalDependentCredits: { dependents: [], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
      form1099Gs: [
        {
          id: "g1",
          owner: "primary",
          box1UnemploymentCents: 0,
          box2StateLocalRefundCents: dollars(3_000),
          box3RefundYear: 2025,
          box4FederalWithholdingCents: 0,
        },
      ],
      priorYearItemizedDeductions: true,
      priorYearSaltPaidCents: dollars(12_000),
      priorYearItemizedExcessOverStandardCents: dollars(5_000),
    };
    const missingCapResult = calculateReturn(base2026);
    expect(buildFilingPlan(base2026, missingCapResult).readyToFile).toBe(false);
    expect(missingCapResult.federal.taxableStateTaxRefundCents ?? 0).toBe(0);
    expect(missingCapResult.warnings.find((w) => w.code === "FORM_1099G_STATE_REFUND_REVIEW")?.message).toContain("priorYearSaltCapCents");

    const withCapInput: TaxReturnInputDraft = { ...base2026, priorYearSaltCapCents: dollars(40_000) };
    const withCapResult = calculateReturn(withCapInput);
    expect(buildFilingPlan(withCapInput, withCapResult).readyToFile).toBe(true);
    expect(withCapResult.federal.taxableStateTaxRefundCents).toBe(dollars(3_000));
    expect(withCapResult.federal.totalTaxCents - missingCapResult.federal.totalTaxCents).toBe(dollars(660));
  });
});
