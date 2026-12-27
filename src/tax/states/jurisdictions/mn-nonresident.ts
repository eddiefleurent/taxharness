import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { clampUnit, roundStateRatio, ZERO } from "../apportionment-ratio.js";
import { stateLines } from "../brackets.js";
import { MN_STANDARD_DEDUCTION_CENTS } from "../mn-tables.js";
import type { StateApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StateReturnLine } from "../types.js";
import { ownerEarnedCents, stateSourcedEarnedCents } from "./sourced-earned-income.js";

const RATIO_SCALE = 100_000n;

interface MnScheduleM1NrInputs {
  federal: StateFederalContext;
  columnAIncomeCents: number;
  taxableIncomeCents: number;
  incomeTaxCents: number;
  amtCents: number;
  surtaxCents: number;
  totalNiiCents: number;
  excessNiiCents: number;
  marriageCreditCents: number;
  workingFamilyCreditCents: number;
  dependentCareCreditCents: number;
  additionLines: readonly (readonly [string, string, number])[];
}

function dependentCareRatio(input: TaxReturnInput, federal: StateFederalContext, prorate: (cents: number) => number) {
  const totalCents = sumSafeCents([ownerEarnedCents(input, "primary", federal), ownerEarnedCents(input, "spouse", federal)]);
  if (totalCents <= 0) return ZERO;
  const minnesotaCents = sumSafeCents([
    stateSourcedEarnedCents(input, "MN", "primary", prorate, federal),
    stateSourcedEarnedCents(input, "MN", "spouse", prorate, federal),
  ]);
  return roundStateRatio(clampUnit({ num: BigInt(minnesotaCents), den: BigInt(totalCents) }), RATIO_SCALE);
}

function attributableNiiCents(input: TaxReturnInput, mn: MnScheduleM1NrInputs, mnSourceCents: number, math: LineMath): number {
  const outOfStateWagesCents = math.line(
    sumSafeCents(input.w2s.filter((w) => w.state.trim() !== "" && w.state.trim().toUpperCase() !== "MN").map((w) => w.box1WagesCents)),
  );
  const totalNonNiiCents = Math.max(0, sumSafeCents([mn.columnAIncomeCents, -mn.totalNiiCents]));
  const mnNonNiiCents = Math.max(0, sumSafeCents([totalNonNiiCents, -outOfStateWagesCents]));
  return Math.min(mn.totalNiiCents, Math.max(0, sumSafeCents([mnSourceCents, -mnNonNiiCents])));
}

export function mnScheduleM1Nr(input: TaxReturnInput, mn: MnScheduleM1NrInputs, math: LineMath): StateApportionment {
  const worldwideCents = Math.max(0, mn.columnAIncomeCents);
  return {
    worldwideIncomeCents: () => mn.columnAIncomeCents,
    ratioScale: RATIO_SCALE,
    calculate(entry: StateResidency, ratio) {
      const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
      const mnSourceCents =
        entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
          ? Math.max(0, math.line(entry.stateSourceIncomeCents))
          : prorate(worldwideCents);
      const belowMinimum = mnSourceCents < MN_STANDARD_DEDUCTION_CENTS[input.taxYear].single;
      const prorateTax = (amount: number) => (belowMinimum ? 0 : prorate(amount));
      const regularTaxCents = prorateTax(mn.incomeTaxCents);
      const amtCents = prorateTax(mn.amtCents);
      const mnNiiCents = belowMinimum ? 0 : attributableNiiCents(input, mn, mnSourceCents, math);
      const niiRatio =
        mn.totalNiiCents > 0 && mnNiiCents > 0
          ? roundStateRatio(clampUnit({ num: BigInt(mnNiiCents), den: BigInt(mn.totalNiiCents) }), RATIO_SCALE)
          : ZERO;
      const surtaxCents =
        mn.excessNiiCents > 0 && niiRatio.num > 0n ? math.applyRationalRate(mn.surtaxCents, niiRatio.num, niiRatio.den) : 0;
      const marriageCreditCents = prorateTax(mn.marriageCreditCents);
      const taxAfterMarriageCents = Math.max(0, sumSafeCents([regularTaxCents, amtCents, surtaxCents, -marriageCreditCents]));
      const careRatio = mn.dependentCareCreditCents > 0 ? dependentCareRatio(input, mn.federal, prorate) : ZERO;
      const refundableTotalCents = sumSafeCents([
        entry.residency === "part_year" ? prorate(mn.workingFamilyCreditCents) : 0,
        math.applyRationalRate(mn.dependentCareCreditCents, careRatio.num, careRatio.den),
      ]);
      const totalTaxCents = Math.max(0, sumSafeCents([taxAfterMarriageCents, -refundableTotalCents]));
      const refundableCreditsCents = Math.max(0, sumSafeCents([refundableTotalCents, -taxAfterMarriageCents]));
      const lines: StateReturnLine[] = stateLines([
        ...mn.additionLines,
        ["M1MA", "Minnesota marriage credit", marriageCreditCents],
        ["M1NR 26", "Federal modified adjusted gross income (Column A)", worldwideCents],
        ["M1NR 27", "Minnesota-source income (Column B)", mnSourceCents],
        [
          "M1NR 32",
          `Apportioned Minnesota regular income tax (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(5)})`,
          regularTaxCents,
        ],
        ...(amtCents > 0 ? [["M1MT", "Apportioned Minnesota alternative minimum tax", amtCents] as const] : []),
        ...(mn.excessNiiCents > 0
          ? [["M1NI 12", "Minnesota net investment income tax (1% on MN-allocable NII)", surtaxCents] as const]
          : []),
        ["M1 12", "Minnesota total income tax", totalTaxCents],
      ]);
      return {
        formName: "Minnesota Form M1 (Schedule M1NR)",
        taxableIncomeCents: prorateTax(mn.taxableIncomeCents),
        totalTaxCents,
        ostcEligibleTaxCents: taxAfterMarriageCents,
        ...(refundableCreditsCents > 0 ? { refundableCreditsCents } : {}),
        paymentLines: { withholding: "18", estimated: "19", refund: "24", owed: "23" },
        lines,
        ...(mn.excessNiiCents > 0 &&
          ratio.num > 0n && {
            warnings: [
              {
                code: "MN_NIIT_APPORTIONMENT_REVIEW" as const,
                message:
                  "Minnesota 1% net investment income tax is apportioned using MN-allocable NII / total NII on Schedule NIIT; verify Minnesota-sourced net investment income before filing.",
              },
            ],
          }),
      };
    },
  };
}
