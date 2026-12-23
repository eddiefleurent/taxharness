import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, computeBracketTax, roundToWholeDollarsCents, taxTableMidpointCents } from "../../src/tax/engine.js";
import { form8949Box, LONG_TERM_LINE_BOXES, SHORT_TERM_LINE_BOXES } from "../../src/tax/form-8949-boxes.js";
import {
  exactBigIntHalfUpCents,
  exactBigIntWholeDollarCents,
  ROUNDING_MODES,
  runProperty,
  TAX_YEARS,
} from "../helpers/tax-property-harness.js";

describe("Tax Engine Counterexample Property Tests (CE-2, 3, 4, 10, 11, 13, 14)", () => {
  it("CE-2: Schedule SE applies iff rounded net SE earnings (0.9235 * profit) >= $400", () => {
    runProperty<TaxReturnInputDraft>({
      name: "CE-2 Schedule SE $400 Net-Earnings Threshold",
      runs: 400,
      baseSeed: 0xce02_0001,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const profit = rng.bool(0.75) ? rng.int(39_000, 44_500) : rng.int(-100_000, 500_000);
        return { taxYear, roundingMode, scheduleCNetProfitCents: profit };
      },
      check: (input) => {
        const res = calculateReturn(input);
        const wholeDollar = res.federal.roundingMode === "wholeDollar";
        const profit = res.federal.scheduleCNetProfitCents;
        const expectedNet =
          profit > 0
            ? wholeDollar
              ? exactBigIntWholeDollarCents(profit, 9235n, 10000n)
              : exactBigIntHalfUpCents(profit, 9235n, 10000n)
            : 0;

        if (expectedNet < 40_000) {
          expect(res.federal.seNetEarningsCents).toBe(0);
          expect(res.federal.seTaxCents).toBe(0);
          expect(res.federal.deductibleHalfSeTaxCents).toBe(0);
        } else {
          expect(res.federal.seNetEarningsCents).toBe(expectedNet);
          expect(res.federal.seTaxCents).toBeGreaterThan(0);
          expect(res.federal.deductibleHalfSeTaxCents).toBeGreaterThanOrEqual(0);
        }

        if (!wholeDollar && profit >= 40_000 && profit <= 43_312) {
          expect(res.federal.seNetEarningsCents).toBe(0);
          expect(res.federal.seTaxCents).toBe(0);
        }
      },
    });
  });

  it("CE-3: QDCG Worksheet Line 25 ensures incomeTaxCents <= regular tax on all taxable income", () => {
    runProperty<TaxReturnInputDraft>({
      name: "CE-3 QDCG Worksheet Line 25 Cap",
      runs: 400,
      baseSeed: 0xce03_0001,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const params = taxParamsFor(taxYear, "mfj");
        const zeroTop = params.federal.ltcgBrackets[0]!.upToCents;
        const stdDed = params.federal.standardDeductionCents;

        const wagesCents = rng.bool(0.5) ? stdDed + zeroTop + rng.int(-500_00, 500_00) : rng.int(0, 80_000_000);
        const qualDivs = rng.bool(0.5) ? rng.int(100, 500_000) : rng.int(0, 10_000_000);
        const ltGain = rng.bool(0.5) ? rng.int(0, 500_000) : 0;

        return {
          taxYear,
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: qualDivs, box1bQualifiedDividendsCents: qualDivs }],
          capitalLots:
            ltGain > 0
              ? [
                  {
                    id: "lot-1",
                    source: "1099-b",
                    broker: "Broker",
                    description: "ETF",
                    term: "long",
                    proceedsCents: ltGain + 100_000,
                    costBasisCents: 100_000,
                  },
                ]
              : [],
        };
      },
      check: (input) => {
        const res = calculateReturn(input);
        const params = taxParamsFor(input.taxYear, "mfj");
        const ti = res.federal.taxableIncomeCents;
        const regularTax =
          res.federal.roundingMode === "cents"
            ? computeBracketTax(ti, params.federal.ordinaryBrackets)
            : roundToWholeDollarsCents(
                computeBracketTax(ti < 100_000_00 ? taxTableMidpointCents(ti) : ti, params.federal.ordinaryBrackets),
              );

        expect(res.federal.incomeTaxCents).toBeGreaterThanOrEqual(0);
        expect(res.federal.incomeTaxCents).toBeLessThanOrEqual(regularTax);
        expect(res.federal.ordinaryTaxCents + res.federal.preferentialTaxCents).toBe(res.federal.incomeTaxCents);
      },
    });
  });

  it("CE-4: Wash sale disallowed cannot create a gain and triggers WASH_SALE_EXCEEDS_LOSS when > realized loss", () => {
    runProperty<TaxReturnInputDraft>({
      name: "CE-4 Wash Sale Bound & Invariant",
      runs: 300,
      baseSeed: 0xce04_0001,
      generate: (rng) => {
        const lots: CapitalLot[] = Array.from({ length: rng.int(1, 5) }, (_, i) => {
          const proceedsCents = rng.int(0, 10_000_000);
          const costBasisCents = rng.int(0, 10_000_000);
          const realizedLoss = Math.max(0, costBasisCents - proceedsCents);
          const washSaleDisallowedCents = rng.bool(0.5) ? realizedLoss + rng.int(1, 500_000) : rng.int(0, realizedLoss);
          return {
            id: `lot-${i}`,
            source: rng.pick(["1099-b", "crypto"] as const),
            broker: "Broker",
            description: "Asset",
            term: rng.pick(["short", "long"] as const),
            covered: true,
            proceedsCents,
            costBasisCents,
            washSaleDisallowedCents,
          };
        });
        return { taxYear: rng.pick(TAX_YEARS), roundingMode: rng.pick(ROUNDING_MODES), capitalLots: lots };
      },
      check: (input) => {
        const res = calculateReturn(input);
        const lots = input.capitalLots ?? [];
        const hasExcessWash = lots.some((l) => (l.washSaleDisallowedCents ?? 0) > Math.max(0, l.costBasisCents - l.proceedsCents));
        expect(res.invariants.some((v) => v.code === "WASH_SALE_EXCEEDS_LOSS")).toBe(hasExcessWash);

        const line = res.federal.roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (c: number) => c;

        for (const term of ["short", "long"] as const) {
          const termLots = lots.filter((l) => l.term === term);
          const clampedWash = (group: typeof termLots) =>
            group.reduce((acc, l) => acc + Math.min(l.washSaleDisallowedCents ?? 0, Math.max(0, l.costBasisCents - l.proceedsCents)), 0);
          const lineGroups = term === "short" ? SHORT_TERM_LINE_BOXES : LONG_TERM_LINE_BOXES;
          const parsedTermLots =
            res.federal.roundingMode === "wholeDollar"
              ? lineGroups.map((boxes) =>
                  termLots.filter((l) => (boxes as readonly string[]).includes(form8949Box(CapitalLotSchema.parse(l)))),
                )
              : [termLots];
          const reportedWash =
            term === "short" ? res.federal.scheduleD.shortTermWashSalesCents : res.federal.scheduleD.longTermWashSalesCents;
          expect(reportedWash).toBe(parsedTermLots.reduce((acc, group) => acc + line(clampedWash(group)), 0));

          if (res.federal.roundingMode === "cents") {
            const pureGainCap = termLots.reduce((acc, l) => acc + Math.max(0, l.proceedsCents - l.costBasisCents), 0);
            const reportedNet =
              term === "short" ? res.federal.scheduleD.netShortTermGainLossCents : res.federal.scheduleD.netLongTermGainLossCents;
            expect(reportedNet).toBeLessThanOrEqual(pureGainCap);
          }
        }
      },
    });
  });

  it("CE-10: Full TaxCalculationResult (including invariants) is byte-identical under PII mutations", () => {
    runProperty<{ a: TaxReturnInputDraft; b: TaxReturnInputDraft; secrets: string[] }>({
      name: "CE-10 Full-Result PII Noninterference",
      runs: 200,
      baseSeed: 0xce10_0001,
      generate: (rng) => {
        const s1 = `SecretCorp-${rng.digits(6)}`;
        const s2 = `PrivateBank-${rng.digits(6)}`;
        const s3 = `Brokerage-${rng.digits(6)}`;
        const s4 = `AltEmployer-${rng.digits(6)}`;
        const s5 = `AltBank-${rng.digits(6)}`;
        const s6 = `AltBroker-${rng.digits(6)}`;

        const w2Wages = rng.int(100, 1_000_000);
        const intTotal = rng.int(0, 50_000);
        const divOrd = rng.int(0, 50_000);
        const proceeds = rng.int(0, 50_000);
        const basis = rng.int(0, 50_000);

        const base: TaxReturnInputDraft = {
          taxYear: rng.pick(TAX_YEARS),
          roundingMode: rng.pick(ROUNDING_MODES),
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: s1,
              box1WagesCents: w2Wages,
              box2FedWithheldCents: rng.bool(0.5) ? w2Wages + 500 : 0,
            },
          ],
          form1099Ints: [
            { id: "int-1", payer: s2, box1InterestCents: intTotal, box3UsTreasuryInterestCents: rng.bool(0.5) ? intTotal + 100 : intTotal },
          ],
          form1099Divs: [
            {
              id: "div-1",
              payer: s3,
              box1aOrdinaryDividendsCents: divOrd,
              box1bQualifiedDividendsCents: rng.bool(0.5) ? divOrd + 100 : divOrd,
            },
          ],
          capitalLots: [
            {
              id: "lot-1",
              source: "1099-b",
              broker: s3,
              description: `Asset-${s3}`,
              term: "short",
              proceedsCents: proceeds,
              costBasisCents: basis,
              washSaleDisallowedCents: rng.bool(0.5) ? basis + 100 : 0,
              dateAcquired: "2024-01-01",
              dateSold: "2025-01-15",
            },
          ],
        };

        const mutated: TaxReturnInputDraft = {
          ...base,
          w2s: base.w2s!.map((w) => ({ ...w, employer: s4 })),
          form1099Ints: base.form1099Ints!.map((f) => ({ ...f, payer: s5 })),
          form1099Divs: base.form1099Divs!.map((f) => ({ ...f, payer: s6 })),
          capitalLots: base.capitalLots!.map((l) => ({
            ...l,
            broker: s6,
            description: `Mutated-${s6}`,
            dateAcquired: "2023-05-05",
            dateSold: "2025-06-06",
          })),
        };

        return { a: base, b: mutated, secrets: [s1, s2, s3, s4, s5, s6] };
      },
      check: ({ a, b, secrets }) => {
        const resA = calculateReturn(a);
        const resB = calculateReturn(b);
        expect(JSON.stringify(resA)).toBe(JSON.stringify(resB));
        const invText = JSON.stringify(resA.invariants);
        for (const secret of secrets) {
          expect(invText).not.toContain(secret);
        }
      },
    });
  });
});
