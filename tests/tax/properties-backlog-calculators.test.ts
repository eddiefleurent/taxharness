import { describe, expect, it } from "vitest";
import { calculateForm8863 } from "../../src/tax/core/form-8863.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { Form1099RSchema, ScheduleEPropertyInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { disabilityPensionEarnedIncomeCents, disabilityPensionReview } from "../../src/tax/disability-retirement.js";
import type { Form4562Result } from "../../src/tax/form-4562-types.js";
import { applyScheduleEDepreciation } from "../../src/tax/form-8582-depreciation.js";
import { type Form8863Student, mergeForm8863, mergeForm8863WithStats } from "../../src/tax/form-8863-merge.js";
import { runProperty } from "../helpers/property-harness.js";

function makeForm4562(assets: Array<{ activityIndex?: number; totalDepreciationCents: number }>): Form4562Result {
  const scheduleEDepreciationCents = assets.reduce((sum, a) => sum + Math.max(0, a.totalDepreciationCents), 0);
  const scheduleEDepreciationByActivityCents: Record<number, number> = {};
  for (const a of assets) {
    if (a.activityIndex !== undefined) {
      scheduleEDepreciationByActivityCents[a.activityIndex] =
        (scheduleEDepreciationByActivityCents[a.activityIndex] ?? 0) + Math.max(0, a.totalDepreciationCents);
    }
  }
  return {
    assets: assets.map((a, i) => ({
      activity: "scheduleE" as const,
      ...(a.activityIndex !== undefined ? { activityIndex: a.activityIndex } : {}),
      owner: "primary" as const,
      description: `Asset ${i}`,
      costBasisCents: a.totalDepreciationCents,
      businessUsePercent: 100,
      depreciableBasisCents: a.totalDepreciationCents,
      placedInServiceYear: 2026,
      recoveryPeriodYears: 5,
      convention: "HY" as const,
      method: "200DB" as const,
      section179ElectedCents: 0,
      section179TentativeCents: 0,
      section179AllowedCents: 0,
      bonusRatePercent: 100,
      bonusDepreciationCents: a.totalDepreciationCents,
      macrsBasisCents: 0,
      macrsDepreciationCents: 0,
      totalDepreciationCents: a.totalDepreciationCents,
      priorDepreciationCents: 0,
      remainingBasisCents: 0,
    })),
    section179DollarLimitCents: 0,
    section179PhaseoutThresholdCents: 0,
    section179TotalPropertyCostCents: 0,
    section179PhaseoutReductionCents: 0,
    section179ReducedDollarLimitCents: 0,
    section179PriorCarryforwardInCents: 0,
    section179TentativeCents: 0,
    section179BusinessIncomeLimitCents: 0,
    section179AllowedCents: 0,
    section179CarryforwardOutCents: 0,
    bonusDepreciationCents: scheduleEDepreciationCents,
    macrsDepreciationCents: 0,
    totalDepreciationCents: scheduleEDepreciationCents,
    scheduleCDepreciationCents: 0,
    primaryScheduleCDepreciationCents: 0,
    spouseScheduleCDepreciationCents: 0,
    scheduleEDepreciationCents,
    scheduleEDepreciationByActivityCents,
  };
}

