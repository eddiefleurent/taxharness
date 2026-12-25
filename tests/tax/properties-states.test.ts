import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  STATE_CODES,
  type StateCode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
  US_STATE_CODES,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ALL_FILING_STATES, CALCULATED_STATES, NO_INCOME_TAX_STATES, STATE_MODULES, stateSupport } from "../../src/tax/states/index.js";
import {
  NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS,
  newHampshireInterestDividendsWarnings,
} from "../../src/tax/states/jurisdictions/nh-interest-dividends.js";
import {
  WA_CAPITAL_GAINS_DEDUCTION_CENTS,
  WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS,
} from "../../src/tax/states/jurisdictions/wa-capgains.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { makeRandomReturn, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const codes = (res: ReturnType<typeof calculateReturn>): string[] => res.warnings.map((w) => w.code);

const withState = (rng: SeededRng, state: StateCode): TaxReturnInputDraft => ({
  ...makeRandomReturn(rng),
  filingStatus: rng.pick(FILING_STATUSES),
  state,
});

const longTermGain = (
  taxYear: TaxYear,
  state: StateCode,
  gainCents: number,
  filingStatus: FilingStatus = "single",
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  state,
  w2s: [],
  form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: gainCents }],
});

const interestAndDividends = (taxYear: TaxYear, state: StateCode, filingStatus: FilingStatus, totalCents: number): TaxReturnInputDraft => {
  const interestCents = Math.floor(totalCents / 2);
  return {
    taxYear,
    filingStatus,
    state,
    w2s: [],
    form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }],
    form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: totalCents - interestCents }],
  };
};

describe("State registry", () => {
  it("ST-0: every state code lands in exactly one support tier", () => {
    expect(US_STATE_CODES).toHaveLength(51);
    expect(new Set(US_STATE_CODES).size).toBe(51);
    expect(STATE_CODES).toEqual(["none", ...US_STATE_CODES]);
    expect(CALCULATED_STATES).toHaveLength(42);
    expect([...CALCULATED_STATES].sort()).toEqual([
      "AL",
      "AR",
      "AZ",
      "CA",
      "CO",
      "CT",
      "DC",
      "DE",
      "GA",
      "HI",
      "IA",
      "ID",
      "IL",
      "IN",
      "KS",
      "KY",
      "LA",
      "MA",
      "MD",
      "ME",
      "MI",
      "MN",
      "MO",
      "MS",
      "MT",
      "NC",
      "ND",
      "NE",
      "NJ",
      "NM",
      "NY",
      "OH",
      "OK",
      "OR",
      "PA",
      "RI",
      "SC",
      "UT",
      "VA",
      "VT",
      "WI",
      "WV",
    ]);
    expect([...CALCULATED_STATES].sort()).toEqual(Object.keys(STATE_MODULES).sort());
    expect(NO_INCOME_TAX_STATES).toHaveLength(9);
    expect([...NO_INCOME_TAX_STATES].sort()).toEqual(["AK", "FL", "NH", "NV", "SD", "TN", "TX", "WA", "WY"]);
    expect(CALCULATED_STATES).toContain("DC");
    const tiers = [...CALCULATED_STATES, ...NO_INCOME_TAX_STATES];
    expect([...tiers].sort()).toEqual([...ALL_FILING_STATES].sort());
    expect(new Set(tiers).size).toBe(51);
    expect(stateSupport("none")).toBe("federal_only");
  });

  it("ST-0b: the Supported picker lists exactly the states marked calculated", () => {
    const assertSupportedOptions = (state: StateCode) => {
      const markup = renderToStaticMarkup(
        createElement(ReturnBar, {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state,
          loading: false,
          hasReturn: true,
          exportMode: "ready",
          busy: null,
          onOptionsChange: () => undefined,
          onExport: () => undefined,
          onExport8949: () => undefined,
        }),
      );
      const supported = /<optgroup label="Calculated · estimates require review">(.*?)<\/optgroup>/.exec(markup)?.[1] ?? "";
      const codes = [...supported.matchAll(/<option value="([A-Z]{2})"/g)].map((match) => match[1]).sort();
      expect(codes).toEqual(US_STATE_CODES.filter((code) => stateSupport(code) === "calculated"));
      expect(markup).not.toMatch(/<optgroup\b[^>]*><\/optgroup>/);
    };

    assertSupportedOptions("NC");
  });
});

