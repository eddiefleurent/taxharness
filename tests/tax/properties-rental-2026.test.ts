import { describe, expect, it } from "vitest";
import { mapScheduleEFields } from "../../src/export/federal/f1040se-fields.js";
import { FORM_8582_FIELDS, mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { ScheduleEPropertyInputSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

function run(overrides: Partial<TaxReturnInputDraft> = {}) {
  const result = calculateReturn(
    TaxReturnInputSchema.parse({ taxYear: 2026, filingStatus: "single", roundingMode: "cents", state: "none", ...overrides }),
  );
  expect(result.invariants).toEqual([]);
  return result;
}

const wages = (dollars: number) => [
  { id: "w1", owner: "primary" as const, employer: "Employer", box1WagesCents: d(dollars), box2FedWithheldCents: 0 },
];

const prop = (overrides: Record<string, unknown> = {}) => ScheduleEPropertyInputSchema.parse({ ...overrides });

function halfUpRational(numerator: bigint, denominator: bigint): number {
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

describe("2026 residential rental Form 4562 MACRS", () => {
  it("27.5-year mid-month convention matches IRS Table A-6 first-year fractions for months 1-12", () => {
    for (let month = 1; month <= 12; month++) {
      const basisCents = d(275_000);
      const mm = String(month).padStart(2, "0");
      const result = run({
        w2s: wages(50_000),
        form4562: {
          assets: [
            {
              activity: "scheduleE",
              costBasisCents: basisCents,
              placedInServiceDate: `2026-${mm}-15`,
              recoveryPeriodYears: 27.5,
              bonusEligible: true,
              section179ElectedCents: d(5_000),
            },
          ],
        },
      });
      const expectedCents = halfUpRational(BigInt(basisCents) * BigInt(25 - 2 * month), 660n);
      expect(result.federal.form4562?.macrsDepreciationCents).toBe(expectedCents);
      expect(result.federal.form4562?.bonusDepreciationCents).toBe(0);
      expect(result.federal.form4562?.section179AllowedCents).toBe(0);
      expect(result.warnings.some((w) => w.code === "FORM_4562_SECTION_179_INELIGIBLE_ASSET")).toBe(true);
      expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(-expectedCents);
    }
  });

  it("property: 2026 100% bonus depreciation applies to 5-year personal property but never the 27.5-year structure", () => {
    runProperty({
      name: "2026 bonus depreciation eligible property vs residential structure",
      runs: 40,
      baseSeed: 0x2026_280a,
      generate: (rng) => ({ basisDollars: rng.int(5_000, 200_000), month: rng.int(1, 12) }),
      check: ({ basisDollars, month }) => {
        const mm = String(month).padStart(2, "0");
        const personal = run({
          w2s: wages(60_000),
          form4562: {
            assets: [
              {
                activity: "scheduleE",
                costBasisCents: d(basisDollars),
                placedInServiceDate: `2026-${mm}-10`,
                recoveryPeriodYears: 5,
                bonusEligible: true,
              },
            ],
          },
        });
        expect(personal.federal.form4562?.bonusDepreciationCents).toBe(d(basisDollars));
        expect(personal.federal.form4562?.assets[0]?.bonusRatePercent).toBe(100);
        const structure = run({
          w2s: wages(60_000),
          form4562: {
            assets: [
              {
                activity: "scheduleE",
                costBasisCents: d(basisDollars),
                placedInServiceDate: `2026-${mm}-10`,
                recoveryPeriodYears: 27.5,
                bonusEligible: true,
              },
            ],
          },
        });
        expect(structure.federal.form4562?.bonusDepreciationCents).toBe(0);
        expect(structure.federal.form4562?.section179AllowedCents).toBe(0);
      },
    });
  });

  it("flows Form 4562 Schedule E depreciation once, without double-counting manual depreciation", () => {
    const macrsCents = halfUpRational(BigInt(d(275_000)) * 23n, 660n);
    for (const manualCents of [0, macrsCents]) {
      const result = run({
        w2s: wages(50_000),
        scheduleEProperties: [prop({ rentsReceivedCents: d(30_000), depreciationCents: manualCents })],
        form4562: {
          assets: [{ activity: "scheduleE", costBasisCents: d(275_000), placedInServiceDate: "2026-01-15", recoveryPeriodYears: 27.5 }],
        },
      });
      expect(result.federal.form4562?.scheduleEDepreciationCents).toBe(macrsCents);
      expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(30_000) - Math.max(manualCents, macrsCents));
    }
  });

  it("does not offset Property A's manual depreciation against Property B's Form 4562 depreciation", () => {
    const macrsCents = halfUpRational(BigInt(d(275_000)) * 23n, 660n);
    const props = () => [prop({ rentsReceivedCents: d(30_000), depreciationCents: d(10_000) }), prop({ rentsReceivedCents: d(30_000) })];
    const linked = run({
      w2s: wages(50_000),
      scheduleEProperties: props(),
      form4562: {
        assets: [
          {
            activity: "scheduleE",
            activityIndex: 1,
            costBasisCents: d(275_000),
            placedInServiceDate: "2026-01-15",
            recoveryPeriodYears: 27.5,
          },
        ],
      },
    });
    expect(linked.federal.form8582?.activities.map((a) => a.netScheduleECents)).toEqual([d(20_000), d(30_000) - macrsCents]);
    expect(linked.federal.scheduleEOrdinaryIncomeCents).toBe(d(50_000) - macrsCents);
    const unlinked = run({
      w2s: wages(50_000),
      scheduleEProperties: props(),
      form4562: {
        assets: [{ activity: "scheduleE", costBasisCents: d(275_000), placedInServiceDate: "2026-01-15", recoveryPeriodYears: 27.5 }],
      },
    });
    expect(unlinked.federal.scheduleEOrdinaryIncomeCents).toBe(d(50_000) - macrsCents);
    expect(unlinked.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);
  });

  it("routes Form 4562 Schedule E depreciation through Form 8582 passive limits", () => {
    const macrsCents = halfUpRational(BigInt(d(550_000)) * 23n, 660n);
    const result = run({
      w2s: wages(200_000),
      scheduleEProperties: [prop({ rentsReceivedCents: d(10_000), activeRentalParticipation: true })],
      form4562: {
        assets: [
          {
            activity: "scheduleE",
            activityIndex: 0,
            costBasisCents: d(550_000),
            placedInServiceDate: "2026-01-15",
            recoveryPeriodYears: 27.5,
          },
        ],
      },
    });
    const expectedLossCents = macrsCents - d(10_000);
    expect(result.federal.form8582?.specialAllowanceCents).toBe(0);
    expect(result.federal.passiveLossDisallowedCents).toBe(expectedLossCents);
    expect(result.federal.form8582?.activities[0]?.disallowedCarryforwardOutCents).toBe(expectedLossCents);
    expect(result.federal.form8582?.activities[0]?.netScheduleECents).toBe(0);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
  });
});

describe("2026 Form 8582 rental loss special allowance", () => {
  const lossProp = () => prop({ rentsReceivedCents: d(10_000), repairsCents: d(50_000), activeRentalParticipation: true });

  it("property: $25,000 allowance phases out at 50% between $100k and $150k MAGI", () => {
    runProperty({
      name: "IRC 469(i) $25k allowance phaseout",
      runs: 60,
      baseSeed: 0x4691_2500,
      generate: (rng) => ({ magiDollars: rng.int(20_000, 200_000), lossDollars: rng.int(26_000, 60_000) }),
      check: ({ magiDollars, lossDollars }) => {
        const lossCents = d(lossDollars);
        const result = run({
          w2s: wages(magiDollars),
          scheduleEProperties: [
            prop({ rentsReceivedCents: d(10_000), repairsCents: d(10_000) + lossCents, activeRentalParticipation: true }),
          ],
        });
        const expectedAllowanceCents = Math.min(lossCents, Math.max(0, Math.min(d(25_000), Math.floor((d(150_000) - d(magiDollars)) / 2))));
        expect(result.federal.form8582?.specialAllowanceCents).toBe(expectedAllowanceCents);
        expect(result.federal.passiveLossAllowedCents).toBe(expectedAllowanceCents);
        expect(result.federal.passiveLossDisallowedCents).toBe(lossCents - expectedAllowanceCents);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(expectedAllowanceCents === 0 ? 0 : -expectedAllowanceCents);
      },
    });
  });

  it("anchors the allowance at $100k, mid-phaseout, and $150k MAGI", () => {
    const cases: readonly (readonly [number, number])[] = [
      [50_000, d(25_000)],
      [100_000, d(25_000)],
      [110_000, d(20_000)],
      [125_000, d(12_500)],
      [150_000, 0],
      [200_000, 0],
    ];
    for (const [magiDollars, expectedAllowanceCents] of cases) {
      const result = run({ w2s: wages(magiDollars), scheduleEProperties: [lossProp()] });
      expect(result.federal.form8582?.specialAllowanceCents).toBe(expectedAllowanceCents);
    }
  });

  it("MFS living apart gets the $12,500 allowance phased out $50k-$75k; MFS living together gets $0", () => {
    for (const magiDollars of [30_000, 60_000, 62_500, 75_000, 90_000]) {
      const expectedApart = Math.max(0, Math.min(d(12_500), Math.floor((d(75_000) - d(magiDollars)) / 2)));
      const apart = run({
        filingStatus: "mfs",
        scheduleEMfsLivedApartAllYear: true,
        mfsLivedApartAllYear: true,
        w2s: wages(magiDollars),
        scheduleEProperties: [lossProp()],
      });
      expect(apart.federal.form8582?.specialAllowanceCents).toBe(expectedApart);
      const together = run({
        filingStatus: "mfs",
        scheduleEMfsLivedApartAllYear: false,
        w2s: wages(magiDollars),
        scheduleEProperties: [lossProp()],
      });
      expect(together.federal.form8582?.specialAllowanceCents).toBe(0);
      expect(together.federal.passiveLossAllowedCents).toBe(0);
    }
  });

  it("pro-rates a binding special allowance across multiple rental properties by loss", () => {
    const result = run({
      w2s: wages(125_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(10_000), repairsCents: d(40_000), activeRentalParticipation: true }),
        prop({ rentsReceivedCents: d(10_000), repairsCents: d(20_000), activeRentalParticipation: true }),
      ],
    });
    expect(result.federal.form8582?.specialAllowanceCents).toBe(d(12_500));
    const disallowed = result.federal.form8582?.activities.map((a) => a.disallowedCarryforwardOutCents) ?? [];
    expect(disallowed[0]).toBe(d(30_000) - d(9_375));
    expect(disallowed[1]).toBe(d(10_000) - d(3_125));
  });

  it("absorbs prior suspended losses against current rental income", () => {
    const result = run({
      w2s: wages(80_000),
      scheduleEProperties: [prop({ rentsReceivedCents: d(50_000), priorSuspendedLossCents: d(30_000), activeRentalParticipation: true })],
    });
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(20_000));
    expect(result.federal.passiveLossDisallowedCents).toBe(0);
    expect(result.federal.agiCents).toBe(d(100_000));
  });

  it("full taxable disposition releases prior suspended losses under IRC 469(g)", () => {
    const result = run({
      w2s: wages(200_000),
      scheduleEProperties: [
        prop({
          rentsReceivedCents: d(10_000),
          repairsCents: d(20_000),
          priorSuspendedLossCents: d(30_000),
          activeRentalParticipation: true,
          disposedInFull: true,
        }),
      ],
    });
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(-d(40_000));
    expect(result.federal.passiveLossDisallowedCents).toBe(0);
    expect(result.federal.form8582?.activities[0]?.disposedInFull).toBe(true);
  });
});

