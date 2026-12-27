import { lotFormName } from "../core/capital-lot-withholding.js";
import { type Form2441Result, form2441ExclusionLimitCents } from "../core/form-2441.js";
import { type ElectiveDeferralsResult, SECTION_402G_BOX12_CODES } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { miscOwner, taxParamsFor } from "../core/params.js";
import { type CapitalLot, normalizeBox12Code, type TaxReturnInput } from "../core/schemas.js";
import { form1099MiscSeCents } from "../core/self-employment.js";
import type { TaxCalculationResult } from "../results.js";
import { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

const FORM = "Form 1040";
const SCOPE = "f1040";

export interface Ctx {
  input: TaxReturnInput;
  fed: TaxCalculationResult["federal"];
  final: Map<string, string>;
  chainedLots?: readonly CapitalLot[];
}

export const trace = (line: string, label: string): LineTrace => new LineTrace(SCOPE, FORM, line, label);
export const formTrace = (scope: string, form: string, line: string, label: string): LineTrace => new LineTrace(scope, form, line, label);

function spouseForcedItemizing(input: TaxReturnInput): boolean {
  return (
    taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).federal.spouseItemizingForcesItemized ===
      true && input.spouseItemizes === true
  );
}

export function line12ProvenanceInputs(
  t: LineTrace,
  input: TaxReturnInput,
  fed: TaxCalculationResult["federal"],
): { from: string[]; statement: string } {
  const forced = spouseForcedItemizing(input);
  const from = [
    t.fact("filing-status", "Filing status", "input.filingStatus", undefined, `${input.filingStatus}, tax year ${input.taxYear}`),
  ];
  if (forced) from.push(t.fact("spouse-itemizes", "Spouse itemizes", "input.spouseItemizes", undefined, "spouse itemizes deductions"));
  if (input.itemizedDeductionsCents > 0 || input.scheduleA) {
    const itemizedCents = fed.scheduleA?.itemizedDeductionsCents ?? input.itemizedDeductionsCents;
    const source = input.scheduleA && input.itemizedDeductionsCents === 0 ? "input.scheduleA" : "input.itemizedDeductionsCents / scheduleA";
    from.push(t.fact("itemized", "Itemized deductions entered", source, itemizedCents));
  } else if (!forced) {
    from.push(t.assume("no-itemized", "No itemized deductions provided -> $0", "Only the standard deduction is available", 0));
  }
  const statement =
    fed.deductionUsed === "itemized"
      ? forced
        ? "Filing MFS with a spouse who itemizes requires itemizing (standard deduction is $0)"
        : "Itemized deductions exceed the standard deduction"
      : "Standard deduction for the filing status";
  return { from, statement };
}

export function absentDocs(
  t: LineTrace,
  key: string,
  name: string,
  present: readonly string[],
  reason = "No such document was provided",
): string[] {
  return present.length === 0 ? [t.assume(`no-${key}`, `No ${name} provided -> $0`, reason, 0)] : [];
}

export function priorLine(final: ReadonlyMap<string, string>, line: string): string {
  const id = final.get(line);
  if (id === undefined) throw new Error(`Missing Form 1040 provenance for line ${line}`);
  return id;
}

export function finish(ctx: Ctx, t: LineTrace): LineProvenance {
  const built = t.build();
  const step = built.steps[built.steps.length - 1];
  if (step === undefined) throw new Error("Line provenance has no steps");
  if (built.form === "Form 1040") ctx.final.set(built.line, step.id);
  ctx.final.set(`${built.form}::${built.line}`, step.id);
  return built;
}

export const nonEmptyOr = (ids: readonly string[], fallback: string[]): string[] => (ids.length > 0 ? [...ids] : fallback);

interface W2Entry {
  w2: TaxReturnInput["w2s"][number];
  index: number;
}

export function includedW2Entries(input: TaxReturnInput): W2Entry[] {
  const { includesSpouseWages } = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  return input.w2s.flatMap((w2, index) => (!includesSpouseWages && w2.owner === "spouse" ? [] : [{ w2, index }]));
}

export function rrtaDocFacts(t: LineTrace, entries: readonly W2Entry[]): string[] {
  const facts = entries.flatMap(({ w2, index }) =>
    (w2.rrtaCompensationCents ?? 0) > 0
      ? [
          t.fact(
            `w2.${index + 1}.rrta`,
            `W-2 #${index + 1}`,
            `input.w2s[${index}].rrtaCompensationCents`,
            w2.rrtaCompensationCents,
            "RRTA compensation",
          ),
        ]
      : [],
  );
  return facts.length > 0
    ? facts
    : [t.assume("no-rrta", "No RRTA compensation provided -> $0", "No W-2 RRTA compensation was reported", 0)];
}

