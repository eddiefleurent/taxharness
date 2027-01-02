import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (n: number): number => Math.round(n * 100);
const roundHalfUpCents = (cents: number): number => Math.floor(cents / 100 + 0.5 + 1e-9) * 100;

const COUNTY_RATES = { Montgomery: 0.032, Howard: 0.032, Worcester: 0.0225, Talbot: 0.024 } as const;

function mdRawBracketTaxDollars(taxableDollars: number, joint: boolean): number {
  if (taxableDollars <= 0) return 0;
  const effective =
    taxableDollars >= 100_000
      ? taxableDollars
      : taxableDollars < 50
        ? 0
        : taxableDollars < 75
          ? 62.5
          : taxableDollars < 100
            ? 87.5
            : Math.floor(taxableDollars / 50) * 50 + 25;
  const edges = joint
    ? [1_000, 2_000, 3_000, 150_000, 175_000, 225_000, 300_000, 600_000, 1_200_000]
    : [1_000, 2_000, 3_000, 100_000, 125_000, 150_000, 250_000, 500_000, 1_000_000];
  const rates = [0.02, 0.03, 0.04, 0.0475, 0.05, 0.0525, 0.055, 0.0575, 0.0625, 0.065];
  let prev = 0;
  let tax = 0;
  for (const [idx, rate] of rates.entries()) {
    const cap = edges[idx] ?? Number.POSITIVE_INFINITY;
    tax += Math.max(0, Math.min(effective, cap) - prev) * rate;
    prev = cap;
  }
  return taxableDollars < 100_000 ? Math.round(tax) : tax;
}

function expectedMdCapCents(params: {
  taxableCents: number;
  doubleTaxedDollars: number;
  agiDollars: number;
  taxableGainDollars: number;
  doubleTaxedGainDollars: number;
  filingStatus: FilingStatus;
  county: keyof typeof COUNTY_RATES;
  apportionedTaxBeforeCreditsCents: number;
}): number {
  const joint = params.filingStatus === "mfj";
  const taxableDollars = params.taxableCents / 100;
  const revisedTaxableDollars = Math.max(0, taxableDollars - params.doubleTaxedDollars);
  const surtaxWithCents = params.agiDollars > 350_000 ? roundHalfUpCents(d(params.taxableGainDollars * 0.02)) : 0;
  const remainingGainDollars = Math.max(0, params.taxableGainDollars - params.doubleTaxedGainDollars);
  const surtaxWithoutCents = params.agiDollars > 350_000 ? roundHalfUpCents(d(remainingGainDollars * 0.02)) : 0;
  const bracketWithCents = roundHalfUpCents(d(mdRawBracketTaxDollars(taxableDollars, joint)));
  const bracketWithoutCents = roundHalfUpCents(d(mdRawBracketTaxDollars(revisedTaxableDollars, joint)));
  const localRate = COUNTY_RATES[params.county];
  const localWithCents = roundHalfUpCents(d(taxableDollars * localRate));
  const localWithoutCents = roundHalfUpCents(d(revisedTaxableDollars * localRate));
  return Math.min(
    params.apportionedTaxBeforeCreditsCents,
    bracketWithCents - bracketWithoutCents + (surtaxWithCents - surtaxWithoutCents) + (localWithCents - localWithoutCents),
  );
}

