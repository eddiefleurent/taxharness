import { z } from "zod";
import { type Form1099Misc, type Form1099Nec, type Form1099R, NonNegativeCentsSchema } from "../tax/core/schemas.js";

const BoxCents = NonNegativeCentsSchema.nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));

const SharesSchema = z
  .number()
  .finite()
  .nonnegative()
  .nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));

const EvidenceSchema = z.record(z.string(), z.string()).optional();

function blankDateAsUndefined(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

const OptionalDateSchema = z.string().nullable().optional().transform(blankDateAsUndefined);

export const ExtractedForm1099RSchema = z.object({
  id: z.string().min(1),
  payer: z.string().min(1),
  owner: z.enum(["primary", "spouse"]).default("primary"),
  box1GrossDistributionCents: BoxCents,
  box2aTaxableAmountCents: BoxCents,
  box2bTaxableAmountNotDetermined: z.boolean().default(false),
  box2bTotalDistribution: z.boolean().nullable().optional(),
  box4FedWithheldCents: BoxCents,
  box7DistributionCode: z
    .string()
    .nullable()
    .optional()
    .transform((s): string | null => {
      const trimmed = (s ?? "").trim().toUpperCase();
      return trimmed || null;
    }),
  iraSepSimple: z.boolean().default(false),
  isRothConversion: z.boolean().default(false),
  state: z.string().trim().toUpperCase().nullable().optional(),
  box14StateWithheldCents: BoxCents,
  evidence: EvidenceSchema,
});
export type ExtractedForm1099R = z.output<typeof ExtractedForm1099RSchema>;

export const ExtractedForm1099NecSchema = z.object({
  id: z.string().min(1),
  payer: z.string().min(1),
  owner: z.enum(["primary", "spouse"]).default("primary"),
  box1NonemployeeCompensationCents: BoxCents,
  box4FedWithheldCents: BoxCents,
  state: z.string().trim().toUpperCase().nullable().optional(),
  box5StateWithheldCents: BoxCents,
  evidence: EvidenceSchema,
});
export type ExtractedForm1099Nec = z.output<typeof ExtractedForm1099NecSchema>;

export const ExtractedForm1099MiscSchema = z.object({
  id: z.string().min(1),
  payer: z.string().min(1),
  owner: z.enum(["primary", "spouse"]).default("primary"),
  box1RentsCents: BoxCents,
  box2RoyaltiesCents: BoxCents,
  box3OtherIncomeCents: BoxCents,
  box4FedWithheldCents: BoxCents,
  box5FishingBoatProceedsCents: BoxCents,
  box6MedicalHealthCarePaymentsCents: BoxCents,
  box8SubstitutePaymentsCents: BoxCents,
  box9CropInsuranceProceedsCents: BoxCents,
  box10GrossProceedsPaidToAttorneyCents: BoxCents,
  box11FishPurchasedForResaleCents: BoxCents,
  box12Section409aDeferralsCents: BoxCents,
  box14ExcessGoldenParachutePaymentsCents: BoxCents,
  box14OvertimeCompensationCents: BoxCents,
  box15NonqualifiedDeferredCompensationCents: BoxCents,
  state: z.string().trim().toUpperCase().nullable().optional(),
  box16StateWithheldCents: BoxCents,
  evidence: EvidenceSchema,
});
export type ExtractedForm1099Misc = z.output<typeof ExtractedForm1099MiscSchema>;

export const ExtractedForm3921Schema = z.object({
  id: z.string().min(1),
  corporation: z.string().min(1),
  dateGranted: OptionalDateSchema,
  dateExercised: OptionalDateSchema,
  exercisePricePerShareMicros: BoxCents,
  fmvPerShareAtExerciseMicros: BoxCents,
  sharesTransferred: SharesSchema,
  accountLast4: z.string().trim().max(16).nullish(),
  recipientName: z.string().trim().max(120).nullish(),
  ownerHint: z.enum(["primary", "spouse", "joint", "unknown"]).nullish(),
  corrected: z.boolean().nullish(),
  evidence: EvidenceSchema,
});
export type ExtractedForm3921 = z.output<typeof ExtractedForm3921Schema>;

export const ExtractedForm3922Schema = z.object({
  id: z.string().min(1),
  corporation: z.string().min(1),
  dateGranted: OptionalDateSchema,
  datePurchased: OptionalDateSchema,
  fmvAtGrantMicros: BoxCents,
  fmvAtPurchaseMicros: BoxCents,
  purchasePricePerShareMicros: BoxCents,
  sharesTransferred: SharesSchema,
  dateTitleTransferred: OptionalDateSchema,
  evidence: EvidenceSchema,
});
export type ExtractedForm3922 = z.output<typeof ExtractedForm3922Schema>;

export interface Form3921Record {
  id: string;
  corporation: string;
  dateGranted?: string;
  dateExercised?: string;
  exercisePricePerShareMicros: number | null;
  fmvPerShareAtExerciseMicros: number | null;
  sharesTransferred: number;
  bargainElementCents: number;
  pricesIncomplete?: boolean;
  accountLast4?: string;
  recipientName?: string;
  ownerHint?: "primary" | "spouse" | "joint" | "unknown";
  corrected?: boolean;
}

export interface Form3922Record {
  id: string;
  corporation: string;
  dateGranted?: string;
  datePurchased?: string;
  fmvAtGrantMicros: number;
  fmvAtPurchaseMicros: number;
  purchasePricePerShareMicros: number;
  sharesTransferred: number;
  dateTitleTransferred?: string;
  discountCents: number;
  pricesIncomplete?: boolean;
}

const MICROS_PER_CENT = 10_000n;

function nonNegativeNumberToRational(value: number): { num: bigint; den: bigint } {
  if (Number.isInteger(value) && Number.isSafeInteger(value)) {
    return { num: BigInt(value), den: 1n };
  }
  const text = value.toString().toLowerCase();
  const [mantissa = "0", expText] = text.split("e");
  const exponent = expText ? Number.parseInt(expText, 10) : 0;
  const [intPart = "0", fracPart = ""] = mantissa.split(".");
  const digits = `${intPart}${fracPart}`.replace(/^0+/, "") || "0";
  const shift = exponent - fracPart.length;
  if (shift >= 0) {
    return { num: BigInt(digits) * 10n ** BigInt(shift), den: 1n };
  }
  return { num: BigInt(digits), den: 10n ** BigInt(-shift) };
}

function safeProductCentsFromMicros(perShareMicros: number, shares: number): number {
  if (perShareMicros <= 0 || shares <= 0) return 0;
  if (!Number.isSafeInteger(perShareMicros) || !Number.isFinite(shares)) {
    throw new RangeError("Equity compensation amount exceeds safe integer cents");
  }
  const { num: shareNum, den: shareDen } = nonNegativeNumberToRational(shares);
  const numerator = BigInt(perShareMicros) * shareNum;
  const denominator = MICROS_PER_CENT * shareDen;
  const rounded = (2n * numerator + denominator) / (2n * denominator);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER) || rounded < 0n) {
    throw new RangeError("Equity compensation amount exceeds safe integer cents");
  }
  return Number(rounded);
}

