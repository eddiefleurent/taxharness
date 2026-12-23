import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Form4137Input, Form8919Input, TaxReturnInput } from "./core/schemas.js";
import type { Form4137Employer, Form8919Employer } from "./core/schemas-forms.js";

type Tips8919Owner = "primary" | "spouse";

interface Form4137OwnerResult {
  owner: Tips8919Owner;
  line1CashTipsReceivedCents: number;
  line2TipsReportedToEmployerCents: number;
  line3UnreportedTipsCents: number;
  line4TotalTipsCents: number;
  line5TipsUnder20MonthlyCents: number;
  line6MedicareTaxableTipsCents: number;
  line7SocialSecurityWageBaseCents: number;
  line8SsWagesAndTipsBeforeCents: number;
  line9RemainingSocialSecurityWageBaseCents: number;
  line10SsTaxableTipsCents: number;
  line11SsTaxCents: number;
  line12MedicareTaxCents: number;
  line13TotalTaxCents: number;
  unreportedTipsIncomeCents: number;
}

export interface Form4137Result {
  owners: Form4137OwnerResult[];
  schedule2Line5Cents: number;
  totalTaxCents: number;
  ssTaxCents: number;
  medicareTaxCents: number;
  medicareTaxableTipsCents: number;
  unreportedTipsIncomeCents: number;
}

interface Form8919EntryResult {
  employerName?: string;
  reasonCode: "A" | "C" | "G" | "H";
  totalWagesCents: number;
  owner: Tips8919Owner;
}

interface Form8919OwnerResult {
  owner: Tips8919Owner;
  line6TotalWagesCents: number;
  line7SocialSecurityWageBaseCents: number;
  line8SsWagesAndTipsBeforeCents: number;
  line9RemainingSocialSecurityWageBaseCents: number;
  line10SsTaxableWagesCents: number;
  line11SsTaxCents: number;
  line12MedicareTaxCents: number;
  line13TotalTaxCents: number;
  wagesIncomeCents: number;
}

export interface Form8919Result {
  owners: Form8919OwnerResult[];
  entries: Form8919EntryResult[];
  schedule2Line6Cents: number;
  totalTaxCents: number;
  ssTaxCents: number;
  medicareTaxCents: number;
  totalWagesCents: number;
  ssTaxableWagesCents: number;
}

const ownerOf = (owner: string | undefined): Tips8919Owner => (owner === "spouse" ? "spouse" : "primary");

function form4137EmployersFor(form: Form4137Input, owner: Tips8919Owner): Form4137Employer[] {
  const fromArray = (form.employers ?? []).filter((e) => ownerOf(e.owner) === owner);
  const singleton: Form4137Employer | undefined =
    sumSafeCents([form.cashTipsReceivedCents, form.tipsReportedToEmployerCents, form.tipsUnder20MonthlyCents, form.allocatedTipsCents]) >
      0 && ownerOf(form.owner) === owner
      ? {
          employerName: form.employerName,
          owner,
          cashTipsReceivedCents: form.cashTipsReceivedCents,
          tipsReportedToEmployerCents: form.tipsReportedToEmployerCents,
          tipsUnder20MonthlyCents: form.tipsUnder20MonthlyCents,
          allocatedTipsCents: form.allocatedTipsCents,
        }
      : undefined;
  return singleton ? [...fromArray, singleton] : fromArray;
}

function form8919EmployersFor(form: Form8919Input, owner: Tips8919Owner): Form8919Employer[] {
  const fromArrays = ((form.employers?.length ? form.employers : form.entries) ?? []).filter((e) => ownerOf(e.owner) === owner);
  const singleton: Form8919Employer | undefined =
    form.totalWagesCents !== undefined && form.reasonCode !== undefined && ownerOf(form.owner) === owner
      ? { employerName: form.employerName, reasonCode: form.reasonCode, totalWagesCents: form.totalWagesCents, owner }
      : undefined;
  return singleton ? [...fromArrays, singleton] : fromArrays;
}