describe("No-income-tax states", () => {
  it("ST-1: the 9 no-income-tax states owe $0 and never run the NC D-400", () => {
    for (const state of NO_INCOME_TAX_STATES) {
      runProperty({
        name: `ST-1 No Income Tax ${state}`,
        runs: 40,
        baseSeed: 0x57_0001,
        generate: (rng) => withState(rng, state),
        check: (input) => {
          const res = calculateReturn(input);
          const federalOnly = calculateReturn({ ...input, state: "none" });
          if (state === "NH" && input.taxYear <= 2024) {
            expect(res.state.code).toBe("NH");
            expect(res.state.status).toBe(res.state.totalTaxCents > 0 ? "calculated" : "no_income_tax");
            expect(res.state.formName).toBe("Form DP-10");
            const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
            const hasMuni =
              (input.form1099Ints ?? []).some((f) => (joint || f.owner !== "spouse") && (f.box8TaxExemptInterestCents ?? 0) > 0) ||
              (input.form1099Divs ?? []).some((f) => (joint || f.owner !== "spouse") && (f.exemptInterestDividendsCents ?? 0) > 0);
            if (!hasMuni) expect(res.warnings.map((w) => w.code)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
            if (hasMuni && res.state.taxableIncomeCents > 0) expect(res.warnings.map((w) => w.code)).toContain("NH_INTEREST_DIVIDENDS_TAX");
            expect(res.federal).toEqual(federalOnly.federal);
            expect(res.invariants).toEqual(federalOnly.invariants);
            return;
          }
          expect(res.state).toMatchObject({
            code: state,
            status: "no_income_tax",
            formName: null,
            taxableIncomeCents: 0,
            totalTaxCents: 0,
            withholdingCents: 0,
            estimatedPaymentsCents: 0,
            refundCents: 0,
            amountOwedCents: 0,
            lines: [],
          });
          expect(res.federal).toEqual(federalOnly.federal);
          expect(res.invariants).toEqual(federalOnly.invariants);
          expect(buildFilingTransferSheet(res)).toEqual(buildFilingTransferSheet(federalOnly));
        },
      });
    }
  });

  it("ST-1b: a no-income-tax summary prompts review whenever the state has a filing warning", () => {
    for (const state of NO_INCOME_TAX_STATES) {
      runProperty({
        name: `ST-1b Summary Filing Warning ${state}`,
        runs: 16,
        baseSeed: 0x57_1001,
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          otherState: rng.pick(US_STATE_CODES.filter((code) => code !== state)),
          wagesCents: rng.int(1, 15_000_000),
        }),
        check: ({ taxYear, filingStatus, otherState, wagesCents }) => {
          const renderSummary = (withholdingState: StateCode) => {
            const result = calculateReturn({
              taxYear,
              filingStatus,
              state,
              w2s: [
                {
                  id: "w2",
                  owner: "primary",
                  employer: "Employer",
                  state: withholdingState,
                  box1WagesCents: wagesCents,
                  box2FedWithheldCents: 0,
                  box17StateWithheldCents: withholdingState === state ? 0 : 1_000,
                },
              ],
            });
            return renderToStaticMarkup(createElement(SummaryCards, { result }));
          };
          const clear = renderSummary(state);
          const warned = renderSummary(otherState);
          expect(clear).toContain("No state return to file");
          expect(clear).not.toContain("See the filing warning above");
          expect(warned).toContain("No General State Income Tax");
          expect(warned).toContain("See the filing warning above");
          expect(warned).not.toContain("No state return to file");
        },
      });
    }
  });
});