export function computeIsoBargainElementCents(
  exercisePricePerShareMicros: number,
  fmvPerShareAtExerciseMicros: number,
  sharesTransferred: number,
): number {
  const spread = Math.max(0, fmvPerShareAtExerciseMicros - exercisePricePerShareMicros);
  return safeProductCentsFromMicros(spread, sharesTransferred);
}

export function computeEsppDiscountCents(
  purchasePricePerShareMicros: number,
  fmvAtPurchaseMicros: number,
  sharesTransferred: number,
): number {
  const spread = Math.max(0, fmvAtPurchaseMicros - purchasePricePerShareMicros);
  return safeProductCentsFromMicros(spread, sharesTransferred);
}

const blankAsZero = (v: number | null | undefined): number => v ?? 0;

export function toEngine1099R(r: ExtractedForm1099R): Form1099R {
  const rec: Form1099R = {
    id: r.id,
    payer: r.payer,
    owner: r.owner,
    box1GrossDistributionCents: blankAsZero(r.box1GrossDistributionCents),
    box2bTaxableAmountNotDetermined: r.box2bTaxableAmountNotDetermined,
    box4FedWithheldCents: blankAsZero(r.box4FedWithheldCents),
    box7DistributionCode: r.box7DistributionCode ?? "",
    iraSepSimple: r.iraSepSimple,
    isRothConversion: r.isRothConversion,
    earlyDistributionException: false,
  };
  if (r.box2aTaxableAmountCents !== null) {
    rec.box2aTaxableAmountCents = r.box2aTaxableAmountCents;
  }
  if (r.box2bTotalDistribution != null) {
    rec.box2bTotalDistribution = r.box2bTotalDistribution;
  }
  if (r.state) rec.state = r.state;
  if (r.box14StateWithheldCents !== null && r.box14StateWithheldCents > 0) {
    rec.stateWithheldCents = r.box14StateWithheldCents;
  }
  return rec;
}

