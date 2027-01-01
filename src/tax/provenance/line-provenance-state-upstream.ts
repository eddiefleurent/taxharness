import type { Form2441Result } from "../core/form-2441.js";
import { form1040LineLabels, formatUsd, taxParamsFor } from "../core/index.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { StateReturnResult } from "../core/state-types.js";
import { mdDependentCareQualifyingPersons } from "../states/index.js";
import { includedW2Entries } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";

interface UpstreamRefs {
  printed: ReadonlyMap<string, string>;
  summary: ReadonlyMap<string, string>;
  federal?: ReadonlyMap<string, string> | undefined;
  federal2441?: Form2441Result | undefined;
}

interface UpstreamLine {
  from: string[];
  citation?: string;
  statement?: string;
}

interface Sources {
  t: LineTrace;
  input: TaxReturnInput;
  printed: (...keys: string[]) => string[];
  summary: (...keys: string[]) => string[];
  federal: (key: "agi" | "taxable" | "ssTaxable" | "eic" | "careCredit") => string[];
  federal2441: () => Form2441Result | undefined;
  status: () => string;
  residency: (code: string) => string;
  ssa: () => string[];
  pensions: () => string[];
  wages: () => string[];
  selfEmployment: () => string[];
  careExpenses: () => string[];
  scheduleA: () => string;
  dependents: () => string[];
  ga529: () => string[];
}

type Rule = (s: Sources) => UpstreamLine | string[];

const ga529Citation = (taxYear: number): string => `Form 500 Schedule 1 line ${taxYear >= 2026 ? 10 : 9}; O.C.G.A. § 48-7-27(a)(11.1)`;

const RULES: Partial<Record<StateReturnResult["code"], Readonly<Record<string, Rule>>>> = {
  CO: {
    "1": (s) => s.federal("taxable"),
    "2a": (s) => [...s.federal("ssTaxable"), ...s.federal("agi"), ...s.ssa()],
    "DR 0104AD 4/6": (s) => [...s.printed("2a"), ...s.pensions()],
    "DR 0104AD-SIT": (s) => [s.scheduleA()],
    "32b": (s) => [...s.federal("agi"), s.status()],
  },
  GA: {
    "8": (s) => s.federal("agi"),
    "S1 9": (s) => ({ from: s.ga529(), citation: ga529Citation(s.input.taxYear) }),
    "9": (s) => [...s.printed("S1 9", "MUNI-ADD", "PTET-EXCL")],
    "11": (s) => [s.status()],
    "12a": (s) => [s.scheduleA()],
    "12b": (s) => [...s.printed("12a"), s.scheduleA()],
    "12c": (s) => s.printed("12a", "12b"),
    "13": (s) => s.printed("10", "11", "12c"),
    "14": (s) => [...s.dependents(), s.status()],
    "16": (s) => s.printed("15c", "Sch 3 13"),
    "17": (s) => [...s.federal("agi"), ...s.dependents(), s.status()],
    "19": (s) => [...s.printed("12c"), s.status(), s.residency("GA")],
    "20": (s) => [...s.federal("careCredit"), ...s.dependents(), s.status()],
    "22": (s) => s.printed("16", "17", "19", "20"),
    "23": (s) => s.printed("16", "22"),
    "24": (s) => s.summary("withholding"),
    "28": (s) => s.summary("payments"),
    "29": (s) => s.summary("payments", "total-tax"),
    "30": (s) => s.summary("payments", "total-tax"),
  },
  MD: {
    "1": (s) => s.federal("agi"),
    "1b": (s) => [...s.wages(), ...s.selfEmployment()],
    "502SU hh": (s) => s.printed("502SU ab"),
    "9": (s) => {
      const enteredCents = s.input.dependentCareExpensesCents;
      const form2441 = s.federal2441();
      const persons = mdDependentCareQualifyingPersons(s.input);
      const capCents = persons >= 2 ? 600_000 : persons === 1 ? 300_000 : 0;
      const capLabel = formatUsd(capCents);
      const eligibleCents = form2441?.eligibleExpensesCents ?? enteredCents;
      const personsLabel = persons === 1 ? "1 qualifying person" : `${persons} qualifying persons`;
      const from = [
        ...s.careExpenses(),
        s.t.fact(
          "care-eligible",
          "Form 2441 eligible dependent care expenses",
          "federal.form2441.eligibleExpensesCents",
          eligibleCents,
          "Form 2441 line 6 eligible expenses after employer benefits, earned income, and federal limits",
        ),
        s.t.fact(
          "care-persons",
          personsLabel,
          s.input.dependentCareQualifyingPersons !== undefined
            ? "input.dependentCareQualifyingPersons"
            : "input.federalDependentCredits.dependents",
          undefined,
          `${personsLabel} for the Maryland dependent care subtraction (cap ${capLabel})`,
        ),
        s.t.fact(
          "care-cap",
          "Maryland dependent care subtraction cap",
          "Form 502 line 9",
          capCents,
          `Maximum subtraction is ${capLabel} for ${personsLabel}`,
        ),
      ];
      return {
        from,
        citation: "Form 502 line 9; Form 2441 line 6; Md. Code, Tax-Gen. § 10-208",
        statement: `Child and dependent care subtraction: lesser of Form 2441 eligible expenses (${formatUsd(eligibleCents)}) and the ${capLabel} cap for ${personsLabel}`,
      };
    },
    "10a": (s) => s.pensions(),
    "11": (s) => s.federal("ssTaxable"),
    "14": (s) => [...s.wages(), s.status()],
    "17 gross": (s) => [s.scheduleA()],
    "17c": (s) => [...s.printed("17 gross"), ...s.federal("agi")],
    "17": (s) => [...s.printed("17 gross", "17c"), s.status()],
    "19": (s) => [...s.federal("agi"), ...s.dependents(), s.status()],
    "21": (s) => s.printed("20"),
    "22": (s) => [...s.federal("eic"), ...s.printed("21")],
    "27": (s) => s.printed("21", "21b", "22", "23"),
    "28": (s) => ({
      from: [
        ...s.printed("20"),
        s.t.fact("md-county", "Maryland county of residence", "input.mdCounty", undefined, s.input.mdCounty ?? "county"),
      ],
      statement: "Local income tax: county rate applied to Maryland taxable income (line 20)",
    }),
    "41": (s) => s.summary("withholding"),
    "47": (s) => s.summary("total-tax", "payments"),
    "50": (s) => s.summary("payments", "total-tax"),
  },
};