describe("Washington capital gains excise tax warning", () => {
  it("ST-2: warns only above the year's Washington deduction", () => {
    for (const year of TAX_YEARS) {
      const threshold = WA_CAPITAL_GAINS_DEDUCTION_CENTS[year];
      expect(codes(calculateReturn(longTermGain(year, "WA", threshold + 1)))).toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
      expect(codes(calculateReturn(longTermGain(year, "WA", threshold)))).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
      expect(codes(calculateReturn(longTermGain(year, "WA", 0)))).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
    }
  });

  it("ST-2b: the warning is Washington-only and random gains follow the threshold exactly", () => {
    runProperty({
      name: "ST-2b WA Threshold Boundary",
      runs: 200,
      baseSeed: 0x57_0002,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        state: rng.pick(STATE_CODES),
        offsetCents: rng.int(-5_000_000, 5_000_000),
        status: rng.pick(FILING_STATUSES),
      }),
      check: ({ year, state, offsetCents, status }) => {
        const threshold = status === "mfs" ? WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS[year] : WA_CAPITAL_GAINS_DEDUCTION_CENTS[year];
        const gain = threshold + offsetCents;
        const res = calculateReturn(longTermGain(year, state, gain, status));
        expect(codes(res).includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(state === "WA" && offsetCents > 0);
      },
    });
  });

  it("ST-2c: current-year long-term transactions can trigger the warning despite a federal carryforward", () => {
    runProperty({
      name: "ST-2c WA Current-Year Gains Before Carryforward",
      runs: 200,
      baseSeed: 0x57_1002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        offsetCents: rng.int(-5_000_000, 5_000_000),
        longLossCents: rng.int(1, 1_000_000),
        adjustmentCents: rng.int(-500_000, 500_000),
        distributionsCents: rng.int(1, 1_000_000),
        k1Cents: rng.int(-500_000, 500_000),
        section1231Cents: rng.int(-500_000, 500_000),
        extraCarryforwardCents: rng.int(1, 20_000_000),
      }),
      check: ({
        taxYear,
        filingStatus,
        offsetCents,
        longLossCents,
        adjustmentCents,
        distributionsCents,
        k1Cents,
        section1231Cents,
        extraCarryforwardCents,
      }) => {
        const threshold =
          filingStatus === "mfs" ? WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS[taxYear] : WA_CAPITAL_GAINS_DEDUCTION_CENTS[taxYear];
        const proceedsCents = threshold + offsetCents + longLossCents - adjustmentCents - distributionsCents - k1Cents - section1231Cents;
        const lot = { source: "1099-b", broker: "Broker", description: "Asset" } as const;
        const result = calculateReturn({
          ...longTermGain(taxYear, "WA", distributionsCents, filingStatus),
          priorLongTermLossCarryforwardCents: Math.max(0, offsetCents) + Math.max(0, -section1231Cents) + extraCarryforwardCents,
          k1LongTermCapitalGainCents: k1Cents,
          form4797Section1231GainCents: section1231Cents,
          capitalLots: [
            { ...lot, id: "gain", term: "long", proceedsCents, costBasisCents: 0, adjustmentCents },
            { ...lot, id: "loss", term: "long", proceedsCents: 0, costBasisCents: longLossCents },
            { ...lot, id: "short", term: "short", proceedsCents: threshold, costBasisCents: 0 },
          ],
        });
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBeLessThan(threshold);
        expect(codes(result).includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(offsetCents > 0);
      },
    });
  });

  it("ST-2d: federal Schedule D can cross the deduction after whole-dollar rounding", () => {
    runProperty({
      name: "ST-2d WA Federal Schedule D Threshold",
      runs: 80,
      baseSeed: 0x57_2002,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), basisCents: rng.int(1, 49), adjustmentMagnitudeCents: rng.int(1, 49) }),
      check: ({ taxYear, basisCents, adjustmentMagnitudeCents }) => {
        const threshold = WA_CAPITAL_GAINS_DEDUCTION_CENTS[taxYear];
        const adjustmentCents = -adjustmentMagnitudeCents;
        const input: TaxReturnInputDraft = {
          taxYear,
          state: "WA",
          capitalLots: [
            {
              id: "lot",
              source: "1099-b",
              broker: "Broker",
              description: "Asset",
              term: "long",
              proceedsCents: threshold + basisCents + adjustmentMagnitudeCents,
              costBasisCents: basisCents,
              adjustmentCents,
            },
          ],
        };
        const exact = calculateReturn(input);
        const rounded = calculateReturn({ ...input, roundingMode: "wholeDollar" });
        expect(exact.federal.scheduleD.netLongTermGainLossCents).toBe(threshold);
        expect(codes(exact)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
        const crossesThreshold = basisCents + adjustmentMagnitudeCents >= 50;
        expect(rounded.federal.scheduleD.netLongTermGainLossCents).toBe(threshold + (crossesThreshold ? 100 : 0));
        expect(codes(rounded).includes("WA_CAPITAL_GAINS_EXCISE_TAX")).toBe(crossesThreshold);
      },
    });
  });
});

