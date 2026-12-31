import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { clampUnit, roundStateRatio, ZERO } from "../apportionment-ratio.js";
import { stateLines } from "../brackets.js";
import { isMnDependentFiler, isMnRentersTaxYear, MN_STANDARD_DEDUCTION_CENTS, mnSpouseEarnedCents } from "../mn-tables.js";
import type { StateApportionment } from "../part-year-methods.js";
import type { StateReturnLine } from "../types.js";
import { mnRentersCreditCents } from "./mn-credits.js";

const RATIO_SCALE = 100_000n;

interface MnScheduleM1NrInputs {
  federalAgiCents: number;
  columnAIncomeCents: number;
  studentLoanInterestCents: number;
  taxableIncomeCents: number;
  incomeTaxCents: number;
  amtCents: number;
  surtaxCents: number;
  totalNiiCents: number;
  excessNiiCents: number;
  marriageCreditCents: number;
  workingFamilyCreditCents: number;
  dependentCareCreditCents: number;
  rentersAdditionsCents: number;
  additionLines: readonly (readonly [string, string, number])[];
  formM1: { deductionCents: number; stateRefundCents: number; subtractionsCents: number };
}

const w2State = (w2: TaxReturnInput["w2s"][number]): string => w2.state.trim().toUpperCase();

function dependentCareRatio(input: TaxReturnInput, prorate: (cents: number) => number) {
  const totalCents = sumSafeCents([mnSpouseEarnedCents(input, "primary"), mnSpouseEarnedCents(input, "spouse")]);
  if (totalCents <= 0) return ZERO;
  const placedW2s = input.w2s.filter((w2) => w2State(w2) !== "");
  const minnesotaWagesCents = sumSafeCents(
    placedW2s.filter((w2) => w2State(w2) === "MN").map((w2) => (w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents)),
  );
  const unplacedCents = sumSafeCents([totalCents, ...placedW2s.map((w2) => -w2.box1WagesCents)]);
  const minnesotaCents = sumSafeCents([minnesotaWagesCents, prorate(Math.max(0, unplacedCents))]);
  return roundStateRatio(clampUnit({ num: BigInt(minnesotaCents), den: BigInt(totalCents) }), RATIO_SCALE);
}

function attributableNiiCents(
  input: TaxReturnInput,
  columnAIncomeCents: number,
  totalNiiCents: number,
  mnSourceCents: number,
  math: LineMath,
): number {
  const outOfStateWagesCents = math.line(
    sumSafeCents(input.w2s.filter((w2) => !["", "MN"].includes(w2State(w2))).map((w2) => w2.box1WagesCents)),
  );
  const totalNonNiiCents = Math.max(0, sumSafeCents([columnAIncomeCents, -totalNiiCents]));
  const mnNonNiiCents = Math.max(0, sumSafeCents([totalNonNiiCents, -outOfStateWagesCents]));
  return Math.min(totalNiiCents, Math.max(0, sumSafeCents([mnSourceCents, -mnNonNiiCents])));
}