describe("property: Schedule E depreciation routing and OOB warnings", () => {
  it("emits a warning on out-of-bounds activityIndex for both Schedule E properties and passive activities", () => {
    runProperty({
      name: "schedule-e-oob-activity-index-warning",
      runs: 40,
      baseSeed: 0x8582_0001,
      generate: (rng) => ({ manualCents: rng.int(0, 20_000) * 100, oobCents: rng.int(500, 30_000) * 100, oobIndex: rng.int(2, 9) }),
      check: (c) => {
        const propInput = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          scheduleEProperties: [ScheduleEPropertyInputSchema.parse({ rentsReceivedCents: 4_000_000, depreciationCents: c.manualCents })],
        });
        const propRes = applyScheduleEDepreciation(
          propInput,
          makeForm4562([{ activityIndex: c.oobIndex, totalDepreciationCents: c.oobCents }]),
          0,
        );
        expect(propRes.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);
        expect(propRes.passiveInput.scheduleEProperties?.[0]?.depreciationCents).toBe(Math.max(c.manualCents, c.oobCents));

        const passiveInput = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          passiveActivities: [
            {
              id: "pa-0",
              name: "Rental 0",
              category: "activeRental",
              currentIncomeOrLossCents: 500_000,
              priorSuspendedLossCents: 0,
              priorSuspendedLossActiveRental: true,
              disposed: false,
            },
          ],
        });
        const passiveRes = applyScheduleEDepreciation(
          passiveInput,
          makeForm4562([{ activityIndex: c.oobIndex, totalDepreciationCents: c.oobCents }]),
          0,
        );
        expect(passiveRes.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);
        expect(passiveRes.additionalRentalCents).toBe(-c.oobCents);
        expect(passiveRes.passiveInput.passiveActivities?.[0]?.currentIncomeOrLossCents).toBe(500_000);
      },
    });
  });

  it("applies identical depreciation math for single-property and multi-property unlinked pools", () => {
    runProperty({
      name: "schedule-e-single-vs-multi-symmetry",
      runs: 50,
      baseSeed: 0x8582_0002,
      generate: (rng) => ({
        manual0: rng.int(1, 25_000) * 100,
        manual1: rng.int(1, 25_000) * 100,
        linked0: rng.int(0, 20_000) * 100,
        unlinked: rng.int(100, 20_000) * 100,
      }),
      check: (c) => {
        const assets: Array<{ activityIndex?: number; totalDepreciationCents: number }> = [
          ...(c.linked0 > 0 ? [{ activityIndex: 0, totalDepreciationCents: c.linked0 }] : []),
          { totalDepreciationCents: c.unlinked },
        ];
        const f4562 = makeForm4562(assets);

        const singleInput = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          scheduleEProperties: [
            ScheduleEPropertyInputSchema.parse({ rentsReceivedCents: 5_000_000, depreciationCents: c.manual0 }),
            ScheduleEPropertyInputSchema.parse({ propertyType: "6", royaltiesReceivedCents: 1_000_000, depreciationCents: c.manual1 }),
          ],
        });
        const multiInput = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          scheduleEProperties: [
            ScheduleEPropertyInputSchema.parse({ rentsReceivedCents: 5_000_000, depreciationCents: c.manual0 }),
            ScheduleEPropertyInputSchema.parse({ rentsReceivedCents: 3_000_000, depreciationCents: c.manual1 }),
          ],
        });

        const singleRes = applyScheduleEDepreciation(singleInput, f4562, 0);
        const multiRes = applyScheduleEDepreciation(multiInput, f4562, 0);
        const expectedDep0 = Math.max(c.manual0, c.linked0 + c.unlinked);

        expect(singleRes.passiveInput.scheduleEProperties?.[0]?.depreciationCents).toBe(expectedDep0);
        expect(multiRes.passiveInput.scheduleEProperties?.[0]?.depreciationCents).toBe(expectedDep0);
        expect(singleRes.passiveInput.scheduleEProperties?.[1]?.depreciationCents).toBe(c.manual1);
        expect(multiRes.passiveInput.scheduleEProperties?.[1]?.depreciationCents).toBe(c.manual1);
        expect(multiRes.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);
      },
    });
  });
});