describe("New Hampshire interest and dividends tax warning", () => {
  it("ST-3: warns for 2022 to 2024 above the exemption and stays silent for 2025 and later", () => {
    runProperty({
      name: "ST-3 NH Interest And Dividends",
      runs: 300,
      baseSeed: 0x57_0003,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        state: rng.pick(["NH", "NH", "TX", "NC"] as const),
        status: rng.pick(FILING_STATUSES),
        offsetCents: rng.int(-100_000, 100_000),
      }),
      check: ({ year, state, status, offsetCents }) => {
        const exemption = status === "mfj" ? NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.joint : NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.single;
        const res = calculateReturn(interestAndDividends(year, state, status, exemption + offsetCents));
        expect(codes(res).includes("NH_INTEREST_DIVIDENDS_TAX")).toBe(false);
        const ratePercent = year === 2022 ? 5 : year === 2023 ? 4 : year === 2024 ? 3 : 0;
        const expectedTax = state === "NH" ? Math.floor((Math.max(0, offsetCents) * ratePercent + 50) / 100) : 0;
        if (state === "NH") expect(res.state.totalTaxCents).toBe(expectedTax);
      },
    });
  });

  it("ST-3b: the exemption is $2,400 and $4,800 for joint filers", () => {
    expect(NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS).toEqual({ single: 240_000, joint: 480_000 });
    expect(calculateReturn(interestAndDividends(2024, "NH", "single", 340_000)).state.totalTaxCents).toBe(3_000);
    expect(calculateReturn(interestAndDividends(2024, "NH", "mfj", 340_000)).state.totalTaxCents).toBe(0);
    expect(calculateReturn(interestAndDividends(2025, "NH", "single", 9_000_000)).state.totalTaxCents).toBe(0);
    expect(codes(calculateReturn(interestAndDividends(2024, "NH", "single", 340_000)))).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
  });

  it("ST-3c: excludes Treasury interest and screens municipal interest through 2024", () => {
    for (const taxYear of TAX_YEARS) {
      runProperty({
        name: `ST-3c NH Treasury And Municipal Interest ${taxYear}`,
        runs: 80,
        baseSeed: 0x57_1003,
        generate: (rng) => ({
          filingStatus: rng.pick(FILING_STATUSES),
          treasuryPremiumCents: rng.int(1, 20_000_000),
          municipalOffsetCents: rng.int(-100_000, 100_000),
          interestCents: rng.int(1, 100_000),
        }),
        check: ({ filingStatus, treasuryPremiumCents, municipalOffsetCents, interestCents }) => {
          const exemption =
            filingStatus === "mfj" ? NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.joint : NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.single;
          const input: TaxReturnInputDraft = { taxYear, state: "NH", filingStatus };
          const treasury = {
            id: "treasury",
            payer: "Broker",
            box1InterestCents: 0,
            box3UsTreasuryInterestCents: exemption + treasuryPremiumCents,
          };
          const municipal = {
            id: "municipal",
            payer: "Broker",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: exemption + municipalOffsetCents,
          };
          const ordinary = { id: "bank", payer: "Bank", box1InterestCents: interestCents };
          const taxes = (form1099Ints: NonNullable<TaxReturnInputDraft["form1099Ints"]>) =>
            calculateReturn({ ...input, form1099Ints }).state.totalTaxCents;
          const ratePercent = taxYear === 2022 ? 5 : taxYear === 2023 ? 4 : taxYear === 2024 ? 3 : 0;
          const taxOn = (taxableCents: number): number => Math.floor((Math.max(0, taxableCents) * ratePercent + 50) / 100);
          expect(taxes([treasury])).toBe(0);
          expect(taxes([municipal])).toBe(taxOn(municipalOffsetCents));
          expect(taxes([municipal, treasury])).toBe(taxOn(municipalOffsetCents));
          expect(taxes([municipal, treasury, ordinary])).toBe(taxOn(municipalOffsetCents + interestCents));
        },
      });
    }
  });

  it("ST-3d: rejects an unsafe sum across interest and dividend boxes", () => {
    runProperty({
      name: "ST-3d NH Safe-Cent Sum",
      runs: 80,
      baseSeed: 0x57_2003,
      generate: (rng) => ({ municipalCents: rng.int(1, 1_000_000), ordinaryCents: rng.int(1, 1_000_000) }),
      check: ({ municipalCents, ordinaryCents }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2024,
          state: "NH",
          form1099Ints: [{ id: "bank", payer: "Bank", box1InterestCents: ordinaryCents, box8TaxExemptInterestCents: municipalCents }],
          form1099Divs: [{ id: "fund", payer: "Fund", box1aOrdinaryDividendsCents: Number.MAX_SAFE_INTEGER - municipalCents }],
        });
        expect(() => newHampshireInterestDividendsWarnings(input)).toThrow(RangeError);
        input.form1099Ints[0]!.box1InterestCents = 0;
        expect(newHampshireInterestDividendsWarnings(input)).toHaveLength(1);
      },
    });
  });
});