export function mnScheduleM1Nr(input: TaxReturnInput, mn: MnScheduleM1NrInputs, math: LineMath): StateApportionment {
  const columnAIncomeCents = (entry: StateResidency) =>
    sumSafeCents([mn.columnAIncomeCents, entry.residency === "nonresident" ? mn.studentLoanInterestCents : 0]);
  return {
    worldwideIncomeCents: columnAIncomeCents,
    ratioScale: RATIO_SCALE,
    calculate(entry: StateResidency, ratio) {
      const worldwideCents = Math.max(0, columnAIncomeCents(entry));
      const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
      const mnSourceCents =
        entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
          ? Math.max(0, math.line(entry.stateSourceIncomeCents))
          : prorate(worldwideCents);
      const belowMinimum = mnSourceCents < MN_STANDARD_DEDUCTION_CENTS[input.taxYear].single;
      const prorateTax = (amount: number) => (belowMinimum ? 0 : prorate(amount));
      const regularTaxCents = prorateTax(mn.incomeTaxCents);
      const amtCents = prorateTax(mn.amtCents);
      const mnNiiCents = belowMinimum ? 0 : attributableNiiCents(input, worldwideCents, mn.totalNiiCents, mnSourceCents, math);
      const niiRatio =
        mn.totalNiiCents > 0 && mnNiiCents > 0
          ? roundStateRatio(clampUnit({ num: BigInt(mnNiiCents), den: BigInt(mn.totalNiiCents) }), RATIO_SCALE)
          : ZERO;
      const surtaxCents =
        mn.excessNiiCents > 0 && niiRatio.num > 0n ? math.applyRationalRate(mn.surtaxCents, niiRatio.num, niiRatio.den) : 0;
      const marriageCreditCents = prorateTax(mn.marriageCreditCents);
      const taxAfterMarriageCents = Math.max(0, sumSafeCents([regularTaxCents, amtCents, surtaxCents, -marriageCreditCents]));
      const careRatio = mn.dependentCareCreditCents > 0 ? dependentCareRatio(input, prorate) : ZERO;
      const residentPeriodAgiCents =
        entry.stateSourceFederalAgiCents !== undefined
          ? math.line(entry.stateSourceFederalAgiCents)
          : entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
            ? math.line(entry.stateSourceIncomeCents)
            : prorate(mn.federalAgiCents);
      const residentPeriodAdditionsCents = prorate(mn.rentersAdditionsCents);
      const rentersCreditCents =
        entry.residency === "part_year" ? mnRentersCreditCents(input, residentPeriodAgiCents, math, residentPeriodAdditionsCents) : 0;
      const partYearRentersAdditionsWarning =
        entry.residency === "part_year" &&
        isMnRentersTaxYear(input.taxYear) &&
        !isMnDependentFiler(input) &&
        math.line(input.mnRentPaidCents ?? 0) > 0 &&
        mn.rentersAdditionsCents > 0;
      const refundableTotalCents = sumSafeCents([
        entry.residency === "part_year" ? prorate(mn.workingFamilyCreditCents) : 0,
        math.applyRationalRate(mn.dependentCareCreditCents, careRatio.num, careRatio.den),
        rentersCreditCents,
      ]);
      const totalTaxCents = Math.max(0, sumSafeCents([taxAfterMarriageCents, -refundableTotalCents]));
      const refundableCreditsCents = Math.max(0, sumSafeCents([refundableTotalCents, -taxAfterMarriageCents]));
      const absorbedRefundableCreditsCents = Math.min(taxAfterMarriageCents, refundableTotalCents);
      const lines: StateReturnLine[] = stateLines([
        ...mn.additionLines,
        ["M1 4", "Full-year Minnesota deduction (Form M1 line 4)", mn.formM1.deductionCents],
        ...(mn.formM1.stateRefundCents > 0
          ? [["M1 6", "State income tax refund (Form M1 line 6)", mn.formM1.stateRefundCents] as const]
          : []),
        ...(mn.formM1.subtractionsCents > 0
          ? [["M1 7", "Full-year Minnesota subtractions (Form M1 line 7)", mn.formM1.subtractionsCents] as const]
          : []),
        ["M1 9", "Full-year Minnesota taxable income (Form M1 line 9)", mn.taxableIncomeCents],
        ["M1 10", "Full-year Minnesota tax (Form M1 line 10)", mn.incomeTaxCents],
        ...(mn.amtCents > 0 ? [["M1 11", "Full-year Minnesota alternative minimum tax (Form M1 line 11)", mn.amtCents] as const] : []),
        ["M1MA", "Minnesota marriage credit", marriageCreditCents],
        ["M1NR 26", "Federal modified adjusted gross income (Column A)", worldwideCents],
        ["M1NR 27", "Minnesota-source income (Column B)", mnSourceCents],
        [
          "M1NR 28",
          belowMinimum ? "Minnesota income below the filing minimum (enter 0)" : "Minnesota income (Column B)",
          belowMinimum ? 0 : Math.min(worldwideCents, mnSourceCents),
        ],
        [
          "M1NR 32",
          `Apportioned Minnesota regular income tax (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(5)})`,
          regularTaxCents,
        ],
        ...(amtCents > 0 ? [["M1MT", "Apportioned Minnesota alternative minimum tax", amtCents] as const] : []),
        ...(mn.excessNiiCents > 0
          ? [["M1NI 12", "Minnesota net investment income tax (1% on MN-allocable NII)", surtaxCents] as const]
          : []),
        ...(rentersCreditCents > 0 ? [["M1RENT", "Minnesota renter's credit (Schedule M1RENT)", rentersCreditCents] as const] : []),
        ...(refundableTotalCents > 0 ? [["22", "Minnesota refundable credits (Schedule M1REF)", refundableTotalCents] as const] : []),
        ["M1 12", "Minnesota total income tax", totalTaxCents],
      ]);
      const warnings: EngineWarning[] = [
        ...(mn.excessNiiCents > 0 && ratio.num > 0n
          ? [
              {
                code: "MN_NIIT_APPORTIONMENT_REVIEW" as const,
                message:
                  "Minnesota 1% net investment income tax is apportioned using MN-allocable NII / total NII on Schedule NIIT; verify Minnesota-sourced net investment income before filing.",
              },
            ]
          : []),
        ...(partYearRentersAdditionsWarning
          ? [
              {
                code: "MN_RENTERS_PART_YEAR_ADDITIONS_REVIEW" as const,
                message:
                  "Minnesota part-year Schedule M1RENT household income additions (Lines 2–5) were prorated using the Minnesota residency ratio; verify actual resident-period nontaxable Social Security, retirement deferrals/deductions, and tax-exempt interest on Schedule M1RENT.",
              },
            ]
          : []),
      ];
      return {
        formName: "Minnesota Form M1 (Schedule M1NR)",
        taxableIncomeCents: prorateTax(mn.taxableIncomeCents),
        totalTaxCents,
        ostcEligibleTaxCents: taxAfterMarriageCents,
        ...(absorbedRefundableCreditsCents > 0 ? { absorbedRefundableCreditsCents } : {}),
        ...(refundableCreditsCents > 0 ? { refundableCreditsCents } : {}),
        paymentLines: { withholding: "20", estimated: "21", refund: "24", owed: "26" },
        lines,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  };
}
