import { z } from "zod";
import {
  Box14EntrySchema,
  CapitalAdjustmentCodeSchema,
  type CapitalLot,
  CentsSchema,
  type Form1098E,
  type Form1099Div,
  type Form1099G,
  type Form1099Int,
  type Form1099K,
  type Form1099Misc,
  type Form1099Nec,
  type Form1099R,
  type Form1099Sa,
  type FormSSA1099,
  type FormW2G,
  NonNegativeCentsSchema,
  type W2,
} from "../tax/core/schemas.js";
import type { Form1099Q } from "../tax/core/schemas-forms.js";
import { type ExtractedForm1098, type Form1098Record, toEngine1098 } from "./extracted-1098.js";
import {
  type ExtractedForm1098E,
  type ExtractedForm1099G,
  type ExtractedForm1099K,
  type ExtractedForm1099Q,
  type ExtractedForm1099Sa,
  type ExtractedFormSsa1099,
  type ExtractedFormW2G,
  toEngine1098E,
  toEngine1099G,
  toEngine1099K,
  toEngine1099Q,
  toEngine1099Sa,
  toEngineSsa1099,
  toEngineW2G,
} from "./extracted-info-returns.js";
import {
  type ExtractedForm1099Misc,
  type ExtractedForm1099Nec,
  type ExtractedForm1099R,
  type ExtractedForm3921,
  type ExtractedForm3922,
  type Form3921Record,
  type Form3922Record,
  toEngine1099Misc,
  toEngine1099Nec,
  toEngine1099R,
  toEngine3921,
  toEngine3922,
} from "./extracted-tech-investor.js";
import { ExtractedBox12Schema } from "./w2-box12.js";

export * from "./extracted-1098.js";
export * from "./extracted-info-returns.js";
export * from "./extracted-tech-investor.js";

const BoxCents = NonNegativeCentsSchema.nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));

const SignedBoxCents = CentsSchema.nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));

const EvidenceSchema = z.record(z.string(), z.string()).optional();

export const ExtractedW2Schema = z
  .object({
    id: z.string().min(1),
    owner: z.enum(["primary", "spouse"]),
    employer: z.string().min(1),
    box1WagesCents: BoxCents,
    box2FedWithheldCents: BoxCents,
    box3SsWagesCents: BoxCents,
    box4SsWithheldCents: BoxCents,
    box5MedicareWagesCents: BoxCents,
    box6MedicareWithheldCents: BoxCents,
    box10DependentCareBenefitsCents: BoxCents,
    state: z
      .string()
      .nullable()
      .optional()
      .transform((s) => (s ?? "").trim().toUpperCase())
      .refine((s) => s === "" || /^[A-Z]{2}$/.test(s), "W-2 state must be a 2-letter US postal code or empty"),
    box16StateWagesCents: BoxCents,
    box17StateWithheldCents: BoxCents,
    box18LocalWagesCents: BoxCents.optional(),
    box19NycWithheldCents: BoxCents.optional(),
    box19YonkersWithheldCents: BoxCents.optional(),
    box20LocalityName: z
      .string()
      .nullable()
      .optional()
      .transform((s): string | undefined => {
        const trimmed = (s ?? "").trim();
        return trimmed || undefined;
      })
      .optional(),
    box14NyPretaxCents: BoxCents.optional(),
    box14Items: z.array(Box14EntrySchema).nullable().optional(),
    box12: ExtractedBox12Schema,
    box13: z
      .object({
        statutoryEmployee: z.boolean().nullable().optional(),
        retirementPlan: z.boolean().nullable().optional(),
        thirdPartySickPay: z.boolean().nullable().optional(),
      })
      .nullable()
      .optional(),
    evidence: EvidenceSchema,
  })
  .refine(
    (w) =>
      (w.box1WagesCents ?? 0) > 0 ||
      (w.box2FedWithheldCents ?? 0) > 0 ||
      (w.box3SsWagesCents ?? 0) > 0 ||
      (w.box5MedicareWagesCents ?? 0) > 0 ||
      (w.box6MedicareWithheldCents ?? 0) > 0 ||
      w.box12?.some((entry) => entry.code === "II" && entry.amountCents > 0) === true,
    "W-2 record must report federal wages, withholding, or positive Box 12 code II payments",
  );
export type ExtractedW2 = Omit<z.output<typeof ExtractedW2Schema>, "box10DependentCareBenefitsCents"> & {
  box10DependentCareBenefitsCents?: number | null;
  stateFromPageText?: true;
};

const ExtractedStateText = z
  .string()
  .nullable()
  .optional()
  .transform((s): string | undefined => {
    const trimmed = (s ?? "").trim().toUpperCase();
    return trimmed || undefined;
  });

