import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type FilingStatus, TAX_YEARS, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  calculateForm461,
  type Form461Evaluation,
  type Form461Result,
  type Form461SourceAmounts,
  familyFilingReadiness,
  mergeExcessBusinessLossIntoNolCarryforward,
  scopeFences,
  taxParamsFor,
} from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const THRESHOLDS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { mfj: 540_000_00, single: 270_000_00, hoh: 270_000_00, mfs: 270_000_00 },
  2023: { mfj: 578_000_00, single: 289_000_00, hoh: 289_000_00, mfs: 289_000_00 },
  2024: { mfj: 610_000_00, single: 305_000_00, hoh: 305_000_00, mfs: 305_000_00 },
  2025: { mfj: 626_000_00, single: 313_000_00, hoh: 313_000_00, mfs: 313_000_00 },
  2026: { mfj: 512_000_00, single: 256_000_00, hoh: 256_000_00, mfs: 256_000_00 },
};

const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const WARNING_CODE = "EXCESS_BUSINESS_LOSS_LIMITED_FORM_461";
const FENCE_CODE = "FORM_461_EXCESS_BUSINESS_LOSS_REVIEW";

function dollars(value: number): number {
  return value * 100;
}

function draft(taxYear: TaxYear, filingStatus: FilingStatus, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(1_000_000), box2FedWithheldCents: 0 }],
    federalDependentCredits: { dependents: [] },
    ...overrides,
  };
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.warnings.map((warning) => warning.code);
}