export function toEngine1099Nec(r: ExtractedForm1099Nec): Form1099Nec {
  return {
    id: r.id,
    payer: r.payer,
    owner: r.owner,
    box1NonemployeeCompensationCents: blankAsZero(r.box1NonemployeeCompensationCents),
    box4FedWithheldCents: blankAsZero(r.box4FedWithheldCents),
    ...(r.state ? { state: r.state } : {}),
    ...(r.box5StateWithheldCents !== null && r.box5StateWithheldCents > 0 ? { stateWithheldCents: r.box5StateWithheldCents } : {}),
  };
}

export const FORM_1099_MISC_SE_TAX_REVIEW_WARNING =
  "Form 1099-MISC was imported with income in Box 1, 2, 3, or 8, but subjectToSeTax defaults to false. Confirm whether the income is subject to self-employment tax and update subjectToSeTax before filing if applicable.";

function form1099MiscNeedsSeTaxReview(
  record: Pick<Form1099Misc, "box1RentsCents" | "box2RoyaltiesCents" | "box3OtherIncomeCents" | "box8SubstitutePaymentsCents">,
): boolean {
  return (
    (record.box1RentsCents ?? 0) > 0 ||
    (record.box2RoyaltiesCents ?? 0) > 0 ||
    (record.box3OtherIncomeCents ?? 0) > 0 ||
    (record.box8SubstitutePaymentsCents ?? 0) > 0
  );
}

const UNSUPPORTED_1099_MISC_BOXES: ReadonlyArray<readonly [string, string]> = [
  ["9", "Box 9 (crop insurance proceeds)"],
  ["10", "Box 10 (gross proceeds paid to an attorney)"],
  ["11", "Box 11 (fish purchased for resale)"],
  ["12", "Box 12 (section 409A deferrals)"],
  ["14", "Box 14 (excess golden parachute payments / overtime compensation)"],
  ["15", "Box 15 (nonqualified deferred compensation)"],
];

const UNSUPPORTED_1099_MISC_KEY_RE = /^box(9|10|11|12|14|15)(?:[A-Z_]|$)/;

function isNonZeroUnsupportedBoxValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/[$,\s]/g, "");
    if (!cleaned) return false;
    const numeric = Number(cleaned);
    return Number.isFinite(numeric) ? numeric !== 0 : true;
  }
  return false;
}

export function unsupportedForm1099MiscBoxWarnings(record: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(record)) {
    const match = UNSUPPORTED_1099_MISC_KEY_RE.exec(key);
    if (match?.[1] && isNonZeroUnsupportedBoxValue(value)) seen.add(match[1]);
  }
  const labels = UNSUPPORTED_1099_MISC_BOXES.filter(([num]) => seen.has(num)).map(([, label]) => label);
  if (labels.length === 0) return [];
  return [
    `Form 1099-MISC reports unsupported ${labels.join(", ")} which ${labels.length === 1 ? "is" : "are"} not modeled for tax calculation and was not imported. Review and enter manually if applicable.`,
  ];
}

export function stripUnsupported1099MiscBoxes(record: Record<string, unknown>): string[] {
  const warnings = unsupportedForm1099MiscBoxWarnings(record);
  for (const key of Object.keys(record)) {
    if (UNSUPPORTED_1099_MISC_KEY_RE.test(key)) delete record[key];
  }
  return warnings;
}