function ownersPresent(input: TaxReturnInput, params: ReturnTaxParams): Tips8919Owner[] {
  if (!params.includesSpouseWages) return ["primary"];
  const hasSpouse =
    (input.form4137?.employers ?? []).some((e) => ownerOf(e.owner) === "spouse") ||
    ownerOf(input.form4137?.owner) === "spouse" ||
    (input.form8919?.employers ?? []).some((e) => ownerOf(e.owner) === "spouse") ||
    (input.form8919?.entries ?? []).some((e) => ownerOf(e.owner) === "spouse") ||
    ownerOf(input.form8919?.owner) === "spouse";
  return hasSpouse ? ["primary", "spouse"] : ["primary"];
}

export function tips8919IncomeCents(input: TaxReturnInput, params: ReturnTaxParams, math: LineMath): number {
  const { line } = math;
  const parts: number[] = [];
  for (const owner of ownersPresent(input, params)) {
    if (input.form4137) {
      const employers = form4137EmployersFor(input.form4137, owner);
      const cash = line(sumSafeCents(employers.map((e) => e.cashTipsReceivedCents)));
      const reported = line(sumSafeCents(employers.map((e) => e.tipsReportedToEmployerCents)));
      const allocated = line(sumSafeCents(employers.map((e) => e.allocatedTipsCents)));
      parts.push(line(sumSafeCents([Math.max(0, sumSafeCents([cash, -reported])), allocated])));
    }
    if (input.form8919) {
      parts.push(line(sumSafeCents(form8919EmployersFor(input.form8919, owner).map((e) => e.totalWagesCents))));
    }
  }
  return line(sumSafeCents(parts));
}

