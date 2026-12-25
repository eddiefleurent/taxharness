import { describe, expect, it } from "vitest";
import { ExtractedForm1099IntSchema, toEngineRecords } from "../../src/ai/extracted.js";
import {
  formatIrsDollarString,
  mapScheduleBFields,
  SCHEDULE_B_FIELDS,
  SCHEDULE_B_PART1_MAX_ROWS,
  scheduleBInterestRowFields,
} from "../../src/export/federal/irs-field-maps.js";
import { parseAmountCents, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { TAX_PARAMS } from "../../src/tax/core/params.js";
import type { CapitalLot, TaxReturnInputDraft, W2 } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, type TaxCalculationResult } from "../../src/tax/engine.js";
import { NC_PARAMS } from "../../src/tax/states/index.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import {
  applyRationalTestRate,
  dollarText,
  make1099Div,
  make1099Int,
  makeCapitalLot,
  makeRandomReturn,
  makeW2,
  ROUNDING_MODES,
  runProperty,
  TAX_YEARS,
} from "../helpers/property-harness.js";

describe("TaxHarness Property-Based Test Suite", () => {
  it("Property 2: Form 8995 QBI deduction bounds, carryforward iff, and REIT/business separation", () => {
    runProperty<TaxReturnInputDraft>({
      name: "Form 8995 QBI Deduction Bounds & Business/REIT Separation",
      runs: 200,
      baseSeed: 0x1040_0002,
      generate: (rng) => ({
        ...makeRandomReturn(rng),
        scheduleCNetProfitCents: rng.cents(-60_000, 140_000),
        priorQbiLossCarryforwardCents: rng.cents(0, 40_000),
      }),
      check: (input) => {
        const res = calculateReturn(input);
        const wholeDollar = res.federal.roundingMode === "wholeDollar";
        const line = wholeDollar ? roundToWholeDollarsCents : (c: number) => c;

        const taxableBeforeQbi = Math.max(0, res.federal.agiCents - res.federal.deductionCents);
        const sd = res.federal.scheduleD;
        const prefCapGain =
          sd.netLongTermGainLossCents > 0 && sd.combinedCapitalGainLossCents > 0
            ? Math.min(sd.netLongTermGainLossCents, sd.combinedCapitalGainLossCents)
            : 0;
        const netCapitalGain = res.federal.qualifiedDividendsCents + prefCapGain;

        const priorQbiLoss = line(input.priorQbiLossCarryforwardCents ?? 0);
        const netBusinessQbi = res.federal.scheduleCNetProfitCents - res.federal.deductibleHalfSeTaxCents - priorQbiLoss;
        const minimumEligible = input.taxYear >= 2026 && input.qbiMaterialParticipation !== false && netBusinessQbi >= 100_000;
        const maxAllowedQbi = Math.max(
          Math.round(0.2 * Math.max(0, taxableBeforeQbi - netCapitalGain)) + (wholeDollar ? 50 : 0),
          minimumEligible ? 40_000 : 0,
        );

        expect(res.federal.qbiDeductionCents).toBeGreaterThanOrEqual(0);
        expect(res.federal.qbiDeductionCents).toBeLessThanOrEqual(maxAllowedQbi);

        expect(res.federal.qbiLossCarryforwardOutCents).toBeGreaterThanOrEqual(0);
        expect(res.federal.qbiLossCarryforwardOutCents > 0).toBe(netBusinessQbi < 0);

        const noPriorLossRes = calculateReturn({
          ...input,
          scheduleCNetProfitCents: Math.min(0, input.scheduleCNetProfitCents ?? 0),
          priorQbiLossCarryforwardCents: 0,
        });
        const withPriorLossRes = calculateReturn({
          ...input,
          scheduleCNetProfitCents: Math.min(0, input.scheduleCNetProfitCents ?? 0),
          priorQbiLossCarryforwardCents: input.priorQbiLossCarryforwardCents,
        });
        expect(withPriorLossRes.federal.qbiDeductionCents).toBe(noPriorLossRes.federal.qbiDeductionCents);

        const totalReitDivs = line((input.form1099Divs ?? []).reduce((acc, d) => acc + (d.section199aDividendsCents ?? 0), 0));
        const reitComponent = applyRationalTestRate(totalReitDivs, 1n, 5n, wholeDollar);
        const incomeLimit = applyRationalTestRate(Math.max(0, taxableBeforeQbi - netCapitalGain), 1n, 5n, wholeDollar);
        expect(res.federal.qbiDeductionCents).toBeGreaterThanOrEqual(Math.min(reitComponent, incomeLimit));
      },
    });
  });

  it("Property 3: Form 8960 NIIT is always non-negative and monotonically non-increasing under allowable capital loss", () => {
    interface NiitPair {
      unconstrained: TaxReturnInputDraft;
      base: TaxReturnInputDraft;
      lossLot: CapitalLot;
    }

    runProperty<NiitPair>({
      name: "Form 8960 NIIT Capital Loss Offset & Non-Negativity",
      runs: 200,
      baseSeed: 0x1040_0003,
      generate: (rng) => {
        const unconstrained = makeRandomReturn(rng);
        const base = makeRandomReturn(rng);
        base.capitalLots = [];
        base.form1099Divs = (base.form1099Divs ?? []).map((d) => ({ ...d, box2aCapitalGainDistCents: 0 }));
        base.priorShortTermLossCarryforwardCents = 0;
        base.priorLongTermLossCarryforwardCents = 0;
        base.form4797Section1231GainCents = 0;
        base.k1ShortTermCapitalGainCents = 0;
        base.k1LongTermCapitalGainCents = 0;
        if (rng.bool(0.7)) {
          base.w2s = [
            ...(base.w2s ?? []),
            {
              id: "w2-niit-bias",
              owner: "primary",
              employer: "HighComp Inc",
              box1WagesCents: rng.cents(220_000, 400_000),
              box2FedWithheldCents: 0,
            },
          ];
        }

        const proceeds = rng.cents(100, 10_000);
        const lossMagnitude = rng.cents(100, 15_000);
        const lossLot: CapitalLot = {
          id: "lot-niit-loss",
          source: "1099-b",
          broker: "Broker",
          description: "LOSS",
          term: rng.pick(["short", "long"]),
          covered: true,
          proceedsCents: proceeds,
          costBasisCents: proceeds + lossMagnitude,
          washSaleDisallowedCents: 0,
        };
        return { unconstrained, base, lossLot };
      },
      check: ({ unconstrained, base, lossLot }) => {
        const unconstrainedRes = calculateReturn(unconstrained);
        const baseRes = calculateReturn(base);
        const lossRes = calculateReturn({ ...base, capitalLots: [lossLot] });

        expect(unconstrainedRes.federal.niitCents).toBeGreaterThanOrEqual(0);
        expect(baseRes.federal.niitCents).toBeGreaterThanOrEqual(0);
        expect(lossRes.federal.niitCents).toBeGreaterThanOrEqual(0);
        expect(lossRes.federal.scheduleD.allowableCapitalGainLossCents).toBeLessThanOrEqual(0);
        expect(lossRes.federal.scheduleD.allowableCapitalGainLossCents).toBeGreaterThanOrEqual(-300_000);
        expect(lossRes.federal.niitCents).toBeLessThanOrEqual(baseRes.federal.niitCents);
      },
    });
  });

  it("Property 4: Whole-dollar rounding produces exact 100-cent lines and permutation invariance across all arrays", () => {
    runProperty<{ input: TaxReturnInputDraft; permuted: TaxReturnInputDraft }>({
      name: "Whole-Dollar Rounding Contract & Monoid Commutativity",
      runs: 200,
      baseSeed: 0x1040_0004,
      generate: (rng) => {
        const input: TaxReturnInputDraft = {
          ...makeRandomReturn(rng),
          roundingMode: "wholeDollar",
          w2s: Array.from({ length: rng.int(2, 4) }, (_, i) => makeW2(rng, i)),
          form1099Ints: Array.from({ length: rng.int(2, 4) }, (_, i) => make1099Int(rng, i)),
          form1099Divs: Array.from({ length: rng.int(2, 4) }, (_, i) => make1099Div(rng, i)),
          capitalLots: Array.from({ length: rng.int(2, 6) }, (_, i) => makeCapitalLot(rng, i)),
        };
        const permuted: TaxReturnInputDraft = {
          ...input,
          w2s: rng.shuffle(input.w2s ?? []),
          form1099Ints: rng.shuffle(input.form1099Ints ?? []),
          form1099Divs: rng.shuffle(input.form1099Divs ?? []),
          capitalLots: rng.shuffle(input.capitalLots ?? []),
        };
        return { input, permuted };
      },
      check: ({ input, permuted }) => {
        const res = calculateReturn(input);
        const resPerm = calculateReturn(permuted);

        const assertDollarLines = (r: TaxCalculationResult) => {
          for (const [k, v] of Object.entries(r.federal)) {
            if (k === "taxYear") continue;
            if (typeof v === "number") {
              expect(Math.abs(v % 100), `federal.${k}=${v}`).toBe(0);
            }
          }
          for (const [k, v] of Object.entries(r.federal.scheduleD)) {
            expect(Math.abs(v % 100), `federal.scheduleD.${k}=${v}`).toBe(0);
          }
          for (const [k, v] of Object.entries(r.state)) {
            if (typeof v === "number") {
              expect(Math.abs(v % 100), `state.${k}=${v}`).toBe(0);
            }
          }
        };

        const normalizeWarnings = (warnings: TaxCalculationResult["warnings"], src: TaxReturnInputDraft) =>
          warnings
            .map((w) => {
              if (!w.target?.group || w.target.index === undefined) return w;
              const groupItems = src[w.target.group] as ReadonlyArray<{ id?: string }> | undefined;
              const targetId = groupItems?.[w.target.index]?.id;
              const { index: _index, ...restTarget } = w.target;
              return { ...w, target: { ...restTarget, targetId } };
            })
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

        const normalizeResult = (r: TaxCalculationResult, src: TaxReturnInputDraft) => ({
          ...r,
          warnings: normalizeWarnings(r.warnings, src),
          warningSources: r.warningSources
            ? { federal: normalizeWarnings(r.warningSources.federal, src), multiState: normalizeWarnings(r.warningSources.multiState, src) }
            : undefined,
        });

        assertDollarLines(res);

        expect(JSON.stringify(normalizeResult(res, input))).toBe(JSON.stringify(normalizeResult(resPerm, permuted)));
      },
    });
  });

  it("Property 5: Schedule SE enforces $400 threshold, deductible half bounds, and per-owner OASDI wage-base cap", () => {
    runProperty<TaxReturnInputDraft>({
      name: "Schedule SE OASDI Wage-Base Cap & $400 Threshold",
      runs: 200,
      baseSeed: 0x1040_0005,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const oasdiCap = TAX_PARAMS[taxYear].federal.oasdiWageBaseCents;
        const scheduleCOwner = rng.pick(["primary", "spouse"] as const);
        const scenario = rng.pick(["belowThreshold", "cappedOasdi", "uncapped"] as const);

        let scheduleCNetProfitCents: number;
        const w2s: W2[] = [makeW2(rng, 0, scheduleCOwner === "primary" ? "spouse" : "primary")];

        if (scenario === "belowThreshold") {
          scheduleCNetProfitCents = rng.int(-20_000_00, 39_900);
        } else if (scenario === "cappedOasdi") {
          scheduleCNetProfitCents = rng.cents(400, 120_000);
          w2s.push({ ...makeW2(rng, 1, scheduleCOwner), box3SsWagesCents: oasdiCap + rng.cents(0, 50_000) });
        } else {
          scheduleCNetProfitCents = rng.cents(400, 120_000);
          w2s.push({ ...makeW2(rng, 1, scheduleCOwner), box3SsWagesCents: rng.int(0, oasdiCap - 100) });
        }

        return { ...makeRandomReturn(rng), taxYear, w2s, scheduleCOwner, scheduleCNetProfitCents };
      },
      check: (input) => {
        const res = calculateReturn(input);
        const wholeDollar = res.federal.roundingMode === "wholeDollar";
        const line = wholeDollar ? roundToWholeDollarsCents : (c: number) => c;

        const params = TAX_PARAMS[input.taxYear];

        if (res.federal.scheduleCNetProfitCents < 40_000) {
          expect(res.federal.seTaxCents).toBe(0);
          expect(res.federal.seNetEarningsCents).toBe(0);
          expect(res.federal.deductibleHalfSeTaxCents).toBe(0);
        }

        expect(res.federal.deductibleHalfSeTaxCents).toBeGreaterThanOrEqual(0);
        expect(res.federal.deductibleHalfSeTaxCents).toBeLessThanOrEqual(res.federal.seTaxCents);

        const ownerSsWages = line(
          (input.w2s ?? [])
            .filter((w) => w.owner === (input.scheduleCOwner ?? "primary"))
            .reduce((acc, w) => acc + (w.box3SsWagesCents ?? 0), 0),
        );

        if (ownerSsWages >= params.federal.oasdiWageBaseCents && res.federal.scheduleCNetProfitCents >= 40_000) {
          const expectedMedicareOnly = applyRationalTestRate(res.federal.seNetEarningsCents, 29n, 1000n, wholeDollar);
          expect(res.federal.seTaxCents).toBe(expectedMedicareOnly);
        }
      },
    });
  });

  it("Property 6: Schedule D enforces $3,000 loss cap and exact capital-loss conservation", () => {
    runProperty<TaxReturnInputDraft>({
      name: "Schedule D Capital Loss $3,000 Cap & Conservation Law",
      runs: 200,
      baseSeed: 0x1040_0006,
      generate: (rng) => {
        const lots = Array.from({ length: rng.int(1, 8) }, (_, i) => {
          const lot = makeCapitalLot(rng, i);
          if (rng.bool(0.5)) {
            lot.costBasisCents = lot.proceedsCents + rng.cents(500, 30_000);
            lot.washSaleDisallowedCents = rng.bool(0.3) ? rng.int(0, lot.costBasisCents - lot.proceedsCents) : 0;
          }
          return lot;
        });
        return { ...makeRandomReturn(rng), capitalLots: lots };
      },
      check: (input) => {
        const res = calculateReturn(input);
        const sd = res.federal.scheduleD;

        expect(sd.allowableCapitalGainLossCents).toBeGreaterThanOrEqual(-300_000);
        expect(sd.capitalLossCarryforwardCents).toBeGreaterThanOrEqual(0);
        expect(sd.shortTermCapitalLossCarryforwardCents + sd.longTermCapitalLossCarryforwardCents).toBe(sd.capitalLossCarryforwardCents);

        const f = res.federal;
        const lossUsed = Math.min(
          Math.abs(sd.allowableCapitalGainLossCents),
          Math.max(0, f.agiCents - f.deductionCents - f.qbiDeductionCents + Math.abs(sd.allowableCapitalGainLossCents)),
        );
        if (sd.combinedCapitalGainLossCents < 0) {
          expect(sd.allowableCapitalGainLossCents).toBe(Math.max(-300_000, sd.combinedCapitalGainLossCents));
          expect(lossUsed + sd.capitalLossCarryforwardCents).toBe(Math.abs(sd.combinedCapitalGainLossCents));
        } else {
          expect(sd.allowableCapitalGainLossCents).toBe(sd.combinedCapitalGainLossCents);
          expect(sd.capitalLossCarryforwardCents).toBe(0);
        }
      },
    });
  });
});