describe("property: disability retirement earned income and review gating", () => {
  it("routes non-IRA disability pensions before MRA by owner and includesSpouseWages", () => {
    runProperty({
      name: "disability-pension-earned-income-routing",
      runs: 50,
      baseSeed: 0x72d1_0001,
      generate: (rng) => ({
        primaryTaxable: rng.int(0, 50_000) * 100 + rng.int(0, 99),
        spouseTaxable: rng.int(0, 50_000) * 100 + rng.int(0, 99),
        primaryIsDisability: rng.bool(),
        spouseIsDisability: rng.bool(),
        primaryIsIra: rng.bool(),
        spouseIsIra: rng.bool(),
        includesSpouseWages: rng.bool(),
        mode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: (c) => {
        const math = makeLineMath(c.mode);
        const form1099Rs = [
          Form1099RSchema.parse({
            id: "r-p",
            payer: "Employer A",
            owner: "primary",
            box1GrossDistributionCents: c.primaryTaxable,
            box2aTaxableAmountCents: c.primaryTaxable,
            box7DistributionCode: "3",
            iraSepSimple: c.primaryIsIra,
            disabilityBeforeMinimumRetirementAge: c.primaryIsDisability,
          }),
          Form1099RSchema.parse({
            id: "r-s",
            payer: "Employer B",
            owner: "spouse",
            box1GrossDistributionCents: c.spouseTaxable,
            box2aTaxableAmountCents: c.spouseTaxable,
            box7DistributionCode: "3",
            iraSepSimple: c.spouseIsIra,
            disabilityBeforeMinimumRetirementAge: c.spouseIsDisability,
          }),
        ];
        const expectedPrimary = c.primaryIsDisability && !c.primaryIsIra ? math.line(c.primaryTaxable) : 0;
        const expectedSpouse = c.spouseIsDisability && !c.spouseIsIra ? math.line(c.spouseTaxable) : 0;
        const expectedAll = expectedPrimary + (c.includesSpouseWages ? expectedSpouse : 0);

        expect(disabilityPensionEarnedIncomeCents({ form1099Rs }, { includesSpouseWages: c.includesSpouseWages }, math)).toBe(expectedAll);
        expect(disabilityPensionEarnedIncomeCents({ form1099Rs }, { includesSpouseWages: c.includesSpouseWages }, math, "primary")).toBe(
          expectedPrimary,
        );
        expect(disabilityPensionEarnedIncomeCents({ form1099Rs }, { includesSpouseWages: c.includesSpouseWages }, math, "spouse")).toBe(
          expectedSpouse,
        );
      },
    });
  });

  it("emits DISABILITY_PENSION_REVIEW only for unclassified non-IRA code-3 distributions with positive gross", () => {
    const baseRow = Form1099RSchema.parse({
      id: "r-code3",
      payer: "Plan",
      owner: "primary",
      box1GrossDistributionCents: 100_000,
      box7DistributionCode: "3",
    });
    expect(disabilityPensionReview({ taxYear: 2025, filingStatus: "single", form1099Rs: [baseRow] })?.code).toBe(
      "DISABILITY_PENSION_REVIEW",
    );
    expect(
      disabilityPensionReview({
        taxYear: 2025,
        filingStatus: "single",
        form1099Rs: [{ ...baseRow, disabilityBeforeMinimumRetirementAge: false }],
      }),
    ).toBeUndefined();
    expect(
      disabilityPensionReview({ taxYear: 2025, filingStatus: "single", form1099Rs: [{ ...baseRow, iraSepSimple: true }] }),
    ).toBeUndefined();
    expect(
      disabilityPensionReview({ taxYear: 2025, filingStatus: "single", form1099Rs: [{ ...baseRow, owner: "spouse" }] }),
    ).toBeUndefined();
  });
});

describe("property: Form 8863 student merge key-order invariance and cap", () => {
  it("deduplicates identical students regardless of student.details property insertion order", () => {
    runProperty({
      name: "form8863-student-details-key-order-invariant",
      runs: 50,
      baseSeed: 0x8863_0001,
      generate: (rng) => ({
        name: `Student ${rng.int(1, 999)}`,
        ssn: `000-00-${String(rng.int(1000, 9999))}`,
        institution: `University ${rng.int(1, 50)}`,
        address: `${rng.int(100, 999)} College Ave`,
        ein: `12-${String(rng.int(1000000, 9999999))}`,
        received1098T: rng.bool(),
        prior1098TBox7: rng.bool(),
        fourPriorYears: rng.bool(),
        halfTime: rng.bool(),
        completedFourYears: rng.bool(),
        felony: rng.bool(),
        noSecondInstitution: rng.bool(),
        creditType: rng.pick(["aotc", "llc"] as const),
        expensesCents: rng.int(100, 10_000) * 100,
      }),
      check: (c) => {
        const studentA: Form8863Student = {
          id: "s-1",
          creditType: c.creditType,
          qualifiedExpensesCents: c.expensesCents,
          meetsAotcEligibility: true,
          details: {
            name: c.name,
            ssn: c.ssn,
            noSecondInstitution: c.noSecondInstitution,
            institution: c.institution,
            address: c.address,
            ein: c.ein,
            received1098T: c.received1098T,
            prior1098TBox7: c.prior1098TBox7,
            fourPriorYears: c.fourPriorYears,
            halfTime: c.halfTime,
            completedFourYears: c.completedFourYears,
            felony: c.felony,
          },
        };
        const studentB: Form8863Student = {
          id: "s-2",
          creditType: c.creditType,
          qualifiedExpensesCents: c.expensesCents,
          meetsAotcEligibility: true,
          details: {
            felony: c.felony,
            completedFourYears: c.completedFourYears,
            halfTime: c.halfTime,
            fourPriorYears: c.fourPriorYears,
            prior1098TBox7: c.prior1098TBox7,
            received1098T: c.received1098T,
            ein: c.ein,
            address: c.address,
            institution: c.institution,
            noSecondInstitution: c.noSecondInstitution,
            ssn: c.ssn,
            name: c.name,
          },
        };
        let overflowCount = 0;
        const base = { students: [studentA] };
        const merged = mergeForm8863(base, { students: [studentB] }, () => {
          overflowCount += 1;
        });
        expect(merged).toBe(base);
        expect(merged?.students).toHaveLength(1);
        expect(overflowCount).toBe(0);
      },
    });
  });

  it("preserves the 20-student cap and invokes onOverflow only when distinct students exceed 20", () => {
    const mk = (idx: number, reversed = false): Form8863Student => ({
      id: `s-${idx}`,
      creditType: "aotc",
      qualifiedExpensesCents: 400_000,
      meetsAotcEligibility: true,
      details: reversed
        ? { ssn: `000-00-${String(1000 + idx)}`, name: `Student ${idx}` }
        : { name: `Student ${idx}`, ssn: `000-00-${String(1000 + idx)}` },
    });
    const fullBase = { students: Array.from({ length: 20 }, (_, i) => mk(i, false)) };
    const overflows: string[] = [];
    const sameReordered = mergeForm8863(fullBase, { students: [mk(0, true), mk(19, true)] }, (msg) => overflows.push(msg));
    expect(sameReordered).toBe(fullBase);
    expect(overflows).toHaveLength(0);

    const withExtra = mergeForm8863(fullBase, { students: [mk(0, true), mk(20, false)] }, (msg) => overflows.push(msg));
    expect(withExtra?.students).toHaveLength(20);
    expect(overflows).toHaveLength(1);

    const nineteenBase = { students: Array.from({ length: 19 }, (_, i) => mk(i, false)) };
    const partialOverflows: string[] = [];
    const mergedToCap = mergeForm8863(nineteenBase, { students: [mk(19, false), mk(20, false)] }, (msg) => partialOverflows.push(msg));
    expect(mergedToCap?.students).toHaveLength(20);
    expect(partialOverflows).toHaveLength(1);
  });

  it("deduplicates corrected and second-school Form 1098-T students by SSN or normalized name and caps tentative AOTC at $2,500", () => {
    runProperty({
      name: "form-8863-identity-dedup-and-conflict",
      runs: 80,
      baseSeed: 0x2026_8864,
      generate: (rng) => ({
        originalExpensesCents: rng.int(100_000, 600_000),
        correctedExpensesCents: rng.int(100_000, 600_000),
        useSsn: rng.bool(),
        ssnTail: String(rng.int(1000, 9999)),
        secondSchool: rng.bool(),
        creditFlip: rng.bool(),
      }),
      check: (c) => {
        const baseStudent: Form8863Student = {
          id: "1098t-0",
          creditType: "aotc",
          qualifiedExpensesCents: c.originalExpensesCents,
          meetsAotcEligibility: true,
          details: {
            name: "Alex Smith",
            ...(c.useSsn ? { ssn: `000-00-${c.ssnTail}` } : {}),
            institution: "State University",
            received1098T: true,
            halfTime: true,
          },
        };
        const incomingStudent: Form8863Student = {
          id: "1098t-0",
          creditType: c.creditFlip ? "llc" : "aotc",
          qualifiedExpensesCents: c.correctedExpensesCents,
          meetsAotcEligibility: !c.creditFlip,
          details: {
            name: c.useSsn ? "A. Smith" : "  alex   SMITH ",
            ...(c.useSsn ? { ssn: `00000${c.ssnTail}` } : {}),
            institution: c.secondSchool ? "Community College" : "State University",
            received1098T: true,
            halfTime: !c.creditFlip,
          },
        };
        const conflicts: string[] = [];
        const base = { students: [baseStudent] };
        const result = mergeForm8863WithStats(base, { students: [incomingStudent] }, undefined, (msg) => conflicts.push(msg));
        expect(result.form8863).toBe(base);
        expect(result.form8863?.students).toHaveLength(1);
        expect(result.added).toBe(0);
        expect(result.skipped).toBe(1);
        const differs = c.originalExpensesCents !== c.correctedExpensesCents || c.secondSchool || c.creditFlip;
        expect(conflicts).toHaveLength(differs ? 1 : 0);

        const calc = calculateForm8863(
          {
            underAge24KiddieTaxIneligible: false,
            students: result.form8863!.students.map((s) => ({ ...s, meetsAotcEligibility: s.meetsAotcEligibility ?? true })),
          },
          taxParamsFor(2025, "single"),
          6_000_000,
          1_000_000,
          makeLineMath("cents"),
        );
        expect(calc.result.tentativeAotcCents).toBeLessThanOrEqual(250_000);
      },
    });

    const unnamedBase = {
      students: [
        { id: "1098t-0", creditType: "aotc" as const, qualifiedExpensesCents: 400_000, details: { institution: "State University" } },
      ],
    };
    const unnamedDistinct = {
      students: [
        { id: "1098t-0", creditType: "aotc" as const, qualifiedExpensesCents: 350_000, details: { institution: "State University" } },
      ],
    };
    const unnamedConflicts: string[] = [];
    const mergedUnnamed = mergeForm8863WithStats(unnamedBase, unnamedDistinct, undefined, (msg) => unnamedConflicts.push(msg));
    expect(mergedUnnamed.form8863?.students).toHaveLength(2);
    expect(mergedUnnamed.added).toBe(1);
    expect(mergedUnnamed.skipped).toBe(0);
    expect(unnamedConflicts).toHaveLength(0);

    const dupUnnamed = mergeForm8863WithStats(unnamedBase, unnamedBase, undefined, (msg) => unnamedConflicts.push(msg));
    expect(dupUnnamed.form8863).toBe(unnamedBase);
    expect(dupUnnamed.added).toBe(0);
    expect(dupUnnamed.skipped).toBe(1);
    expect(unnamedConflicts).toHaveLength(0);

    const initialConflicts: string[] = [];
    const initialDup = mergeForm8863WithStats(
      undefined,
      {
        students: [
          { id: "1098t-0", creditType: "aotc", qualifiedExpensesCents: 400_000, details: { name: "Alex Smith", institution: "State U" } },
          { id: "1098t-1", creditType: "aotc", qualifiedExpensesCents: 350_000, details: { name: "Alex Smith", institution: "State U" } },
        ],
      },
      undefined,
      (msg) => initialConflicts.push(msg),
    );
    expect(initialDup.form8863?.students).toHaveLength(1);
    expect(initialDup.added).toBe(1);
    expect(initialDup.skipped).toBe(1);
    expect(initialConflicts).toHaveLength(1);
  });

  it("keeps both same-name no-SSN Form 8863 students on initial import when institution, expenses, and credit type match", () => {
    runProperty({
      name: "form-8863-initial-same-name-identical-details-retained",
      runs: 50,
      baseSeed: 0x8863_0302,
      generate: (rng) => ({
        expensesCents: rng.cents(1_000, 6_000),
        institution: rng.pick(["State University", "City College", "Tech Institute"]),
        creditType: rng.pick(["aotc", "llc"] as const),
        spacedName: rng.bool(),
      }),
      check: (c) => {
        const make = (id: string, name: string): Form8863Student => ({
          id,
          creditType: c.creditType,
          qualifiedExpensesCents: c.expensesCents,
          meetsAotcEligibility: c.creditType === "aotc",
          details: { name, institution: c.institution },
        });
        const warnings: string[] = [];
        const incoming = { students: [make("s-1", "Alex Smith"), make("s-2", c.spacedName ? "  alex   SMITH " : "Alex Smith")] };
        const result = mergeForm8863WithStats(undefined, incoming, undefined, (message) => warnings.push(message));
        expect(result.form8863?.students).toHaveLength(2);
        expect(result.form8863?.students.map((student) => student.id)).toEqual(["s-1", "s-2"]);
        expect(result.added).toBe(2);
        expect(result.skipped).toBe(0);
        expect(warnings).toHaveLength(1);
      },
    });
  });
});