describe("IRC 280A vacation-home and personal-use rules", () => {
  it("excludes rent entirely under the 14-day Masters rule when rented fewer than 15 days", () => {
    const result = run({
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({
          rentsReceivedCents: d(14_000),
          fairRentalDays: 14,
          personalUseDays: 30,
          mortgageInterestCents: d(2_000),
          activeRentalParticipation: true,
        }),
      ],
    });
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    const notResidence = run({
      w2s: wages(50_000),
      scheduleEProperties: [prop({ rentsReceivedCents: d(14_000), fairRentalDays: 10, personalUseDays: 5 })],
    });
    expect(notResidence.federal.scheduleEOrdinaryIncomeCents).toBe(d(14_000));
    const masters = run({
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(14_000), fairRentalDays: 10, personalUseDays: 20, mortgageInterestCents: d(2_000) }),
      ],
    });
    expect(masters.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    const purePersonal = run({
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(5_000), fairRentalDays: 0, personalUseDays: 200, mortgageInterestCents: d(9_000) }),
      ],
    });
    expect(purePersonal.federal.scheduleEOrdinaryIncomeCents).toBe(0);
  });

  it("does not apply 280A when personal use is within the greater of 14 days or 10% of fair rental days", () => {
    for (const [fairRentalDays, personalUseDays] of [
      [365, 14],
      [300, 20],
      [100, 10],
    ] as const) {
      const result = run({
        w2s: wages(50_000),
        scheduleEProperties: [
          prop({ rentsReceivedCents: d(36_500), fairRentalDays, personalUseDays, insuranceCents: d(7_300), repairsCents: d(7_300) }),
        ],
      });
      expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(36_500) - d(7_300) - d(7_300));
    }
  });

  it("property: Pub. 527 tiers cap total deductions at gross rent so net is never negative under 280A(c)(5)", () => {
    runProperty({
      name: "IRC 280A(d) proration and 280A(c)(5) tier limitation",
      runs: 50,
      baseSeed: 0x280a_2026,
      generate: (rng) => ({
        rentsDollars: rng.int(8_000, 40_000),
        directDollars: rng.int(0, 18_000),
        mortgageTaxDollars: rng.int(0, 27_000) * 3,
        indirectDollars: rng.int(0, 36_000) * 3,
        depreciationDollars: rng.int(0, 30_000),
        fairRentalDays: 200,
        personalUseDays: 100,
      }),
      check: ({
        rentsDollars,
        directDollars,
        mortgageTaxDollars,
        indirectDollars,
        depreciationDollars,
        fairRentalDays,
        personalUseDays,
      }) => {
        const totalDaysUsed = fairRentalDays + personalUseDays;
        const prorated = (cents: number) => halfUpRational(BigInt(cents) * BigInt(fairRentalDays), BigInt(totalDaysUsed));
        const grossCents = d(rentsDollars);
        const tier1Cents = Math.min(grossCents, prorated(d(mortgageTaxDollars)));
        const tier2RawCents = prorated(d(directDollars)) + prorated(d(indirectDollars));
        const tier2Cents = Math.min(Math.max(0, grossCents - tier1Cents), tier2RawCents);
        const tier3Cents = Math.min(Math.max(0, grossCents - tier1Cents - tier2Cents), prorated(d(depreciationDollars)));
        const expectedNetCents = grossCents - tier1Cents - tier2Cents - tier3Cents;
        expect(expectedNetCents).toBeGreaterThanOrEqual(0);
        const result = run({
          w2s: wages(50_000),
          scheduleEProperties: [
            prop({
              rentsReceivedCents: grossCents,
              fairRentalDays,
              personalUseDays,
              repairsCents: d(directDollars),
              mortgageInterestCents: d(mortgageTaxDollars),
              insuranceCents: d(indirectDollars),
              depreciationCents: d(depreciationDollars),
              activeRentalParticipation: true,
            }),
          ],
        });
        const activityNet = result.federal.form8582?.activities[0]?.netScheduleECents ?? result.federal.scheduleEOrdinaryIncomeCents;
        expect(activityNet).toBe(expectedNetCents);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(expectedNetCents);
      },
    });
  });

  it("pure rental and 280A bonus-structure cases keep Schedule E flowing to AGI on Schedule 1 line 5", () => {
    const pure = run({
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(24_000), mortgageInterestCents: d(9_000), taxesCents: d(3_000), utilitiesCents: d(2_000) }),
      ],
    });
    expect(pure.federal.scheduleEOrdinaryIncomeCents).toBe(d(10_000));
    expect(pure.federal.agiCents).toBe(d(60_000));
  });
});

