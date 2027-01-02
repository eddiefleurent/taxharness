import { sumSafeCents } from "./money.js";

export interface Form1040LineLabels {
  capitalGain: "7" | "7a";
  agi: "11" | "11a";
  deduction: "12" | "12e";
  nonItemizerCharitable: "12f" | null;
  scheduleOneA: "13a" | "13b";
  qbi: "13" | "13a" | "13b";
  schedule2Amt: "1" | "2";
  totalTax: "24" | "24c";
  otherPayments: "32" | "32c";
}

export function form1040LineLabels(taxYear: number): Form1040LineLabels {
  const is2025Plus = taxYear >= 2025;
  const is2026Plus = taxYear >= 2026;
  return {
    capitalGain: is2025Plus ? "7a" : "7",
    agi: is2025Plus ? "11a" : "11",
    deduction: is2025Plus ? "12e" : "12",
    nonItemizerCharitable: is2026Plus ? "12f" : null,
    scheduleOneA: is2026Plus ? "13a" : "13b",
    qbi: is2026Plus ? "13b" : is2025Plus ? "13a" : "13",
    schedule2Amt: taxYear >= 2024 ? "2" : "1",
    totalTax: is2026Plus ? "24c" : "24",
    otherPayments: is2026Plus ? "32c" : "32",
  };
}

interface Form1040LineAlias {
  readonly alias: string;
  readonly target: string;
  readonly note?: string;
}

function form1040LineAliases(taxYear: number): readonly Form1040LineAlias[] {
  const labels = form1040LineLabels(taxYear);
  const aliases: Form1040LineAlias[] = [];
  if (labels.capitalGain !== "7") aliases.push({ alias: "7", target: labels.capitalGain });
  if (labels.agi !== "11") {
    aliases.push({ alias: "11", target: labels.agi });
    aliases.push({
      alias: "11b",
      target: labels.agi,
      note: `Form 1040 line 11b repeats line ${labels.agi} (adjusted gross income) on page 2 for tax year ${taxYear}.`,
    });
  }
  if (labels.deduction !== "12") aliases.push({ alias: "12", target: labels.deduction });
  if (labels.totalTax !== "24") aliases.push({ alias: "24", target: labels.totalTax });
  if (labels.otherPayments !== "32") aliases.push({ alias: "32", target: labels.otherPayments });
  return aliases;
}

export function resolveForm1040LineAlias(taxYear: number, rawLine: string): Form1040LineAlias | undefined {
  const key = rawLine.trim().toLowerCase();
  return form1040LineAliases(taxYear).find((entry) => entry.alias === key);
}

export function form1040LineAliasesFor(taxYear: number, canonicalLine: string): readonly string[] {
  const key = canonicalLine.trim().toLowerCase();
  return form1040LineAliases(taxYear)
    .filter((entry) => entry.target.toLowerCase() === key)
    .map((entry) => entry.alias);
}

export function form1040CrossCheckAliases(taxYear: number, canonicalLine: string): readonly string[] {
  const direct = form1040LineAliasesFor(taxYear, canonicalLine);
  if (direct.length > 0) return direct;
  const key = canonicalLine.trim().toLowerCase();
  for (const futureYear of [2025, 2026]) {
    const future = form1040LineAliases(futureYear);
    const futureTarget = future.find((entry) => entry.alias === key)?.target;
    if (futureTarget) {
      return [futureTarget, ...future.filter((entry) => entry.target === futureTarget && entry.alias !== key).map((entry) => entry.alias)];
    }
  }
  return [];
}

export function form8962ExcessAptcRepaymentLine(taxYear: number): "27" | "29" {
  return taxYear >= 2026 ? "27" : "29";
}

