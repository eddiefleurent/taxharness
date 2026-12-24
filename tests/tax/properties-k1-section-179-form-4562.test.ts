import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapScheduleEFields, SCHEDULE_E_FIELDS } from "../../src/export/federal/f1040se-fields.js";
import { FORM_4562_FIELDS, form4562Section179RowFields, mapForm4562Fields } from "../../src/export/federal/f4562-fields.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { expandScheduleK1s } from "../../src/tax/schedule-k1-routing.js";
import { SUPPORTING_FORMS } from "../../src/tax/supporting-forms.js";

const dollars = (n: number) => n * 100;
const IRS_2025_SECTION_179_CAP_SINGLE = dollars(2_500_000);
const IRS_2025_SECTION_179_PHASEOUT_THRESHOLD = dollars(4_000_000);
const OASDI_WAGE_BASE_2025 = dollars(176_100);

function halfUp(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (den * 2n));
}

function irsForm4562Oracle(args: {
  filingStatus: "single" | "mfs";
  directPropertyCostCents: number;
  directElected179Cents: number;
  k1Section179Cents: number;
  priorCarryforwardCents: number;
  activeBusinessIncomeBefore179Cents: number;
}) {
  const dollarLimitCents = IRS_2025_SECTION_179_CAP_SINGLE;
  const phaseoutReductionCents = Math.max(0, args.directPropertyCostCents - IRS_2025_SECTION_179_PHASEOUT_THRESHOLD);
  const preSplitReducedCents = Math.max(0, dollarLimitCents - phaseoutReductionCents);
  const reducedDollarLimitCents = args.filingStatus === "mfs" ? halfUp(BigInt(preSplitReducedCents), 2n) : preSplitReducedCents;
  const directEligibleCents = Math.min(args.directElected179Cents, args.directPropertyCostCents);
  const directTentativeCents = Math.min(directEligibleCents, reducedDollarLimitCents);
  const remainingCapForK1Cents = Math.max(0, reducedDollarLimitCents - directTentativeCents);
  const k1TentativeCents = Math.min(args.k1Section179Cents, remainingCapForK1Cents);
  const k1DollarCapDisallowedCents = args.k1Section179Cents - k1TentativeCents;
  const totalTentativeCents = directTentativeCents + k1TentativeCents + args.priorCarryforwardCents;
  const businessIncomeLimitCents = Math.max(0, args.activeBusinessIncomeBefore179Cents);
  const allowedCents = Math.min(totalTentativeCents, reducedDollarLimitCents, businessIncomeLimitCents);
  const carryforwardOutCents = totalTentativeCents - allowedCents;
  return {
    dollarLimitCents,
    phaseoutReductionCents,
    reducedDollarLimitCents,
    directTentativeCents,
    k1TentativeCents,
    k1DollarCapDisallowedCents,
    totalTentativeCents,
    businessIncomeLimitCents,
    allowedCents,
    carryforwardOutCents,
  };
}

function scheduleSeTaxOracle(seEarningsCents: number, socialSecurityWagesCents: number): number {
  const netEarnings = seEarningsCents > 0 ? halfUp(BigInt(seEarningsCents) * 9235n, 10_000n) : 0;
  if (netEarnings < dollars(400)) return 0;
  const oasdiBase = Math.min(netEarnings, Math.max(0, OASDI_WAGE_BASE_2025 - socialSecurityWagesCents));
  return halfUp(BigInt(oasdiBase) * 124n, 1000n) + halfUp(BigInt(netEarnings) * 29n, 1000n);
}

function isForm4562Required(federal: ReturnType<typeof calculateReturn>["federal"]): boolean {
  const def = SUPPORTING_FORMS.find((form) => form.formCode === "4562");
  return def ? def.isRequired(federal) : false;
}