export const ExtractedForm1099IntSchema = z.object({
  id: z.string().min(1),
  payer: z.string().min(1),
  owner: z.enum(["primary", "spouse", "joint"]).optional(),
  box1InterestCents: BoxCents,
  box2EarlyWithdrawalPenaltyCents: BoxCents,
  box3UsTreasuryInterestCents: BoxCents,
  box4FedWithheldCents: BoxCents,
  box6ForeignTaxPaidCents: BoxCents.optional(),
  box8TaxExemptInterestCents: BoxCents,
  box17StateWithholdingCents: BoxCents.optional(),
  state: ExtractedStateText.optional(),
  evidence: EvidenceSchema,
});
type ExtractedForm1099Int = z.output<typeof ExtractedForm1099IntSchema>;

export const ExtractedForm1099DivSchema = z.object({
  id: z.string().min(1),
  payer: z.string().min(1),
  owner: z.enum(["primary", "spouse", "joint"]).optional(),
  box1aOrdinaryDividendsCents: BoxCents,
  box1bQualifiedDividendsCents: BoxCents,
  box2aCapitalGainDistCents: BoxCents,
  box2bUnrecap1250GainCents: BoxCents.optional(),
  box2dCollectiblesGainCents: BoxCents.optional(),
  box3NondividendDistributionsCents: BoxCents.optional(),
  box4FedWithheldCents: BoxCents,
  section199aDividendsCents: BoxCents,
  box7ForeignTaxPaidCents: BoxCents,
  exemptInterestDividendsCents: BoxCents,
  box13SpecifiedPrivateActivityBondInterestCents: BoxCents,
  usTreasuryDividendCents: BoxCents,
  box16StateWithholdingCents: BoxCents.optional(),
  state: ExtractedStateText.optional(),
  evidence: EvidenceSchema,
});
export type ExtractedForm1099Div = z.output<typeof ExtractedForm1099DivSchema>;

const LotSourceSchema = z.enum(["1099-b", "crypto"]);