describe("Maryland Form 502CR Part A capital gains surtax regression fixes", () => {
  it("does not treat unsourced out-of-state rental income as capital gains when computing the surtax cap", () => {
    runProperty({
      name: "MD_OSTC_OUT_OF_STATE_RENTAL_NO_SURTAX_CREDIT",
      runs: 30,
      baseSeed: 0x502c_1001,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj"] as const),
        county: rng.pick(["Montgomery", "Howard", "Worcester", "Talbot"] as const),
        mdWages: rng.int(360, 520) * 1_000,
        mdLtcg: rng.int(80, 240) * 1_000,
        caRent: rng.int(40, 150) * 1_000,
      }),
      check: ({ taxYear, filingStatus, county, mdWages, mdLtcg, caRent }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode: "wholeDollar",
          state: "MD",
          mdCounty: county,
          w2s: [
            {
              id: "w-md",
              owner: "primary",
              employer: "MdCorp",
              state: "MD",
              box1WagesCents: d(mdWages),
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ],
          capitalLots: [
            {
              id: "lot-md",
              source: "1099-b",
              broker: "Broker",
              owner: "primary",
              term: "long",
              description: "MD LTCG",
              dateAcquired: "2020-01-10",
              dateSold: `${taxYear}-06-10`,
              proceedsCents: d(mdLtcg),
              costBasisCents: 0,
            },
          ],
          form1099Miscs: [{ id: "rent-ca", payer: "CA Property", owner: "primary", box1RentsCents: d(caRent) }],
          partYearStates: [
            { state: "MD", residency: "full_year" },
            {
              state: "CA",
              residency: "nonresident",
              stateSourceIncomeCents: d(caRent),
              doubleTaxedIncomeCents: d(caRent),
              actualOtherStateTaxPaidCents: d(200_000),
            },
          ],
        };
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const md = res.stateReturns?.find((s) => s.code === "MD");
        if (!md) throw new Error("missing MD return");
        const expected = expectedMdCapCents({
          taxableCents: md.taxableIncomeCents,
          doubleTaxedDollars: caRent,
          agiDollars: mdWages + mdLtcg + caRent,
          taxableGainDollars: mdLtcg,
          doubleTaxedGainDollars: 0,
          filingStatus,
          county,
          apportionedTaxBeforeCreditsCents: md.apportionedTaxBeforeCreditsCents,
        });
        expect(Math.abs(md.otherStateTaxCreditCents - expected)).toBeLessThanOrEqual(d(2));
      },
    });
  });

  it("caps subtracted out-of-state capital gain at doubleTaxedIncomeCents when only part of a gain is double-taxed", () => {
    runProperty({
      name: "MD_OSTC_PARTLY_DOUBLE_TAXED_GAIN_CAPPED",
      runs: 40,
      baseSeed: 0x502c_1002,
      generate: (rng) => {
        const sourcedGain = rng.int(80, 220) * 1_000;
        const doubleTaxed = rng.int(10, sourcedGain / 1_000 - 10) * 1_000;
        return {
          taxYear: rng.pick([2025, 2026] as const),
          filingStatus: rng.pick(["single", "mfj"] as const),
          county: rng.pick(["Montgomery", "Howard", "Worcester", "Talbot"] as const),
          sourceMode: rng.pick(["by_other", "by_md"] as const),
          mdWages: rng.int(360, 500) * 1_000,
          mdLtcg: rng.int(40, 120) * 1_000,
          sourcedGain,
          doubleTaxed,
        };
      },
      check: ({ taxYear, filingStatus, county, sourceMode, mdWages, mdLtcg, sourcedGain, doubleTaxed }) => {
        const totalLtcg = mdLtcg + sourcedGain;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode: "wholeDollar",
          state: "MD",
          mdCounty: county,
          w2s: [
            {
              id: "w-md",
              owner: "primary",
              employer: "MdCorp",
              state: "MD",
              box1WagesCents: d(mdWages),
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ],
          capitalLots: [
            {
              id: "lot-all",
              source: "1099-b",
              broker: "Broker",
              owner: "primary",
              term: "long",
              description: "LTCG",
              dateAcquired: "2020-01-10",
              dateSold: `${taxYear}-06-10`,
              proceedsCents: d(totalLtcg),
              costBasisCents: 0,
            },
          ],
          partYearStates: [
            { state: "MD", residency: "full_year", ...(sourceMode === "by_md" ? { mdSourceNetCapitalGainCents: d(mdLtcg) } : {}) },
            {
              state: "CA",
              residency: "nonresident",
              stateSourceIncomeCents: d(sourcedGain),
              doubleTaxedIncomeCents: d(doubleTaxed),
              actualOtherStateTaxPaidCents: d(200_000),
              ...(sourceMode === "by_other" ? { stateSourceLongTermCapitalGainCents: d(sourcedGain) } : {}),
            },
          ],
        };
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const md = res.stateReturns?.find((s) => s.code === "MD");
        if (!md) throw new Error("missing MD return");
        const expected = expectedMdCapCents({
          taxableCents: md.taxableIncomeCents,
          doubleTaxedDollars: doubleTaxed,
          agiDollars: mdWages + totalLtcg,
          taxableGainDollars: totalLtcg,
          doubleTaxedGainDollars: doubleTaxed,
          filingStatus,
          county,
          apportionedTaxBeforeCreditsCents: md.apportionedTaxBeforeCreditsCents,
        });
        expect(Math.abs(md.otherStateTaxCreditCents - expected)).toBeLessThanOrEqual(d(2));
      },
    });
  });

  it("applies Form 502CR Part A Line 8 2% surtax to remaining MD gains even when revised FAGI falls to or below $350,000", () => {
    runProperty({
      name: "MD_OSTC_REVISED_FAGI_AT_OR_BELOW_350K_THRESHOLD",
      runs: 40,
      baseSeed: 0x502c_1003,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj"] as const),
        county: rng.pick(["Montgomery", "Howard", "Worcester", "Talbot"] as const),
        kind: rng.pick(["other_wages_crosses_threshold", "other_gain_crosses_threshold"] as const),
        mdWages: rng.int(160, 260) * 1_000,
        mdLtcg: rng.int(50, 90) * 1_000,
        otherIncome: rng.int(110, 200) * 1_000,
      }),
      check: ({ taxYear, filingStatus, county, kind, mdWages, mdLtcg, otherIncome }) => {
        const isWages = kind === "other_wages_crosses_threshold";
        const totalLtcg = isWages ? mdLtcg : mdLtcg + otherIncome;
        const agiDollars = mdWages + mdLtcg + otherIncome;
        if (agiDollars <= 350_000 || mdWages + mdLtcg > 350_000) return;

        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode: "wholeDollar",
          state: "MD",
          mdCounty: county,
          w2s: [
            {
              id: "w-md",
              owner: "primary",
              employer: "MdCorp",
              state: "MD",
              box1WagesCents: d(mdWages),
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
            ...(isWages
              ? [
                  {
                    id: "w-ny",
                    owner: "primary" as const,
                    employer: "NyCorp",
                    state: "NY" as const,
                    box1WagesCents: d(otherIncome),
                    box2FedWithheldCents: 0,
                    box17StateWithheldCents: 0,
                  },
                ]
              : []),
          ],
          capitalLots: [
            {
              id: "lot-all",
              source: "1099-b",
              broker: "Broker",
              owner: "primary",
              term: "long",
              description: "LTCG",
              dateAcquired: "2020-01-10",
              dateSold: `${taxYear}-06-10`,
              proceedsCents: d(totalLtcg),
              costBasisCents: 0,
            },
          ],
          partYearStates: [
            { state: "MD", residency: "full_year" },
            {
              state: isWages ? "NY" : "CA",
              residency: "nonresident",
              stateSourceIncomeCents: d(otherIncome),
              doubleTaxedIncomeCents: d(otherIncome),
              actualOtherStateTaxPaidCents: d(200_000),
              ...(isWages ? {} : { stateSourceLongTermCapitalGainCents: d(otherIncome) }),
            },
          ],
        };
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const md = res.stateReturns?.find((s) => s.code === "MD");
        if (!md) throw new Error("missing MD return");
        const expected = expectedMdCapCents({
          taxableCents: md.taxableIncomeCents,
          doubleTaxedDollars: otherIncome,
          agiDollars,
          taxableGainDollars: totalLtcg,
          doubleTaxedGainDollars: isWages ? 0 : otherIncome,
          filingStatus,
          county,
          apportionedTaxBeforeCreditsCents: md.apportionedTaxBeforeCreditsCents,
        });
        const line21b = md.lines.find((l) => l.line === "21b")?.amountCents ?? 0;
        expect(line21b).toBe(roundHalfUpCents(d(totalLtcg * 0.02)));
        expect(Math.abs(md.otherStateTaxCreditCents - expected)).toBeLessThanOrEqual(d(2));
      },
    });
  });

  it("produces exact Form 502CR Part A results on concrete boundary examples", () => {
    const rentalCase = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MD",
      mdCounty: "Montgomery",
      w2s: [
        {
          id: "w-md",
          owner: "primary",
          employer: "MdCorp",
          state: "MD",
          box1WagesCents: d(400_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "lot-md",
          source: "1099-b",
          broker: "Broker",
          owner: "primary",
          term: "long",
          description: "MD LTCG",
          dateAcquired: "2020-01-10",
          dateSold: "2025-06-10",
          proceedsCents: d(200_000),
          costBasisCents: 0,
        },
      ],
      partYearStates: [
        { state: "MD", residency: "full_year" },
        {
          state: "CA",
          residency: "nonresident",
          stateSourceIncomeCents: d(100_000),
          doubleTaxedIncomeCents: d(100_000),
          actualOtherStateTaxPaidCents: d(200_000),
        },
      ],
    });
    const rentalMd = rentalCase.stateReturns?.find((s) => s.code === "MD");
    if (!rentalMd) throw new Error("missing MD rental case");
    expect(rentalMd.lines.find((l) => l.line === "21b")?.amountCents).toBe(d(4_000));
    const rentalExpected = expectedMdCapCents({
      taxableCents: rentalMd.taxableIncomeCents,
      doubleTaxedDollars: 100_000,
      agiDollars: 600_000,
      taxableGainDollars: 200_000,
      doubleTaxedGainDollars: 0,
      filingStatus: "single",
      county: "Montgomery",
      apportionedTaxBeforeCreditsCents: rentalMd.apportionedTaxBeforeCreditsCents,
    });
    expect(rentalMd.otherStateTaxCreditCents).toBe(rentalExpected);

    const partialCase = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MD",
      mdCounty: "Montgomery",
      w2s: [
        {
          id: "w-md",
          owner: "primary",
          employer: "MdCorp",
          state: "MD",
          box1WagesCents: d(400_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "lot-all",
          source: "1099-b",
          broker: "Broker",
          owner: "primary",
          term: "long",
          description: "LTCG",
          dateAcquired: "2020-01-10",
          dateSold: "2025-06-10",
          proceedsCents: d(100_000),
          costBasisCents: 0,
        },
      ],
      partYearStates: [
        { state: "MD", residency: "full_year" },
        {
          state: "CA",
          residency: "nonresident",
          stateSourceIncomeCents: d(100_000),
          stateSourceLongTermCapitalGainCents: d(100_000),
          doubleTaxedIncomeCents: d(50_000),
          actualOtherStateTaxPaidCents: d(200_000),
        },
      ],
    });
    const partialMd = partialCase.stateReturns?.find((s) => s.code === "MD");
    if (!partialMd) throw new Error("missing MD partial case");
    const partialExpected = expectedMdCapCents({
      taxableCents: partialMd.taxableIncomeCents,
      doubleTaxedDollars: 50_000,
      agiDollars: 500_000,
      taxableGainDollars: 100_000,
      doubleTaxedGainDollars: 50_000,
      filingStatus: "single",
      county: "Montgomery",
      apportionedTaxBeforeCreditsCents: partialMd.apportionedTaxBeforeCreditsCents,
    });
    expect(partialMd.otherStateTaxCreditCents).toBe(partialExpected);

    const thresholdCase = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MD",
      mdCounty: "Montgomery",
      w2s: [
        {
          id: "w-md",
          owner: "primary",
          employer: "MdCorp",
          state: "MD",
          box1WagesCents: d(200_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "lot-all",
          source: "1099-b",
          broker: "Broker",
          owner: "primary",
          term: "long",
          description: "LTCG",
          dateAcquired: "2020-01-10",
          dateSold: "2025-06-10",
          proceedsCents: d(200_000),
          costBasisCents: 0,
        },
      ],
      partYearStates: [
        { state: "MD", residency: "full_year" },
        {
          state: "CA",
          residency: "nonresident",
          stateSourceIncomeCents: d(100_000),
          stateSourceLongTermCapitalGainCents: d(100_000),
          doubleTaxedIncomeCents: d(100_000),
          actualOtherStateTaxPaidCents: d(200_000),
        },
      ],
    });
    const thresholdMd = thresholdCase.stateReturns?.find((s) => s.code === "MD");
    if (!thresholdMd) throw new Error("missing MD threshold case");
    const thresholdExpected = expectedMdCapCents({
      taxableCents: thresholdMd.taxableIncomeCents,
      doubleTaxedDollars: 100_000,
      agiDollars: 400_000,
      taxableGainDollars: 200_000,
      doubleTaxedGainDollars: 100_000,
      filingStatus: "single",
      county: "Montgomery",
      apportionedTaxBeforeCreditsCents: thresholdMd.apportionedTaxBeforeCreditsCents,
    });
    expect(thresholdMd.otherStateTaxCreditCents).toBe(thresholdExpected);
  });
});