describe("properties: IRC 461(l) excess business loss limitation", () => {
  it("uses the published 2022-2026 thresholds for every filing status and adds back only the excess", () => {
    for (const year of TAX_YEARS) {
      for (const status of STATUSES) {
        const threshold = THRESHOLDS[year][status];
        expect(taxParamsFor(year, status).federal.excessBusinessLossThresholdCents, `${year} ${status}`).toBe(threshold);

        const atThreshold = calculateReturn(draft(year, status, { scheduleCOwner: "primary", scheduleCNetProfitCents: -threshold }));
        expect(atThreshold.invariants, `${year} ${status} at threshold`).toEqual([]);
        expect(atThreshold.federal.form461?.thresholdCents, `${year} ${status}`).toBe(threshold);
        expect(atThreshold.federal.form461?.excessBusinessLossCents, `${year} ${status}`).toBe(0);
        expect(atThreshold.federal.agiCents, `${year} ${status}`).toBe(dollars(1_000_000) - threshold);
        expect(warningCodes(atThreshold).includes(WARNING_CODE), `${year} ${status}`).toBe(false);
        expect(scopeFences(draftsFor(year, status, -threshold), atThreshold).reasons.map((r) => r.code)).not.toContain(FENCE_CODE);
        expect(familyFilingReadiness(draftsFor(year, status, -threshold), atThreshold).manualSteps.some((s) => s.code === FENCE_CODE)).toBe(
          year >= 2024,
        );

        const delta = 123_456;
        const loss = threshold + delta;
        const above = calculateReturn(draft(year, status, { scheduleCOwner: "primary", scheduleCNetProfitCents: -loss }));
        expect(above.invariants, `${year} ${status} above threshold`).toEqual([]);
        expect(above.federal.form461?.netBusinessIncomeCents, `${year} ${status}`).toBe(-loss);
        expect(above.federal.form461?.netBusinessLossCents, `${year} ${status}`).toBe(loss);
        expect(above.federal.form461?.excessBusinessLossCents, `${year} ${status}`).toBe(delta);
        expect(above.federal.form461?.schedule1Line8pCents, `${year} ${status}`).toBe(delta);
        expect(above.federal.excessBusinessLoss?.excessBusinessLossCents, `${year} ${status}`).toBe(delta);
        expect(above.federal.agiCents, `${year} ${status}`).toBe(dollars(1_000_000) - threshold);
        expect(above.federal.nolCarryforward?.carryforwardOutCents, `${year} ${status}`).toBe(delta);
        expect(above.federal.nolCarryforward?.post2017CarryforwardOutCents, `${year} ${status}`).toBe(delta);
        expect(above.federal.form461?.nolCarryforwardCents, `${year} ${status}`).toBe(delta);
        expect(warningCodes(above).includes(WARNING_CODE), `${year} ${status}`).toBe(true);
        expect(above.warnings.find((warning) => warning.code === WARNING_CODE)?.message, `${year} ${status}`).toMatch(
          /461\(l\)|Form 461|Schedule 1/i,
        );
        expect(federalFilesFor(year, status, -loss), `${year} ${status}`).toContain(FENCE_CODE);
        expect(
          scopeFences(draftsFor(year, status, -loss), above).reasons.map((r) => r.code),
          `${year} ${status}`,
        ).not.toContain(FENCE_CODE);
        expect(
          familyFilingReadiness(draftsFor(year, status, -loss), above, new Set(["f461"])).manualSteps.map((s) => s.code),
          `${year} ${status}`,
        ).not.toContain(FENCE_CODE);
      }
    }
  });

  it("aggregates Schedule C, Schedule F, nonpassive K-1, section 475(f), and Form 4797 once", () => {
    const input = draft(2025, "single", {
      scheduleCOwner: "primary",
      scheduleCNetProfitCents: -dollars(400_000),
      scheduleF: { raisedProductsSalesCents: dollars(50_000), otherFarmExpensesCents: 0 },
      k1s: [
        { entityName: "Active LP", nonpassiveIncomeCents: dollars(20_000), nonpassiveLossCents: 0, section179Cents: dollars(5_000) },
        { entityName: "Loss S Corp", entityType: "S", nonpassiveLossCents: dollars(30_000) },
      ],
      traderMtm: {
        hasSection475Election: true,
        adjustments: [{ description: "Mark to market", proceedsCents: 0, costBasisCents: dollars(10_000) }],
      },
      form4797Section1231GainCents: -dollars(15_000),
    });
    const result = calculateReturn(input);
    const netIncome = -dollars(400_000) + dollars(50_000) - dollars(15_000) - dollars(10_000) - dollars(15_000);
    const netLoss = -netIncome;
    const expectedExcess = netLoss - THRESHOLDS[2025].single;
    expect(result.invariants).toEqual([]);
    expect(result.federal.form461?.netBusinessIncomeCents).toBe(netIncome);
    expect(result.federal.form461?.excessBusinessLossCents).toBe(expectedExcess);
    expect(result.federal.agiCents).toBe(dollars(1_000_000) - THRESHOLDS[2025].single);
    expect(result.federal.nolCarryforward?.carryforwardOutCents).toBe(expectedExcess);
    expect(warningCodes(result)).toContain(WARNING_CODE);
    expect(scopeFences(input, result).reasons.map((reason) => reason.code)).not.toContain(FENCE_CODE);
    expect(familyFilingReadiness(input, result).manualSteps.map((step) => step.code)).toContain(FENCE_CODE);
    expect(familyFilingReadiness(input, result, new Set(["f461"])).manualSteps.map((step) => step.code)).not.toContain(FENCE_CODE);
  });

  it("offsets business profits before applying the threshold and excludes passive K-1 losses", () => {
    const threshold = THRESHOLDS[2025].single;
    const partiallyOffset = calculateReturn(
      draft(2025, "single", {
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -threshold,
        k1s: [{ entityName: "Active LP", nonpassiveIncomeCents: dollars(100_000) }],
      }),
    );
    expect(partiallyOffset.invariants).toEqual([]);
    expect(partiallyOffset.federal.agiCents).toBe(dollars(1_000_000) - threshold + dollars(100_000));
    expect(partiallyOffset.federal.form461?.excessBusinessLossCents).toBe(0);
    expect(partiallyOffset.federal.nolCarryforward).toBeUndefined();
    expect(warningCodes(partiallyOffset)).not.toContain(WARNING_CODE);

    const passiveOnly = calculateReturn(
      draft(2025, "single", {
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(100_000),
        k1s: [{ entityName: "Passive Fund LP", passiveLossCents: dollars(500_000) }],
      }),
    );
    expect(passiveOnly.invariants).toEqual([]);
    expect(passiveOnly.federal.form461?.excessBusinessLossCents).toBe(0);
    expect(passiveOnly.federal.nolCarryforward).toBeUndefined();
    expect(warningCodes(passiveOnly)).not.toContain(WARNING_CODE);
  });

  it("maps the add-back to Schedule 1 line 8p and carries the excess into next year", () => {
    const threshold = THRESHOLDS[2025].mfj;
    const delta = dollars(77_777);
    const input = draft(2025, "mfj", { scheduleCOwner: "primary", scheduleCNetProfitCents: -(threshold + delta) });
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    const mapped = mapSchedule1Fields(parsed, result);
    expect(result.invariants).toEqual([]);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_1_FIELDS.line8pExcessBusinessLoss]).toBe("77,777.00");
    expect(mapped.text[SCHEDULE_1_FIELDS.line8zOtherIncome]).toBeUndefined();
    const rolled = rollForward(result, parsed);
    expect(rolled.nolCarryforward).toEqual({ pre2018CarryforwardCents: 0, post2017CarryforwardCents: delta });
    expect(rolled.carryoverLedger.entries.some((entry) => entry.kind === "nol" && entry.amountCents === delta)).toBe(true);
  });

  it("property: exact add-back and NOL conservation across years, statuses, and losses", () => {
    runProperty({
      name: "section 461(l) excess business loss property",
      runs: 40,
      baseSeed: 0x4611_2026,
      generate: (rng) => ({
        yearIndex: rng.int(0, TAX_YEARS.length - 1),
        statusIndex: rng.int(0, STATUSES.length - 1),
        delta: rng.int(1, 5_000_000),
      }),
      check: ({ yearIndex, statusIndex, delta }) => {
        const year = TAX_YEARS[yearIndex];
        const status = STATUSES[statusIndex];
        if (year === undefined || status === undefined) return;
        const threshold = THRESHOLDS[year][status];
        const loss = threshold + delta;
        const result = calculateReturn(draft(year, status, { scheduleCOwner: "primary", scheduleCNetProfitCents: -loss }));
        expect(result.invariants).toEqual([]);
        expect(result.federal.form461?.excessBusinessLossCents).toBe(delta);
        expect(result.federal.agiCents).toBe(dollars(1_000_000) - threshold);
        expect(result.federal.nolCarryforward?.carryforwardOutCents).toBe(delta);
        expect(result.federal.nolCarryforward?.post2017CarryforwardOutCents).toBe(delta);
        expect(result.warnings.some((warning) => warning.code === WARNING_CODE)).toBe(true);
        const testInput = draft(year, status, { scheduleCOwner: "primary", scheduleCNetProfitCents: -loss });
        expect(scopeFences(testInput, result).reasons.map((r) => r.code)).not.toContain(FENCE_CODE);
        expect(familyFilingReadiness(testInput, result).manualSteps).toEqual(
          expect.arrayContaining([expect.objectContaining({ code: FENCE_CODE })]),
        );
        expect(familyFilingReadiness(testInput, result, new Set(["f461"])).manualSteps.map((s) => s.code)).not.toContain(FENCE_CODE);
      },
    });
  });

  it("computes Form 461 directly with an independent exact-cents oracle and merges NOL carryforwards", () => {
    const params = taxParamsFor(2024, "hoh");
    const amounts: Form461SourceAmounts = {
      scheduleCNetProfitCents: -dollars(400_000),
      scheduleFNetProfitCents: dollars(25_000),
      section475fTraderMtmOrdinaryCents: -dollars(5_000),
      form4797OrdinaryCents: -dollars(15_000),
    };
    const math = makeLineMath("cents");
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2024,
      filingStatus: "hoh",
      roundingMode: "cents",
      state: "none",
      k1s: [
        { entityName: "K1", nonpassiveIncomeCents: dollars(10_000), nonpassiveLossCents: dollars(5_000), section179Cents: dollars(1_000) },
      ],
    });
    const evaluation: Form461Evaluation = calculateForm461(parsed, params, amounts, math);
    const expectedNet =
      -dollars(400_000) + dollars(25_000) - dollars(5_000) + (dollars(10_000) - dollars(5_000) - dollars(1_000)) - dollars(10_000);
    const expectedExcess = -expectedNet - THRESHOLDS[2024].hoh;
    expect(evaluation.result).toMatchObject<Partial<Form461Result>>({
      thresholdCents: THRESHOLDS[2024].hoh,
      netBusinessIncomeCents: expectedNet,
      excessBusinessLossCents: expectedExcess,
      schedule1Line8pCents: expectedExcess,
      nolCarryforwardCents: expectedExcess,
    });
    expect(evaluation.warnings.map((warning) => warning.code)).toEqual([WARNING_CODE]);
    const merged = mergeExcessBusinessLossIntoNolCarryforward(undefined, expectedExcess);
    expect(merged?.post2017CarryforwardOutCents).toBe(expectedExcess);
    expect(merged?.carryforwardOutCents).toBe(expectedExcess);
    expect(merged?.excessBusinessLossCarryforwardCents).toBe(expectedExcess);
  });

  it("caps -$600,000 Real Estate Professional, STR, and full-disposition Schedule E losses across 2022-2026 and all statuses", () => {
    const loss = dollars(600_000);
    const scenarios: readonly { label: string; overrides: Partial<TaxReturnInputDraft> }[] = [
      {
        label: "Real Estate Professional",
        overrides: {
          realEstateProfessional: true,
          scheduleEProperties: [{ address: "100 Main St", rentsReceivedCents: 0, otherExpensesCents: loss, materialParticipation: true }],
        },
      },
      {
        label: "Short-term rental",
        overrides: {
          scheduleEProperties: [
            {
              address: "200 Beach Rd",
              rentsReceivedCents: 0,
              otherExpensesCents: loss,
              averageGuestStayDays: 5,
              materialParticipation: true,
            },
          ],
        },
      },
      {
        label: "Full passive disposition",
        overrides: {
          scheduleEProperties: [{ address: "300 Oak Ave", rentsReceivedCents: 0, otherExpensesCents: loss, disposedInFull: true }],
        },
      },
    ];

    for (const year of TAX_YEARS) {
      for (const status of STATUSES) {
        const threshold = THRESHOLDS[year][status];
        const expectedExcess = Math.max(0, loss - threshold);
        for (const scenario of scenarios) {
          const tag = `${year} ${status} ${scenario.label}`;
          const input = draft(year, status, scenario.overrides);
          const result = calculateReturn(input);
          expect(result.invariants, tag).toEqual([]);
          expect(result.federal.scheduleEOrdinaryIncomeCents, tag).toBe(-loss);
          expect(result.federal.form461?.scheduleEBusinessNetCents, tag).toBe(-loss);
          expect(result.federal.form461?.scheduleERentalAndPassiveCents, tag).toBe(-loss);
          expect(result.federal.form461?.scheduleENonpassiveK1Cents, tag).toBe(0);
          expect(result.federal.form461?.netBusinessIncomeCents, tag).toBe(-loss);
          expect(result.federal.form461?.excessBusinessLossCents, tag).toBe(expectedExcess);
          expect(result.federal.form461?.schedule1Line8pCents, tag).toBe(expectedExcess);
          expect(result.federal.agiCents, tag).toBe(dollars(1_000_000) - Math.min(loss, threshold));
          if (expectedExcess > 0) {
            expect(result.federal.nolCarryforward?.carryforwardOutCents, tag).toBe(expectedExcess);
            expect(result.federal.nolCarryforward?.post2017CarryforwardOutCents, tag).toBe(expectedExcess);
            expect(warningCodes(result), tag).toContain(WARNING_CODE);
            expect(
              scopeFences(input, result).reasons.map((r) => r.code),
              tag,
            ).not.toContain(FENCE_CODE);
            expect(
              familyFilingReadiness(input, result).manualSteps.map((s) => s.code),
              tag,
            ).toContain(FENCE_CODE);
            expect(
              familyFilingReadiness(input, result, new Set(["f461"])).manualSteps.map((s) => s.code),
              tag,
            ).not.toContain(FENCE_CODE);
          } else {
            expect(result.federal.nolCarryforward, tag).toBeUndefined();
            expect(warningCodes(result), tag).not.toContain(WARNING_CODE);
            expect(
              familyFilingReadiness(input, result).manualSteps.some((s) => s.code === FENCE_CODE),
              tag,
            ).toBe(year >= 2024 && loss > THRESHOLDS[year][status] / (status === "mfj" ? 4 : 2));
          }
        }
      }
    }
  });

  it.each([-100_000, 100_000])("keeps a nonbusiness rental of %i on Schedule E only", (amount) => {
    const result = calculateReturn(
      draft(2025, "single", {
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -dollars(400_000),
        scheduleEProperties: [
          {
            address: "Investment rental",
            rentsReceivedCents: dollars(Math.max(0, amount)),
            otherExpensesCents: dollars(Math.max(0, -amount)),
            disposedInFull: true,
            section162RentalBusiness: false,
          },
        ],
      }),
    );
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(dollars(amount));
    expect(result.federal.form461?.scheduleEBusinessNetCents).toBe(0);
    expect(result.federal.form461?.excessBusinessLossCents).toBe(dollars(87_000));
    expect(result.federal.nolCarryforward?.carryforwardOutCents).toBe(dollars(87_000));
    expect(result.federal.agiCents).toBe(dollars(687_000 + amount));
  });

  it("offsets a Schedule C loss with a non-passive rental profit before applying the Section 461(l) cap", () => {
    const input = draft(2025, "single", {
      realEstateProfessional: true,
      scheduleCOwner: "primary",
      scheduleCNetProfitCents: -dollars(400_000),
      scheduleEProperties: [{ address: "400 Rental Way", rentsReceivedCents: dollars(200_000), materialParticipation: true }],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form461?.scheduleEBusinessNetCents).toBe(dollars(200_000));
    expect(result.federal.form461?.scheduleERentalAndPassiveCents).toBe(dollars(200_000));
    expect(result.federal.form461?.netBusinessIncomeCents).toBe(-dollars(200_000));
    expect(result.federal.form461?.excessBusinessLossCents).toBe(0);
    expect(result.federal.agiCents).toBe(dollars(800_000));
    expect(result.federal.nolCarryforward).toBeUndefined();
    expect(warningCodes(result)).not.toContain(WARNING_CODE);
  });

  it("runs Form 8582 before Form 461 so MAGI excludes the line 8p add-back and active rental allowance enters Form 461", () => {
    const input = draft(2025, "single", {
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(450_000), box2FedWithheldCents: 0 }],
      scheduleCOwner: "primary",
      scheduleCNetProfitCents: -dollars(350_000),
      scheduleEProperties: [
        { address: "500 Active Ln", rentsReceivedCents: 0, otherExpensesCents: dollars(25_000), activeRentalParticipation: true },
      ],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form8582?.magiCents).toBe(dollars(100_000));
    expect(result.federal.form8582?.specialAllowanceCents).toBe(dollars(25_000));
    expect(result.federal.passiveLossAllowedCents).toBe(dollars(25_000));
    expect(result.federal.passiveLossDisallowedCents).toBe(0);
    expect(result.federal.form461?.scheduleEBusinessNetCents).toBe(-dollars(25_000));
    expect(result.federal.form461?.netBusinessIncomeCents).toBe(-dollars(375_000));
    expect(result.federal.form461?.thresholdCents).toBe(dollars(313_000));
    expect(result.federal.form461?.excessBusinessLossCents).toBe(dollars(62_000));
    expect(result.federal.form461?.schedule1Line8pCents).toBe(dollars(62_000));
    expect(result.federal.agiCents).toBe(dollars(137_000));
    expect(result.federal.nolCarryforward?.carryforwardOutCents).toBe(dollars(62_000));
    expect(warningCodes(result)).toContain(WARNING_CODE);
  });

  it("excludes Schedule E portfolio royalties from Form 461 business income and does not double-count non-passive K-1s", () => {
    const input = draft(2025, "single", {
      scheduleCOwner: "primary",
      scheduleCNetProfitCents: -dollars(400_000),
      form1099Miscs: [{ id: "m1", payer: "Publisher", box2RoyaltiesCents: dollars(50_000) }],
      scheduleEProperties: [{ address: "Mineral Rights", propertyType: "6", isRoyalty: true, royaltiesReceivedCents: dollars(150_000) }],
      k1s: [{ entityName: "Active Ops LP", nonpassiveLossCents: dollars(20_000), section179Cents: dollars(5_000) }],
    });
    const result = calculateReturn(input);
    const expectedNet = -dollars(425_000);
    const expectedExcess = dollars(425_000) - THRESHOLDS[2025].single;
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(dollars(175_000));
    expect(result.federal.form461?.scheduleENonpassiveK1Cents).toBe(-dollars(25_000));
    expect(result.federal.form461?.scheduleERentalAndPassiveCents).toBe(0);
    expect(result.federal.form461?.scheduleEBusinessNetCents).toBe(-dollars(25_000));
    expect(result.federal.form461?.netBusinessIncomeCents).toBe(expectedNet);
    expect(result.federal.form461?.excessBusinessLossCents).toBe(expectedExcess);
    expect(result.federal.agiCents).toBe(dollars(1_000_000) + dollars(200_000) - THRESHOLDS[2025].single);
  });

  it("property: matches independent IRS Form 8582 and Form 461 worksheet oracle across years, statuses, rentals, K-1s, and royalties", () => {
    runProperty({
      name: "irs form 8582 and form 461 worksheet oracle",
      runs: 60,
      baseSeed: 0x4618_5820,
      generate: (rng) => ({
        yearIndex: rng.int(0, TAX_YEARS.length - 1),
        statusIndex: rng.int(0, STATUSES.length - 1),
        modeIndex: rng.int(0, 2),
        mfsLivedApartAllYear: rng.bool(),
        wagesDollars: rng.int(80_000, 1_200_000),
        scheduleCLossDollars: rng.int(0, 500_000),
        nonPassiveRentalDollars: rng.int(-450_000, 250_000),
        activeRentalLossDollars: rng.int(0, 40_000),
        disposedPassiveLossDollars: rng.bool() ? rng.int(0, 250_000) : 0,
        k1NonPassiveIncomeDollars: rng.int(0, 60_000),
        k1NonPassiveLossDollars: rng.int(0, 80_000),
        royaltyPropDollars: rng.bool() ? rng.int(1_000, 120_000) : 0,
        miscRoyaltyDollars: rng.bool() ? rng.int(1_000, 80_000) : 0,
      }),
      check: (sample) => {
        const year = TAX_YEARS[sample.yearIndex];
        const status = STATUSES[sample.statusIndex];
        if (year === undefined || status === undefined) return;
        const wagesCents = dollars(sample.wagesDollars);
        const scheduleCCents = -dollars(sample.scheduleCLossDollars);
        const nonPassiveRentalCents = dollars(sample.nonPassiveRentalDollars);
        const activeRentalLossCents = dollars(sample.activeRentalLossDollars);
        const disposedPassiveLossCents = dollars(sample.disposedPassiveLossDollars);
        const k1IncomeCents = dollars(sample.k1NonPassiveIncomeDollars);
        const k1LossCents = dollars(sample.k1NonPassiveLossDollars);
        const royaltyPropCents = dollars(sample.royaltyPropDollars);
        const miscRoyaltyCents = dollars(sample.miscRoyaltyDollars);
        const isRePro = sample.modeIndex === 0;
        const isStr = sample.modeIndex === 1;

        const props: NonNullable<TaxReturnInputDraft["scheduleEProperties"]> = [];
        if (isRePro || isStr) {
          props.push({
            address: "Primary Rental",
            rentsReceivedCents: Math.max(nonPassiveRentalCents, 0),
            otherExpensesCents: nonPassiveRentalCents < 0 ? -nonPassiveRentalCents : 0,
            materialParticipation: true,
            ...(isStr ? { averageGuestStayDays: 4 } : {}),
          });
        }
        if (activeRentalLossCents > 0) {
          props.push({
            address: "Active Rental",
            rentsReceivedCents: 0,
            otherExpensesCents: activeRentalLossCents,
            activeRentalParticipation: true,
          });
        }
        if (disposedPassiveLossCents > 0) {
          props.push({
            address: "Disposed Rental",
            rentsReceivedCents: 0,
            otherExpensesCents: disposedPassiveLossCents,
            disposedInFull: true,
          });
        }
        if (royaltyPropCents > 0) {
          props.push({ address: "Royalty Tract", propertyType: "6", isRoyalty: true, royaltiesReceivedCents: royaltyPropCents });
        }

        const input = draft(year, status, {
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          realEstateProfessional: isRePro,
          scheduleEMfsLivedApartAllYear: sample.mfsLivedApartAllYear,
          scheduleCOwner: "primary",
          scheduleCNetProfitCents: scheduleCCents,
          scheduleEProperties: props,
          k1s: [{ entityName: "Operating LP", nonpassiveIncomeCents: k1IncomeCents, nonpassiveLossCents: k1LossCents }],
          ...(miscRoyaltyCents > 0 ? { form1099Miscs: [{ id: "m1", payer: "Royalty Payer", box2RoyaltiesCents: miscRoyaltyCents }] } : {}),
        });

        const oracle = irsForm8582And461Oracle({
          taxYear: year,
          filingStatus: status,
          wagesCents,
          scheduleCCents,
          nonPassiveRentalCents: isRePro || isStr ? nonPassiveRentalCents : 0,
          nonPassiveRentalIsRePro: isRePro,
          activeRentalLossCents,
          disposedPassiveLossCents,
          nonPassiveK1Cents: k1IncomeCents - k1LossCents,
          royaltyTotalCents: royaltyPropCents + miscRoyaltyCents,
          mfsLivedApartAllYear: sample.mfsLivedApartAllYear,
        });

        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(oracle.scheduleEOrdinaryCents);
        expect(result.federal.passiveLossDisallowedCents).toBe(oracle.passiveLossDisallowedCents);
        if (result.federal.form8582) {
          expect(result.federal.form8582.magiCents).toBe(oracle.form8582MagiCents);
          expect(result.federal.form8582.specialAllowanceCents).toBe(oracle.specialAllowanceCents);
        }
        expect(result.federal.form461?.scheduleENonpassiveK1Cents).toBe(k1IncomeCents - k1LossCents);
        expect(result.federal.form461?.scheduleEBusinessNetCents).toBe(oracle.scheduleEBusinessNetCents);
        expect(result.federal.form461?.scheduleERentalAndPassiveCents).toBe(
          oracle.scheduleEBusinessNetCents - (k1IncomeCents - k1LossCents),
        );
        expect(result.federal.form461?.netBusinessIncomeCents).toBe(oracle.netBusinessIncomeCents);
        expect(result.federal.form461?.excessBusinessLossCents).toBe(oracle.excessBusinessLossCents);
        expect(result.federal.form461?.schedule1Line8pCents).toBe(oracle.excessBusinessLossCents);
        expect(result.federal.agiCents).toBe(oracle.agiCents);
        expect(warningCodes(result).includes(WARNING_CODE)).toBe(oracle.excessBusinessLossCents > 0);
        if (oracle.excessBusinessLossCents > 0) {
          expect(result.federal.nolCarryforward?.carryforwardOutCents).toBe(oracle.excessBusinessLossCents);
        } else {
          expect(result.federal.nolCarryforward).toBeUndefined();
        }
      },
    });
  });
});

