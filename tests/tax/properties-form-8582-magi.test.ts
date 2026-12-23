import { describe, expect, it } from "vitest";
import { FORM_8582_FIELDS, mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type PassiveActivityInput,
  type ScheduleEPropertyInput,
  TAX_YEARS,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function formatCents(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

interface SyntheticActivity {
  name: string;
  currentNetCents: number;
  priorSuspendedLossCents: number;
  activeRentalParticipation: boolean;
  materialParticipation: boolean;
  disposedInFull: boolean;
  selfRentalRecharacterization: boolean;
  averageGuestStayDays?: number;
}

function toPassiveActivity(a: SyntheticActivity): PassiveActivityInput {
  return {
    name: a.name,
    activityKind: "rental",
    currentIncomeOrLossCents: a.currentNetCents,
    priorSuspendedLossCents: a.priorSuspendedLossCents,
    activeRentalParticipation: a.activeRentalParticipation,
    materialParticipation: a.materialParticipation,
    disposedInFull: a.disposedInFull,
    selfRentalRecharacterization: a.selfRentalRecharacterization,
    ...(a.averageGuestStayDays !== undefined && { averageGuestStayDays: a.averageGuestStayDays }),
  };
}

function toScheduleEProperty(a: SyntheticActivity): Partial<ScheduleEPropertyInput> {
  return {
    address: a.name,
    propertyType: "1",
    rentsReceivedCents: Math.max(0, a.currentNetCents),
    otherExpensesCents: Math.max(0, -a.currentNetCents),
    priorSuspendedLossCents: a.priorSuspendedLossCents,
    activeRentalParticipation: a.activeRentalParticipation,
    materialParticipation: a.materialParticipation,
    disposedInFull: a.disposedInFull,
    selfRentalRecharacterization: a.selfRentalRecharacterization,
    ...(a.averageGuestStayDays !== undefined && { averageGuestStayDays: a.averageGuestStayDays }),
  };
}

interface WorksheetOracleResult {
  magiCents: number;
  specialAllowanceCents: number;
  scheduleEOrdinaryIncomeCents: number;
  passiveLossDisallowedCents: number;
  partTwoApplies: boolean;
}

function irsForm8582Line6Oracle(params: {
  filingStatus: FilingStatus;
  mfsLivedApart: boolean;
  wagesCents: number;
  adjustmentsCents: number;
  realEstateProfessional: boolean;
  activities: readonly SyntheticActivity[];
}): WorksheetOracleResult {
  const { filingStatus, mfsLivedApart, wagesCents, adjustmentsCents, realEstateProfessional, activities } = params;
  const mfs = filingStatus === "mfs";
  const maxAllowanceCents = mfs ? 1_250_000 : 2_500_000;
  const zeroAtMagiCents = mfs ? 7_500_000 : 15_000_000;
  const allowsPartTwo = !mfs || mfsLivedApart;

  let reProNetCents = 0;
  let strAndSelfRentalNetCents = 0;
  let dispositionLossCents = 0;
  let activePassiveNetCents = 0;
  let otherPassiveNetCents = 0;
  let totalScheduleEBeforeDisallowedCents = 0;

  for (const act of activities) {
    const cur = act.currentNetCents;
    const prior = act.priorSuspendedLossCents;
    const net = cur - prior;
    totalScheduleEBeforeDisallowedCents += net;

    const isStr = act.averageGuestStayDays !== undefined && act.averageGuestStayDays > 0 && act.averageGuestStayDays <= 7;
    const isStrNonPassive = isStr && act.materialParticipation;
    const isReProActivity = realEstateProfessional && act.materialParticipation && !isStrNonPassive;
    const isSelfRentalGain = !isReProActivity && !isStrNonPassive && act.selfRentalRecharacterization && net > 0;
    const isNonPassive = isReProActivity || isStrNonPassive || isSelfRentalGain;
    const isCompleteDispositionLoss = !isNonPassive && act.disposedInFull && net < 0;

    if (isNonPassive) {
      const priorUsedAgainstCurrent = Math.min(prior, Math.max(0, cur));
      const nonPassiveCurrentNet = cur - priorUsedAgainstCurrent;
      if (isReProActivity) {
        reProNetCents += nonPassiveCurrentNet;
      } else {
        strAndSelfRentalNetCents += nonPassiveCurrentNet;
      }
      const leftoverPrior = prior - priorUsedAgainstCurrent;
      if (act.disposedInFull) {
        dispositionLossCents -= leftoverPrior;
      } else {
        otherPassiveNetCents -= leftoverPrior;
      }
    } else if (isCompleteDispositionLoss) {
      dispositionLossCents += net;
    } else if (act.activeRentalParticipation && !isStr) {
      activePassiveNetCents += net;
    } else {
      otherPassiveNetCents += net;
    }
  }

  const combinedPassiveNetCents = activePassiveNetCents + otherPassiveNetCents;
  const magiScheduleECents =
    Math.max(0, reProNetCents) + strAndSelfRentalNetCents + dispositionLossCents + Math.max(0, combinedPassiveNetCents);
  const magiCents = Math.max(0, wagesCents - adjustmentsCents + magiScheduleECents);

  let specialAllowanceCents = 0;
  let passiveLossDisallowedCents = 0;
  if (combinedPassiveNetCents < 0) {
    const netPassiveLossCents = -combinedPassiveNetCents;
    const eligibleActiveLossCents = Math.min(Math.max(0, -activePassiveNetCents), netPassiveLossCents);
    const roomCents = Math.max(0, zeroAtMagiCents - magiCents);
    const phasedLimitCents = allowsPartTwo ? Math.min(maxAllowanceCents, Math.floor((roomCents + 1) / 2)) : 0;
    specialAllowanceCents = Math.min(eligibleActiveLossCents, phasedLimitCents);
    passiveLossDisallowedCents = netPassiveLossCents - specialAllowanceCents;
  }

  return {
    magiCents,
    specialAllowanceCents,
    scheduleEOrdinaryIncomeCents: totalScheduleEBeforeDisallowedCents + passiveLossDisallowedCents,
    passiveLossDisallowedCents,
    partTwoApplies: combinedPassiveNetCents < 0 && activePassiveNetCents < 0 && allowsPartTwo,
  };
}

describe("Form 8582 Line 6 MAGI Worksheet unification", () => {
  it("Case 3A: excludes IRC 469(c)(7) RE Pro loss from MAGI, yields $0 allowance and $11,255 tax across both input shapes and PDF export", () => {
    const activities: SyntheticActivity[] = [
      {
        name: "RE Pro Rental",
        currentNetCents: -d(60_000),
        priorSuspendedLossCents: 0,
        activeRentalParticipation: true,
        materialParticipation: true,
        disposedInFull: false,
        selfRentalRecharacterization: false,
      },
      {
        name: "Passive Active Rental",
        currentNetCents: -d(25_000),
        priorSuspendedLossCents: 0,
        activeRentalParticipation: true,
        materialParticipation: false,
        disposedInFull: false,
        selfRentalRecharacterization: false,
      },
    ];

    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      realEstateProfessional: true,
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
    };

    const passiveInput = TaxReturnInputSchema.parse({ ...base, passiveActivities: activities.map(toPassiveActivity) });
    const propInput = TaxReturnInputSchema.parse({ ...base, scheduleEProperties: activities.map(toScheduleEProperty) });

    const passiveRes = calculateReturn(passiveInput);
    const propRes = calculateReturn(propInput);

    for (const [input, res] of [
      [passiveInput, passiveRes],
      [propInput, propRes],
    ] as const) {
      expect(res.invariants).toEqual([]);
      expect(res.federal.form8582?.magiCents).toBe(d(150_000));
      expect(res.federal.form8582?.specialAllowanceCents).toBe(0);
      expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(-d(60_000));
      expect(res.federal.passiveLossDisallowedCents).toBe(d(25_000));
      expect(res.federal.agiCents).toBe(d(90_000));
      expect(res.federal.totalTaxCents).toBe(d(11_255));

      const pdf = mapForm8582Fields(input, res);
      expect(pdf.divergence).toBeUndefined();
      expect(pdf.text[FORM_8582_FIELDS.line6Magi]).toBe("150,000");
      expect(pdf.text[FORM_8582_FIELDS.line9SpecialAllowance]).toBe("0");
    }

    expect(propRes.federal.totalTaxCents).toBe(passiveRes.federal.totalTaxCents);
    expect(propRes.federal.form8582?.magiCents).toBe(passiveRes.federal.form8582?.magiCents);
    expect(propRes.federal.form8582?.specialAllowanceCents).toBe(passiveRes.federal.form8582?.specialAllowanceCents);
  });

  it("Case 3B: includes IRC 469(g)(1)(A) complete disposition loss in MAGI, yields $25,000 allowance and $7,955 tax across both input shapes and PDF export", () => {
    const activities: SyntheticActivity[] = [
      {
        name: "Disposed Passive Activity",
        currentNetCents: -d(50_000),
        priorSuspendedLossCents: 0,
        activeRentalParticipation: false,
        materialParticipation: false,
        disposedInFull: true,
        selfRentalRecharacterization: false,
      },
      {
        name: "Passive Active Rental",
        currentNetCents: -d(25_000),
        priorSuspendedLossCents: 0,
        activeRentalParticipation: true,
        materialParticipation: false,
        disposedInFull: false,
        selfRentalRecharacterization: false,
      },
    ];

    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
    };

    const passiveInput = TaxReturnInputSchema.parse({ ...base, passiveActivities: activities.map(toPassiveActivity) });
    const propInput = TaxReturnInputSchema.parse({ ...base, scheduleEProperties: activities.map(toScheduleEProperty) });

    for (const input of [passiveInput, propInput]) {
      const res = calculateReturn(input);
      expect(res.invariants).toEqual([]);
      expect(res.federal.form8582?.magiCents).toBe(d(100_000));
      expect(res.federal.form8582?.specialAllowanceCents).toBe(d(25_000));
      expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(-d(75_000));
      expect(res.federal.passiveLossDisallowedCents).toBe(0);
      expect(res.federal.agiCents).toBe(d(75_000));
      expect(res.federal.totalTaxCents).toBe(d(7_955));

      const pdf = mapForm8582Fields(input, res);
      expect(pdf.divergence).toBeUndefined();
      expect(pdf.text[FORM_8582_FIELDS.line6Magi]).toBe("100,000");
      expect(pdf.text[FORM_8582_FIELDS.line9SpecialAllowance]).toBe("25,000");
    }
  });

  it("Scenario 3: keeps positive RE Pro income in MAGI and lets materially participated STR losses reduce MAGI without PDF divergence", () => {
    for (const isRePro of [false, true]) {
      const strActivities: SyntheticActivity[] = [
        {
          name: "Short-Term Cabin",
          currentNetCents: -d(50_000),
          priorSuspendedLossCents: 0,
          activeRentalParticipation: true,
          materialParticipation: true,
          disposedInFull: false,
          selfRentalRecharacterization: false,
          averageGuestStayDays: 4,
        },
        {
          name: "Long-Term Active Rental",
          currentNetCents: -d(25_000),
          priorSuspendedLossCents: 0,
          activeRentalParticipation: true,
          materialParticipation: false,
          disposedInFull: false,
          selfRentalRecharacterization: false,
        },
      ];
      for (const useProps of [false, true]) {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          realEstateProfessional: isRePro,
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
          ...(useProps
            ? { scheduleEProperties: strActivities.map(toScheduleEProperty) }
            : { passiveActivities: strActivities.map(toPassiveActivity) }),
        });
        const res = calculateReturn(input);
        expect(res.invariants).toEqual([]);
        expect(res.federal.form8582?.magiCents).toBe(d(100_000));
        expect(res.federal.form8582?.specialAllowanceCents).toBe(d(25_000));
        expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(-d(75_000));
        const pdf = mapForm8582Fields(input, res);
        expect(pdf.divergence).toBeUndefined();
        expect(pdf.text[FORM_8582_FIELDS.line6Magi]).toBe("100,000.00");
        expect(pdf.text[FORM_8582_FIELDS.line9SpecialAllowance]).toBe("25,000.00");
      }
    }

    const posReProInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      realEstateProfessional: true,
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: d(100_000), box2FedWithheldCents: 0 }],
      scheduleEProperties: [
        toScheduleEProperty({
          name: "Profitable RE Pro Rental",
          currentNetCents: d(30_000),
          priorSuspendedLossCents: 0,
          activeRentalParticipation: true,
          materialParticipation: true,
          disposedInFull: false,
          selfRentalRecharacterization: false,
        }),
        toScheduleEProperty({
          name: "Passive Active Rental",
          currentNetCents: -d(25_000),
          priorSuspendedLossCents: 0,
          activeRentalParticipation: true,
          materialParticipation: false,
          disposedInFull: false,
          selfRentalRecharacterization: false,
        }),
      ],
    });
    const posRes = calculateReturn(posReProInput);
    expect(posRes.invariants).toEqual([]);
    expect(posRes.federal.form8582?.magiCents).toBe(d(130_000));
    expect(posRes.federal.form8582?.specialAllowanceCents).toBe(d(10_000));
    expect(posRes.federal.scheduleEOrdinaryIncomeCents).toBe(d(20_000));
    const posPdf = mapForm8582Fields(posReProInput, posRes);
    expect(posPdf.divergence).toBeUndefined();
    expect(posPdf.text[FORM_8582_FIELDS.line6Magi]).toBe("130,000.00");
    expect(posPdf.text[FORM_8582_FIELDS.line9SpecialAllowance]).toBe("10,000.00");
  });

  it("property: matches independent IRS Form 8582 Line 6 MAGI Worksheet oracle across all years, statuses, activity mixes, input shapes, and PDF export", () => {
    runProperty({
      name: "form-8582-line7-magi-worksheet-oracle",
      runs: 220,
      baseSeed: 0x8582_4697,
      generate: (rng) => {
        const taxYear: TaxYear = rng.pick(TAX_YEARS);
        const filingStatus: FilingStatus = rng.pick(FILING_STATUSES);
        const mfs = filingStatus === "mfs";
        const mfsLivedApart = mfs ? rng.bool(0.75) : false;
        const realEstateProfessional = rng.bool(0.6);
        const wagesCents = mfs ? rng.int(2_000_000, 12_000_000) : rng.int(6_000_000, 22_000_000);
        const adjustmentsCents = rng.pick([0, rng.int(100_000, 1_500_000)]);
        const useScheduleEProperties = rng.bool(0.5);

        const activities: SyntheticActivity[] = [
          {
            name: "Active Rental Core",
            currentNetCents: -rng.int(500_000, 3_500_000),
            priorSuspendedLossCents: rng.pick([0, rng.int(100_000, 1_000_000)]),
            activeRentalParticipation: true,
            materialParticipation: false,
            disposedInFull: false,
            selfRentalRecharacterization: false,
          },
        ];

        const extraCount = rng.int(1, 4);
        for (let i = 0; i < extraCount; i++) {
          const kind = rng.pick([
            "repro_loss",
            "repro_gain",
            "disposition_loss",
            "disposition_gain",
            "str_loss",
            "str_passive",
            "self_rental",
            "other_passive",
          ]);
          const prior = rng.pick([0, rng.int(50_000, 1_500_000)]);
          if (kind === "repro_loss") {
            activities.push({
              name: `REPro Loss ${i}`,
              currentNetCents: -rng.int(200_000, 7_000_000),
              priorSuspendedLossCents: prior,
              activeRentalParticipation: true,
              materialParticipation: true,
              disposedInFull: rng.bool(0.25),
              selfRentalRecharacterization: false,
            });
          } else if (kind === "repro_gain") {
            activities.push({
              name: `REPro Gain ${i}`,
              currentNetCents: rng.int(200_000, 5_000_000),
              priorSuspendedLossCents: prior,
              activeRentalParticipation: true,
              materialParticipation: true,
              disposedInFull: rng.bool(0.25),
              selfRentalRecharacterization: false,
            });
          } else if (kind === "disposition_loss") {
            activities.push({
              name: `Disposed Loss ${i}`,
              currentNetCents: -rng.int(200_000, 6_000_000),
              priorSuspendedLossCents: prior,
              activeRentalParticipation: rng.bool(),
              materialParticipation: false,
              disposedInFull: true,
              selfRentalRecharacterization: false,
            });
          } else if (kind === "disposition_gain") {
            activities.push({
              name: `Disposed Gain ${i}`,
              currentNetCents: rng.int(200_000, 3_000_000),
              priorSuspendedLossCents: rng.int(0, 150_000),
              activeRentalParticipation: rng.bool(),
              materialParticipation: false,
              disposedInFull: true,
              selfRentalRecharacterization: false,
            });
          } else if (kind === "str_loss") {
            activities.push({
              name: `STR NonPassive ${i}`,
              currentNetCents: -rng.int(200_000, 5_000_000),
              priorSuspendedLossCents: prior,
              activeRentalParticipation: true,
              materialParticipation: true,
              disposedInFull: rng.bool(0.2),
              selfRentalRecharacterization: false,
              averageGuestStayDays: rng.int(1, 7),
            });
          } else if (kind === "str_passive") {
            activities.push({
              name: `STR Passive ${i}`,
              currentNetCents: -rng.int(200_000, 2_000_000),
              priorSuspendedLossCents: prior,
              activeRentalParticipation: true,
              materialParticipation: false,
              disposedInFull: false,
              selfRentalRecharacterization: false,
              averageGuestStayDays: rng.int(1, 7),
            });
          } else if (kind === "self_rental") {
            activities.push({
              name: `Self Rental ${i}`,
              currentNetCents: rng.int(-1_000_000, 3_000_000),
              priorSuspendedLossCents: rng.pick([0, rng.int(50_000, 500_000)]),
              activeRentalParticipation: false,
              materialParticipation: false,
              disposedInFull: false,
              selfRentalRecharacterization: true,
            });
          } else {
            activities.push({
              name: `Other Passive ${i}`,
              currentNetCents: rng.int(-2_000_000, 2_000_000),
              priorSuspendedLossCents: prior,
              activeRentalParticipation: false,
              materialParticipation: false,
              disposedInFull: false,
              selfRentalRecharacterization: false,
            });
          }
        }

        return {
          taxYear,
          filingStatus,
          mfsLivedApart,
          realEstateProfessional,
          wagesCents,
          adjustmentsCents,
          useScheduleEProperties,
          activities,
        };
      },
      check: (g) => {
        const oracle = irsForm8582Line6Oracle({
          filingStatus: g.filingStatus,
          mfsLivedApart: g.mfsLivedApart,
          wagesCents: g.wagesCents,
          adjustmentsCents: g.adjustmentsCents,
          realEstateProfessional: g.realEstateProfessional,
          activities: g.activities,
        });

        const baseDraft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          state: "none",
          roundingMode: "cents",
          realEstateProfessional: g.realEstateProfessional,
          ...(g.filingStatus === "mfs" && { mfsLivedApartAllYear: g.mfsLivedApart, scheduleEMfsLivedApartAllYear: g.mfsLivedApart }),
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: g.wagesCents, box2FedWithheldCents: 0 }],
          adjustmentsToIncomeCents: g.adjustmentsCents,
        };

        const input = TaxReturnInputSchema.parse({
          ...baseDraft,
          ...(g.useScheduleEProperties
            ? { scheduleEProperties: g.activities.map(toScheduleEProperty) }
            : { passiveActivities: g.activities.map(toPassiveActivity) }),
        });

        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.form8582?.magiCents).toBe(oracle.magiCents);
        expect(result.federal.form8582?.specialAllowanceCents).toBe(oracle.specialAllowanceCents);
        expect(result.federal.passiveLossDisallowedCents).toBe(oracle.passiveLossDisallowedCents);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(oracle.scheduleEOrdinaryIncomeCents);
        expect(result.federal.agiCents).toBe(g.wagesCents + oracle.scheduleEOrdinaryIncomeCents - g.adjustmentsCents);

        const pdf = mapForm8582Fields(input, result);
        expect(pdf.divergence).toBeUndefined();
        if (oracle.partTwoApplies) {
          expect(pdf.text[FORM_8582_FIELDS.line6Magi]).toBe(formatCents(oracle.magiCents));
          expect(pdf.text[FORM_8582_FIELDS.line9SpecialAllowance]).toBe(formatCents(oracle.specialAllowanceCents));
        }
      },
    });
  });

  it("property: passiveActivities and scheduleEProperties produce identical MAGI, allowance, and tax for equivalent returns", () => {
    runProperty({
      name: "form-8582-input-shape-parity",
      runs: 80,
      baseSeed: 0x8582_5511,
      generate: (rng) => {
        const taxYear: TaxYear = rng.pick(TAX_YEARS);
        const filingStatus: FilingStatus = rng.pick(FILING_STATUSES);
        const mfs = filingStatus === "mfs";
        const mfsLivedApart = mfs ? rng.bool(0.8) : false;
        const realEstateProfessional = rng.bool();
        const wagesCents = mfs ? rng.int(4_000_000, 10_000_000) : rng.int(8_000_000, 18_000_000);
        const activities: SyntheticActivity[] = [
          {
            name: "Rental A",
            currentNetCents: rng.int(-6_000_000, 3_000_000),
            priorSuspendedLossCents: rng.pick([0, rng.int(100_000, 1_000_000)]),
            activeRentalParticipation: true,
            materialParticipation: rng.bool(),
            disposedInFull: rng.bool(0.3),
            selfRentalRecharacterization: false,
            ...(rng.bool(0.25) ? { averageGuestStayDays: rng.int(1, 7) } : {}),
          },
          {
            name: "Rental B",
            currentNetCents: -rng.int(500_000, 3_000_000),
            priorSuspendedLossCents: rng.pick([0, rng.int(100_000, 500_000)]),
            activeRentalParticipation: true,
            materialParticipation: false,
            disposedInFull: false,
            selfRentalRecharacterization: false,
          },
        ];
        return { taxYear, filingStatus, mfsLivedApart, realEstateProfessional, wagesCents, activities };
      },
      check: (g) => {
        const baseDraft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          state: "none",
          roundingMode: "cents",
          realEstateProfessional: g.realEstateProfessional,
          ...(g.filingStatus === "mfs" && { mfsLivedApartAllYear: g.mfsLivedApart, scheduleEMfsLivedApartAllYear: g.mfsLivedApart }),
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: g.wagesCents, box2FedWithheldCents: 0 }],
        };
        const asPassive = calculateReturn({ ...baseDraft, passiveActivities: g.activities.map(toPassiveActivity) });
        const asProps = calculateReturn({ ...baseDraft, scheduleEProperties: g.activities.map(toScheduleEProperty) });
        expect(asPassive.invariants).toEqual([]);
        expect(asProps.invariants).toEqual([]);
        expect(asProps.federal.form8582?.magiCents).toBe(asPassive.federal.form8582?.magiCents);
        expect(asProps.federal.form8582?.specialAllowanceCents).toBe(asPassive.federal.form8582?.specialAllowanceCents);
        expect(asProps.federal.scheduleEOrdinaryIncomeCents).toBe(asPassive.federal.scheduleEOrdinaryIncomeCents);
        expect(asProps.federal.totalTaxCents).toBe(asPassive.federal.totalTaxCents);
      },
    });
  });
});