export function hasExplicitLineage(code: StateReturnResult["code"]): boolean {
  return RULES[code] !== undefined;
}

function sourcesFor(t: LineTrace, input: TaxReturnInput, refs: UpstreamRefs): Sources {
  const pick = (map: ReadonlyMap<string, string> | undefined, keys: readonly string[]): string[] =>
    keys.flatMap((key) => {
      const id = map?.get(key);
      return id === undefined ? [] : [id];
    });
  const labels = form1040LineLabels(input.taxYear);
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const federalKeys = { agi: labels.agi, taxable: "15", ssTaxable: "6b", eic: "27a", careCredit: "Schedule 3::2" } as const;
  return {
    t,
    input,
    printed: (...keys) => pick(refs.printed, keys),
    summary: (...keys) => pick(refs.summary, keys),
    federal: (key) => pick(refs.federal, [federalKeys[key]]),
    federal2441: () => refs.federal2441,
    status: () =>
      t.fact("filing-status", "Filing status", "input.filingStatus", undefined, `${input.filingStatus}, tax year ${input.taxYear}`),
    residency: (code) =>
      input.partYearStates?.some((entry) => entry.state === code)
        ? t.fact("residency", "State residency entry", "input.partYearStates", undefined, code)
        : t.fact("residency", "Filing state", "input.state", undefined, code),
    ssa: () =>
      input.ssa1099s.flatMap((form, i) =>
        !joint && form.recipient === "spouse"
          ? []
          : [t.fact(`ssa.${i + 1}`, `SSA-1099 #${i + 1}`, `input.ssa1099s[${i}]`, form.box5NetBenefitsCents, "box 5 net benefits")],
      ),
    pensions: () =>
      input.form1099Rs.flatMap((form, i) =>
        !joint && form.owner === "spouse"
          ? []
          : [
              t.fact(
                `r.${i + 1}`,
                `1099-R #${i + 1}`,
                `input.form1099Rs[${i}]`,
                form.box2aTaxableAmountCents ?? form.box1GrossDistributionCents,
                "retirement distribution",
              ),
            ],
      ),
    wages: () =>
      includedW2Entries(input).map(({ w2, index }) =>
        t.fact(`w2.${index + 1}`, `W-2 #${index + 1}`, `input.w2s[${index}]`, w2.box1WagesCents, "box 1 wages"),
      ),
    selfEmployment: () => pick(refs.federal, ["Schedule C::31", "Schedule SE::13"]),
    careExpenses: () =>
      input.dependentCareExpensesCents > 0
        ? [t.fact("care-expenses", "Dependent care expenses", "input.dependentCareExpensesCents", input.dependentCareExpensesCents)]
        : [],
    scheduleA: () =>
      input.scheduleA
        ? t.fact("schedule-a", "Schedule A itemized deductions entered", "input.scheduleA")
        : t.fact("itemized", "Itemized deductions entered", "input.itemizedDeductionsCents", input.itemizedDeductionsCents),
    dependents: () => (input.federalDependentCredits ? [t.fact("dependents", "Dependents", "input.federalDependentCredits")] : []),
    ga529: () =>
      input.ga529Contributions?.length
        ? input.ga529Contributions.map((entry, i) =>
            t.fact(`ga529.${i + 1}`, `Path2College 529 contribution #${i + 1}`, `input.ga529Contributions[${i}]`, entry.amountCents),
          )
        : [t.fact("ga529", "Path2College 529 contributions", "input.ga529ContributionCents", input.ga529ContributionCents)],
  };
}

export function resolveUpstreamStateLine(
  t: LineTrace,
  input: TaxReturnInput,
  code: StateReturnResult["code"],
  lineKey: string,
  refs: UpstreamRefs,
): UpstreamLine | undefined {
  const rule = RULES[code]?.[lineKey];
  if (!rule) return undefined;
  const resolved = rule(sourcesFor(t, input, refs));
  const line = Array.isArray(resolved) ? { from: resolved } : resolved;
  return line.from.length > 0 ? line : undefined;
}
