import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { computeProgressiveTaxCents } from "../../src/tax/states/brackets.js";
import type { StateReturnResult } from "../../src/tax/states/index.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const FORMS = { CA: "Form 540", NY: "Form IT-201", NJ: "Form NJ-1040", VA: "Form 760", MD: "Form 502" } as const;
type Big5State = keyof typeof FORMS;
const STATES = Object.keys(FORMS) as Big5State[];

function withWages(state: Big5State, taxYear: TaxYear, filingStatus: FilingStatus, wagesCents: number): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    w2s: [{ id: "wages", owner: "primary", employer: "Employer", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function lineAmount(state: StateReturnResult, line: string): number | undefined {
  return state.lines.find((value) => value.line === line)?.amountCents;
}

const lot = { id: "lot", source: "1099-b", broker: "Broker", description: "Asset" } as const;

describe("Progressive state returns", () => {
  it("matches 2025 published single rate schedule anchors", () => {
    const cases = [
      { state: "CA", wages: 13_070_600, taxable: 12_500_000, tax: 806_364, line: "31" },
      { state: "NY", wages: 1_650_000, taxable: 850_000, tax: 34_100, line: "39" },
      { state: "NJ", wages: 5_100_000, taxable: 5_000_000, tax: 127_100, line: "43" },
      { state: "VA", wages: 2_668_000, taxable: 1_700_000, tax: 72_100, line: "18" },
      { state: "MD", wages: 10_495_000, taxable: 10_000_000, tax: 469_750, line: "21" },
    ] as const;
    for (const { state, wages, taxable, tax, line } of cases) {
      const result = calculateReturn(withWages(state, 2025, "single", wages)).state;
      expect(result.taxableIncomeCents).toBe(taxable);
      expect(lineAmount(result, line)).toBe(tax);
    }
  });

  it("imposes zero Virginia tax below the VAGI filing threshold", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const threshold = filingStatus === "mfj" ? 2_390_000 : 1_195_000;
        runProperty({
          name: "ST-P11 Virginia zero tax below filing threshold",
          runs: 8,
          baseSeed: 0x57_2011,
          generate: (rng) => rng.int(1, 10_000),
          check: (delta) => {
            const tax = (wages: number) => calculateReturn(withWages("VA", taxYear, filingStatus, wages)).state.totalTaxCents;
            expect(tax(threshold - delta)).toBe(0);
            expect(tax(threshold + delta)).toBeGreaterThanOrEqual(0);
          },
        });
      }
    }
  }, 15_000);

  it("phases in the New York first worksheet's actual bracket benefit", () => {
    const flatRateMillionths = (taxYear: TaxYear, filingStatus: FilingStatus) => {
      if (filingStatus === "mfj") return taxYear === 2022 ? 58_500 : taxYear === 2026 ? 54_000 : 55_000;
      return taxYear === 2022 ? 62_500 : taxYear === 2026 ? 59_000 : 60_000;
    };
    const stdDedCents: Record<FilingStatus, number> = { single: 800_000, mfs: 800_000, hoh: 1_120_000, mfj: 1_605_000 };
    for (const taxYear of TAX_YEARS)
      for (const filingStatus of FILING_STATUSES) {
        const startTax = calculateReturn(withWages("NY", taxYear, filingStatus, 10_765_000)).state.totalTaxCents;
        const endTax = calculateReturn(withWages("NY", taxYear, filingStatus, 15_765_000)).state.totalTaxCents;
        const expectedEndTax = Math.round(
          ((15_765_000 - stdDedCents[filingStatus]) * flatRateMillionths(taxYear, filingStatus)) / 1_000_000,
        );
        expect(endTax).toBe(expectedEndTax);
        expect(endTax).toBeGreaterThan(startTax);
        runProperty({
          name: `ST-P12 New York first worksheet ${taxYear} ${filingStatus}`,
          runs: 5,
          baseSeed: 0x57_2012,
          generate: (rng) => rng.int(1, 4_900_000),
          check: (offset) => {
            const mid = calculateReturn(withWages("NY", taxYear, filingStatus, 10_765_000 + offset)).state.totalTaxCents;
            const next = calculateReturn(withWages("NY", taxYear, filingStatus, 10_765_000 + offset + 100_000)).state.totalTaxCents;
            expect(mid).toBeGreaterThanOrEqual(startTax);
            expect(mid).toBeLessThanOrEqual(endTax);
            expect(next).toBeGreaterThanOrEqual(mid);
          },
        });
      }
    expect(calculateReturn(withWages("NY", 2025, "single", 10_765_000)).state.totalTaxCents).toBe(541_100);
    expect(calculateReturn(withWages("NY", 2025, "single", 15_765_000)).state.totalTaxCents).toBe(897_900);
  });

  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      for (const state of STATES) {
        it(`reconciles integer-cent amounts and higher wages for ${state} ${taxYear} ${filingStatus}`, () => {
          runProperty({
            name: "ST-P1 Progressive state accounting",
            runs: 6,
            baseSeed: 0x57_2001,
            generate: (rng) => ({
              wagesCents: rng.pick([rng.int(0, 35_000_000), rng.int(0, 3_000_000_000)]),
              increaseCents: rng.int(1, 10_000_000),
              withholdingCents: rng.int(0, 120_000_000),
              roundingMode: rng.pick(["cents", "wholeDollar"] as const),
            }),
            check: ({ wagesCents, increaseCents, withholdingCents, roundingMode }) => {
              const base = withWages(state, taxYear, filingStatus, wagesCents);
              const w2 = base.w2s![0]!;
              const input = {
                ...base,
                roundingMode,
                w2s: [
                  { ...w2, state: ` ${state.toLowerCase()} `, box17StateWithheldCents: withholdingCents },
                  { ...w2, id: "blank", state: "", box1WagesCents: 0, box17StateWithheldCents: 10_000_000 },
                  { ...w2, id: "foreign", state: "NC", box1WagesCents: 0, box17StateWithheldCents: 20_000_000 },
                ],
              };
              const result = calculateReturn(input);
              const amounts = result.state;
              expect(amounts).toMatchObject({ code: state, status: "calculated", formName: FORMS[state], estimatedPaymentsCents: 0 });
              const scale = roundingMode === "wholeDollar" ? 100 : 1;
              const roundedWithholding = Math.round(withholdingCents / scale) * scale;
              expect(amounts.withholdingCents).toBe(roundedWithholding);
              expect(amounts.refundCents - amounts.amountOwedCents).toBe(
                roundedWithholding + (amounts.refundableCreditsCents ?? 0) - amounts.totalTaxCents,
              );
              expect(amounts.refundCents * amounts.amountOwedCents).toBe(0);
              const cents = [
                amounts.taxableIncomeCents,
                amounts.totalTaxCents,
                amounts.withholdingCents,
                amounts.refundCents,
                amounts.amountOwedCents,
                ...amounts.lines.map((line) => line.amountCents),
              ];
              expect(cents.every((amount) => Number.isSafeInteger(amount) && amount % scale === 0)).toBe(true);
              expect(amounts.totalTaxCents).toBeGreaterThanOrEqual(0);
              const higher = withWages(state, taxYear, filingStatus, wagesCents + increaseCents);
              expect(calculateReturn({ ...higher, roundingMode }).state.totalTaxCents).toBeGreaterThanOrEqual(amounts.totalTaxCents);
            },
          });
        });

        it(`exempts direct Treasury interest in ${state} ${taxYear} ${filingStatus}`, () => {
          runProperty({
            name: "ST-P2 Direct Treasury interest",
            runs: 5,
            baseSeed: 0x57_2002,
            generate: (rng) => ({ wagesCents: rng.int(0, 200_000_000), ordinaryCents: rng.int(0, 49), treasuryCents: rng.int(1, 900_000) }),
            check: ({ wagesCents, ordinaryCents, treasuryCents }) => {
              const form = { id: "interest", payer: "Broker", box1InterestCents: ordinaryCents };
              const wageInput = withWages(state, taxYear, filingStatus, wagesCents);
              for (const roundingMode of ["cents", "wholeDollar"] as const) {
                const input = { ...wageInput, roundingMode };
                const base = calculateReturn({ ...input, form1099Ints: [form] });
                const exempt = calculateReturn({ ...input, form1099Ints: [{ ...form, box3UsTreasuryInterestCents: treasuryCents }] });
                expect(exempt.state.taxableIncomeCents).toEqual(base.state.taxableIncomeCents);
                const caCreditReduction = state === "CA" ? lineAmount(base.state, "32")! - lineAmount(exempt.state, "32")! : 0;
                expect(exempt.state.totalTaxCents).toBe(base.state.totalTaxCents + caCreditReduction);
              }
            },
          });
        });
      }
    }
  }

  it("adds California's 1% surtax on taxable income over $1 million", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const deductionCents = lineAmount(calculateReturn(withWages("CA", taxYear, filingStatus, 100_000_000)).state, "18")!;
        runProperty({
          name: "ST-P3 California surtax",
          runs: 6,
          baseSeed: 0x57_2003,
          generate: (rng) => rng.int(-5_000_000, 10_000_000),
          check: (offsetCents) => {
            const { state } = calculateReturn(withWages("CA", taxYear, filingStatus, 100_000_000 + offsetCents + deductionCents));
            const baseTaxCents = lineAmount(state, "31")!;
            const expectedSurtaxCents = Math.round(Math.max(0, offsetCents) / 100);
            expect(state.taxableIncomeCents).toBe(100_000_000 + offsetCents);
            expect(lineAmount(state, "62")).toBe(expectedSurtaxCents);
            expect(state.totalTaxCents).toBe(baseTaxCents + expectedSurtaxCents);
          },
        });
      }
    }
  }, 15_000);

  it("computes California's personal exemption using federal AGI, including Treasury interest", () => {
    const thresholds = [22_990_800, 23_703_500, 24_485_700, 25_220_300, 26_077_800];
    const credits = [14_000, 14_400, 14_900, 15_300, 15_800];
    for (const [index, taxYear] of TAX_YEARS.entries()) {
      for (const status of ["single", "mfs"] as const) {
        runProperty({
          name: "ST-P4 California credit phaseout",
          runs: 6,
          baseSeed: 0x57_2004,
          generate: (rng) => rng.int(1, 35),
          check: (steps) => {
            const stepCents = status === "mfs" ? 125_000 : 250_000;
            const draft = withWages("CA", taxYear, status, thresholds[index]!);
            const base = calculateReturn(draft);
            const phased = calculateReturn({
              ...draft,
              form1099Ints: [
                { id: "treasury", payer: "Broker", box1InterestCents: 0, box3UsTreasuryInterestCents: (steps - 1) * stepCents + 1 },
              ],
            });
            const reductionCents = Math.min(credits[index]!, steps * 600);
            expect(lineAmount(base.state, "32")).toBe(credits[index]);
            expect(lineAmount(phased.state, "32")).toBe(credits[index]! - reductionCents);
            expect(phased.state.taxableIncomeCents).toBe(base.state.taxableIncomeCents);
            expect(phased.state.totalTaxCents - base.state.totalTaxCents).toBe(reductionCents);
          },
        });
      }
    }
  }, 15_000);

  it("reports local tax warnings on New York and Maryland returns without adding invariants", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        for (const state of STATES) {
          const result = calculateReturn(withWages(state, taxYear, filingStatus, 20_000_000));
          const expected =
            state === "NY" || state === "MD"
              ? [`${state}_LOCAL_INCOME_TAX_NOT_INCLUDED`]
              : state === "VA" && filingStatus === "mfs"
                ? ["VA_MFS_LITC_FAMILY_AGI"]
                : state === "CA" && filingStatus === "mfs"
                  ? ["STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED"]
                  : [];
          expect(result.state.warnings.map((warning) => warning.code)).toEqual(expected);
          expect(result.warnings.map((warning) => warning.code)).toEqual(expected);
          expect(result.invariants).toEqual([]);
        }
      }
    }
  }, 15_000);

  it("keeps New Jersey's disposition losses in their own category and ignores federal carryovers", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: "ST-P5 New Jersey loss floor",
          runs: 6,
          baseSeed: 0x57_2005,
          generate: (rng) => ({
            wagesCents: rng.int(2_000_100, 25_000_000),
            gainsCents: rng.int(1, 3_000_000),
            netLossCents: rng.int(1, 3_000_000),
          }),
          check: ({ wagesCents, gainsCents, netLossCents }) => {
            const draft = withWages("NJ", taxYear, filingStatus, wagesCents);
            const withGains = {
              ...draft,
              form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: gainsCents }],
            };
            const base = calculateReturn(draft);
            const loss = calculateReturn({
              ...withGains,
              capitalLots: [{ ...lot, term: "short", proceedsCents: 0, costBasisCents: gainsCents + netLossCents }],
            });
            const gain = calculateReturn({ ...withGains, priorLongTermLossCarryforwardCents: gainsCents + netLossCents });
            expect(loss.state).toEqual(base.state);
            expect(lineAmount(gain.state, "19")).toBe(gainsCents);
            expect(gain.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(gainsCents);
            expect(gain.federal.agiCents).toBeLessThan(base.federal.agiCents);
          },
        });
      }
    }
  }, 15_000);

  it("applies Maryland's new top brackets only starting in 2025", () => {
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        const largeSchedule = filingStatus === "mfj" || filingStatus === "hoh";
        const topBounds = largeSchedule ? [60_000_000, 120_000_000] : [50_000_000, 100_000_000];
        const base = withWages("MD", taxYear, filingStatus, 200_000_000);
        const deductionCents = lineAmount(calculateReturn(base).state, "17")!;
        for (const [index, boundaryCents] of topBounds.entries()) {
          const taxAt = (offset: number) =>
            calculateReturn(withWages("MD", taxYear, filingStatus, boundaryCents + deductionCents + offset)).state.totalTaxCents;
          const atBoundary = taxAt(0);
          const lowerRate = taxYear < 2025 || index === 0 ? 23 : 25;
          const upperRate = taxYear < 2025 ? 23 : index === 0 ? 25 : 26;
          runProperty({
            name: "ST-P6 Maryland top brackets",
            runs: 5,
            baseSeed: 0x57_2006,
            generate: (rng) => rng.int(1, 10_000) * 400,
            check: (deltaCents) => {
              expect(atBoundary - taxAt(-deltaCents)).toBe((deltaCents * lowerRate) / 400);
              expect(taxAt(deltaCents) - atBoundary).toBe((deltaCents * upperRate) / 400);
            },
          });
        }
      }
    }
  }, 15_000);

  it("applies the Maryland surtax to long-term gains net of short-term losses once federal AGI crosses $350,000", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: "ST-P7 Maryland surtax base",
          runs: 6,
          baseSeed: 0x57_2007,
          generate: (rng) => ({
            netGainCents: rng.int(1, 40_000) * 50,
            shortLossCents: rng.int(1, 4_000_000),
            treasuryCents: rng.int(1, 4_000_000),
          }),
          check: ({ netGainCents, shortLossCents, treasuryCents }) => {
            const draft = {
              ...withWages("MD", taxYear, filingStatus, 35_000_000 - netGainCents),
              capitalLots: [
                { ...lot, term: "long" as const, proceedsCents: netGainCents + shortLossCents, costBasisCents: 0 },
                { ...lot, id: "short", term: "short" as const, proceedsCents: 0, costBasisCents: shortLossCents },
              ],
            };
            const atLimit = calculateReturn(draft);
            const above = calculateReturn({
              ...draft,
              form1099Ints: [{ id: "treasury", payer: "Broker", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
            });
            expect(lineAmount(atLimit.state, "21b")).toBe(0);
            expect(lineAmount(above.state, "21b")).toBe(netGainCents / 50);
            expect(atLimit.state.warnings.map((warning) => warning.code)).not.toContain("MD_CAPITAL_GAINS_SURTAX_REVIEW");
            expect(above.state.warnings.map((warning) => warning.code)).toContain("MD_CAPITAL_GAINS_SURTAX_REVIEW");
            expect(above.state.taxableIncomeCents).toBe(atLimit.state.taxableIncomeCents);
            expect(above.state.totalTaxCents - atLimit.state.totalTaxCents).toBe(netGainCents / 50);
          },
        });
      }
    }
  }, 15_000);

  it("restores Maryland's Treasury-related exemption through the required AGI subtraction", () => {
    for (const taxYear of TAX_YEARS) {
      runProperty({
        name: "ST-P10 Maryland exemption adjustment",
        runs: 6,
        baseSeed: 0x57_2010,
        generate: (rng) => rng.int(1_300_000, 1_400_000),
        check: (wagesCents) => {
          const draft = withWages("MD", taxYear, "single", wagesCents);
          const base = calculateReturn(draft).state;
          const exempt = calculateReturn({
            ...draft,
            form1099Ints: [{ id: "treasury", payer: "Broker", box1InterestCents: 0, box3UsTreasuryInterestCents: 16_000_000 }],
          }).state;
          expect(lineAmount(base, "19")).toBe(320_000);
          expect(lineAmount(exempt, "19")).toBe(0);
          expect(lineAmount(exempt, "502SU hh")).toBe(320_000);
          expect(exempt.taxableIncomeCents - base.taxableIncomeCents).toBe(lineAmount(base, "17")! - lineAmount(exempt, "17")!);
          if (taxYear >= 2025) expect(exempt.taxableIncomeCents).toBe(base.taxableIncomeCents);
        },
      });
    }
  });

  it("keeps New York tax monotone across benefit-recapture boundaries, apart from the printed whole-dollar bases", () => {
    const printedBaseDropCents = 100;
    const wagesBoundaries: Record<FilingStatus, number[]> = {
      single: [8_865_000, 22_340_000, 108_555_000],
      mfs: [8_865_000, 22_340_000, 108_555_000],
      mfj: [4_395_000, 17_760_000, 33_925_000, 217_140_000],
      hoh: [11_885_000, 28_050_000, 162_765_000],
    };
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        for (const boundary of [...wagesBoundaries[filingStatus], 10_765_000, 15_765_000, 2_500_000_000]) {
          const boundaryTaxes = {
            cents: calculateReturn({ ...withWages("NY", taxYear, filingStatus, boundary), roundingMode: "cents" }).state.totalTaxCents,
            wholeDollar: calculateReturn({ ...withWages("NY", taxYear, filingStatus, boundary), roundingMode: "wholeDollar" }).state
              .totalTaxCents,
          };
          runProperty({
            name: "ST-P9 New York benefit-recapture boundaries",
            runs: 2,
            baseSeed: 0x57_2009,
            generate: (rng) => rng.int(1, 100),
            check: (deltaCents) => {
              for (const roundingMode of ["cents", "wholeDollar"] as const) {
                const tax = (wages: number) =>
                  calculateReturn({ ...withWages("NY", taxYear, filingStatus, wages), roundingMode }).state.totalTaxCents;
                const atBoundary = boundaryTaxes[roundingMode];
                expect(atBoundary).toBeGreaterThanOrEqual(tax(boundary - deltaCents) - printedBaseDropCents);
                expect(tax(boundary + deltaCents)).toBeGreaterThanOrEqual(atBoundary - printedBaseDropCents);
              }
            },
          });
        }
      }
    }
  }, 30_000);

  it("rounds a BigInt marginal sum once, even when the intermediate product exceeds safe integer cents", () => {
    runProperty({
      name: "ST-P8 Exact marginal arithmetic",
      runs: 100,
      baseSeed: 0x57_2008,
      generate: (rng) => rng.int(0, 1_000_000),
      check: (offsetCents) => {
        const baseCents = Number.MAX_SAFE_INTEGER - offsetCents;
        const numerator = 500n * 10_000n + (BigInt(baseCents) - 500n) * 123_457n;
        expect(computeProgressiveTaxCents(baseCents, [5], [10_000, 123_457], "cents")).toBe(Number((numerator + 500_000n) / 1_000_000n));
      },
    });
  });
});
