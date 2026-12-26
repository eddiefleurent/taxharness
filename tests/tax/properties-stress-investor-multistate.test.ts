import { describe, expect, it } from "vitest";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS as S2 } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS as S3 } from "../../src/export/federal/f1040s3-fields.js";
import { FORM_8959_FIELDS as Medicare, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { FORM_8960_FIELDS as Investment, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, sumSafeCents } from "../../src/tax/engine.js";
import { form8949Lots } from "../../src/tax/form-8949-allocation.js";

const money = (value?: string) => Math.round(Number(value?.replaceAll(",", "") ?? 0) * 100);

function checked(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const f = result.federal;
  expect(result.invariants).toEqual([]);
  expect(f.totalIncomeCents).toBe(sumSafeCents([f.wagesCents, f.ordinaryDividendsCents, f.scheduleD.allowableCapitalGainLossCents]));
  expect(f.agiCents).toBe(f.totalIncomeCents);
  expect(f.taxableIncomeCents).toBe(f.agiCents - f.deductionCents);
  const s2 = mapSchedule2Fields(input, result).text;
  const s3 = mapSchedule3Fields(input, result).text;
  const medicare = mapForm8959Fields(input, result);
  expect(money(medicare.text[Medicare.line18TotalTax])).toBe(f.additionalMedicareTaxCents);
  expect(money(medicare.text[Medicare.line24TotalWithholding])).toBe(f.additionalMedicareWithheldCents);
  if (f.niitCents > 0) {
    const investment = mapForm8960Fields(input, result);
    expect(money(investment.text[Investment.line17Tax])).toBe(f.niitCents);
    expect(investment.divergence).toBeUndefined();
  }
  expect(money(s2[S2.line11AdditionalMedicareTax])).toBe(f.additionalMedicareTaxCents);
  expect(money(s2[S2.line12NetInvestmentIncomeTax])).toBe(f.niitCents);
  expect(money(s3[S3.line1ForeignTaxCredit])).toBe(f.foreignTaxCreditCents);
  expect(money(s3[S3.line6bPriorYearMinimumTaxCredit])).toBe(f.priorYearAmtCreditUsedCents);
  const amt = money(s2[S2.line3PartOneTotal]);
  const taxes = money(s2[S2.line21TotalOtherTaxes]);
  const credits = money(s3[S3.line8NonrefundableCredits]);
  expect(amt).toBe(f.amtCents);
  expect(taxes).toBe(f.niitCents + f.additionalMedicareTaxCents);
  expect(credits).toBe(f.foreignTaxCreditCents + f.priorYearAmtCreditUsedCents);
  expect(f.totalTaxCents).toBe(sumSafeCents([f.incomeTaxCents, amt, taxes, -credits]));
  expect(f.totalPaymentsCents).toBe(sumSafeCents([...input.w2s.map((w) => w.box2FedWithheldCents), f.additionalMedicareWithheldCents]));
  expect(f.refundOrOwedCents).toBe(f.totalPaymentsCents - f.totalTaxCents);
  return result;
}

function wage(id: string, amount = 40_000_000, withheld = 8_000_000) {
  return {
    id,
    owner: "primary" as const,
    employer: id,
    box1WagesCents: amount,
    box2FedWithheldCents: withheld,
    box5MedicareWagesCents: amount,
    box6MedicareWithheldCents: amount === 40_000_000 ? 760_000 : 275_500,
  };
}

function sale(
  id: string,
  symbol: string,
  dateAcquired: string,
  dateSold: string,
  term: "short" | "long",
  proceedsCents: number,
  costBasisCents: number,
) {
  return {
    id,
    symbol,
    description: symbol,
    source: "1099-b" as const,
    broker: "Synthetic",
    accountId: "A",
    covered: true,
    quantity: 100,
    dateAcquired,
    dateSold,
    term,
    proceedsCents,
    costBasisCents,
    washSaleDisallowedCents: 0,
  };
}

for (const taxYear of [2023, 2024, 2025] as const) {
  for (const roundingMode of ["cents", "wholeDollar"] as const) {
    const gain = sale("gain", "Growth", `${taxYear - 2}-01-05`, `${taxYear}-09-10`, "long", 5_000_000, 2_000_000);
    const dividends = {
      id: "fund",
      payer: "Synthetic Fund",
      box1aOrdinaryDividendsCents: 2_000_037,
      box1bQualifiedDividendsCents: 800_000,
    };
    for (const filingStatus of ["single", "mfj", "mfs"] as const) {
      const base = { taxYear, roundingMode, filingStatus, w2s: [wage("Executive")] };
      describe(`${taxYear} ${roundingMode} ${filingStatus}`, () => {
        it("releases deferred wash basis once alongside both loss carryovers", () => {
          const buy = {
            id: "buy",
            broker: "Replacement",
            accountId: "B",
            symbol: "Tech",
            description: "Tech",
            quantity: 100,
            dateAcquired: `${taxYear}-12-20`,
            costBasisCents: 900_000,
          };
          const input = TaxReturnInputSchema.parse({
            ...base,
            priorShortTermLossCarryforwardCents: 600_000,
            priorLongTermLossCarryforwardCents: 400_000,
            capitalAcquisitions: [buy],
            capitalLots: [
              sale("wash", "Tech", `${taxYear}-04-01`, `${taxYear}-12-15`, "short", 800_000, 1_000_000),
              sale("loss", "Value", `${taxYear}-01-10`, `${taxYear}-08-10`, "short", 500_000, 3_500_000),
              gain,
            ],
          });
          const first = checked(input);
          const d = first.federal.scheduleD;
          const limit = filingStatus === "mfs" ? 150_000 : 300_000;
          expect(d.washSaleChains?.deferred).toMatchObject([{ basisAdjustmentCents: 200_000 }]);
          expect(d.netShortTermGainLossCents).toBe(-3_600_000);
          expect(d.netLongTermGainLossCents).toBe(2_600_000);
          expect(d.allowableCapitalGainLossCents).toBe(-limit);
          expect(d.capitalLossCarryforwardCents).toBe(1_000_000 - limit);
          const next = TaxReturnInputSchema.parse({
            ...rollForward(first, input),
            w2s: base.w2s,
            capitalLots: [
              {
                ...sale("release", "Tech", buy.dateAcquired, `${taxYear + 1}-06-01`, "short", 2_100_000, 900_000),
                broker: buy.broker,
                accountId: buy.accountId,
              },
            ],
          });
          const second = checked(next).federal.scheduleD;
          expect(second.washSaleRollover?.appliedBasisAdjustmentCents).toBe(200_000);
          expect(form8949Lots(next, roundingMode)).toMatchObject([{ term: "long", washBasisAdjustmentCents: 200_000 }]);
          expect(second.combinedCapitalGainLossCents).toBe(limit);
          expect(second.capitalLossCarryforwardCents).toBe(0);
        });
        if (filingStatus === "mfs") return;
        const portfolio = { ...base, capitalLots: [gain], form1099Divs: [dividends] };
        it("carries ISO AMT through Form 8801 while preserving preferential gains", () => {
          const exercise = (fmv: number, spread: number) =>
            TaxReturnInputSchema.parse({
              ...portfolio,
              isoExercises: [
                {
                  id: "iso",
                  corporation: "Synthetic",
                  dateGranted: `${taxYear - 2}-02-01`,
                  dateExercised: `${taxYear}-03-10`,
                  sharesTransferred: 10_000,
                  exercisePricePerShareMicros: 10_000_000,
                  fmvPerShareAtExerciseMicros: fmv,
                  bargainElementCents: spread,
                },
              ],
            });
          const low = checked(exercise(40_000_000, 30_000_000)).federal;
          const input = exercise(60_000_000, 50_000_000);
          const first = checked(input);
          const f = first.federal;
          expect(f.amtCents).toBeGreaterThan(low.amtCents);
          expect(f.incomeTaxCents).toBe(low.incomeTaxCents);
          expect(f.form6251).toMatchObject({ isoBargainElementCents: 50_000_000, amtCents: f.amtCents, netCapitalGainCents: 3_800_000 });
          expect(f.form8801?.nextYearCreditAvailableCents).toBe(f.amtCents);
          const next = { ...rollForward(first, input), w2s: base.w2s, form1099Divs: [dividends] };
          const used = checked(next).federal;
          const control = checked({ ...next, priorYearAmtCreditCents: 0, carryoverLedger: undefined }).federal;
          expect(used.priorYearAmtCreditUsedCents).toBeGreaterThan(0);
          expect(control.totalTaxCents - used.totalTaxCents).toBe(used.priorYearAmtCreditUsedCents);
          expect(used.form8801?.nextYearCreditAvailableCents).toBe(f.amtCents - used.priorYearAmtCreditUsedCents);
        });
        it("separates both FTC baskets from NIIT, Medicare and payments", () => {
          const foreign = {
            ...portfolio,
            foreignPassiveIncomeCents: 1_000_000,
            foreignGeneralIncomeCents: 5_000_000,
            foreignGeneralTaxPaidCents: 400_000,
            form1099Divs: [{ ...dividends, box7ForeignTaxPaidCents: 100_000 }],
          };
          const f = checked(foreign).federal;
          expect(f.ordinaryDividendsCents).toBe(roundingMode === "cents" ? 2_000_037 : 2_000_000);
          expect(f.form1116?.allowedCreditCents).toBe(100_000);
          expect(f.form1116General?.allowedCreditCents).toBe(400_000);
          expect(f.foreignTaxCreditCents).toBe(500_000);
          expect(f.niitCents).toBe(roundingMode === "cents" ? 190_001 : 190_000);
          expect(f.additionalMedicareTaxCents).toBe(filingStatus === "single" ? 180_000 : 135_000);
          expect(f.additionalMedicareWithheldCents).toBe(180_000);
          const more = checked({ ...foreign, foreignGeneralTaxPaidCents: 500_000 }).federal;
          expect(f.totalTaxCents - more.totalTaxCents).toBe(100_000);
          const paid = checked({ ...foreign, w2s: [wage("Executive", 40_000_000, 8_100_000)] }).federal;
          expect(paid.refundOrOwedCents - f.refundOrOwedCents).toBe(100_000);
        });
        it("applies the NY tax payment only against NJ liability after the move", () => {
          const move = (paid: number) =>
            checked({
              ...portfolio,
              state: "NJ",
              w2s: (["NY", "NJ"] as const).map((state) => ({
                ...wage(state, 19_000_000, 4_000_000),
                state,
                box16StateWagesCents: 19_000_000,
                box17StateWithheldCents: 900_000,
              })),
              partYearStates: [
                {
                  state: "NY",
                  residency: "part_year",
                  startDate: `${taxYear}-01-01`,
                  endDate: `${taxYear}-06-30`,
                  apportionmentRatio: 0.5,
                },
                {
                  state: "NJ",
                  residency: "part_year",
                  startDate: `${taxYear}-07-01`,
                  endDate: `${taxYear}-12-31`,
                  apportionmentRatio: 0.55,
                  otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: 2_000_000, actualOtherStateTaxPaidCents: paid }],
                },
              ],
            });
          const low = move(25_000);
          const high = move(50_000);
          expect(high.federal).toEqual(low.federal);
          expect(high.stateReturns).toHaveLength(2);
          for (const code of ["NJ", "NY"]) {
            const a = low.stateReturns!.find((s) => s.code === code)!;
            const b = high.stateReturns!.find((s) => s.code === code)!;
            expect(b.residency).toBe("part_year");
            expect(b.withholdingCents).toBe(900_000);
            expect(b.otherStateTaxCreditCents).toBe(code === "NJ" ? 50_000 : 0);
            expect(a.totalTaxCents - b.totalTaxCents).toBe(code === "NJ" ? 25_000 : 0);
            expect(b.refundCents - b.amountOwedCents).toBe(b.withholdingCents - b.totalTaxCents);
          }
        });
      });
    }
  }
}
