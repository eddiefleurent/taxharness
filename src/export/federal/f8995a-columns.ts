import { sumSafeCents } from "../../tax/core/money.js";
import { positive, type SupportingFieldWriter } from "./supporting-kit.js";

export interface Form8995AColumnData {
  name: string;
  isSstb: boolean;
  isAggregation: boolean;
  netQbiCents: number;
  w2WagesCents: number;
  ubiaCents: number;
}

interface Form8995APartOneRow {
  readonly name: string;
  readonly sstb: string;
  readonly aggregation: string;
  readonly tin: string;
  readonly patron: string;
}

interface Form8995APartTwoCol {
  readonly line2Qbi: string;
  readonly line3Tentative: string;
  readonly line4W2Wages: string;
  readonly line5FiftyPctWages: string;
  readonly line6TwentyFivePctWages: string;
  readonly line7Ubia: string;
  readonly line8TwoPointFivePctUbia: string;
  readonly line9WagePlusUbia: string;
  readonly line10GreaterLimit: string;
  readonly line11LimitedComponent: string;
  readonly line12PhasedIn: string;
  readonly line13BeforePatron: string;
  readonly line14PatronReduction: string;
  readonly line15QbiComponent: string;
}

interface Form8995APartThreeCol {
  readonly line17FromLine3: string;
  readonly line18FromLine10: string;
  readonly line19Difference: string;
  readonly line25Reduction: string;
  readonly line26AfterPhaseIn: string;
}

interface Form8995APhaseInFields {
  readonly line20TaxableIncomeBeforeQbi: string;
  readonly line21Threshold: string;
  readonly line22ExcessOverThreshold: string;
  readonly line23PhaseInRange: string;
  readonly line24PhaseInPercentage: string;
}

export function fillForm8995ACopyColumns(params: {
  out: SupportingFieldWriter;
  columns: readonly Form8995AColumnData[];
  partOneRow: (index: number) => Form8995APartOneRow;
  partTwoCol: (index: number) => Form8995APartTwoCol;
  partThreeCol: (index: number) => Form8995APartThreeCol;
  phaseInFields: Form8995APhaseInFields;
  applyRationalRate: (cents: number, num: bigint, den: bigint) => number;
  inPhaseIn: boolean;
  taxableIncomeBeforeQbi: number;
  thresholdCents: number;
  excessCents: number;
  phaseInRangeCents: number;
}): number {
  const {
    out,
    columns,
    partOneRow,
    partTwoCol,
    partThreeCol,
    phaseInFields,
    applyRationalRate,
    inPhaseIn,
    taxableIncomeBeforeQbi,
    thresholdCents,
    excessCents,
    phaseInRangeCents,
  } = params;

  let anyPhaseInUsed = false;
  let copyTotalCents = 0;

  columns.forEach((col, index) => {
    const partOne = partOneRow(index);
    const partTwo = partTwoCol(index);
    out.note(partOne.name, col.name);
    if (col.isSstb) out.check(partOne.sstb);
    if (col.isAggregation) out.check(partOne.aggregation);

    const line2 = positive(col.netQbiCents);
    const line3 = line2 > 0 ? applyRationalRate(line2, 1n, 5n) : 0;
    const line4 = col.w2WagesCents;
    const line5 = applyRationalRate(line4, 1n, 2n);
    const line6 = applyRationalRate(line4, 1n, 4n);
    const line7 = col.ubiaCents;
    const line8 = applyRationalRate(line7, 1n, 40n);
    const line9 = sumSafeCents([line6, line8]);
    const line10 = Math.max(line5, line9);
    const line11 = Math.min(line3, line10);

    let line12 = 0;
    if (inPhaseIn && line10 < line3) {
      anyPhaseInUsed = true;
      const partThree = partThreeCol(index);
      const line19 = sumSafeCents([line3, -line10]);
      const line25 = applyRationalRate(line19, BigInt(excessCents), BigInt(phaseInRangeCents));
      const line26 = sumSafeCents([line3, -line25]);
      out.amount(partThree.line17FromLine3, line3);
      out.amount(partThree.line18FromLine10, line10);
      out.amount(partThree.line19Difference, line19);
      out.amount(partThree.line25Reduction, line25);
      out.amount(partThree.line26AfterPhaseIn, line26);
      line12 = line26;
    }

    const line13 = Math.max(line11, line12);
    const line15 = line13;
    copyTotalCents = sumSafeCents([copyTotalCents, line15]);

    out.amount(partTwo.line2Qbi, line2);
    out.amount(partTwo.line3Tentative, line3);
    out.nonZero(partTwo.line4W2Wages, line4);
    out.nonZero(partTwo.line5FiftyPctWages, line5);
    out.nonZero(partTwo.line6TwentyFivePctWages, line6);
    out.nonZero(partTwo.line7Ubia, line7);
    out.nonZero(partTwo.line8TwoPointFivePctUbia, line8);
    out.nonZero(partTwo.line9WagePlusUbia, line9);
    out.amount(partTwo.line10GreaterLimit, line10);
    out.amount(partTwo.line11LimitedComponent, line11);
    out.nonZero(partTwo.line12PhasedIn, line12);
    out.amount(partTwo.line13BeforePatron, line13);
    out.amount(partTwo.line15QbiComponent, line15);
  });

  if (anyPhaseInUsed) {
    out.amount(phaseInFields.line20TaxableIncomeBeforeQbi, taxableIncomeBeforeQbi);
    out.amount(phaseInFields.line21Threshold, thresholdCents);
    out.amount(phaseInFields.line22ExcessOverThreshold, excessCents);
    out.amount(phaseInFields.line23PhaseInRange, phaseInRangeCents);
    out.note(phaseInFields.line24PhaseInPercentage, ((excessCents / phaseInRangeCents) * 100).toFixed(2));
  }

  return copyTotalCents;
}
