import { describe, expect, it } from "vitest";
import { mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type Status = FilingStatus;
const STATUSES: readonly Status[] = ["single", "mfj", "mfs", "hoh"];
const MODES: readonly RoundingMode[] = ["wholeDollar", "cents"];
const FEIE_2025_CENTS = 13_000_000;
const ORDINARY_RATES_2025 = [10n, 12n, 22n, 24n, 32n, 35n, 37n] as const;

interface StatusLaw2025 {
  stdDed: number;
  ordinaryEdges: readonly number[];
  ltcg0: number;
  ltcg15: number;
  amtExemption: number;
  amtPhaseout: number;
  amt28: number;
  mfsAdj: boolean;
}

const LAW_2025: Record<Status, StatusLaw2025> = {
  single: {
    stdDed: 1_575_000,
    ordinaryEdges: [1_192_500, 4_847_500, 10_335_000, 19_730_000, 25_052_500, 62_635_000],
    ltcg0: 4_835_000,
    ltcg15: 53_340_000,
    amtExemption: 8_810_000,
    amtPhaseout: 62_635_000,
    amt28: 23_910_000,
    mfsAdj: false,
  },
  mfj: {
    stdDed: 3_150_000,
    ordinaryEdges: [2_385_000, 9_695_000, 20_670_000, 39_460_000, 50_105_000, 75_160_000],
    ltcg0: 9_670_000,
    ltcg15: 60_005_000,
    amtExemption: 13_700_000,
    amtPhaseout: 125_270_000,
    amt28: 23_910_000,
    mfsAdj: false,
  },
  mfs: {
    stdDed: 1_575_000,
    ordinaryEdges: [1_192_500, 4_847_500, 10_335_000, 19_730_000, 25_052_500, 37_580_000],
    ltcg0: 4_835_000,
    ltcg15: 30_000_000,
    amtExemption: 6_850_000,
    amtPhaseout: 62_635_000,
    amt28: 11_955_000,
    mfsAdj: true,
  },
  hoh: {
    stdDed: 2_362_500,
    ordinaryEdges: [1_700_000, 6_485_000, 10_335_000, 19_730_000, 25_050_000, 62_635_000],
    ltcg0: 6_475_000,
    ltcg15: 56_670_000,
    amtExemption: 8_810_000,
    amtPhaseout: 62_635_000,
    amt28: 23_910_000,
    mfsAdj: false,
  },
};

function roundRat(num: bigint, den: bigint, mode: RoundingMode): number {
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  return Math.floor((cents + 50) / 100) * 100;
}

function taxTableMidpoint(cents: number): number {
  const dollars = Math.floor(cents / 100);
  if (dollars < 5) return 0;
  if (dollars < 25) return (5 + Math.floor((dollars - 5) / 10) * 10 + 5) * 100;
  const width = dollars < 3_000 ? 25 : 50;
  return (Math.floor(dollars / width) * width + width / 2) * 100;
}

function ordinaryTaxOracle(taxableCents: number, law: StatusLaw2025, mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  const base = mode === "wholeDollar" && taxableCents < 10_000_000 ? taxTableMidpoint(taxableCents) : taxableCents;
  let num = 0n;
  let lower = 0;
  for (let i = 0; i < ORDINARY_RATES_2025.length; i++) {
    const upper = law.ordinaryEdges[i] ?? Number.MAX_SAFE_INTEGER;
    const slice = Math.max(0, Math.min(base, upper) - lower);
    num += BigInt(slice) * (ORDINARY_RATES_2025[i] ?? 0n);
    lower = upper;
  }
  return roundRat(num, 100n, mode);
}

function ltcgBracketTaxOracle(amountCents: number, offsetCents: number, law: StatusLaw2025, mode: RoundingMode): number {
  if (amountCents <= 0) return 0;
  const slices: [number, bigint][] = [
    [Math.max(0, Math.min(amountCents, Math.max(0, law.ltcg0 - offsetCents))), 0n],
    [
      Math.max(
        0,
        Math.min(
          amountCents - Math.max(0, Math.min(amountCents, Math.max(0, law.ltcg0 - offsetCents))),
          Math.max(0, law.ltcg15 - Math.max(offsetCents, law.ltcg0)),
        ),
      ),
      15n,
    ],
  ];
  const used = (slices[0]?.[0] ?? 0) + (slices[1]?.[0] ?? 0);
  slices.push([Math.max(0, amountCents - used), 20n]);
  if (mode === "wholeDollar") {
    return slices.reduce((acc, [slice, rate]) => acc + roundRat(BigInt(slice) * rate, 100n, "wholeDollar"), 0);
  }
  const totalNum = slices.reduce((acc, [slice, rate]) => acc + BigInt(slice) * rate, 0n);
  return roundRat(totalNum, 100n, "cents");
}

function scheduleDWorksheetOracle(
  taxableCents: number,
  ncgCents: number,
  s1250Cents: number,
  rate28Cents: number,
  law: StatusLaw2025,
  mode: RoundingMode,
): number {
  const regular = ordinaryTaxOracle(taxableCents, law, mode);
  const cappedNcg = Math.min(taxableCents, ncgCents);
  if (cappedNcg <= 0) return regular;
  if (s1250Cents <= 0 && rate28Cents <= 0) {
    const ord = Math.max(0, taxableCents - cappedNcg);
    const pref = ltcgBracketTaxOracle(cappedNcg, ord, law, mode);
    return Math.min(regular, ordinaryTaxOracle(ord, law, mode) + pref);
  }
  const u1250 = Math.min(ncgCents, Math.max(0, s1250Cents));
  const r28 = Math.min(ncgCents - u1250, Math.max(0, rate28Cents));
  const adjNcg = ncgCents - u1250 - r28;
  const zeroFifteenTwenty = Math.min(taxableCents, adjNcg);
  const ordTaxable = Math.max(0, taxableCents - ncgCents);
  const ceiling24 = law.ordinaryEdges[3] ?? 0;
  const ordBase = Math.max(ordTaxable, Math.min(ceiling24, taxableCents - zeroFifteenTwenty));
  const ordTax = ordinaryTaxOracle(ordBase, law, mode);
  const ltcgTax = ltcgBracketTaxOracle(zeroFifteenTwenty, ordBase, law, mode);
  const absorbed = ncgCents + ordBase - taxableCents;
  const s1250Taxable = Math.max(0, u1250 - absorbed);
  const r28Taxable = taxableCents - ordBase - zeroFifteenTwenty - s1250Taxable;
  const s1250Tax = roundRat(BigInt(s1250Taxable), 4n, mode);
  const r28Tax = roundRat(BigInt(r28Taxable) * 7n, 25n, mode);
  return Math.min(regular, ordTax + ltcgTax + s1250Tax + r28Tax);
}

function feitwRegularTaxOracle(
  taxableCents: number,
  stackCents: number,
  ncgCents: number,
  s1250Cents: number,
  rate28Cents: number,
  law: StatusLaw2025,
  mode: RoundingMode,
): number {
  if (taxableCents <= 0) return 0;
  if (stackCents <= 0) return scheduleDWorksheetOracle(taxableCents, ncgCents, s1250Cents, rate28Cents, law, mode);
  const capitalGainExcess = ncgCents > taxableCents ? ncgCents - taxableCents : 0;
  const rate28Absorbed = Math.min(rate28Cents, capitalGainExcess);
  const s1250Absorbed = Math.min(s1250Cents, capitalGainExcess - rate28Absorbed);
  const line4 = scheduleDWorksheetOracle(
    taxableCents + stackCents,
    ncgCents - capitalGainExcess,
    s1250Cents - s1250Absorbed,
    rate28Cents - rate28Absorbed,
    law,
    mode,
  );
  const line5 = ordinaryTaxOracle(stackCents, law, mode);
  return Math.max(0, line4 - line5);
}

function amtBracketTaxOracle(excessCents: number, amt28Cents: number, mode: RoundingMode): number {
  if (excessCents <= 0) return 0;
  const low = BigInt(Math.min(excessCents, amt28Cents));
  const high = BigInt(Math.max(0, excessCents - amt28Cents));
  return roundRat(low * 26n + high * 28n, 100n, mode);
}

function gainAfterExcess(ncgCents: number, s1250Cents: number, rate28Cents: number, excessCents: number) {
  const total = Math.max(0, ncgCents - excessCents);
  const rate28 = Math.max(0, rate28Cents - excessCents);
  const s1250 = Math.max(0, s1250Cents + Math.min(0, rate28Cents - excessCents));
  return { total, s1250, atGainRates: total - rate28 - s1250 };
}

function amtLine7FeitwOracle(
  excessCents: number,
  taxableCents: number,
  stackCents: number,
  ncgCents: number,
  s1250Cents: number,
  rate28Cents: number,
  law: StatusLaw2025,
  mode: RoundingMode,
): number {
  if (excessCents <= 0) return 0;
  const line12 = excessCents + stackCents;
  const ti = taxableCents + stackCents;
  const amtGain = gainAfterExcess(ncgCents, s1250Cents, rate28Cents, stackCents > 0 ? Math.max(0, ncgCents - excessCents) : 0);
  const regularGain = gainAfterExcess(ncgCents, s1250Cents, rate28Cents, stackCents > 0 ? Math.max(0, ncgCents - taxableCents) : 0);
  const line14 = amtGain.s1250;
  const line13 = amtGain.atGainRates;
  const line15 = Math.min(line13 + line14, amtGain.total);
  const line16 = Math.min(line12, line15);
  const line17 = line12 - line16;
  const line18 = amtBracketTaxOracle(line17, law.amt28, mode);
  const line19 = law.ltcg0;
  const line20 = Math.max(0, ti - regularGain.atGainRates);
  const line21 = Math.max(0, line19 - line20);
  const line22 = Math.min(line12, line13);
  const line23 = Math.min(line21, line22);
  const line24 = line22 - line23;
  const line25 = law.ltcg15;
  const line26 = line21;
  const ceiling24 = law.ordinaryEdges[3] ?? 0;
  const ord = Math.max(0, ti - regularGain.total);
  const line27 = Math.max(ord, Math.min(line20, ceiling24));
  const line28 = line26 + line27;
  const line29 = Math.max(0, line25 - line28);
  const line30 = Math.min(line24, line29);
  const line31 = roundRat(BigInt(line30) * 15n, 100n, mode);
  const line32 = line23 + line30;
  const line33 = line22 - line32;
  const line34 = roundRat(BigInt(line33), 5n, mode);
  const line35 = line17 + line32 + line33;
  const line36 = line12 - line35;
  const line37 = roundRat(BigInt(line36), 4n, mode);
  const line38 = line18 + line31 + line34 + line37;
  const line39 = amtBracketTaxOracle(line12, law.amt28, mode);
  const line40 = Math.min(line38, line39);
  if (stackCents <= 0) return line40;
  const line5 = amtBracketTaxOracle(stackCents, law.amt28, mode);
  return Math.max(0, line40 - line5);
}

function amtTmtOracle(
  rawAmtiCents: number,
  taxableCents: number,
  stackCents: number,
  ncgCents: number,
  s1250Cents: number,
  rate28Cents: number,
  law: StatusLaw2025,
  mode: RoundingMode,
): number {
  const zeroAt = law.amtPhaseout + law.amtExemption * 4;
  const mfsAdj = law.mfsAdj ? Math.min(law.amtExemption, roundRat(BigInt(Math.max(0, rawAmtiCents - zeroAt)), 4n, mode)) : 0;
  const amti = rawAmtiCents + mfsAdj;
  const reduction = roundRat(BigInt(Math.max(0, amti - law.amtPhaseout)), 4n, mode);
  const exemption = Math.max(0, law.amtExemption - reduction);
  const excess = Math.max(0, amti - exemption);
  return amtLine7FeitwOracle(excess, taxableCents, stackCents, ncgCents, s1250Cents, rate28Cents, law, mode);
}

describe("Form 2555 regular FEITW and IRC 911(f)(2) AMT stacking", () => {
  it("matches the IRC 911(f)(2) total ($3,638.00) on 2025 Single with $130k FEIE and $40k qualified dividends", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", employer: "Overseas Co", owner: "primary", box1WagesCents: 13_000_000, box2FedWithheldCents: 300_000 }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Broker",
          box1aOrdinaryDividendsCents: 4_000_000,
          box1bQualifiedDividendsCents: 4_000_000,
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: 0,
          usTreasuryDividendCents: 0,
          exemptInterestDividendsCents: 0,
          box13SpecifiedPrivateActivityBondInterestCents: 0,
        },
      ],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: 13_000_000 }],
    };
    const result = calculateReturn(input);
    const plan = buildFilingPlan(input, result);
    expect(result.federal.incomeTaxCents).toBe(363_800);
    expect(plan.readyToFile).toBe(true);
    expect(result.invariants).toEqual([]);
  });

  it("taxes a return whose taxable income is all capital gain at the gain rate, never offset by excluded wages", () => {
    runProperty({
      name: "form-2555-capital-gain-excess-flat-rate",
      runs: 120,
      baseSeed: 0x2555_9112,
      generate: (rng) => ({
        gainDollars: rng.int(15_751, 60_000),
        kind: rng.pick(["qualified", "collectibles", "section1250"] as const),
        mode: rng.pick(MODES),
      }),
      check: ({ gainDollars, kind, mode }) => {
        const gainCents = gainDollars * 100;
        const qualified = kind === "qualified";
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: mode,
          state: "none",
          w2s: [{ id: "w1", employer: "Overseas Co", owner: "primary", box1WagesCents: FEIE_2025_CENTS, box2FedWithheldCents: 0 }],
          form1099Divs: [
            {
              id: "d1",
              payer: "Broker",
              box1aOrdinaryDividendsCents: qualified ? gainCents : 0,
              box1bQualifiedDividendsCents: qualified ? gainCents : 0,
              box2aCapitalGainDistCents: qualified ? 0 : gainCents,
              ...(kind === "collectibles" && { box2dCollectiblesGainCents: gainCents }),
              ...(kind === "section1250" && { box2bUnrecap1250GainCents: gainCents }),
              box4FedWithheldCents: 0,
              section199aDividendsCents: 0,
              box7ForeignTaxPaidCents: 0,
              usTreasuryDividendCents: 0,
              exemptInterestDividendsCents: 0,
              box13SpecifiedPrivateActivityBondInterestCents: 0,
            },
          ],
          foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: FEIE_2025_CENTS }],
        });
        const taxableDollars = gainDollars - 15_750;
        const flatRate = qualified ? 15n : 24n;
        expect(result.federal.taxableIncomeCents).toBe(taxableDollars * 100);
        expect(result.federal.incomeTaxCents).toBe(roundRat(BigInt(taxableDollars * 100) * flatRate, 100n, mode));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("matches the IRS AMT FEITW totals ($65,550.00 TMT, $17,062.00 AMT) on 2025 Single with $130k FEIE, $180k US wages, and $150k ISO spread", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [
        { id: "w1", employer: "Overseas Co", owner: "primary", box1WagesCents: 13_000_000, box2FedWithheldCents: 0 },
        { id: "w2", employer: "US Corp", owner: "primary", box1WagesCents: 18_000_000, box2FedWithheldCents: 6_600_000 },
      ],
      isoBargainElementCents: 15_000_000,
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: 13_000_000 }],
    };
    const result = calculateReturn(input);
    const plan = buildFilingPlan(input, result);
    const mapped = mapForm6251Fields(TaxReturnInputSchema.parse(input), result);
    expect(result.federal.form6251?.tentativeMinimumTaxCents).toBe(6_555_000);
    expect(result.federal.amtCents).toBe(1_706_200);
    expect(plan.readyToFile).toBe(true);
    expect(mapped.divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
    expect(result.invariants).toEqual([]);
  });

  it("matches the independent Form 1040 FEITW oracle across statuses, rounding modes, preferential gain types, and zero taxable income", () => {
    runProperty({
      name: "form-2555-regular-feitw-oracle",
      runs: 160,
      baseSeed: 0x2555_1040,
      generate: (rng) => {
        const status = rng.pick(STATUSES);
        const mode = rng.pick(MODES);
        const zeroTi = rng.bool(0.15);
        const foreignWages = rng.int(20_000, 180_000) * 100 + (mode === "cents" ? rng.int(0, 99) : 0);
        const usWages = zeroTi ? 0 : rng.int(0, 120_000) * 100;
        const qualDivs = zeroTi ? rng.int(0, 10_000) * 100 : rng.int(0, 80_000) * 100;
        const capGainDist = zeroTi ? 0 : rng.int(0, 60_000) * 100;
        const s1250 = capGainDist > 0 && rng.bool(0.45) ? rng.int(0, Math.floor(capGainDist / 100)) * 100 : 0;
        const remainDist = capGainDist - s1250;
        const rate28 = remainDist > 0 && rng.bool(0.45) ? rng.int(0, Math.floor(remainDist / 100)) * 100 : 0;
        return { status, mode, foreignWages, usWages, qualDivs, capGainDist, s1250, rate28 };
      },
      check: ({ status, mode, foreignWages, usWages, qualDivs, capGainDist, s1250, rate28 }) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: status,
          roundingMode: mode,
          w2s: [
            { id: "w1", employer: "Foreign", owner: "primary", box1WagesCents: foreignWages, box2FedWithheldCents: 0 },
            ...(usWages > 0
              ? [{ id: "w2", employer: "US", owner: "primary" as const, box1WagesCents: usWages, box2FedWithheldCents: 0 }]
              : []),
          ],
          ...(qualDivs + capGainDist > 0 && {
            form1099Divs: [
              {
                id: "d1",
                payer: "Broker",
                box1aOrdinaryDividendsCents: qualDivs,
                box1bQualifiedDividendsCents: qualDivs,
                box2aCapitalGainDistCents: capGainDist,
                ...(s1250 > 0 && { box2bUnrecap1250GainCents: s1250 }),
                ...(rate28 > 0 && { box2dCollectiblesGainCents: rate28 }),
                box4FedWithheldCents: 0,
                section199aDividendsCents: 0,
                box7ForeignTaxPaidCents: 0,
                usTreasuryDividendCents: 0,
                exemptInterestDividendsCents: 0,
                box13SpecifiedPrivateActivityBondInterestCents: 0,
              },
            ],
          }),
          foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignWages }],
        };
        const result = calculateReturn(input);
        const law = LAW_2025[status];
        const stack = Math.min(FEIE_2025_CENTS, roundLine(foreignWages, mode));
        const agi = roundLine(foreignWages + usWages, mode) + roundLine(qualDivs, mode) + roundLine(capGainDist, mode) - stack;
        const taxable = Math.max(0, agi - law.stdDed);
        const ncg = roundLine(qualDivs, mode) + roundLine(capGainDist, mode);
        const expectedTax = feitwRegularTaxOracle(taxable, stack, ncg, roundLine(s1250, mode), roundLine(rate28, mode), law, mode);
        expect(result.federal.taxableIncomeCents).toBe(taxable);
        expect(result.federal.incomeTaxCents).toBe(expectedTax);
        if (taxable === 0) expect(result.federal.incomeTaxCents).toBe(0);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("matches the independent Form 6251 AMT FEITW, Part III, Form 8801 exclusion-item AMT, and PDF export reconciliation across statuses and modes", () => {
    runProperty({
      name: "form-2555-amt-feitw-oracle",
      runs: 160,
      baseSeed: 0x2555_6251,
      generate: (rng) => {
        const status = rng.pick(STATUSES);
        const mode = rng.pick(MODES);
        const zeroAmtExcess = rng.bool(0.12);
        const foreignWages = rng.int(40_000, 180_000) * 100;
        const usWages = zeroAmtExcess ? 0 : rng.int(50_000, 220_000) * 100;
        const iso = zeroAmtExcess ? rng.int(1_000, 20_000) * 100 : rng.int(40_000, 220_000) * 100;
        const includePref = rng.bool(0.6);
        const qualDivs = includePref ? rng.int(0, 60_000) * 100 : 0;
        const ltcgProceeds = includePref && rng.bool(0.6) ? rng.int(10_000, 70_000) * 100 : 0;
        const capGainDist = includePref && rng.bool(0.4) ? rng.int(10_000, 50_000) * 100 : 0;
        const s1250 = capGainDist > 0 && rng.bool(0.5) ? rng.int(0, Math.floor(capGainDist / 100)) * 100 : 0;
        const rate28 = capGainDist - s1250 > 0 && rng.bool(0.5) ? rng.int(0, Math.floor((capGainDist - s1250) / 100)) * 100 : 0;
        return { status, mode, foreignWages, usWages, iso, qualDivs, ltcgProceeds, capGainDist, s1250, rate28 };
      },
      check: ({ status, mode, foreignWages, usWages, iso, qualDivs, ltcgProceeds, capGainDist, s1250, rate28 }) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: status,
          roundingMode: mode,
          w2s: [
            { id: "w1", employer: "Foreign", owner: "primary", box1WagesCents: foreignWages, box2FedWithheldCents: 0 },
            ...(usWages > 0
              ? [{ id: "w2", employer: "US", owner: "primary" as const, box1WagesCents: usWages, box2FedWithheldCents: 0 }]
              : []),
          ],
          isoBargainElementCents: iso,
          ...(qualDivs + capGainDist > 0 && {
            form1099Divs: [
              {
                id: "d1",
                payer: "Broker",
                box1aOrdinaryDividendsCents: qualDivs,
                box1bQualifiedDividendsCents: qualDivs,
                box2aCapitalGainDistCents: capGainDist,
                ...(s1250 > 0 && { box2bUnrecap1250GainCents: s1250 }),
                ...(rate28 > 0 && { box2dCollectiblesGainCents: rate28 }),
                box4FedWithheldCents: 0,
                section199aDividendsCents: 0,
                box7ForeignTaxPaidCents: 0,
                usTreasuryDividendCents: 0,
                exemptInterestDividendsCents: 0,
                box13SpecifiedPrivateActivityBondInterestCents: 0,
              },
            ],
          }),
          ...(ltcgProceeds > 0 && {
            capitalLots: [
              {
                id: "lot1",
                source: "1099-b",
                broker: "Broker",
                description: "ETF",
                term: "long",
                covered: true,
                dateAcquired: "2022-01-10",
                dateSold: "2025-06-15",
                proceedsCents: ltcgProceeds,
                costBasisCents: 0,
                washSaleDisallowedCents: 0,
              },
            ],
          }),
          foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: foreignWages }],
        };
        const parsed = TaxReturnInputSchema.parse(input);
        const result = calculateReturn(parsed);
        const law = LAW_2025[status];
        const stack = Math.min(FEIE_2025_CENTS, foreignWages);
        const agi = foreignWages + usWages + qualDivs + capGainDist + ltcgProceeds - stack;
        const taxableBeforeFloor = agi - law.stdDed;
        const taxable = Math.max(0, taxableBeforeFloor);
        const ncg = qualDivs + capGainDist + ltcgProceeds;
        const expectedRegularTax = feitwRegularTaxOracle(taxable, stack, ncg, s1250, rate28, law, mode);
        const expectedTmt = amtTmtOracle(taxableBeforeFloor + law.stdDed + iso, taxable, stack, ncg, s1250, rate28, law, mode);
        const expectedAmt = Math.max(0, expectedTmt - expectedRegularTax);
        const expectedExclusionTmt = amtTmtOracle(taxableBeforeFloor + law.stdDed, taxable, stack, ncg, s1250, rate28, law, mode);
        expect(result.federal.incomeTaxCents).toBe(expectedRegularTax);
        expect(result.federal.form6251?.tentativeMinimumTaxCents).toBe(expectedTmt);
        expect(result.federal.amtCents).toBe(expectedAmt);
        if (result.federal.form8801) {
          expect(result.federal.form8801.exclusionTentativeMinimumTaxCents).toBe(expectedExclusionTmt);
        }
        const mapped = mapForm6251Fields(parsed, result);
        expect(mapped.divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
