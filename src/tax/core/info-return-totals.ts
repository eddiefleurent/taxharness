import { lotFederalWithheldCents } from "./capital-lot-withholding.js";
import { expectDefined, sumSafeCents } from "./money.js";
import type { Form1099K, Form1099Nec, TaxReturnInput } from "./schemas.js";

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

type StatutoryW2Like = {
  owner?: "primary" | "spouse";
  box1WagesCents: number;
  box5MedicareWagesCents?: number;
  box16StateWagesCents?: number;
  box13?: { statutoryEmployee?: boolean };
};

type StatutoryBizLike = { owner?: "primary" | "spouse"; statutoryEmployee?: boolean; grossReceiptsCents?: number };

type StatutoryNormalizeInput<TW2 extends StatutoryW2Like = StatutoryW2Like> = {
  w2s?: readonly TW2[];
  scheduleCBusinesses?: readonly StatutoryBizLike[];
};

export function ownerStatutoryW2TotalCents(w2s: readonly StatutoryW2Like[], owner: "primary" | "spouse"): number {
  return sumSafeCents(
    w2s
      .filter((w) => (w.owner ?? "primary") === owner && w.box13?.statutoryEmployee === true && w.box1WagesCents > 0)
      .map((w) => w.box1WagesCents),
  );
}

export function ownerStatutoryBizReceiptsCents(input: StatutoryNormalizeInput, owner: "primary" | "spouse"): number {
  return sumSafeCents(
    (input.scheduleCBusinesses ?? [])
      .filter((b) => (b.owner ?? "primary") === owner && b.statutoryEmployee === true)
      .map((b) => b.grossReceiptsCents ?? 0),
  );
}

function isOwnerStatutoryW2Covered(input: StatutoryNormalizeInput, owner: "primary" | "spouse"): boolean {
  const w2Total = ownerStatutoryW2TotalCents(input.w2s ?? [], owner);
  return w2Total > 0 && ownerStatutoryBizReceiptsCents(input, owner) >= w2Total;
}

export function normalizeStatutoryEmployeeW2s<T extends StatutoryNormalizeInput>(input: T, includesSpouse: boolean): T {
  const primaryCovered = isOwnerStatutoryW2Covered(input, "primary");
  const spouseCovered = includesSpouse && isOwnerStatutoryW2Covered(input, "spouse");
  if (!primaryCovered && !spouseCovered) return input;
  return {
    ...input,
    w2s: (input.w2s ?? []).map((w) => {
      if (w.box13?.statutoryEmployee !== true || w.box1WagesCents <= 0) return w;
      const covered = w.owner === "spouse" ? spouseCovered : primaryCovered;
      if (!covered) return w;
      return { ...w, box1WagesCents: 0, box5MedicareWagesCents: w.box5MedicareWagesCents ?? w.box1WagesCents, box16StateWagesCents: 0 };
    }),
  };
}

type LinkedNecInput = Pick<TaxReturnInput, "form1099Necs" | "scheduleCBusinesses">;

export function linkedNecBusinessIndex(
  nec: Pick<Form1099Nec, "owner" | "scheduleCBusinessId">,
  businesses: TaxReturnInput["scheduleCBusinesses"] = [],
): number {
  const key = nec.scheduleCBusinessId;
  if (!key) return -1;
  const matching = (field: "id" | "businessName") =>
    businesses.flatMap((b, index) =>
      b[field] === key && b.owner === nec.owner && !b.statutoryEmployee && !b.isTraderBusiness ? [index] : [],
    );
  const byId = matching("id");
  const matches = byId.length > 0 ? byId : matching("businessName");
  return matches.length === 1 ? expectDefined(matches[0]) : -1;
}

export function withLinkedNecReceipts<T extends LinkedNecInput>(input: T): T {
  const links = input.form1099Necs.map((nec) => linkedNecBusinessIndex(nec, input.scheduleCBusinesses));
  if (links.every((index) => index < 0)) return input;
  return {
    ...input,
    form1099Necs: input.form1099Necs.map((nec, i) => (expectDefined(links[i]) < 0 ? nec : { ...nec, box1NonemployeeCompensationCents: 0 })),
    scheduleCBusinesses: input.scheduleCBusinesses?.map((business, index) => ({
      ...business,
      grossReceiptsCents: sumSafeCents([
        business.grossReceiptsCents,
        ...input.form1099Necs.filter((_, i) => links[i] === index).map((nec) => nec.box1NonemployeeCompensationCents),
      ]),
    })),
  };
}