export interface Schedule2LineLabels {
  readonly earlyDistAnd1099Q: "5" | "8";
  readonly excessAndRmd: "8" | "18";
  readonly niit: "6" | "12";
  readonly addlMedSe: "11";
  readonly addlMedWage: "11" | "17b";
  readonly hsaDistTax: "13c" | "17c";
  readonly hsaEligTax: "13d" | "17d";
  readonly form4137: "5" | "16a";
  readonly form8919: "6" | "16b";
  readonly scheduleH: "9" | "17a";
  readonly uncollectedFica: "13" | "17c";
}

export function schedule2LineLabels(taxYear: number): Schedule2LineLabels {
  const is2026Plus = taxYear >= 2026;
  return {
    earlyDistAnd1099Q: is2026Plus ? "5" : "8",
    excessAndRmd: is2026Plus ? "18" : "8",
    niit: is2026Plus ? "6" : "12",
    addlMedSe: "11",
    addlMedWage: is2026Plus ? "17b" : "11",
    hsaDistTax: is2026Plus ? "13c" : "17c",
    hsaEligTax: is2026Plus ? "13d" : "17d",
    form4137: is2026Plus ? "16a" : "5",
    form8919: is2026Plus ? "16b" : "6",
    scheduleH: is2026Plus ? "17a" : "9",
    uncollectedFica: is2026Plus ? "17c" : "13",
  };
}

export function schedule2AdditionalMedicareCents(f: {
  additionalMedicareTaxCents: number;
  additionalMedicareSeTaxCents?: number;
  additionalMedicareWageAndRrtaTaxCents?: number;
  seNetEarningsCents: number;
  wagesCents: number;
}): { seCents: number; wageCents: number } {
  const seCents = f.additionalMedicareSeTaxCents ?? (f.seNetEarningsCents > 0 && f.wagesCents === 0 ? f.additionalMedicareTaxCents : 0);
  const wageCents = f.additionalMedicareWageAndRrtaTaxCents ?? sumSafeCents([f.additionalMedicareTaxCents, -seCents]);
  return { seCents, wageCents };
}

export function canonicalFederalLineKey(taxYear: number, form: string, line: string): string {
  const normalized = line.trim().toLowerCase();
  if (form === "Form 1040") {
    const labels = form1040LineLabels(taxYear);
    if (normalized === labels.capitalGain) return "canonical:1040:capitalGain";
    if (normalized === labels.agi) return "canonical:1040:agi";
    if (normalized === labels.deduction) return "canonical:1040:deduction";
    if (normalized === labels.qbi) return "canonical:1040:qbi";
    if (normalized === labels.scheduleOneA) return "canonical:1040:scheduleOneA";
    if (normalized === labels.totalTax) return "canonical:1040:totalTax";
    if (normalized === labels.otherPayments) return "canonical:1040:otherPayments";
    return line;
  }
  if (form === "Form 8962") {
    if (normalized === form8962ExcessAptcRepaymentLine(taxYear)) return "canonical:8962:excessAptcRepayment";
    return line;
  }
  if (form === "Schedule 2") {
    const aptcLine = taxYear <= 2023 ? "2" : "1a";
    const amtLine = form1040LineLabels(taxYear).schedule2Amt;
    if (normalized === aptcLine) return "canonical:schedule2:excessAptcRepayment";
    if (normalized === amtLine) return "canonical:schedule2:amt";
    const labels = schedule2LineLabels(taxYear);
    if (normalized === labels.niit) return "canonical:schedule2:niit";
    if (normalized === labels.hsaDistTax) return "canonical:schedule2:hsaDistTax";
    if (normalized === labels.hsaEligTax) return "canonical:schedule2:hsaEligTax";
    if (normalized === labels.form4137) return "canonical:schedule2:form4137";
    if (normalized === labels.form8919) return "canonical:schedule2:form8919";
    if (normalized === labels.scheduleH) return "canonical:schedule2:scheduleH";
    if (normalized === labels.uncollectedFica) return "canonical:schedule2:uncollectedFica";
    return line;
  }
  return line;
}