interface OracleInput {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  wagesCents: number;
  scheduleCCents: number;
  nonPassiveRentalCents: number;
  nonPassiveRentalIsRePro: boolean;
  activeRentalLossCents: number;
  disposedPassiveLossCents: number;
  nonPassiveK1Cents: number;
  royaltyTotalCents: number;
  mfsLivedApartAllYear: boolean;
}

function irsForm8582And461Oracle(input: OracleInput) {
  const nonPassiveForMagi = input.nonPassiveRentalIsRePro ? Math.max(0, input.nonPassiveRentalCents) : input.nonPassiveRentalCents;
  const form8582MagiCents = Math.max(
    0,
    input.wagesCents +
      input.scheduleCCents +
      input.nonPassiveK1Cents +
      input.royaltyTotalCents +
      nonPassiveForMagi -
      input.disposedPassiveLossCents,
  );
  const isMfs = input.filingStatus === "mfs";
  const maxCapCents = isMfs ? (input.mfsLivedApartAllYear ? dollars(12_500) : 0) : dollars(25_000);
  const zeroAtCents = isMfs ? dollars(75_000) : dollars(150_000);
  const maxAllowanceCents = maxCapCents > 0 ? Math.min(maxCapCents, Math.floor(Math.max(0, zeroAtCents - form8582MagiCents) / 2)) : 0;
  const specialAllowanceCents = Math.min(input.activeRentalLossCents, maxAllowanceCents);
  const passiveLossDisallowedCents = input.activeRentalLossCents - specialAllowanceCents;
  const scheduleEBusinessNetCents =
    input.nonPassiveRentalCents - input.disposedPassiveLossCents - specialAllowanceCents + input.nonPassiveK1Cents;
  const scheduleEOrdinaryCents = scheduleEBusinessNetCents + input.royaltyTotalCents;
  const netBusinessIncomeCents = input.scheduleCCents + scheduleEBusinessNetCents;
  const netBusinessLossCents = Math.max(0, -netBusinessIncomeCents);
  const excessBusinessLossCents = Math.max(0, netBusinessLossCents - THRESHOLDS[input.taxYear][input.filingStatus]);
  const agiCents = input.wagesCents + input.scheduleCCents + scheduleEOrdinaryCents + excessBusinessLossCents;
  return {
    form8582MagiCents,
    specialAllowanceCents,
    passiveLossDisallowedCents,
    scheduleEBusinessNetCents,
    scheduleEOrdinaryCents,
    netBusinessIncomeCents,
    excessBusinessLossCents,
    agiCents,
  };
}

function draftsFor(taxYear: TaxYear, filingStatus: FilingStatus, lossCents: number): TaxReturnInputDraft {
  return draft(taxYear, filingStatus, { scheduleCOwner: "primary", scheduleCNetProfitCents: lossCents });
}

function federalFilesFor(taxYear: TaxYear, filingStatus: FilingStatus, lossCents: number): string[] {
  return familyFilingReadiness(
    draftsFor(taxYear, filingStatus, lossCents),
    calculateReturn(draftsFor(taxYear, filingStatus, lossCents)),
  ).manualSteps.map((step) => step.code);
}

it("requires 2025 joint filing above the individual line cutoff even without an add-back", () => {
  for (const [loss, required] of [
    [156500, false],
    [156501, true],
  ] as const) {
    const input = draftsFor(2025, "mfj", -dollars(loss));
    const result = calculateReturn(input);
    expect(result.federal.form461?.schedule1Line8pCents).toBe(0);
    expect(familyFilingReadiness(input, result).manualSteps.some((step) => step.code === FENCE_CODE)).toBe(required);
  }
});