function includedOwnerEntries<T extends { owner?: string }>(docs: readonly T[], input: TaxReturnInput): Array<{ doc: T; index: number }> {
  const { includesSpouseWages } = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  return docs.flatMap((doc, index) => (!includesSpouseWages && doc.owner === "spouse" ? [] : [{ doc, index }]));
}

export function includedIntEntries(input: TaxReturnInput): Array<{ int: TaxReturnInput["form1099Ints"][number]; index: number }> {
  return includedOwnerEntries(input.form1099Ints, input).map(({ doc, index }) => ({ int: doc, index }));
}

export function includedDivEntries(input: TaxReturnInput): Array<{ div: TaxReturnInput["form1099Divs"][number]; index: number }> {
  return includedOwnerEntries(input.form1099Divs, input).map(({ doc, index }) => ({ div: doc, index }));
}

export function divDocFacts(
  t: LineTrace,
  box: string,
  entries: readonly { div: TaxReturnInput["form1099Divs"][number]; index: number }[],
  amount: (d: TaxReturnInput["form1099Divs"][number]) => number,
): string[] {
  return entries.map(({ div: f, index: i }) =>
    t.fact(`form1099Divs.${i + 1}`, `1099-DIV #${i + 1}`, `input.form1099Divs[${i}]`, amount(f), box),
  );
}

function includedW2s(input: TaxReturnInput): TaxReturnInput["w2s"] {
  return includedW2Entries(input).map((e) => e.w2);
}

export function w2DocFacts(
  t: LineTrace,
  box: string,
  entries: readonly W2Entry[],
  amount: (w: TaxReturnInput["w2s"][number]) => number,
): string[] {
  return entries.map(({ w2, index }) => t.fact(`w2.${index + 1}`, `W-2 #${index + 1}`, `input.w2s[${index}]`, amount(w2), box));
}