describe("Cross-state W-2 warning", () => {
  const withW2States = (state: StateCode, w2States: string[]): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s: w2States.map((w2State, i) => ({
      id: `w2-${i}`,
      owner: "primary" as const,
      employer: `Employer ${i}`,
      box1WagesCents: 5_000_000,
      box2FedWithheldCents: 0,
      state: w2State,
    })),
  });

  it("ST-4: warns exactly when a non-blank W-2 state differs from a selected residence state", () => {
    runProperty({
      name: "ST-4 W-2 State Mismatch",
      runs: 400,
      baseSeed: 0x57_0004,
      generate: (rng) => ({
        residence: rng.pick(STATE_CODES),
        w2States: Array.from({ length: rng.int(0, 3) }, () =>
          rng.pick([...US_STATE_CODES, "", "  ", ...US_STATE_CODES.map((c) => ` ${c.toLowerCase()} `)]),
        ),
      }),
      check: ({ residence, w2States }) => {
        const res = calculateReturn(withW2States(residence, w2States));
        const wageTaxFree = ["AK", "FL", "NV", "NH", "SD", "TN", "TX", "WA", "WY", "DC"];
        const reciprocal =
          "DC-MD DC-VA IA-IL IL-KY IL-MI IL-WI IN-KY IN-MI IN-OH IN-PA IN-WI KY-MI KY-OH KY-VA KY-WI KY-WV MD-PA MD-VA MD-WV MI-MN MI-OH MI-WI MN-ND MT-ND NJ-PA OH-PA OH-WV PA-VA PA-WV VA-WV".split(
            " ",
          );
        const mismatch =
          residence !== "none" &&
          w2States
            .map((s) => s.trim().toUpperCase())
            .some((s) => s !== "" && s !== residence && !wageTaxFree.includes(s) && !reciprocal.includes([residence, s].sort().join("-")));
        expect(codes(res).includes("STATE_W2_STATE_MISMATCH")).toBe(mismatch);
        expect(res.warnings.filter((w) => w.code === "STATE_W2_STATE_MISMATCH").length).toBeLessThanOrEqual(1);
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("ST-4b: the mismatch warning never changes federal or state amounts", () => {
    const matching = calculateReturn(withW2States("NC", ["NC"]));
    const mismatched = calculateReturn(withW2States("NC", ["VA"]));
    expect(mismatched.federal).toEqual(matching.federal);
    expect(mismatched.state.totalTaxCents).toEqual(matching.state.totalTaxCents);
    expect(mismatched.state.taxableIncomeCents).toEqual(matching.state.taxableIncomeCents);
    expect(codes(matching)).not.toContain("STATE_W2_STATE_MISMATCH");
    expect(codes(mismatched)).toContain("STATE_W2_STATE_MISMATCH");
  });

  it("ST-4c: omitted Box 15 stays blank in every state and never assigns withholding to NC", () => {
    for (const state of STATE_CODES) {
      runProperty({
        name: `ST-4c Omitted W-2 State ${state}`,
        runs: 16,
        baseSeed: 0x57_1004,
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          w2s: Array.from({ length: rng.int(1, 4) }, (_, i) => ({
            id: `w2-${i}`,
            owner: rng.pick(["primary", "spouse"] as const),
            employer: "Employer",
            box1WagesCents: rng.int(1, 15_000_000),
            box2FedWithheldCents: 0,
            box17StateWithheldCents: rng.int(1, 500_000),
          })),
        }),
        check: (draft) => {
          const input = { ...draft, state };
          const result = calculateReturn(input);
          expect(TaxReturnInputSchema.parse(input).w2s.every((w2) => w2.state === "")).toBe(true);
          expect(codes(result)).not.toContain("STATE_W2_STATE_MISMATCH");
          if (state === "NC") expect(result.state.withholdingCents).toBe(0);
        },
      });
    }
  });
});

describe("State transfer lines", () => {
  it("ST-6: only calculated states produce state transfer lines", () => {
    runProperty({
      name: "ST-6 State Lines Only For Calculated States",
      runs: 120,
      baseSeed: 0x57_0006,
      generate: (rng) => withState(rng, rng.pick(STATE_CODES)),
      check: (input) => {
        const res = calculateReturn(input);
        const federalOnly = buildFilingTransferSheet(calculateReturn({ ...input, state: "none" }));
        const lines = buildFilingTransferSheet(res);
        if (res.state.status === "calculated") {
          const form = res.state.formName;
          expect(form).not.toBeNull();
          const residence = input.state ?? "none";
          expect(residence !== "none" && (CALCULATED_STATES.includes(residence) || res.state.totalTaxCents > 0)).toBe(true);
          expect(res.state.lines.length).toBeGreaterThan(0);
          expect(lines).toEqual([...federalOnly, ...res.state.lines.map((line) => ({ form, ...line }))]);
          if (input.state === "NC") {
            const hasAdditions = res.state.lines.some((line) => line.line === "7");
            expect(res.state.lines).toHaveLength(hasAdditions ? 11 : 9);
          }
        } else {
          expect(lines).toEqual(federalOnly);
        }
      },
    });
  });
});
