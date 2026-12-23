import type { TaxCalculationResult } from "./results.js";

type Federal = TaxCalculationResult["federal"];
type InternationalTransferLine = [form: string, line: string, label: string, amountCents: number];

const PERSON = { primary: "taxpayer", spouse: "spouse" } as const;

function form1116Lines(f: Federal): InternationalTransferLine[] {
  const activeBasket = (basket: typeof f.form1116) =>
    basket && (basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0) ? basket : undefined;
  const baskets = (
    [
      { basket: activeBasket(f.form1116), category: "Passive", prefix: "", noun: "passive" },
      { basket: activeBasket(f.form1116General), category: "General", prefix: "General ", noun: "general" },
      { basket: activeBasket(f.form1116ForeignBranch), category: "Foreign Branch", prefix: "Foreign branch ", noun: "foreign branch" },
      { basket: activeBasket(f.form1116Section951a), category: "Section 951A", prefix: "Section 951A ", noun: "section 951A" },
    ] as const
  ).filter((entry): entry is typeof entry & { basket: NonNullable<typeof f.form1116> } => entry.basket !== undefined);
  return baskets.flatMap(({ basket, category, prefix, noun }): InternationalTransferLine[] => {
    const form = baskets.length > 1 ? `Form 1116 (${category})` : "Form 1116";
    const lines: InternationalTransferLine[] = [
      [form, "17", `Net foreign source ${noun} taxable income`, basket.netForeignPassiveIncomeCents],
      [form, "21", `${prefix}foreign tax credit limitation`, basket.limitationCents],
      [form, "35 (Sch 3 L1)", `${prefix}foreign tax credit`, basket.allowedCreditCents],
    ];
    return basket.carryforwardOutCents > 0
      ? [...lines, [form, "Carryfwd", `${prefix}foreign tax credit carryforward`, basket.carryforwardOutCents]]
      : lines;
  });
}

function form2555Lines(f: Federal): InternationalTransferLine[] {
  const people = (f.form2555?.people ?? []).flatMap((p): InternationalTransferLine[] => {
    const form = `Form 2555 (${PERSON[p.owner]})`;
    const lines: InternationalTransferLine[] = [
      [form, "36", "Housing exclusion", p.housingExclusionCents],
      [form, "42", "Foreign earned income exclusion", p.foreignEarnedIncomeExclusionCents],
      [form, "45", "Exclusion after allocable deductions (Schedule 1, line 8d)", p.netExclusionCents],
      [form, "50", "Housing deduction (Schedule 1, line 24j)", p.housingDeductionCents],
      [form, "Carryfwd", "Housing deduction carried to next year", p.housingDeductionCarryforwardOutCents],
    ];
    return lines.filter(([, , , cents]) => cents !== 0);
  });
  const stack = f.form2555?.stackingCents ?? 0;
  return stack > 0 ? [...people, ["Form 2555 worksheet", "2c", "Excluded income that sets the tax rate", stack]] : people;
}

function foreignAssetLines(f: Federal): InternationalTransferLine[] {
  const r = f.foreignAssets;
  if (!r) return [];
  const lines: InternationalTransferLine[] = [];
  if (r.form8938.required)
    lines.push(
      ["Form 8938", "Year end", "Value of specified foreign financial assets at year end", r.form8938.yearEndValueCents],
      ["Form 8938", "Highest", "Highest value of specified foreign financial assets", r.form8938.maxValueCents],
    );
  if (r.fbar.primaryRequired)
    lines.push(["FinCEN 114 (taxpayer)", "Aggregate", "Highest total of foreign financial accounts", r.fbar.primaryAggregateMaxCents]);
  if (r.fbar.spouseRequired)
    lines.push(["FinCEN 114 (spouse)", "Aggregate", "Highest total of foreign financial accounts", r.fbar.spouseAggregateMaxCents]);
  return lines;
}

export function internationalTransferLines(f: Federal): InternationalTransferLine[] {
  return [...form1116Lines(f), ...form2555Lines(f), ...foreignAssetLines(f)];
}

const SOURCES: readonly [prefix: string, scope: string, source: string, citation: string][] = [
  ["Form 2555", "f2555", "input.foreignEarnedIncome", "Form 2555; IRC 911"],
  ["Form 8938", "f8938", "input.foreignAssets", "Form 8938; IRC 6038D"],
  ["FinCEN 114", "fbar", "input.foreignAssets", "FinCEN Form 114; 31 CFR 1010.350"],
];

export function internationalProvenanceLines(f: Federal) {
  return internationalTransferLines(f).flatMap(([form, line, label, amountCents], index) => {
    const match = SOURCES.find(([prefix]) => form.startsWith(prefix));
    if (!match) return [];
    const [, scope, source, citation] = match;
    return [{ form, line, label, amountCents, scope: `${scope}.${index}`, source, citation }];
  });
}