export function addTaxableDependentCare1z(
  t: LineTrace,
  input: TaxReturnInput,
  form2441: Form2441Result,
  amountCents: number,
): string | undefined {
  if (amountCents === 0) return undefined;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const f = {
    ...form2441,
    exclLimitCents: form2441ExclusionLimitCents(params, input.dependentCareMfsException),
    includesSpouse: params.includesSpouseWages,
  };
  const benefits: string[] = [];
  for (const { w2, index } of includedW2Entries(input)) {
    const box10 = w2.box10DependentCareBenefitsCents ?? 0;
    const inBox1 = w2.dependentCareBenefitsIncludedInBox1Cents ?? 0;
    const src = `input.w2s[${index}]`;
    const name = `W-2 #${index + 1}`;
    if (box10 > 0) benefits.push(t.fact(`w2.${index + 1}.box10`, name, src, box10, "box 10 dependent care benefits (Form 2441)"));
    if (inBox1 > 0 && box10 > 0)
      benefits.push(
        t.fact(
          `w2.${index + 1}.box10-in-box1`,
          `${name} (already in box 1)`,
          src,
          -Math.min(inBox1, box10),
          "dependent care benefits already included in box 1 reduce box 10 to the net taxable-candidate amount",
        ),
      );
  }
  if (input.employerDependentCareBenefitsCents > 0)
    benefits.push(
      t.fact(
        "employer-care-benefits",
        "Employer dependent care benefits",
        "input.employerDependentCareBenefitsCents",
        input.employerDependentCareBenefitsCents,
        "employer-provided dependent care benefits (Form 2441)",
      ),
    );
  const gross = t.step(
    "care-benefits",
    "2441.part3.benefits",
    "Form 2441 Part III",
    "Employer dependent care benefits are net W-2 box 10 (box 10 less amounts already in box 1) plus other employer benefits",
    benefits,
    f.employerDependentCareBenefitsCents,
  );
  const explicitPersons = input.dependentCareQualifyingPersons !== undefined;
  const limits = [
    t.fact(
      "care-expenses",
      "Qualifying dependent care expenses",
      "input.dependentCareExpensesCents",
      input.dependentCareExpensesCents,
      "qualifying expenses cap the excluded amount (Form 2441 Part III)",
    ),
    t.fact(
      "care-persons",
      explicitPersons ? `Qualifying persons: ${f.qualifyingPersons}` : `Qualifying persons derived from dependents: ${f.qualifyingPersons}`,
      explicitPersons ? "input.dependentCareQualifyingPersons" : "input.federalDependentCredits.dependents",
      undefined,
      "no qualifying person means no exclusion",
    ),
    t.fact(
      "care-statutory-cap",
      "Statutory exclusion cap for the filing status",
      "taxParams.federal.form2441",
      f.exclLimitCents,
      "statutory cap on excluded employer benefits (IRC §129)",
    ),
    t.fact(
      "care-earned-primary",
      "Primary earned income",
      "federal.form2441.primaryEarnedIncomeCents",
      f.primaryEarnedIncomeCents,
      "earned income limit (includes deemed income for student or disabled months)",
    ),
  ];
  if (f.includesSpouse)
    limits.push(
      t.fact(
        "care-earned-spouse",
        "Spouse earned income",
        "federal.form2441.spouseEarnedIncomeCents",
        f.spouseEarnedIncomeCents,
        "the smaller spouse's earned income limits the exclusion",
      ),
    );
  if (f.includesSpouse && input.dependentCarePrimaryStudentOrDisabledMonths > 0)
    limits.push(
      t.fact(
        "care-months-primary",
        `Primary student/disabled months: ${input.dependentCarePrimaryStudentOrDisabledMonths}`,
        "input.dependentCarePrimaryStudentOrDisabledMonths",
      ),
    );
  if (f.includesSpouse && input.dependentCareSpouseStudentOrDisabledMonths > 0)
    limits.push(
      t.fact(
        "care-months-spouse",
        `Spouse student/disabled months: ${input.dependentCareSpouseStudentOrDisabledMonths}`,
        "input.dependentCareSpouseStudentOrDisabledMonths",
      ),
    );
  const excluded = t.step(
    "care-excluded",
    "2441.part3.excluded",
    "Form 2441 Part III; IRC §129",
    "Excluded amount is the least of employer benefits, qualifying expenses, the statutory cap and the earned income limit, and is $0 with no qualifying person",
    [gross, ...limits],
    f.excludedEmployerBenefitsCents,
  );
  return t.step(
    "taxable-care",
    "1040.1e.form-2441-part3",
    "Form 1040 line 1e; Form 2441 Part III",
    "Taxable employer dependent care benefits: employer benefits less the excluded amount",
    [gross, excluded],
    amountCents,
  );
}

const SECTION_402G_SET: ReadonlySet<string> = new Set(SECTION_402G_BOX12_CODES);

export function addExcessDeferrals1z(
  t: LineTrace,
  input: TaxReturnInput,
  electiveDeferrals: ElectiveDeferralsResult,
  amountCents: number,
): string | undefined {
  if (amountCents === 0) return undefined;
  const facts: string[] = [];
  for (const { w2, index } of includedW2Entries(input)) {
    const entries = (w2.box12 ?? []).filter((e) => SECTION_402G_SET.has(normalizeBox12Code(e.code)) && e.amountCents > 0);
    if (entries.length === 0) continue;
    const total = sumSafeCents(entries.map((e) => e.amountCents));
    facts.push(
      t.fact(
        `w2.${index + 1}.box12-402g`,
        `W-2 #${index + 1}`,
        `input.w2s[${index}].box12`,
        total,
        "box 12 IRC §402(g) elective deferrals",
      ),
    );
  }
  const addLimitFact = (owner: "primary" | "spouse", result: NonNullable<ElectiveDeferralsResult["primary"]>): boolean => {
    const simpleBinding = result.simpleExcessCents > 0 && result.simpleExcessCents >= result.combinedExcessCents;
    const label = owner === "primary" ? "Primary" : "Spouse";
    if (simpleBinding) {
      facts.push(
        t.fact(
          `deferral-limit-${owner}`,
          `${label} IRC §408(p)(2)(E)/414(v) SIMPLE IRA limit`,
          `federal.electiveDeferrals.${owner}.simpleLimitCents`,
          result.simpleLimitCents,
          "annual SIMPLE IRA deferral cap including eligible catch-up",
        ),
      );
    } else {
      facts.push(
        t.fact(
          `deferral-limit-${owner}`,
          `${label} IRC §402(g)/414(v) limit`,
          `federal.electiveDeferrals.${owner}.combinedLimitCents`,
          result.combinedLimitCents,
          "annual elective deferral cap including eligible catch-up",
        ),
      );
    }
    return simpleBinding;
  };
  const simpleBindingOwners: boolean[] = [];
  if (electiveDeferrals.primary && electiveDeferrals.primary.taxableExcessAddBackCents > 0) {
    simpleBindingOwners.push(addLimitFact("primary", electiveDeferrals.primary));
  }
  if (electiveDeferrals.spouse && electiveDeferrals.spouse.taxableExcessAddBackCents > 0) {
    simpleBindingOwners.push(addLimitFact("spouse", electiveDeferrals.spouse));
  }
  const anySimpleBinding = simpleBindingOwners.some(Boolean);
  const allSimpleBinding = simpleBindingOwners.length > 0 && simpleBindingOwners.every(Boolean);
  const citation = allSimpleBinding
    ? "Form 1040 line 1h; IRC §408(p)(2)(E)"
    : anySimpleBinding
      ? "Form 1040 line 1h; IRC §402(g) and §408(p)(2)(E)"
      : "Form 1040 line 1h; IRC §402(g)";
  const statement = allSimpleBinding
    ? "Excess pre-tax SIMPLE IRA deferrals above the annual IRC §408(p)(2)(E)/414(v) limit"
    : anySimpleBinding
      ? "Excess pre-tax elective deferrals above the applicable annual IRC §402(g)/414(v) or §408(p)(2)(E)/414(v) limit"
      : "Excess pre-tax elective deferrals above the annual IRC §402(g)/414(v) limit";
  return t.step("excess-deferrals", "1040.1h.excess-402g", citation, statement, facts, amountCents);
}

