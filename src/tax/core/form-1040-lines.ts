export interface Form1040LineLabels {
  capitalGain: "7" | "7a";
  agi: "11" | "11a";
  deduction: "12" | "12e";
  nonItemizerCharitable: "12f" | null;
  scheduleOneA: "13a" | "13b";
  qbi: "13" | "13a" | "13b";
  schedule2Amt: "1" | "2";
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
  };
}
