import { describe, expect, it } from "vitest";
import { calculateScheduleDTaxWorksheet, taxTableMidpointCents } from "../../src/tax/brackets.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm6251PartThree } from "../../src/tax/form-6251.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const STATUS_VARIANTS: readonly (readonly [FilingStatus, boolean])[] = [
  ["single", false],
  ["mfj", false],
  ["hoh", false],
  ["mfs", false],
  ["mfj", true],
];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function irsRound(num: bigint, den: bigint, mode: RoundingMode): number {
  if (num <= 0n) return 0;
  if (mode === "wholeDollar") {
    return Number(((num + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * num + den) / (2n * den));
}

function irsOrdinaryTax(taxableCents: number, year: TaxYear, status: FilingStatus, mode: RoundingMode, qss = false): number {
  const { ordinaryBrackets } = taxParamsFor(year, status, qss).federal;
  const effective = mode === "wholeDollar" && taxableCents < 10_000_000 ? taxTableMidpointCents(taxableCents) : taxableCents;
  if (effective <= 0) return 0;
  let num = 0n;
  let prev = 0;
  for (const bracket of ordinaryBrackets) {
    if (effective <= prev) break;
    const upper = bracket.upToCents === Number.POSITIVE_INFINITY ? effective : Math.min(effective, bracket.upToCents);
    const slice = upper - prev;
    if (slice > 0) num += BigInt(slice) * BigInt(Math.round(bracket.rate * 100));
    prev = upper;
  }
  return irsRound(num, 100n, mode);
}

function irsAmtBracketTax(amountCents: number, rate28ThresholdCents: number, mode: RoundingMode): number {
  if (amountCents <= 0) return 0;
  const at26 = BigInt(Math.min(amountCents, rate28ThresholdCents));
  const at28 = BigInt(Math.max(0, amountCents - rate28ThresholdCents));
  return irsRound(at26 * 26n + at28 * 28n, 100n, mode);
}

interface IrsWorksheetInputs {
  year: TaxYear;
  status: FilingStatus;
  qss?: boolean;
  mode: RoundingMode;
  line1TaxableCents: number;
  line2QualifiedDividendsCents: number;
  line3Form4952Line4gCents: number;
  line4Form4952Line4eCents: number;
  line7PrefCapGainCents: number;
  schDLine18Rate28Cents: number;
  schDLine19Unrecap1250Cents: number;
}

function irsScheduleDTaxWorksheetOracle(w: IrsWorksheetInputs) {
  const { ordinaryBrackets, ltcgBrackets } = taxParamsFor(w.year, w.status, w.qss === true).federal;
  const line1 = Math.max(0, w.line1TaxableCents);
  const line2 = Math.max(0, w.line2QualifiedDividendsCents);
  const line3 = Math.max(0, w.line3Form4952Line4gCents);
  const line4 = Math.max(0, w.line4Form4952Line4eCents);
  const line5 = Math.max(0, line3 - line4);
  const line6 = Math.max(0, line2 - line5);
  const line7 = Math.max(0, w.line7PrefCapGainCents);
  const line8 = Math.min(line3, line4);
  const line9 = Math.max(0, line7 - line8);
  const line10 = line6 + line9;
  const line11 = Math.max(0, w.schDLine18Rate28Cents) + Math.max(0, w.schDLine19Unrecap1250Cents);
  const line12 = Math.min(line9, line11);
  const line13 = Math.max(0, line10 - line12);
  const line46 = irsOrdinaryTax(line1, w.year, w.status, w.mode, w.qss === true);
  if (line1 <= 0 || line10 <= 0) {
    return { line9, line10, line12, line13, incomeTaxCents: line46 };
  }
  const line14 = Math.max(0, line1 - line13);
  const line15 = ltcgBrackets[0]?.upToCents ?? 0;
  const line16 = Math.min(line1, line15);
  const line17 = Math.min(line14, line16);
  const line18 = Math.max(0, line1 - line10);
  const line19 = ordinaryBrackets[3]?.upToCents ?? 0;
  const line20 = Math.min(line14, line19);
  const line21 = Math.max(line18, line20);
  const line22 = Math.max(0, line16 - line17);
  const line24 = Math.min(line1, line13);
  const line25 = line22;
  const line26 = Math.max(0, line24 - line25);
  const line27 = ltcgBrackets[1]?.upToCents ?? 0;
  const line28 = Math.min(line1, line27);
  const line29 = line21 + line22;
  const line30 = Math.max(0, line28 - line29);
  const line31 = Math.min(line26, line30);
  const line33 = line25 + line31;
  const line34 = Math.max(0, line24 - line33);
  const ltcgTax =
    w.mode === "wholeDollar"
      ? irsRound(BigInt(line31) * 15n, 100n, w.mode) + irsRound(BigInt(line34) * 20n, 100n, w.mode)
      : irsRound(BigInt(line31) * 15n + BigInt(line34) * 20n, 100n, w.mode);
  const line36 = Math.min(line9, Math.max(0, w.schDLine19Unrecap1250Cents));
  const line37 = line10 + line21;
  const line38 = line1;
  const line39 = Math.max(0, line37 - line38);
  const line40 = Math.max(0, line36 - line39);
  const line41 = irsRound(BigInt(line40) * 25n, 100n, w.mode);
  const line42 = line21 + line22 + line31 + line34 + line40;
  const line43 = Math.max(0, line1 - line42);
  const line44 = irsRound(BigInt(line43) * 28n, 100n, w.mode);
  const line45 = irsOrdinaryTax(line21, w.year, w.status, w.mode, w.qss === true) + ltcgTax + line41 + line44;
  return { line9, line10, line12, line13, incomeTaxCents: Math.min(line45, line46) };
}

function irsForm6251PartThreeOracle(
  w: IrsWorksheetInputs,
  amtTaxableExcessCents: number,
  schDWorksheet: ReturnType<typeof irsScheduleDTaxWorksheetOracle>,
) {
  const { amt, ltcgBrackets, ordinaryBrackets } = taxParamsFor(w.year, w.status, w.qss === true).federal;
  const line12 = Math.max(0, amtTaxableExcessCents);
  const line13 = schDWorksheet.line13;
  const line14 = Math.min(schDWorksheet.line9, Math.max(0, w.schDLine19Unrecap1250Cents));
  const line15 = Math.min(line13 + line14, schDWorksheet.line10);
  const line16 = Math.min(line12, line15);
  const line17 = Math.max(0, line12 - line16);
  const line18 = irsAmtBracketTax(line17, amt.rate28ThresholdCents, w.mode);
  const line19 = ltcgBrackets[0]?.upToCents ?? 0;
  const line20 = Math.max(0, w.line1TaxableCents - line13);
  const line21 = Math.max(0, line19 - line20);
  const line22 = Math.min(line12, line13);
  const line23 = Math.min(line21, line22);
  const line24 = Math.max(0, line22 - line23);
  const line25 = ltcgBrackets[1]?.upToCents ?? 0;
  const line26 = line21;
  const ceiling24 = ordinaryBrackets[3]?.upToCents ?? 0;
  const ordinaryIncome = Math.max(0, w.line1TaxableCents - schDWorksheet.line10);
  const line27 = Math.max(ordinaryIncome, Math.min(line20, ceiling24));
  const line28 = line26 + line27;
  const line29 = Math.max(0, line25 - line28);
  const line30 = Math.min(line24, line29);
  const line31 = irsRound(BigInt(line30) * 15n, 100n, w.mode);
  const line32 = line23 + line30;
  const line33 = Math.max(0, line22 - line32);
  const line34 = irsRound(BigInt(line33) * 20n, 100n, w.mode);
  const line35 = line17 + line32 + line33;
  const line36 = Math.max(0, line12 - line35);
  const line37 = irsRound(BigInt(line36) * 25n, 100n, w.mode);
  const line38 = line18 + line31 + line34 + line37;
  const line39 = irsAmtBracketTax(line12, amt.rate28ThresholdCents, w.mode);
  const line40 = Math.min(line38, line39);
  return { line13, line14, line40 };
}

function buildReproReturn(year: TaxYear, shortTermGainCents = 0, isoBargainElementCents = d(100_000)): TaxReturnInputDraft {
  const capitalLots: NonNullable<TaxReturnInputDraft["capitalLots"]> = [
    {
      id: "lt-loss",
      source: "1099-b",
      broker: "Broker",
      description: "LT loss",
      dateAcquired: "2020-01-01",
      dateSold: `${year}-06-15`,
      proceedsCents: d(10_000),
      costBasisCents: d(50_000),
      term: "long",
    },
  ];
  if (shortTermGainCents > 0) {
    capitalLots.push({
      id: "st-gain",
      source: "1099-b",
      broker: "Broker",
      description: "ST gain",
      dateAcquired: `${year}-01-15`,
      dateSold: `${year}-05-15`,
      proceedsCents: shortTermGainCents,
      costBasisCents: 0,
      term: "short",
    });
  }
  return {
    taxYear: year,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(400_000), box2FedWithheldCents: 0 }],
    form1099Divs: [
      {
        id: "d1",
        payer: "Fund",
        box1aOrdinaryDividendsCents: d(50_000),
        box1bQualifiedDividendsCents: d(50_000),
        box2aCapitalGainDistCents: d(140_000),
        box2bUnrecap1250GainCents: d(80_000),
        box2dCollectiblesGainCents: d(60_000),
      },
    ],
    capitalLots,
    isoBargainElementCents,
  };
}