describe("Real estate professional, NIIT, and QBI", () => {
  it("RE professional with material participation has nonpassive loss allowed above the $150k phaseout", () => {
    const loss = prop({
      rentsReceivedCents: d(10_000),
      repairsCents: d(40_000),
      materialParticipation: true,
      activeRentalParticipation: true,
    });
    const nonRePro = run({ w2s: wages(200_000), scheduleEProperties: [loss] });
    expect(nonRePro.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(nonRePro.federal.passiveLossDisallowedCents).toBe(d(30_000));
    const rePro = run({ w2s: wages(200_000), realEstateProfessional: true, scheduleEProperties: [loss] });
    expect(rePro.federal.form8582?.activities[0]?.treatedAsNonPassive).toBe(true);
    expect(rePro.federal.scheduleEOrdinaryIncomeCents).toBe(-d(30_000));
    expect(rePro.federal.passiveLossDisallowedCents).toBe(0);
  });

  it("passive rental profit is in NIIT net investment income; NIIT safe harbor rental profit is excluded", () => {
    const baseProp = { rentsReceivedCents: d(20_000), materialParticipation: true, activeRentalParticipation: true };
    const passive = run({ w2s: wages(300_000), scheduleEProperties: [prop(baseProp)] });
    expect(passive.federal.niitCents).toBe(76000);
    const safeHarbor = run({
      w2s: wages(300_000),
      realEstateProfessional: true,
      scheduleEProperties: [prop({ ...baseProp, niitRealEstateSafeHarbor: true })],
    });
    expect(safeHarbor.federal.scheduleEOrdinaryIncomeCents).toBe(d(20_000));
    expect(safeHarbor.federal.niitCents).toBe(0);
    const reProNoHarbor = run({ w2s: wages(300_000), realEstateProfessional: true, scheduleEProperties: [prop(baseProp)] });
    expect(reProNoHarbor.federal.scheduleEOrdinaryIncomeCents).toBe(d(20_000));
    expect(reProNoHarbor.federal.niitCents).toBe(76000);
  });

  it("section 162 rental QBI trade produces a 20% deduction below thresholds; no rental trade produces none", () => {
    const rental = prop({
      rentsReceivedCents: d(20_000),
      materialParticipation: true,
      section162RentalBusiness: true,
      activeRentalParticipation: true,
    });
    const withoutTrade = run({ w2s: wages(60_000), scheduleEProperties: [rental] });
    expect(withoutTrade.federal.qbiDeductionCents).toBe(0);
    const withTrade = run({
      w2s: wages(60_000),
      scheduleEProperties: [rental],
      qbiTrades: [{ qbiCents: d(20_000), materialParticipation: true }],
    });
    expect(withTrade.federal.qbiDeductionCents).toBe(d(4_000));
    expect(withTrade.invariants).toEqual([]);
  });
});

describe("2026 rental expense completeness", () => {
  it("every Schedule E expense line reduces net rent dollar-for-dollar for a pure rental", () => {
    runProperty({
      name: "all fifteen Schedule E expense categories",
      runs: 40,
      baseSeed: 0x5e11_2026,
      generate: (rng) => ({ rents: rng.int(60_000, 90_000), amounts: Array.from({ length: 16 }, () => rng.int(0, 1_000)) }),
      check: ({ rents, amounts }) => {
        const keys = [
          "advertisingCents",
          "autoAndTravelCents",
          "cleaningAndMaintenanceCents",
          "commissionsCents",
          "insuranceCents",
          "legalAndProfessionalCents",
          "managementFeesCents",
          "mortgageInterestCents",
          "otherInterestCents",
          "repairsCents",
          "suppliesCents",
          "taxesCents",
          "utilitiesCents",
          "depreciationCents",
          "otherExpensesCents",
          "expensesCents",
        ] as const;
        const property = prop({ rentsReceivedCents: d(rents), ...Object.fromEntries(keys.map((key, idx) => [key, d(amounts[idx] ?? 0)])) });
        const totalExpensesCents = amounts.reduce((sum, value) => sum + d(value), 0);
        const result = run({ w2s: wages(50_000), scheduleEProperties: [property] });
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(rents) - totalExpensesCents);
      },
    });
  });
});

