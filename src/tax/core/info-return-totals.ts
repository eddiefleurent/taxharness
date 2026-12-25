import { lotFederalWithheldCents } from "./capital-lot-withholding.js";
import { sumSafeCents } from "./money.js";
import type { Form1099K, TaxReturnInput } from "./schemas.js";

type InfoInput = Pick<TaxReturnInput, "form1099Gs" | "form1099Ks" | "formW2Gs" | "form1098Es" | "gamblingWinningsCents" | "capitalLots">;

export function unemploymentCompensationCents(input: InfoInput): number {
  return sumSafeCents(input.form1099Gs.map((f) => f.box1UnemploymentCents));
}

export function w2gGamblingWinningsCents(input: InfoInput): number {
  return sumSafeCents(input.formW2Gs.map((f) => f.box1GrossWinningsCents));
}

export function combinedGamblingWinningsCents(input: InfoInput): number {
  return sumSafeCents([input.gamblingWinningsCents ?? 0, w2gGamblingWinningsCents(input)]);
}

export function form1098EStudentLoanInterestCents(input: InfoInput): number {
  return sumSafeCents(input.form1098Es.map((f) => f.box1StudentLoanInterestCents));
}

export function infoReturnFederalWithheldCents(input: InfoInput): number {
  return sumSafeCents([
    sumSafeCents(input.form1099Gs.map((f) => f.box4FederalWithholdingCents)),
    sumSafeCents(input.form1099Ks.map((f) => f.box4FederalWithholdingCents)),
    sumSafeCents(input.formW2Gs.map((f) => f.box4FederalWithholdingCents)),
    lotFederalWithheldCents(input.capitalLots),
  ]);
}

function isBusiness1099K(form: Form1099K): boolean {
  return form.isPersonalOrNonBusiness !== true;
}

export function form1099KBusinessCentsForOwner(input: InfoInput, owner: "primary" | "spouse"): number {
  return sumSafeCents(input.form1099Ks.filter((f) => isBusiness1099K(f) && f.owner === owner).map((f) => f.box1aGrossAmountCents));
}

export function resolvedObbbOvertimeCents(obbb: TaxReturnInput["obbbDeductions"], includesSpouse: boolean): number {
  if (!obbb) return 0;
  if (obbb.qualifiedOvertimeCents > 0) return obbb.qualifiedOvertimeCents;
  return sumSafeCents([obbb.primaryQualifiedOvertimeCents ?? 0, includesSpouse ? (obbb.spouseQualifiedOvertimeCents ?? 0) : 0]);
}
