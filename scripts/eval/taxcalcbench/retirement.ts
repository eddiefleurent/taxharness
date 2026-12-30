import type { Form1099R, Form8606Input, TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import type { Fields } from "./fields.js";
import type { hsaDistributionHints } from "./hsa.js";

type Owner = "primary" | "spouse";

interface RowHint {
  owner: Owner;
  rothConversionCents: number;
  disabilityBeforeMinimumRetirementAge: boolean;
}

export interface RetirementHints {
  hsaDistributions?: ReturnType<typeof hsaDistributionHints>;
  rows: RowHint[];
  distributionBudgetCents: Partial<Record<Owner, number>>;
  form8606?: Form8606Input;
  spouseForm8606?: Form8606Input;
}

const ROLLOVER_CODE = "G";

function ownerForm8606(unitary: Fields, detail: Fields, suffix: "TP" | "SP"): Form8606Input | undefined {
  const traditionalValue = unitary.dollars(`tradValue${suffix}`) || detail.dollars(`tradValue${suffix}`);
  const sepSimpleValue = unitary.dollars(`sepSimpleValue${suffix}`) || detail.dollars(`sepSimpleValue${suffix}`);
  const priorBasis = unitary.dollars(`tradiIRAbasis${suffix}`);
  const distributions = detail.dollars(`grossIRADistLessRolloverOver${suffix}`);
  const nondeductible = detail.dollars(`nonDedContibInPrvsYr${suffix}`);
  const value = sumSafeCents([traditionalValue, sepSimpleValue]);
  if (!value && !priorBasis && !distributions && !nondeductible) return undefined;
  return {
    nondeductibleBasisCents: 0,
    priorBasisCents: priorBasis,
    yearEndTraditionalIraValueCents: value,
    traditionalIraDistributionsCents: distributions,
    rothConversionCents: 0,
  };
}

export function retirementHints(data: Fields): RetirementHints {
  const rows = data.list("f1099r").map((row): RowHint => {
    const supplemental = row.group("supplemental_inputs");
    const hint = {
      owner: row.value("OWNER") === "spouse" ? ("spouse" as const) : ("primary" as const),
      rothConversionCents: supplemental.dollars("rothConvAmount"),
      disabilityBeforeMinimumRetirementAge: supplemental.value("notRetirementAge") === true,
    };
    supplemental.ignore("datePmt", "paymentQualifiesForRetirement", "typeOfIRA");
    supplemental.finish();
    row.ignore("CORRECTED", "FACTAREQ", "IRASEP", "NOTDET", "SITWHD1", "TOTDIST", "ROLLOVERAMT", "nonStandard");
    row.finish();
    return hint;
  });
  const unitary = data.group("f8606_ui");
  const detail = data.group("f8606_di");
  const form8606 = ownerForm8606(unitary, detail, "TP");
  const spouseForm8606 = ownerForm8606(unitary, detail, "SP");
  const hasDetail = Object.keys(detail.data).length > 0;
  const budgets: RetirementHints["distributionBudgetCents"] = hasDetail
    ? { primary: detail.dollars("grossIRADistLessRolloverOverTP"), spouse: detail.dollars("grossIRADistLessRolloverOverSP") }
    : {};
  unitary.ignore("tradValueTP", "tradValueSP", "sepSimpleValueTP", "sepSimpleValueSP", "tradiIRAbasisTP", "tradiIRAbasisSP");
  detail.ignore(
    "tradIRADistLessRolloverOverTP",
    "tradIRADistLessRolloverOverSP",
    "tradSepSimple2rothTotalTP",
    "tradSepSimple2rothTotalSP",
    "tradValueTP",
    "tradValueSP",
    "sepSimpleValueTP",
    "sepSimpleValueSP",
  );
  unitary.finish();
  detail.finish();
  return { rows, distributionBudgetCents: budgets, form8606, spouseForm8606 };
}

export function applyRetirementHints(forms: readonly Form1099R[], hints: RetirementHints | undefined): Form1099R[] {
  if (!hints || hints.rows.length !== forms.length) return [...forms];
  const budgets = { ...hints.distributionBudgetCents };
  return forms.flatMap((form, index) => {
    const hint = hints.rows[index];
    if (!hint) return [form];
    const base: Form1099R = {
      ...form,
      owner: hint.owner,
      ...(hint.disabilityBeforeMinimumRetirementAge && { disabilityBeforeMinimumRetirementAge: true }),
    };
    if (!form.iraSepSimple) return [base];
    const conversionCents = Math.min(hint.rothConversionCents, form.box1GrossDistributionCents);
    const parts: Form1099R[] = [];
    if (conversionCents > 0) {
      parts.push({
        ...base,
        id: `${form.id}-roth-conversion`,
        box1GrossDistributionCents: conversionCents,
        box2aTaxableAmountCents: conversionCents,
        isRothConversion: true,
      });
    }
    const remainderCents = form.box1GrossDistributionCents - conversionCents;
    const budgetCents = budgets[hint.owner];
    const distributedCents = budgetCents === undefined ? remainderCents : Math.min(remainderCents, budgetCents);
    if (budgetCents !== undefined) budgets[hint.owner] = budgetCents - distributedCents;
    const rolledOverCents = remainderCents - distributedCents;
    if (distributedCents > 0) {
      parts.push({ ...base, box1GrossDistributionCents: distributedCents, box2aTaxableAmountCents: distributedCents });
    }
    if (rolledOverCents > 0) {
      parts.push({
        ...base,
        id: `${form.id}-rollover`,
        box1GrossDistributionCents: rolledOverCents,
        box2aTaxableAmountCents: 0,
        box7DistributionCode: ROLLOVER_CODE,
      });
    }
    return parts.length ? parts : [base];
  });
}

export function scheduleRInput(data: Fields, form: Fields): TaxReturnInputDraft["scheduleR"] {
  const requested = data.value("check_sch_r_calc") === true;
  const schr = data.group("schr");
  schr.ignore("stmntOfDis");
  const primaryDisabled = form.value("tp_disability") === true;
  const spouseDisabled = form.value("sp_disability") === true;
  const livedApartRaw = schr.value("livedApartAllYear") ?? schr.value("mfsLivedApart") ?? schr.value("livedApart");
  const nontaxableRaw = schr.raw("nontaxablePensionAndDisabilityCents") ?? schr.raw("nontaxablePensionAndDisability");
  const nontaxablePensionAndDisabilityCents = nontaxableRaw === undefined ? 0 : schr.dollars("nontaxablePensionAndDisability");
  if (livedApartRaw !== undefined) schr.ignore("livedApartAllYear", "mfsLivedApart", "livedApart");
  if (nontaxableRaw !== undefined) schr.ignore("nontaxablePensionAndDisabilityCents", "nontaxablePensionAndDisability");
  const missing: string[] = [];
  if (livedApartRaw === undefined) missing.push("lived-apart-all-year");
  if (nontaxableRaw === undefined) missing.push("nontaxable pension/disability");
  if ((requested || primaryDisabled || spouseDisabled) && missing.length > 0) {
    data.warnings.push(
      `Schedule R requested without ${missing.join(" and ")} in source data; defaulted to $0 / not lived apart. Verify before filing.`,
    );
  }
  return requested || primaryDisabled || spouseDisabled
    ? { primaryDisabled, spouseDisabled, nontaxablePensionAndDisabilityCents, livedApartAllYear: livedApartRaw === true }
    : undefined;
}