describe("Form 4562 Schedule E routing regressions", () => {
  const bonusAsset = (overrides: Record<string, unknown> = {}) => ({
    activity: "scheduleE" as const,
    costBasisCents: 0,
    placedInServiceDate: "2026-01-10",
    recoveryPeriodYears: 5 as const,
    bonusEligible: true,
    ...overrides,
  });

  it("single property: linked and unlinked Form 4562 depreciation sum before the manual max", () => {
    for (const manualCents of [0, d(5_000)]) {
      const result = run({
        w2s: wages(50_000),
        scheduleEProperties: [prop({ rentsReceivedCents: d(30_000), depreciationCents: manualCents })],
        form4562: { assets: [bonusAsset({ activityIndex: 0, costBasisCents: d(20_000) }), bonusAsset({ costBasisCents: d(1_000) })] },
      });
      expect(result.federal.form4562?.scheduleEDepreciationCents).toBe(d(21_000));
      expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(9_000));
    }
  });

  it("multi-property unlinked depreciation warns, respects Form 8582 limits, and reconciles on Schedule E", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: wages(200_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(5_000), activeRentalParticipation: true }),
        prop({ rentsReceivedCents: d(5_000), activeRentalParticipation: true }),
      ],
      form4562: { assets: [bonusAsset({ costBasisCents: d(60_000) })] },
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);
    expect(result.federal.passiveLossDisallowedCents).toBe(d(50_000));
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(result.federal.form8582?.activities.map((a) => a.netScheduleECents)).toEqual([-d(5_000), d(5_000)]);
    const mapped = mapScheduleEFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text["topmostSubform[0].Page1[0].Table_Expenses[0].Line18[0].f1_79[0]"]).toBe("60,000.00");
    expect(mapped.text["topmostSubform[0].Page3[0].f3_4[0]"]).toBe("0.00");
  });

  it("Form 8582 PDF reflects Form 4562-routed depreciation", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: wages(200_000),
      scheduleEProperties: [prop({ rentsReceivedCents: d(10_000), activeRentalParticipation: true })],
      form4562: { assets: [bonusAsset({ activityIndex: 0, costBasisCents: d(30_000) })] },
    });
    const result = calculateReturn(input);
    expect(result.federal.passiveLossDisallowedCents).toBe(d(20_000));
    const mapped = mapForm8582Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text["topmostSubform[0].Page1[0].f1_4[0]"]).toBe("20,000.00");
    expect(mapped.text[FORM_8582_FIELDS.line3CombinedNet]).toBe("-20,000.00");
  });

  it("Form 8582 PDF scalar path sums scalar Schedule E, 1099-MISC rents, and Form 4562 depreciation", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: wages(200_000),
      scheduleEOrdinaryIncomeCents: -d(10_000),
      scheduleEActiveRentalParticipation: true,
      form1099Miscs: [{ id: "m1", payer: "Tenant Co", box1RentsCents: d(5_000) }],
      form4562: { assets: [bonusAsset({ costBasisCents: d(8_000) })] },
    });
    const result = calculateReturn(input);
    expect(result.federal.passiveLossDisallowedCents).toBe(d(13_000));
    const mapped = mapForm8582Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text["topmostSubform[0].Page1[0].f1_4[0]"]).toBe("13,000.00");
    expect(mapped.text[FORM_8582_FIELDS.line3CombinedNet]).toBe("-13,000.00");
  });

  it("commercial and royalty properties are excluded from section 280A proration", () => {
    const days = { fairRentalDays: 100, personalUseDays: 100 };
    const commercial = run({
      w2s: wages(50_000),
      scheduleEProperties: [prop({ propertyType: "4", rentsReceivedCents: d(20_000), repairsCents: d(5_000), ...days })],
    });
    expect(commercial.federal.scheduleEOrdinaryIncomeCents).toBe(d(15_000));
    const royalty = run({
      w2s: wages(50_000),
      scheduleEProperties: [prop({ propertyType: "6", royaltiesReceivedCents: d(20_000), repairsCents: d(5_000), ...days })],
    });
    expect(royalty.federal.scheduleEOrdinaryIncomeCents).toBe(d(15_000));
  });
});