describe("Formal counterexample closures", () => {
  it("Property 39 (CE-5): independent Box 1 and Box 3 reach federal interest; NC deducts Box 3", () => {
    runProperty({
      name: "1099-INT federal, NC, TXF, and Schedule B reconciliation",
      runs: 200,
      baseSeed: 0x1040_0032,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.int(6_000_000, 30_000_000),
        records: Array.from({ length: rng.int(1, 18) }, (_, index) => ({
          id: `int-${index}`,
          payer: `Payer ${index}`,
          box1InterestCents: rng.pick([null, 0, rng.int(1, 400_000)]),
          box3UsTreasuryInterestCents: rng.pick([null, 0, rng.int(1, 800_000)]),
        })),
      }),
      check: ({ taxYear, roundingMode, wages, records }) => {
        const payload = { kind: "1099_int" as const, records: records.map((r) => ExtractedForm1099IntSchema.parse(r)) };
        const converted = toEngineRecords(payload);
        if (converted.kind !== "1099_int") throw new Error("expected 1099-INT records");
        const input: TaxReturnInputDraft = {
          taxYear,
          roundingMode,
          state: "NC",
          form1099Ints: converted.records,
          w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        };
        const round = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
        const result = calculateReturn(input);
        const box1 = records.reduce((sum, r) => sum + (r.box1InterestCents ?? 0), 0);
        const box3 = records.reduce((sum, r) => sum + (r.box3UsTreasuryInterestCents ?? 0), 0);
        expect(result.invariants).toEqual([]);
        expect(result.federal.taxableInterestCents).toBe(round(box1 + box3));
        expect(result.federal.agiCents).toBe(round(wages) + round(box1 + box3));
        expect(result.state.lines.find((line) => line.line === "9")?.amountCents).toBe(round(box3));
        expect(result.state.taxableIncomeCents).toBe(
          round(wages) + round(box1 + box3) - round(box3) - NC_PARAMS[taxYear].standardDeductionCents.mfj,
        );

        const scheduleB = mapScheduleBFields(input, result);
        const amount = (r: (typeof records)[number]) => (r.box1InterestCents ?? 0) + (r.box3UsTreasuryInterestCents ?? 0);
        const interestTotal = formatIrsDollarString(box1 + box3, roundingMode);
        expect(scheduleB.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]).toBe(interestTotal);
        expect(scheduleB.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]).toBe(interestTotal);
        const lastRow = Math.min(records.length, SCHEDULE_B_PART1_MAX_ROWS) - 1;
        const expectedRowAmounts = [
          ...records.slice(0, lastRow).map(amount),
          records.slice(lastRow).reduce((sum, r) => sum + amount(r), 0),
        ];
        if (roundingMode === "cents") {
          expectedRowAmounts.forEach((rowAmount, index) => {
            expect(scheduleB.text[scheduleBInterestRowFields(index).amount]).toBe(formatIrsDollarString(rowAmount, "cents"));
          });
        } else {
          let rowSumCents = 0;
          expectedRowAmounts.forEach((rowAmount, index) => {
            const raw = scheduleB.text[scheduleBInterestRowFields(index).amount]!;
            expect(raw).not.toContain(".");
            const printedCents = Number(raw.replace(/,/g, "")) * 100;
            expect(printedCents).toBeGreaterThanOrEqual(0);
            expect(Math.abs(printedCents - rowAmount)).toBeLessThan(100);
            if (rowAmount === 0) expect(printedCents).toBe(0);
            rowSumCents += printedCents;
          });
          expect(rowSumCents).toBe(result.federal.taxableInterestCents);
        }

        const txf = parseTxf(txfFile([txfRecord(287, [`$${dollarText(box1, false)}`]), txfRecord(288, [`$${dollarText(box3, false)}`])]));
        expect(txf.form1099Ints).toMatchObject([{ box1InterestCents: box1, box3UsTreasuryInterestCents: box3 }]);
        expect(calculateReturn({ ...input, form1099Ints: txf.form1099Ints })).toEqual(result);
      },
    });
  });

  it("Property 40 (CE-8): invalid qualified dividends use the per-payer cap and keep the warning", () => {
    runProperty({
      name: "Per-form qualified dividend clamp preserves the tax on ordinary income",
      runs: 200,
      baseSeed: 0x1040_0033,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.int(6_000_000, 70_000_000),
        ordinary: rng.pick([0, rng.int(1, 3_000_000)]),
        excess: rng.pick([1, rng.int(2, 9_000_000)]),
        otherOrdinary: rng.int(0, 9_000_000),
        otherQualifiedBps: rng.int(0, 10_000),
        reit: rng.int(0, 100_000),
      }),
      check: ({ taxYear, roundingMode, wages, ordinary, excess, otherOrdinary, otherQualifiedBps, reit }) => {
        const otherQualified = Math.floor((otherOrdinary * otherQualifiedBps) / 10_000);
        const invalid = {
          id: "invalid",
          payer: "Payer A",
          box1aOrdinaryDividendsCents: ordinary,
          box1bQualifiedDividendsCents: ordinary + excess,
        };
        const valid = {
          id: "valid",
          payer: "Payer B",
          box1aOrdinaryDividendsCents: otherOrdinary + reit,
          box1bQualifiedDividendsCents: otherQualified,
          section199aDividendsCents: reit,
        };
        const input: TaxReturnInputDraft = {
          taxYear,
          roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          form1099Divs: [invalid, valid],
        };
        const actual = calculateReturn(input);
        const corrected = calculateReturn({ ...input, form1099Divs: [{ ...invalid, box1bQualifiedDividendsCents: ordinary }, valid] });
        const total = ordinary + otherQualified;
        expect(actual.federal.qualifiedDividendsCents).toBe(roundingMode === "wholeDollar" ? roundToWholeDollarsCents(total) : total);
        expect(actual.federal).toEqual(corrected.federal);
        expect(actual.state).toEqual(corrected.state);
        expect(actual.invariants.map((v) => v.code)).toEqual(["DIV_QUALIFIED_EXCEEDS_ORDINARY"]);
        expect(corrected.invariants).toEqual([]);
      },
    });
  });

  it("Property 41 (SB-8815): Schedule B Part I Line 1 sum equals Line 2 gross interest and Line 2 minus Line 3 equals Line 4", () => {
    runProperty({
      name: "Schedule B Part I reconciles gross interest and Form 8815 exclusion",
      runs: 150,
      baseSeed: 0x1040_8815,
      generate: (rng) => {
        const payerCount = rng.int(1, 17);
        const payers = Array.from({ length: payerCount }, (_, idx) => ({
          id: `i-${idx}`,
          payer: `Payer ${idx + 1}`,
          box1InterestCents: rng.int(0, 50_000),
          box3UsTreasuryInterestCents: rng.int(0, 50_000),
        }));
        return {
          roundingMode: rng.pick(ROUNDING_MODES),
          payers,
          hasExclusion: rng.bool(),
          proceedsCents: rng.int(100_000, 600_000),
          redeemedBps: rng.int(1_000, 8_000),
          expenseBps: rng.int(0, 12_000),
        };
      },
      check: ({ roundingMode, payers, hasExclusion, proceedsCents, redeemedBps, expenseBps }) => {
        const interestRedeemedCents = Math.floor((proceedsCents * redeemedBps) / 10_000);
        const qualifiedHigherEducationExpensesCents = Math.floor((proceedsCents * expenseBps) / 10_000);
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: 50_000_00, box2FedWithheldCents: 0 }],
          form1099Ints: payers,
          ...(hasExclusion
            ? {
                form8815: {
                  totalProceedsCents: proceedsCents,
                  interestRedeemedCents,
                  qualifiedHigherEducationExpensesCents,
                  ownerAge24BeforeIssue: true,
                },
              }
            : {}),
        };
        const result = calculateReturn(input);
        const sb = mapScheduleBFields(input, result);
        const rawGross = payers.reduce((sum, p) => sum + p.box1InterestCents + p.box3UsTreasuryInterestCents, 0);
        const expectedGross = BigInt(roundingMode === "wholeDollar" ? roundToWholeDollarsCents(rawGross) : rawGross);

        let line1Sum = 0n;
        for (let i = 0; i < SCHEDULE_B_PART1_MAX_ROWS; i++) {
          const raw = sb.text[scheduleBInterestRowFields(i).amount];
          if (raw !== undefined) line1Sum += parseAmountCents(raw) ?? 0n;
        }
        const line2 = parseAmountCents(sb.text[SCHEDULE_B_FIELDS.part1Line2TotalInterest]) ?? -1n;
        const line3Raw = sb.text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest];
        const line3 = parseAmountCents(line3Raw) ?? -1n;
        const line4 = parseAmountCents(sb.text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest]) ?? -1n;

        expect(line1Sum).toBe(expectedGross);
        expect(line2).toBe(expectedGross);
        expect(line2 - line3).toBe(line4);
        expect(line4).toBe(BigInt(result.federal.taxableInterestCents));
        if (line3 === 0n) expect(line3Raw).toBeUndefined();
        expect(() => reconcileOfficialPdfFields(input, result, { scheduleB: sb })).not.toThrow();
      },
    });
  });
});