export function infoReturnWithholdingFacts(t: LineTrace, input: TaxReturnInput): string[] {
  const factFor = <T extends { owner: "primary" | "spouse"; box4FederalWithholdingCents: number }>(
    docs: readonly T[],
    key: string,
    label: string,
  ): string[] =>
    includedOwnerEntries(docs, input).map(({ doc, index }) =>
      t.fact(
        `${key}.${index + 1}`,
        `${label} #${index + 1}`,
        `input.${key === "g" ? "form1099Gs" : key === "k" ? "form1099Ks" : "formW2Gs"}[${index}]`,
        doc.box4FederalWithholdingCents,
        "box 4 federal tax withheld",
      ),
    );
  return [
    ...factFor(input.form1099Gs, "g", "1099-G"),
    ...factFor(input.form1099Ks, "k", "1099-K"),
    ...factFor(input.formW2Gs, "w2g", "W-2G"),
    ...includedOwnerEntries(input.capitalLots, input).flatMap(({ doc, index }) => {
      const cents = doc.box4FedWithheldCents ?? 0;
      if (cents === 0) return [];
      const label = `${lotFormName(doc)} lot #${index + 1}`;
      return [t.fact(`lot.${index + 1}`, label, `input.capitalLots[${index}]`, cents, "box 4 federal tax withheld")];
    }),
  ];
}

export function seSlipFacts(t: LineTrace, input: TaxReturnInput, joint: boolean): string[] {
  const necs = input.form1099Necs.flatMap((f, i) =>
    !joint && f.owner === "spouse"
      ? []
      : [t.fact(`form1099Necs.${i + 1}`, `1099-NEC #${i + 1}`, `input.form1099Necs[${i}]`, f.box1NonemployeeCompensationCents, "box 1")],
  );
  const miscs = input.form1099Miscs.flatMap((f, i) => {
    const seCents = form1099MiscSeCents(f);
    if ((!joint && miscOwner(f, input) === "spouse") || seCents === 0) return [];
    const boxes = [
      ...(f.box5FishingBoatProceedsCents > 0 ? ["box 5"] : []),
      ...(f.box6MedicalHealthCarePaymentsCents > 0 && f.box6SubjectToSeTax !== false ? ["box 6"] : []),
      ...(f.subjectToSeTax ? ["SE boxes"] : []),
    ].join(", ");
    return [t.fact(`form1099Miscs.${i + 1}`, `1099-MISC #${i + 1}`, `input.form1099Miscs[${i}]`, seCents, boxes || "SE income")];
  });
  return [...necs, ...miscs];
}

export function w2Withheld(ctx: Ctx): number {
  const { line } = makeLineMath(ctx.fed.roundingMode);
  return line(sumSafeCents(includedW2s(ctx.input).map((w) => w.box2FedWithheldCents)));
}
