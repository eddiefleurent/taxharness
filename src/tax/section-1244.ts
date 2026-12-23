import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { businessInvestorParamsFor, nonJointFilingStatus, type ReturnTaxParams } from "./core/params.js";
import type { Section1244Input } from "./core/schemas.js";

interface Section1244EntryResult {
  description: string;
  term: "short" | "long";
  proceedsCents: number;
  costBasisCents: number;
  totalLossCents: number;
  ordinaryLossCents: number;
  excessCapitalLossCents: number;
}

export interface Section1244Result {
  statutoryOrdinaryCapCents: number;
  entries: Section1244EntryResult[];
  totalQualifiedLossCents: number;
  ordinaryLossAllowedCents: number;
  form4797OrdinaryLossCents: number;
  excessShortTermCapitalLossCents: number;
  excessLongTermCapitalLossCents: number;
  totalExcessCapitalLossCents: number;
  scheduleDShortTermLossCents: number;
  scheduleDLongTermLossCents: number;
}

interface Section1244Evaluation {
  result: Section1244Result;
  warnings: EngineWarning[];
}

export function calculateSection1244(
  input: Section1244Input | undefined,
  params: ReturnTaxParams,
  math: LineMath,
): Section1244Evaluation | undefined {
  if (!input || input.losses.length === 0) return undefined;

  const statutoryOrdinaryCapCents = businessInvestorParamsFor(params.taxYear).section1244CapCents[nonJointFilingStatus(params)];
  const prepared = input.losses.map((item, index) => {
    const proceedsCents = math.line(item.proceedsCents);
    const costBasisCents = math.line(item.costBasisCents);
    const totalLossCents = Math.max(0, sumSafeCents([costBasisCents, -proceedsCents]));
    return { index, description: item.description, term: item.term, proceedsCents, costBasisCents, totalLossCents };
  });

  const totalQualifiedLossCents = sumSafeCents(prepared.map((entry) => entry.totalLossCents));
  if (totalQualifiedLossCents <= 0) return undefined;

  const allocationOrder = [...prepared].sort(
    (a, b) =>
      (a.term === b.term ? 0 : a.term === "long" ? -1 : 1) ||
      (a.description < b.description ? -1 : a.description > b.description ? 1 : 0) ||
      b.totalLossCents - a.totalLossCents ||
      b.costBasisCents - a.costBasisCents ||
      a.proceedsCents - b.proceedsCents,
  );
  let remainingCapCents = statutoryOrdinaryCapCents;
  const ordinaryByIndex = new Map<number, number>();
  for (const item of allocationOrder) {
    const ordinaryLossCents = Math.min(item.totalLossCents, remainingCapCents);
    ordinaryByIndex.set(item.index, ordinaryLossCents);
    remainingCapCents = sumSafeCents([remainingCapCents, -ordinaryLossCents]);
  }

  const entries: Section1244EntryResult[] = prepared.map((item) => {
    const ordinaryLossCents = ordinaryByIndex.get(item.index) ?? 0;
    const excessCapitalLossCents = sumSafeCents([item.totalLossCents, -ordinaryLossCents]);
    return {
      description: item.description,
      term: item.term,
      proceedsCents: item.proceedsCents,
      costBasisCents: item.costBasisCents,
      totalLossCents: item.totalLossCents,
      ordinaryLossCents,
      excessCapitalLossCents,
    };
  });

  const ordinaryLossAllowedCents = sumSafeCents(entries.map((entry) => entry.ordinaryLossCents));
  const excessShortTermCapitalLossCents = sumSafeCents(
    entries.filter((entry) => entry.term === "short").map((entry) => entry.excessCapitalLossCents),
  );
  const excessLongTermCapitalLossCents = sumSafeCents(
    entries.filter((entry) => entry.term === "long").map((entry) => entry.excessCapitalLossCents),
  );
  const totalExcessCapitalLossCents = sumSafeCents([excessShortTermCapitalLossCents, excessLongTermCapitalLossCents]);

  const warnings: EngineWarning[] = [
    {
      code: "SECTION_1244_FORM_4797_ATTACHMENT",
      message: `Attach Form 4797, Part II for the ${formatUsd(ordinaryLossAllowedCents)} IRC 1244 small business stock ordinary loss included on Schedule 1, line 4, and retain the required Treas. Reg. 1.1244(e)-1 records.`,
    },
  ];

  return {
    result: {
      statutoryOrdinaryCapCents,
      entries,
      totalQualifiedLossCents,
      ordinaryLossAllowedCents,
      form4797OrdinaryLossCents: ordinaryLossAllowedCents === 0 ? 0 : -ordinaryLossAllowedCents,
      excessShortTermCapitalLossCents,
      excessLongTermCapitalLossCents,
      totalExcessCapitalLossCents,
      scheduleDShortTermLossCents: excessShortTermCapitalLossCents === 0 ? 0 : -excessShortTermCapitalLossCents,
      scheduleDLongTermLossCents: excessLongTermCapitalLossCents === 0 ? 0 : -excessLongTermCapitalLossCents,
    },
    warnings,
  };
}