describe("property: Schedule D Tax Worksheet Line 12 cap and Form 6251 Part III Line 13 parity (2022-2026)", () => {
  it("caps combined 25% and 28% rate gains at $100,000 and preserves qualified dividends on the reproduction case across 2022-2026", () => {
    for (const year of TAX_YEARS) {
      const res = calculateReturn(buildReproReturn(year));
      const form6251 = res.federal.form6251;
      if (!form6251) throw new Error(`Expected form6251 for tax year ${year}`);

      const s1250 = form6251.unrecapturedSection1250GainCents ?? 0;
      const r28 = form6251.rate28GainCents ?? 0;
      expect(s1250 + r28).toBe(d(100_000));
      expect(s1250).toBe(d(80_000));
      expect(r28).toBe(d(20_000));

      const wsInputs: IrsWorksheetInputs = {
        year,
        status: "single",
        mode: "wholeDollar",
        line1TaxableCents: res.federal.taxableIncomeCents,
        line2QualifiedDividendsCents: d(50_000),
        line3Form4952Line4gCents: 0,
        line4Form4952Line4eCents: 0,
        line7PrefCapGainCents: d(100_000),
        schDLine18Rate28Cents: d(60_000),
        schDLine19Unrecap1250Cents: d(80_000),
      };
      const schDOracle = irsScheduleDTaxWorksheetOracle(wsInputs);
      const amtOracle = irsForm6251PartThreeOracle(wsInputs, form6251.amtTaxableExcessCents, schDOracle);

      expect(schDOracle.line13).toBe(d(50_000));
      expect(amtOracle.line13).toBe(schDOracle.line13);
      expect(res.federal.incomeTaxCents).toBe(schDOracle.incomeTaxCents);
      expect(form6251.tentativeMinimumTaxCents).toBe(amtOracle.line40);

      const params = taxParamsFor(year, "single");
      const legacyRegTax = calculateScheduleDTaxWorksheet(
        res.federal.taxableIncomeCents,
        d(150_000),
        d(80_000),
        params,
        "wholeDollar",
        d(60_000),
      ).incomeTaxCents;
      expect(legacyRegTax - res.federal.incomeTaxCents).toBe(d(5_200));

      const cross2022 = calculateReturn(buildReproReturn(year, d(40_000)));
      const crossLegacy = calculateScheduleDTaxWorksheet(
        cross2022.federal.taxableIncomeCents,
        d(150_000),
        d(80_000),
        params,
        "wholeDollar",
        d(60_000),
      ).incomeTaxCents;
      const expectedSavings = year === 2022 ? d(4_335) : d(5_200);
      expect(crossLegacy - cross2022.federal.incomeTaxCents).toBe(expectedSavings);
      const crossAmt = cross2022.federal.form6251;
      if (!crossAmt) throw new Error(`Expected cross-year form6251 for tax year ${year}`);
      {
        const crossWs: IrsWorksheetInputs = { ...wsInputs, line1TaxableCents: cross2022.federal.taxableIncomeCents };
        const crossSchDOracle = irsScheduleDTaxWorksheetOracle(crossWs);
        const crossAmtOracle = irsForm6251PartThreeOracle(crossWs, crossAmt.amtTaxableExcessCents, crossSchDOracle);
        expect(crossAmt.tentativeMinimumTaxCents).toBe(crossAmtOracle.line40);
        const legacyPartThree = calculateForm6251PartThree(
          {
            amtTaxableExcessCents: crossAmt.amtTaxableExcessCents,
            taxableIncomeCents: cross2022.federal.taxableIncomeCents,
            netCapitalGainCents: d(150_000),
            unrecapturedSection1250GainCents: d(80_000),
            rate28GainCents: d(60_000),
          },
          [
            { upToCents: params.federal.amt.rate28ThresholdCents, rate: 0.26 },
            { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
          ],
          params.federal.ltcgBrackets,
          params.federal.ordinaryBrackets,
          "wholeDollar",
          makeLineMath("wholeDollar"),
        );
        expect(legacyPartThree.line40 - crossAmt.tentativeMinimumTaxCents).toBe(expectedSavings);
      }
    }
  });

  it("handles Form 4952 investment interest election per IRS Schedule D Tax Worksheet Lines 4 and 9 across 2022-2026", () => {
    for (const year of TAX_YEARS) {
      for (const electionDollars of [30_000, 120_000]) {
        const base = buildReproReturn(year);
        const res = calculateReturn({
          ...base,
          investmentInterestExpenseCents: d(150_000),
          electQualifiedDividendsAndLtcgCents: d(electionDollars),
        });
        expect(res.federal.deductionUsed).toBe("itemized");
        const form6251 = res.federal.form6251;
        if (!form6251) throw new Error(`Expected form6251 for tax year ${year}, election ${electionDollars}`);

        const wsInputs: IrsWorksheetInputs = {
          year,
          status: "single",
          mode: "wholeDollar",
          line1TaxableCents: res.federal.taxableIncomeCents,
          line2QualifiedDividendsCents: d(50_000),
          line3Form4952Line4gCents: d(electionDollars),
          line4Form4952Line4eCents: d(100_000),
          line7PrefCapGainCents: d(100_000),
          schDLine18Rate28Cents: d(60_000),
          schDLine19Unrecap1250Cents: d(80_000),
        };
        const schDOracle = irsScheduleDTaxWorksheetOracle(wsInputs);
        const amtOracle = irsForm6251PartThreeOracle(wsInputs, form6251.amtTaxableExcessCents, schDOracle);
        expect(res.federal.incomeTaxCents).toBe(schDOracle.incomeTaxCents);
        expect(form6251.tentativeMinimumTaxCents).toBe(amtOracle.line40);
      }

      const stdRes = calculateReturn({
        ...buildReproReturn(year),
        investmentInterestExpenseCents: d(5_000),
        electQualifiedDividendsAndLtcgCents: d(5_000),
      });
      expect(stdRes.federal.deductionUsed).toBe("standard");
      const noElectionRes = calculateReturn(buildReproReturn(year));
      expect(stdRes.federal.incomeTaxCents).toBe(noElectionRes.federal.incomeTaxCents);
      expect(stdRes.federal.form6251?.tentativeMinimumTaxCents).toBe(noElectionRes.federal.form6251?.tentativeMinimumTaxCents);
    }
  });

  it("leaves returns without 25% or 28% rate gains identical regardless of scheduleDLine10Cents", () => {
    for (const year of TAX_YEARS) {
      const params = taxParamsFor(year, "single");
      for (const mode of MODES) {
        const omitted = calculateScheduleDTaxWorksheet(d(450_000), d(150_000), 0, params, mode, 0);
        const explicit = calculateScheduleDTaxWorksheet(d(450_000), d(150_000), 0, params, mode, 0, d(100_000));
        expect(explicit).toEqual(omitted);
      }
    }
  });

  it("randomized end-to-end differential against independent IRS Schedule D and Form 6251 Part III oracles across 2022-2026", () => {
    runProperty({
      name: "schedule-d-line-12-and-form-6251-line-13",
      runs: 120,
      baseSeed: 20261222,
      generate: (rng) => {
        const year = rng.pick(TAX_YEARS);
        const [status, qss] = rng.pick(STATUS_VARIANTS);
        const mode = rng.pick(MODES);
        const wagesCents = d(rng.int(100_000, 600_000));
        const qdCents = d(rng.int(10_000, 150_000));
        const s1250Cents = d(rng.int(0, 120_000));
        const rate28Cents = d(rng.int(0, 120_000));
        const extraOrdinaryLtcgCents = d(rng.int(0, 40_000));
        const box2aCents = s1250Cents + rate28Cents + extraOrdinaryLtcgCents;
        const maxLoss = Math.max(0, box2aCents - d(5_000));
        const ltLossCents = box2aCents > d(5_000) ? d(rng.int(0, Math.floor(maxLoss / 100))) : 0;
        const isoCents = d(rng.int(50_000, 200_000));
        const use4952 = rng.bool(0.35);
        const netCapGain = Math.max(0, box2aCents - ltLossCents);
        const electionCents = use4952 ? d(rng.int(0, Math.floor((qdCents + netCapGain) / 100))) : 0;
        const invInterestCents = use4952 ? d(rng.int(40_000, 250_000)) : 0;
        return {
          year,
          status,
          qss,
          mode,
          wagesCents,
          qdCents,
          s1250Cents,
          rate28Cents,
          box2aCents,
          ltLossCents,
          isoCents,
          use4952,
          electionCents,
          invInterestCents,
        };
      },
      check: (s) => {
        const {
          year,
          status,
          qss,
          mode,
          wagesCents,
          qdCents,
          s1250Cents,
          rate28Cents,
          box2aCents,
          ltLossCents,
          isoCents,
          use4952,
          electionCents,
          invInterestCents,
        } = s;
        const input: TaxReturnInputDraft = {
          taxYear: year,
          filingStatus: status,
          ...(qss && { qualifyingSurvivingSpouse: true }),
          roundingMode: mode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Divs: [
            {
              id: "d1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: qdCents,
              box1bQualifiedDividendsCents: qdCents,
              box2aCapitalGainDistCents: box2aCents,
              box2bUnrecap1250GainCents: s1250Cents,
              box2dCollectiblesGainCents: rate28Cents,
            },
          ],
          ...(ltLossCents > 0 && {
            capitalLots: [
              {
                id: "l1",
                source: "1099-b",
                broker: "Broker",
                description: "LT loss",
                dateAcquired: "2020-01-01",
                dateSold: `${year}-07-01`,
                proceedsCents: 0,
                costBasisCents: ltLossCents,
                term: "long",
              },
            ],
          }),
          ...(use4952 && { investmentInterestExpenseCents: invInterestCents, electQualifiedDividendsAndLtcgCents: electionCents }),
          isoBargainElementCents: isoCents,
        };

        const res = calculateReturn(input);
        const prefCapGain = Math.max(0, box2aCents - ltLossCents);
        const schDLine19 = Math.min(prefCapGain, s1250Cents);
        const schDLine18 = Math.min(prefCapGain, rate28Cents);
        const effectiveElection = res.federal.deductionUsed === "itemized" ? electionCents : 0;
        const effectiveLine4e = res.federal.deductionUsed === "itemized" ? prefCapGain : 0;

        const wsInputs: IrsWorksheetInputs = {
          year,
          status,
          qss,
          mode,
          line1TaxableCents: res.federal.taxableIncomeCents,
          line2QualifiedDividendsCents: qdCents,
          line3Form4952Line4gCents: effectiveElection,
          line4Form4952Line4eCents: effectiveLine4e,
          line7PrefCapGainCents: prefCapGain,
          schDLine18Rate28Cents: schDLine18,
          schDLine19Unrecap1250Cents: schDLine19,
        };
        const schDOracle = irsScheduleDTaxWorksheetOracle(wsInputs);
        expect(res.federal.incomeTaxCents).toBe(schDOracle.incomeTaxCents);

        const form6251 = res.federal.form6251;
        if (!form6251) throw new Error(`Expected form6251 for ${year} ${status} ${mode}`);
        {
          const amtOracle = irsForm6251PartThreeOracle(wsInputs, form6251.amtTaxableExcessCents, schDOracle);
          expect(form6251.tentativeMinimumTaxCents).toBe(amtOracle.line40);
          expect((form6251.unrecapturedSection1250GainCents ?? 0) + (form6251.rate28GainCents ?? 0)).toBeLessThanOrEqual(schDOracle.line9);

          const params = taxParamsFor(year, status, qss);
          const partThree = calculateForm6251PartThree(
            {
              amtTaxableExcessCents: form6251.amtTaxableExcessCents,
              taxableIncomeCents: res.federal.taxableIncomeCents,
              netCapitalGainCents: schDOracle.line10,
              scheduleDLine10Cents: schDOracle.line9,
              unrecapturedSection1250GainCents: schDLine19,
              rate28GainCents: schDLine18,
            },
            [
              { upToCents: params.federal.amt.rate28ThresholdCents, rate: 0.26 },
              { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
            ],
            params.federal.ltcgBrackets,
            params.federal.ordinaryBrackets,
            mode,
            makeLineMath(mode),
          );
          expect(partThree.rates.line13).toBe(schDOracle.line13);
        }
      },
    });
  });
});