export function toEngine1099Misc(r: ExtractedForm1099Misc, warnings?: string[]): Form1099Misc {
  const record: Form1099Misc = {
    id: r.id,
    payer: r.payer,
    owner: r.owner,
    box1RentsCents: blankAsZero(r.box1RentsCents),
    box2RoyaltiesCents: blankAsZero(r.box2RoyaltiesCents),
    box3OtherIncomeCents: blankAsZero(r.box3OtherIncomeCents),
    box4FedWithheldCents: blankAsZero(r.box4FedWithheldCents),
    box5FishingBoatProceedsCents: blankAsZero(r.box5FishingBoatProceedsCents),
    box6MedicalHealthCarePaymentsCents: blankAsZero(r.box6MedicalHealthCarePaymentsCents),
    box8SubstitutePaymentsCents: blankAsZero(r.box8SubstitutePaymentsCents),
    subjectToSeTax: false,
    ...(r.state ? { state: r.state } : {}),
    ...(r.box16StateWithheldCents !== null && r.box16StateWithheldCents > 0 ? { stateWithheldCents: r.box16StateWithheldCents } : {}),
  };
  if (warnings) {
    if (form1099MiscNeedsSeTaxReview(record)) warnings.push(FORM_1099_MISC_SE_TAX_REVIEW_WARNING);
    warnings.push(...unsupportedForm1099MiscBoxWarnings(r));
  }
  return record;
}

export function toEngine3921(r: ExtractedForm3921): Form3921Record {
  const exercisePricePerShareMicros = r.exercisePricePerShareMicros;
  const fmvPerShareAtExerciseMicros = r.fmvPerShareAtExerciseMicros;
  const sharesTransferred = r.sharesTransferred ?? 0;
  const hasBothPrices = exercisePricePerShareMicros !== null && fmvPerShareAtExerciseMicros !== null && sharesTransferred > 0;
  const recipientName =
    r.recipientName && !/\d{3}-?\d{2}-?\d{4}/.test(r.recipientName) && !/\d{2}-\d{7}/.test(r.recipientName) ? r.recipientName : undefined;
  const rec: Form3921Record = {
    id: r.id,
    corporation: r.corporation,
    exercisePricePerShareMicros,
    fmvPerShareAtExerciseMicros,
    sharesTransferred,
    bargainElementCents: hasBothPrices
      ? computeIsoBargainElementCents(exercisePricePerShareMicros, fmvPerShareAtExerciseMicros, sharesTransferred)
      : 0,
    ...(hasBothPrices ? {} : { pricesIncomplete: true }),
    ...(r.accountLast4 ? { accountLast4: r.accountLast4 } : {}),
    ...(recipientName ? { recipientName } : {}),
    ...(r.ownerHint ? { ownerHint: r.ownerHint } : {}),
    ...(r.corrected ? { corrected: true } : {}),
  };
  if (r.dateGranted !== undefined) rec.dateGranted = r.dateGranted;
  if (r.dateExercised !== undefined) rec.dateExercised = r.dateExercised;
  return rec;
}

export function toEngine3922(r: ExtractedForm3922): Form3922Record {
  const fmvAtGrantMicros = blankAsZero(r.fmvAtGrantMicros);
  const fmvAtPurchaseMicros = blankAsZero(r.fmvAtPurchaseMicros);
  const purchasePricePerShareMicros = blankAsZero(r.purchasePricePerShareMicros);
  const sharesTransferred = r.sharesTransferred ?? 0;
  const pricesIncomplete = r.fmvAtPurchaseMicros === null || r.purchasePricePerShareMicros === null || sharesTransferred <= 0;
  const rec: Form3922Record = {
    id: r.id,
    corporation: r.corporation,
    fmvAtGrantMicros,
    fmvAtPurchaseMicros,
    purchasePricePerShareMicros,
    sharesTransferred,
    discountCents:
      r.purchasePricePerShareMicros === null
        ? 0
        : computeEsppDiscountCents(purchasePricePerShareMicros, fmvAtPurchaseMicros, sharesTransferred),
    ...(pricesIncomplete ? { pricesIncomplete: true } : {}),
  };
  if (r.dateGranted !== undefined) rec.dateGranted = r.dateGranted;
  if (r.datePurchased !== undefined) rec.datePurchased = r.datePurchased;
  if (r.dateTitleTransferred !== undefined) rec.dateTitleTransferred = r.dateTitleTransferred;
  return rec;
}