describe("K-1 section 179 aggregation inside Form 4562 (IRC 179(b)(1) and 179(b)(3))", () => {
  it("Case 1: disallows K-1 section 179 with $0 active business income and $300k interest, records $200k carryforward, and matches $72,834.75 tax", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      form1099Ints: [{ id: "int-1", payer: "Treasury Bank", box1InterestCents: dollars(300_000) }],
      scheduleK1s: [
        { id: "k1-1", entityName: "Alpha Partners LP", form: "1065", materialParticipation: true, section179Cents: dollars(200_000) },
      ],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(result.federal.totalTaxCents).toBe(7_283_475);
    expect(result.federal.form4562?.section179AllowedCents).toBe(0);
    expect(result.federal.form4562?.section179CarryforwardOutCents).toBe(dollars(200_000));
    expect(result.warnings.map((w) => w.code)).toContain("FORM_4562_SECTION_179_CARRYFORWARD");
    expect(isForm4562Required(result.federal)).toBe(true);

    const rolled = rollForward(result, input);
    expect(rolled.form4562?.priorYearSection179CarryforwardCents).toBe(dollars(200_000));
    expect(rolled.carryoverLedger.entries.filter((e) => e.kind === "section179").map((e) => e.amountCents)).toEqual([dollars(200_000)]);
  });

  it("Case 2: caps $3M K-1 section 179 at $2.5M annual dollar limit against $4M active K-1 income, emits warning, carries $0 forward, and matches $506,192.75 tax", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        {
          id: "k1-big",
          entityName: "Summit Operating LLC",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(4_000_000),
          section179Cents: dollars(3_000_000),
        },
      ],
    });
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(dollars(1_500_000));
    expect(result.federal.totalTaxCents).toBe(50_619_275);
    expect(result.federal.form4562?.section179AllowedCents).toBe(IRS_2025_SECTION_179_CAP_SINGLE);
    expect(result.federal.form4562?.section179CarryforwardOutCents).toBe(0);
    expect(result.federal.form4562?.k1Section179DollarCapDisallowedCents).toBe(dollars(500_000));
    expect(result.warnings.map((w) => w.code)).toContain("FORM_4562_SECTION_179_DOLLAR_LIMIT_EXCEEDED");
    expect(isForm4562Required(result.federal)).toBe(true);
  });

  it("enforces Single and MFS dollar caps and active business income limits while excluding investment income", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"single" | "mfs">("single", "mfs"),
        fc.integer({ min: 0, max: 500_000 }).map(dollars),
        fc.integer({ min: 0, max: 3_500_000 }).map(dollars),
        fc.integer({ min: 0, max: 400_000 }).map(dollars),
        fc.integer({ min: 0, max: 300_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 3_500_000 }).map(dollars),
        (filingStatus, w2Cents, activeK1Cents, guaranteedCents, interestCents, k1S179Cents) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus,
            w2s: w2Cents > 0 ? [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: w2Cents, box2FedWithheldCents: 0 }] : [],
            form1099Ints: interestCents > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: interestCents }] : [],
            scheduleK1s: [
              {
                id: "k1",
                entityName: "Trade LP",
                form: "1065",
                materialParticipation: true,
                ordinaryBusinessCents: activeK1Cents,
                guaranteedPaymentsCents: guaranteedCents,
                section179Cents: k1S179Cents,
              },
            ],
          });
          const oracle = irsForm4562Oracle({
            filingStatus,
            directPropertyCostCents: 0,
            directElected179Cents: 0,
            k1Section179Cents: k1S179Cents,
            priorCarryforwardCents: 0,
            activeBusinessIncomeBefore179Cents: w2Cents + activeK1Cents + guaranteedCents,
          });
          const f4562 = result.federal.form4562;
          expect(f4562?.section179DollarLimitCents).toBe(oracle.dollarLimitCents);
          expect(f4562?.section179TotalPropertyCostCents).toBe(0);
          expect(f4562?.section179PhaseoutReductionCents).toBe(0);
          expect(f4562?.section179BusinessIncomeLimitCents).toBe(oracle.businessIncomeLimitCents);
          expect(f4562?.section179AllowedCents).toBe(oracle.allowedCents);
          expect(f4562?.section179CarryforwardOutCents).toBe(oracle.carryforwardOutCents);
          expect((f4562?.section179AllowedCents ?? 0) + (f4562?.section179CarryforwardOutCents ?? 0)).toBe(oracle.totalTentativeCents);
          expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(activeK1Cents + guaranteedCents - oracle.allowedCents);
          expect(result.warnings.map((w) => w.code).includes("FORM_4562_SECTION_179_CARRYFORWARD")).toBe(oracle.carryforwardOutCents > 0);
          expect(result.warnings.map((w) => w.code).includes("FORM_4562_SECTION_179_DOLLAR_LIMIT_EXCEEDED")).toBe(
            oracle.k1DollarCapDisallowedCents > 0,
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  it("aggregates direct Form 4562 assets, prior carryforward, Schedule F, and K-1 section 179 without adding K-1 to the 179(b)(2) phaseout threshold", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"single" | "mfs">("single", "mfs"),
        fc.integer({ min: 100_000, max: 4_500_000 }).map(dollars),
        fc.integer({ min: 0, max: 1_500_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 2_000_000 }).map(dollars),
        fc.integer({ min: 0, max: 200_000 }).map(dollars),
        fc.integer({ min: 0, max: 500_000 }).map(dollars),
        fc.integer({ min: 0, max: 500_000 }).map(dollars),
        fc.integer({ min: 0, max: 2_000_000 }).map(dollars),
        (
          filingStatus,
          directCostCents,
          directElectRawCents,
          k1S179Cents,
          priorCfCents,
          schedCRevenueCents,
          farmProfitCents,
          activeK1Cents,
        ) => {
          const directElectCents = Math.min(directElectRawCents, directCostCents);
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus,
            form1099Necs:
              schedCRevenueCents > 0 ? [{ id: "n1", payer: "Client", box1NonemployeeCompensationCents: schedCRevenueCents }] : [],
            scheduleF: farmProfitCents > 0 ? { otherFarmIncomeCents: farmProfitCents } : undefined,
            form4562: {
              priorYearSection179CarryforwardCents: priorCfCents,
              includeW2WagesInSection179Limit: true,
              assets: [
                {
                  description: "Equipment",
                  activity: "scheduleC",
                  costBasisCents: directCostCents,
                  businessUsePercent: 100,
                  placedInServiceYear: 2025,
                  recoveryPeriodYears: 5,
                  section179ElectedCents: directElectCents,
                  bonusEligible: false,
                },
              ],
            },
            scheduleK1s: [
              {
                id: "k1",
                entityName: "Venture LP",
                form: "1065",
                materialParticipation: true,
                ordinaryBusinessCents: activeK1Cents,
                section179Cents: k1S179Cents,
              },
            ],
          });
          const f4562 = result.federal.form4562;
          const directMacrsCents = f4562?.macrsDepreciationCents ?? 0;
          const oracle = irsForm4562Oracle({
            filingStatus,
            directPropertyCostCents: directCostCents,
            directElected179Cents: directElectCents,
            k1Section179Cents: k1S179Cents,
            priorCarryforwardCents: priorCfCents,
            activeBusinessIncomeBefore179Cents: schedCRevenueCents - directMacrsCents + farmProfitCents + activeK1Cents,
          });
          expect(f4562?.section179TotalPropertyCostCents).toBe(directCostCents);
          expect(f4562?.section179PhaseoutReductionCents).toBe(oracle.phaseoutReductionCents);
          expect(f4562?.section179ReducedDollarLimitCents).toBe(oracle.reducedDollarLimitCents);
          expect(f4562?.section179TentativeCents).toBe(oracle.totalTentativeCents);
          expect(f4562?.section179AllowedCents).toBe(oracle.allowedCents);
          expect(f4562?.section179CarryforwardOutCents).toBe(oracle.carryforwardOutCents);
          const directAllowed = f4562?.assets[0]?.section179AllowedCents ?? 0;
          const k1Allowed = f4562?.k1Section179AllowedCents ?? 0;
          expect(directAllowed + k1Allowed).toBeLessThanOrEqual(oracle.allowedCents);
          expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(activeK1Cents - k1Allowed);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("subtracts only Form 4562-allowed section 179 from general partner Schedule SE earnings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50_000, max: 300_000 }).map(dollars),
        fc.integer({ min: 0, max: 250_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 400_000 }).map(dollars),
        (seBox14ACents, activeOrdinaryCents, k1S179Cents) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            scheduleK1s: [
              {
                id: "gp",
                entityName: "GP Partners",
                form: "1065",
                materialParticipation: true,
                ordinaryBusinessCents: activeOrdinaryCents,
                selfEmploymentEarningsCents: seBox14ACents,
                section179Cents: k1S179Cents,
              },
            ],
          });
          const allowed179Cents = Math.min(k1S179Cents, activeOrdinaryCents);
          expect(result.federal.form4562?.section179AllowedCents).toBe(allowed179Cents);
          expect(result.federal.seTaxCents).toBe(scheduleSeTaxOracle(seBox14ACents - allowed179Cents, 0));
        },
      ),
      { numRuns: 100 },
    );
  });

  it("applies Form 4562 limits to passive K-1 section 179 before Form 8582 passive loss netting", () => {
    const noActiveIncome = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        {
          id: "passive-k1",
          entityName: "Passive LP",
          form: "1065",
          materialParticipation: false,
          ordinaryBusinessCents: dollars(80_000),
          section179Cents: dollars(50_000),
        },
      ],
    });
    expect(noActiveIncome.federal.form4562?.section179BusinessIncomeLimitCents).toBe(0);
    expect(noActiveIncome.federal.form4562?.section179AllowedCents).toBe(0);
    expect(noActiveIncome.federal.form4562?.section179CarryforwardOutCents).toBe(dollars(50_000));
    expect(noActiveIncome.federal.scheduleEOrdinaryIncomeCents).toBe(dollars(80_000));
    expect(noActiveIncome.federal.passiveLossDisallowedCents).toBe(0);

    const withW2Wages = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(100_000), box2FedWithheldCents: 0 }],
      scheduleK1s: [
        {
          id: "passive-k1",
          entityName: "Passive LP",
          form: "1065",
          materialParticipation: false,
          ordinaryBusinessCents: dollars(30_000),
          section179Cents: dollars(50_000),
        },
      ],
    });
    expect(withW2Wages.federal.form4562?.section179AllowedCents).toBe(dollars(50_000));
    expect(withW2Wages.federal.form4562?.section179CarryforwardOutCents).toBe(0);
    expect(withW2Wages.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(withW2Wages.federal.passiveLossDisallowedCents).toBe(dollars(20_000));
  });

  it("prevents Form 4562-disallowed K-1 section 179 from reducing current-year QBI and supports legacy k1s", () => {
    const qbiRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [
        {
          id: "k1-qbi",
          entityName: "QBI S-Corp",
          form: "1120S",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(100_000),
          section179Cents: dollars(150_000),
          qbiIncomeCents: -dollars(50_000),
        },
      ],
    });
    expect(qbiRes.federal.form4562?.section179AllowedCents).toBe(dollars(100_000));
    expect(qbiRes.federal.form4562?.section179CarryforwardOutCents).toBe(dollars(50_000));
    expect(qbiRes.federal.qbiLossCarryforwardOutCents).toBe(0);

    const legacyRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(300_000) }],
      k1s: [{ entityName: "Legacy LP", entityType: "P", section179Cents: dollars(200_000) }],
    });
    expect(legacyRes.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(legacyRes.federal.totalTaxCents).toBe(7_283_475);
    expect(legacyRes.federal.form4562?.section179AllowedCents).toBe(0);
    expect(legacyRes.federal.form4562?.section179CarryforwardOutCents).toBe(dollars(200_000));
  });

  it("caps prior-year carryover plus K-1 section 179 at Form 4562 Line 5 and reconciles Form 4562 and Schedule E PDF fields", () => {
    const carryoverInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      form4562: {
        priorYearSection179CarryforwardCents: dollars(200_000),
        includeW2WagesInSection179Limit: true,
        assets: [
          {
            description: "Direct Press",
            activity: "scheduleC",
            costBasisCents: dollars(500_000),
            businessUsePercent: 100,
            placedInServiceYear: 2025,
            recoveryPeriodYears: 5,
            section179ElectedCents: dollars(500_000),
            bonusEligible: false,
          },
        ],
      },
      scheduleK1s: [
        {
          id: "k1-cap",
          entityName: "Summit Operating LLC",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(4_000_000),
          section179Cents: dollars(2_500_000),
        },
      ],
    });
    const carryoverRes = calculateReturn(carryoverInput);
    expect(carryoverRes.invariants).toEqual([]);
    expect(carryoverRes.federal.form4562?.section179AllowedCents).toBe(IRS_2025_SECTION_179_CAP_SINGLE);
    expect(carryoverRes.federal.form4562?.section179CarryforwardOutCents).toBe(dollars(200_000));
    expect(carryoverRes.federal.form4562?.k1Section179DollarCapDisallowedCents).toBe(dollars(500_000));

    const expanded = expandScheduleK1s(carryoverInput).input;
    const f4562Pdf = mapForm4562Fields(expanded, carryoverRes);
    expect(f4562Pdf.divergence).toBeUndefined();
    expect(f4562Pdf.text[form4562Section179RowFields(0).description]).toBe("Direct Press");
    expect(f4562Pdf.text[form4562Section179RowFields(0).cost]).toBe("500,000");
    expect(f4562Pdf.text[form4562Section179RowFields(0).elected]).toBe("500,000");
    expect(f4562Pdf.text[form4562Section179RowFields(1).description]).toBe("Passthrough Section 179 (Schedule K-1)");
    expect(f4562Pdf.text[form4562Section179RowFields(1).cost]).toBeUndefined();
    expect(f4562Pdf.text[form4562Section179RowFields(1).elected]).toBe("2,000,000");
    expect(f4562Pdf.text[FORM_4562_FIELDS.line8TotalElected]).toBe("2,500,000");
    expect(f4562Pdf.text[FORM_4562_FIELDS.line12Section179Deduction]).toBe("2,500,000");
    expect(f4562Pdf.text[FORM_4562_FIELDS.line13CarryoverOut]).toBe("200,000");

    const k1OnlyInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleK1s: [
        {
          id: "k1-only",
          entityName: "Passthrough Partners LP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(50_000),
          section179Cents: dollars(15_000),
        },
      ],
    });
    const k1OnlyRes = calculateReturn(k1OnlyInput);
    const k1OnlyPdf = mapForm4562Fields(expandScheduleK1s(k1OnlyInput).input, k1OnlyRes);
    expect(k1OnlyPdf.divergence).toBeUndefined();
    expect(k1OnlyPdf.text[form4562Section179RowFields(0).description]).toBe("Passthrough Section 179 (Schedule K-1)");
    expect(k1OnlyPdf.text[form4562Section179RowFields(0).cost]).toBeUndefined();
    expect(k1OnlyPdf.text[form4562Section179RowFields(0).elected]).toBe("15,000.00");
    expect(k1OnlyPdf.text[FORM_4562_FIELDS.line8TotalElected]).toBe("15,000.00");

    const schEPdf = mapScheduleEFields(expanded, carryoverRes);
    expect(schEPdf.divergence).toBeUndefined();
    const expectedLine41Dollars = Math.round(carryoverRes.federal.scheduleEOrdinaryIncomeCents / 100).toLocaleString("en-US");
    expect(schEPdf.text[SCHEDULE_E_FIELDS.line41TotalIncomeOrLoss]).toBe(expectedLine41Dollars);
  });

  it("enforces statutory 2022-2026 K-1 section 179 dollar caps including OBBBA 2025/2026 and MFS halving", () => {
    const caps: ReadonlyArray<{ year: TaxYear; single: number; mfs: number }> = [
      { year: 2022, single: dollars(1_080_000), mfs: dollars(540_000) },
      { year: 2023, single: dollars(1_160_000), mfs: dollars(580_000) },
      { year: 2024, single: dollars(1_220_000), mfs: dollars(610_000) },
      { year: 2025, single: dollars(2_500_000), mfs: dollars(1_250_000) },
      { year: 2026, single: dollars(2_560_000), mfs: dollars(1_280_000) },
    ];
    for (const { year, single, mfs } of caps) {
      for (const [filingStatus, cap] of [
        ["single", single],
        ["mfs", mfs],
      ] as const) {
        const res = calculateReturn({
          taxYear: year,
          filingStatus,
          scheduleK1s: [
            {
              id: `k1-${year}-${filingStatus}`,
              entityName: "Operating LP",
              form: "1065",
              materialParticipation: true,
              ordinaryBusinessCents: dollars(4_000_000),
              section179Cents: dollars(3_000_000),
            },
          ],
        });
        expect(res.invariants).toEqual([]);
        expect(res.federal.form4562?.section179AllowedCents).toBe(cap);
        expect(res.federal.form4562?.k1Section179DollarCapDisallowedCents).toBe(dollars(3_000_000) - cap);
        expect(res.federal.form4562?.section179CarryforwardOutCents).toBe(0);
      }
    }
  });
});