function blankDateAsUndefined(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export const ExtractedCapitalLotSchema = z.object({
  id: z.string().min(1),
  source: LotSourceSchema,
  broker: z.string().min(1),
  description: z.string().min(1),
  term: z.enum(["short", "long"]),
  covered: z.boolean().default(true),
  dateAcquired: z.string().nullable().optional().transform(blankDateAsUndefined),
  dateSold: z.string().nullable().optional().transform(blankDateAsUndefined),
  proceedsCents: BoxCents,
  costBasisCents: BoxCents,
  washSaleDisallowedCents: BoxCents,
  adjustmentCents: SignedBoxCents,
  adjustmentCode: z.preprocess((v) => v ?? undefined, CapitalAdjustmentCodeSchema.optional()).optional(),
  gainOrLossCents: SignedBoxCents,
  evidence: EvidenceSchema,
});
export type ExtractedCapitalLot = z.output<typeof ExtractedCapitalLotSchema>;

export type ExtractedPagePayload =
  | { kind: "w2"; records: ExtractedW2[] }
  | { kind: "1099_int"; records: ExtractedForm1099Int[] }
  | { kind: "1099_div"; records: ExtractedForm1099Div[] }
  | { kind: "1099_b"; records: ExtractedCapitalLot[] }
  | { kind: "crypto"; records: ExtractedCapitalLot[] };

type TechInvestorExtractedPagePayload =
  | { kind: "1099_r"; records: ExtractedForm1099R[] }
  | { kind: "1099_nec"; records: ExtractedForm1099Nec[] }
  | { kind: "1099_misc"; records: ExtractedForm1099Misc[] }
  | { kind: "form_3921"; records: ExtractedForm3921[] }
  | { kind: "form_3922"; records: ExtractedForm3922[] }
  | { kind: "form_1098"; records: ExtractedForm1098[] };

type InfoReturnsExtractedPagePayload =
  | { kind: "1099_g"; records: ExtractedForm1099G[] }
  | { kind: "1099_k"; records: ExtractedForm1099K[] }
  | { kind: "w2_g"; records: ExtractedFormW2G[] }
  | { kind: "form_1098e"; records: ExtractedForm1098E[] }
  | { kind: "1099_q"; records: ExtractedForm1099Q[] }
  | { kind: "1099_sa"; records: ExtractedForm1099Sa[] }
  | { kind: "ssa_1099"; records: ExtractedFormSsa1099[] };

type AnyExtractedPagePayload = ExtractedPagePayload | TechInvestorExtractedPagePayload | InfoReturnsExtractedPagePayload;

export type EngineRecords =
  | { kind: "w2"; records: W2[] }
  | { kind: "1099_int"; records: Form1099Int[] }
  | { kind: "1099_div"; records: Form1099Div[] }
  | { kind: "1099_b"; records: CapitalLot[] }
  | { kind: "crypto"; records: CapitalLot[] }
  | { kind: "1099_r"; records: Form1099R[] }
  | { kind: "1099_nec"; records: Form1099Nec[] }
  | { kind: "1099_misc"; records: Form1099Misc[] }
  | { kind: "form_3921"; records: Form3921Record[] }
  | { kind: "form_3922"; records: Form3922Record[] }
  | { kind: "form_1098"; records: Form1098Record[] }
  | { kind: "1099_g"; records: Form1099G[] }
  | { kind: "1099_k"; records: Form1099K[] }
  | { kind: "w2_g"; records: FormW2G[] }
  | { kind: "form_1098e"; records: Form1098E[] }
  | { kind: "1099_q"; records: Form1099Q[] }
  | { kind: "1099_sa"; records: Form1099Sa[] }
  | { kind: "ssa_1099"; records: FormSSA1099[] };

const blankAsZero = (v: number | null | undefined): number => v ?? 0;

function normalizeBox13(box13: ExtractedW2["box13"]): W2["box13"] {
  if (!box13) return undefined;
  const out: NonNullable<W2["box13"]> = {
    ...(box13.statutoryEmployee != null ? { statutoryEmployee: box13.statutoryEmployee } : {}),
    ...(box13.retirementPlan != null ? { retirementPlan: box13.retirementPlan } : {}),
    ...(box13.thirdPartySickPay != null ? { thirdPartySickPay: box13.thirdPartySickPay } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

export function toEngineW2(r: ExtractedW2): W2 {
  const box13 = normalizeBox13(r.box13);
  return {
    id: r.id,
    owner: r.owner,
    ownerUncertain: false,
    employer: r.employer,
    box1WagesCents: blankAsZero(r.box1WagesCents),
    box2FedWithheldCents: blankAsZero(r.box2FedWithheldCents),
    box3SsWagesCents: blankAsZero(r.box3SsWagesCents),
    box7SocialSecurityTipsCents: 0,
    socialSecurityTaxWithheldCents: blankAsZero(r.box4SsWithheldCents),
    box5MedicareWagesCents: blankAsZero(r.box5MedicareWagesCents),
    box6MedicareWithheldCents: blankAsZero(r.box6MedicareWithheldCents),
    box10DependentCareBenefitsCents: blankAsZero(r.box10DependentCareBenefitsCents),
    state: r.state,
    box16StateWagesCents: blankAsZero(r.box16StateWagesCents),
    box17StateWithheldCents: blankAsZero(r.box17StateWithheldCents),
    ...(r.box18LocalWagesCents != null ? { box18LocalWagesCents: r.box18LocalWagesCents } : {}),
    ...(r.box19NycWithheldCents != null ? { box19NycWithheldCents: r.box19NycWithheldCents } : {}),
    ...(r.box19YonkersWithheldCents != null ? { box19YonkersWithheldCents: r.box19YonkersWithheldCents } : {}),
    ...(r.box20LocalityName ? { box20LocalityName: r.box20LocalityName } : {}),
    ...(r.box14NyPretaxCents != null ? { box14NyPretaxCents: r.box14NyPretaxCents } : {}),
    ...(r.box14Items && r.box14Items.length > 0 ? { box14Items: r.box14Items } : {}),
    box12: r.box12 ?? [],
    ...(box13 ? { box13 } : {}),
  };
}

export function toEngine1099Int(r: ExtractedForm1099Int): Form1099Int {
  return {
    id: r.id,
    payer: r.payer,
    owner: r.owner,
    box1InterestCents: blankAsZero(r.box1InterestCents),
    ...(r.box2EarlyWithdrawalPenaltyCents !== null ? { box2EarlyWithdrawalPenaltyCents: r.box2EarlyWithdrawalPenaltyCents } : {}),
    box3UsTreasuryInterestCents: blankAsZero(r.box3UsTreasuryInterestCents),
    box4FedWithheldCents: blankAsZero(r.box4FedWithheldCents),
    ...(r.box6ForeignTaxPaidCents != null ? { box6ForeignTaxPaidCents: r.box6ForeignTaxPaidCents } : {}),
    box8TaxExemptInterestCents: blankAsZero(r.box8TaxExemptInterestCents),
    ...(r.box17StateWithholdingCents != null ? { box17StateWithholdingCents: r.box17StateWithholdingCents } : {}),
    ...(r.state ? { state: r.state } : {}),
  };
}

export function toEngine1099Div(r: ExtractedForm1099Div): Form1099Div {
  return {
    id: r.id,
    payer: r.payer,
    owner: r.owner,
    box1aOrdinaryDividendsCents: blankAsZero(r.box1aOrdinaryDividendsCents),
    box1bQualifiedDividendsCents: blankAsZero(r.box1bQualifiedDividendsCents),
    box2aCapitalGainDistCents: blankAsZero(r.box2aCapitalGainDistCents),
    ...(r.box2bUnrecap1250GainCents != null ? { box2bUnrecap1250GainCents: r.box2bUnrecap1250GainCents } : {}),
    ...(r.box2dCollectiblesGainCents != null ? { box2dCollectiblesGainCents: r.box2dCollectiblesGainCents } : {}),
    ...(r.box3NondividendDistributionsCents != null ? { box3NondividendDistributionsCents: r.box3NondividendDistributionsCents } : {}),
    box4FedWithheldCents: blankAsZero(r.box4FedWithheldCents),
    section199aDividendsCents: blankAsZero(r.section199aDividendsCents),
    box7ForeignTaxPaidCents: blankAsZero(r.box7ForeignTaxPaidCents),
    exemptInterestDividendsCents: blankAsZero(r.exemptInterestDividendsCents),
    box13SpecifiedPrivateActivityBondInterestCents: blankAsZero(r.box13SpecifiedPrivateActivityBondInterestCents),
    usTreasuryDividendCents: blankAsZero(r.usTreasuryDividendCents),
    ...(r.box16StateWithholdingCents != null ? { box16StateWithholdingCents: r.box16StateWithholdingCents } : {}),
    ...(r.state ? { state: r.state } : {}),
  };
}

function toEngineLot(r: ExtractedCapitalLot): CapitalLot {
  const lot: CapitalLot = {
    id: r.id,
    source: r.source,
    broker: r.broker,
    description: r.description,
    term: r.term,
    covered: r.covered,
    proceedsCents: blankAsZero(r.proceedsCents),
    costBasisCents: blankAsZero(r.costBasisCents),
    washSaleDisallowedCents: blankAsZero(r.washSaleDisallowedCents),
  };
  if (r.adjustmentCode === "W") {
    if (r.adjustmentCents != null && r.adjustmentCents >= 0) {
      lot.washSaleDisallowedCents = Math.max(lot.washSaleDisallowedCents, r.adjustmentCents);
    }
  } else {
    const omitUncodedAdjustment = r.adjustmentCode === undefined && r.adjustmentCents === lot.washSaleDisallowedCents;
    if (r.adjustmentCents != null && !omitUncodedAdjustment) lot.adjustmentCents = r.adjustmentCents;
    if (r.adjustmentCode !== undefined) lot.adjustmentCode = r.adjustmentCode;
  }
  if (r.dateAcquired !== undefined) lot.dateAcquired = r.dateAcquired;
  if (r.dateSold !== undefined) lot.dateSold = r.dateSold;
  return lot;
}

export function toEngineRecords(payload: AnyExtractedPagePayload, warnings?: string[]): EngineRecords {
  switch (payload.kind) {
    case "w2":
      return { kind: "w2", records: payload.records.map(toEngineW2) };
    case "1099_int":
      return { kind: "1099_int", records: payload.records.map(toEngine1099Int) };
    case "1099_div":
      return { kind: "1099_div", records: payload.records.map(toEngine1099Div) };
    case "1099_b":
      return { kind: "1099_b", records: payload.records.map(toEngineLot) };
    case "crypto":
      return { kind: "crypto", records: payload.records.map(toEngineLot) };
    case "1099_r":
      return { kind: "1099_r", records: payload.records.map(toEngine1099R) };
    case "1099_nec":
      return { kind: "1099_nec", records: payload.records.map(toEngine1099Nec) };
    case "1099_misc":
      return { kind: "1099_misc", records: payload.records.map((record) => toEngine1099Misc(record, warnings)) };
    case "form_3921":
      return { kind: "form_3921", records: payload.records.map(toEngine3921) };
    case "form_3922":
      return { kind: "form_3922", records: payload.records.map(toEngine3922) };
    case "form_1098":
      return { kind: "form_1098", records: payload.records.map(toEngine1098) };
    case "1099_g":
      return { kind: "1099_g", records: payload.records.map(toEngine1099G) };
    case "1099_k":
      return { kind: "1099_k", records: payload.records.map(toEngine1099K) };
    case "w2_g":
      return { kind: "w2_g", records: payload.records.map(toEngineW2G) };
    case "form_1098e":
      return { kind: "form_1098e", records: payload.records.map(toEngine1098E) };
    case "1099_q":
      return { kind: "1099_q", records: payload.records.map((record) => toEngine1099Q(record, warnings)) };
    case "1099_sa":
      return { kind: "1099_sa", records: payload.records.map(toEngine1099Sa) };
    case "ssa_1099":
      return { kind: "ssa_1099", records: payload.records.map(toEngineSsa1099) };
    default: {
      const exhaustive: never = payload;
      return exhaustive;
    }
  }
}