export function calculateForms4137And8919(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
): { form4137?: Form4137Result; form8919?: Form8919Result } {
  if (!input.form4137 && !input.form8919) return {};
  const { line, applyRationalRate } = math;
  const wageBaseCents = line(params.federal.oasdiWageBaseCents);
  const owners4137: Form4137OwnerResult[] = [];
  const owners8919: Form8919OwnerResult[] = [];
  const entries8919: Form8919EntryResult[] = [];
  for (const owner of ownersPresent(input, params)) {
    const w2ForOwner = input.w2s.filter((w) => (w.owner === "spouse" ? "spouse" : "primary") === owner);
    const w2SsWagesCents = line(sumSafeCents(w2ForOwner.map((w) => w.box3SsWagesCents)));
    const w2Box7Cents = line(sumSafeCents(w2ForOwner.map((w) => w.box7SocialSecurityTipsCents ?? 0)));
    const w2RrtaCents = line(sumSafeCents(w2ForOwner.map((w) => w.rrtaCompensationCents ?? 0)));
    const w2SsBaseCents = line(sumSafeCents([w2SsWagesCents, w2Box7Cents, w2RrtaCents]));
    const employers4137 = input.form4137 ? form4137EmployersFor(input.form4137, owner) : [];
    const line1 = line(sumSafeCents(employers4137.map((e) => e.cashTipsReceivedCents)));
    const line2 = line(sumSafeCents(employers4137.map((e) => e.tipsReportedToEmployerCents)));
    const line3 = Math.max(0, sumSafeCents([line1, -line2]));
    const allocated = line(sumSafeCents(employers4137.map((e) => e.allocatedTipsCents)));
    const line4 = line(sumSafeCents([line3, allocated]));
    const line5 = line(sumSafeCents(employers4137.map((e) => e.tipsUnder20MonthlyCents)));
    const line6 = Math.max(0, sumSafeCents([line4, -line5]));
    const employers8919 = input.form8919 ? form8919EmployersFor(input.form8919, owner) : [];
    const wages8919Line6 = line(sumSafeCents(employers8919.map((e) => e.totalWagesCents)));
    const line8of4137 = w2SsBaseCents;
    const line9of4137 = Math.max(0, sumSafeCents([wageBaseCents, -line8of4137]));
    const line10of4137 = input.form4137 ? Math.min(line6, line9of4137) : 0;
    const line11of4137 = applyRationalRate(line10of4137, 62n, 1000n);
    const line12of4137 = applyRationalRate(line6, 145n, 10000n);
    if (input.form4137) {
      owners4137.push({
        owner,
        line1CashTipsReceivedCents: line1,
        line2TipsReportedToEmployerCents: line2,
        line3UnreportedTipsCents: line3,
        line4TotalTipsCents: line4,
        line5TipsUnder20MonthlyCents: line5,
        line6MedicareTaxableTipsCents: line6,
        line7SocialSecurityWageBaseCents: wageBaseCents,
        line8SsWagesAndTipsBeforeCents: line8of4137,
        line9RemainingSocialSecurityWageBaseCents: line9of4137,
        line10SsTaxableTipsCents: line10of4137,
        line11SsTaxCents: line11of4137,
        line12MedicareTaxCents: line12of4137,
        line13TotalTaxCents: sumSafeCents([line11of4137, line12of4137]),
        unreportedTipsIncomeCents: line4,
      });
    }
    const line8of8919 = line(sumSafeCents([w2SsBaseCents, line10of4137]));
    const line9of8919 = Math.max(0, sumSafeCents([wageBaseCents, -line8of8919]));
    const line10of8919 = input.form8919 ? Math.min(wages8919Line6, line9of8919) : 0;
    const line11of8919 = applyRationalRate(line10of8919, 62n, 1000n);
    const line12of8919 = applyRationalRate(wages8919Line6, 145n, 10000n);
    if (input.form8919) {
      owners8919.push({
        owner,
        line6TotalWagesCents: wages8919Line6,
        line7SocialSecurityWageBaseCents: wageBaseCents,
        line8SsWagesAndTipsBeforeCents: line8of8919,
        line9RemainingSocialSecurityWageBaseCents: line9of8919,
        line10SsTaxableWagesCents: line10of8919,
        line11SsTaxCents: line11of8919,
        line12MedicareTaxCents: line12of8919,
        line13TotalTaxCents: sumSafeCents([line11of8919, line12of8919]),
        wagesIncomeCents: wages8919Line6,
      });
      for (const e of employers8919) {
        entries8919.push({
          ...(e.employerName ? { employerName: e.employerName } : {}),
          reasonCode: e.reasonCode,
          totalWagesCents: line(e.totalWagesCents),
          owner,
        });
      }
    }
  }
  const form4137: Form4137Result | undefined = input.form4137
    ? {
        owners: owners4137,
        schedule2Line5Cents: line(sumSafeCents(owners4137.map((o) => o.line13TotalTaxCents))),
        totalTaxCents: line(sumSafeCents(owners4137.map((o) => o.line13TotalTaxCents))),
        ssTaxCents: line(sumSafeCents(owners4137.map((o) => o.line11SsTaxCents))),
        medicareTaxCents: line(sumSafeCents(owners4137.map((o) => o.line12MedicareTaxCents))),
        medicareTaxableTipsCents: line(sumSafeCents(owners4137.map((o) => o.line6MedicareTaxableTipsCents))),
        unreportedTipsIncomeCents: line(sumSafeCents(owners4137.map((o) => o.unreportedTipsIncomeCents))),
      }
    : undefined;
  const form8919: Form8919Result | undefined = input.form8919
    ? {
        owners: owners8919,
        entries: entries8919,
        schedule2Line6Cents: line(sumSafeCents(owners8919.map((o) => o.line13TotalTaxCents))),
        totalTaxCents: line(sumSafeCents(owners8919.map((o) => o.line13TotalTaxCents))),
        ssTaxCents: line(sumSafeCents(owners8919.map((o) => o.line11SsTaxCents))),
        medicareTaxCents: line(sumSafeCents(owners8919.map((o) => o.line12MedicareTaxCents))),
        totalWagesCents: line(sumSafeCents(owners8919.map((o) => o.line6TotalWagesCents))),
        ssTaxableWagesCents: line(sumSafeCents(owners8919.map((o) => o.line10SsTaxableWagesCents))),
      }
    : undefined;
  return { ...(form4137 && { form4137 }), ...(form8919 && { form8919 }) };
}

export function ssTaxableTipsAndWagesByOwner(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
): Record<Tips8919Owner, number> {
  const { form4137, form8919 } = calculateForms4137And8919(input, params, math);
  const byOwner: Record<Tips8919Owner, number> = { primary: 0, spouse: 0 };
  for (const o of form4137?.owners ?? []) byOwner[o.owner] = sumSafeCents([byOwner[o.owner], o.line10SsTaxableTipsCents]);
  for (const o of form8919?.owners ?? []) byOwner[o.owner] = sumSafeCents([byOwner[o.owner], o.line10SsTaxableWagesCents]);
  return byOwner;
}
