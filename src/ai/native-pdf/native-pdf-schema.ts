import { z } from "zod";
import { isCalendarDate } from "../../tax/core/guards.js";
import { isFields } from "../untrusted.js";
import {
  Form1095AExtract,
  Form1098EExtract,
  Form1099CExtract,
  Form1099KExtract,
  Form1099LtcExtract,
  Form1099MiscExtract,
  Form1099QExtract,
  Form1099SaExtract,
  FormSsa1099Extract,
  FormW2GExtract,
  RecordIdentityShape,
  StateRow,
} from "./native-pdf-schema-info-returns.js";
import { ScheduleK1Extract } from "./native-pdf-schema-k1.js";

export {
  Form1095AExtract,
  Form1098EExtract,
  Form1099CExtract,
  Form1099KExtract,
  Form1099LtcExtract,
  Form1099MiscExtract,
  Form1099QExtract,
  Form1099SaExtract,
  FormSsa1099Extract,
  FormW2GExtract,
  ScheduleK1Extract,
};

const Money = z.string().trim().min(1).max(32).nullish();
const Text = (max: number) => z.string().trim().min(1).max(max).nullish();
const Flag = z.boolean().nullish();

const UpperCode = (re: RegExp) =>
  z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(re));
const StateCode = UpperCode(/^[A-Z]{2}$/).nullish();
const Box12Code = UpperCode(/^[A-Z]{1,6}$/);

const US_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function normalizeUsDate(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const iso = ISO_DATE.exec(value.trim());
  if (iso) return isCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3])) ? value.trim() : value;
  const match = US_DATE.exec(value.trim());
  if (!match) return value;
  const [month, day, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (!isCalendarDate(year, month, day)) return value;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const LotDate = z.preprocess(
  normalizeUsDate,
  z
    .string()
    .trim()
    .regex(/^(?:\d{4}-\d{2}-\d{2}|VARIOUS|INHERITED|INHERIT|INH)$/i)
    .refine((v) => {
      const iso = ISO_DATE.exec(v);
      return !iso || isCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    })
    .nullish(),
);

const Term = z.enum(["short", "long", "unknown"]);
const Year = z.number().int().min(1990).max(2100);

const Shares = z
  .string()
  .trim()
  .max(24)
  .pipe(z.string().regex(/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/))
  .transform((s) => s.replaceAll(",", ""))
  .nullish();

export const Form3921Extract = z.object({
  ...RecordIdentityShape,
  dateGranted: LotDate,
  dateExercised: LotDate,
  exercisePricePerShare: Money,
  fmvPerShareAtExercise: Money,
  sharesTransferred: Shares,
});

export const Form3922Extract = z.object({
  ...RecordIdentityShape,
  dateGranted: LotDate,
  datePurchased: LotDate,
  fmvAtGrant: Money,
  fmvAtPurchase: Money,
  purchasePricePerShare: Money,
  sharesTransferred: Shares,
  dateTitleTransferred: LotDate,
});

export const W2Extract = z.object({
  ...RecordIdentityShape,
  employeeName: Text(160),
  box1Wages: Money,
  box2FedWithheld: Money,
  box3SsWages: Money,
  box4SsWithheld: Money,
  box7SocialSecurityTips: Money,
  box5MedicareWages: Money,
  box6MedicareWithheld: Money,
  box10DependentCare: Money,
  box12: z
    .array(z.object({ code: Box12Code, amount: Money }))
    .max(8)
    .optional(),
  box14Items: z
    .array(z.object({ code: Text(48), amount: Money }))
    .max(12)
    .optional(),
  box13: z.object({ statutoryEmployee: Flag, retirementPlan: Flag, thirdPartySickPay: Flag }).optional(),
  states: z
    .array(z.object({ box15State: StateCode, box15EmployerStateIdLast4: Text(64), box16StateWages: Money, box17StateWithheld: Money }))
    .max(4)
    .optional(),
  locals: z
    .array(z.object({ box18LocalWages: Money, box19LocalWithheld: Money, box20LocalityName: Text(64) }))
    .max(4)
    .optional(),
});

export const Form1099IntExtract = z.object({
  ...RecordIdentityShape,
  isSummary: z.boolean().optional(),
  box1Interest: Money,
  box2EarlyWithdrawalPenalty: Money,
  box3UsTreasuryInterest: Money,
  box4FedWithheld: Money,
  box6ForeignTaxPaid: Money,
  box8TaxExemptInterest: Money,
  box9PrivateActivityBondInterest: Money,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1099DivExtract = z.object({
  ...RecordIdentityShape,
  isSummary: z.boolean().optional(),
  box1aOrdinaryDividends: Money,
  box1bQualifiedDividends: Money,
  box2aCapitalGainDistributions: Money,
  box2bUnrecap1250Gain: Money,
  box2dCollectiblesGain: Money,
  box3NondividendDistributions: Money,
  box4FedWithheld: Money,
  box5Section199aDividends: Money,
  box7ForeignTaxPaid: Money,
  box12ExemptInterestDividends: Money,
  box13SpecifiedPrivateActivityBondInterest: Money,
  usTreasuryDividend: Money,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1099BSummaryExtract = z.object({
  ...RecordIdentityShape,
  term: Term,
  covered: Flag,
  form8949Box: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-L]$/))
    .nullish(),
  source: z.enum(["1099-b", "crypto"]).nullish(),
  rowCount: z.number().int().nonnegative().max(1000000).nullish(),
  wholeDollar: Flag,
  label: Text(120),
  proceeds: Money,
  basis: Money,
  washSale: Money,
  marketDiscount: Money,
  gainLoss: Money,
  fedWithheld: Money,
  states: z.array(StateRow).max(4).optional(),
});

export const CapitalLotExtract = z.object({
  ...RecordIdentityShape,
  form8949Box: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-L]$/))
    .nullish(),
  description: Text(200),
  quantity: Text(40),
  dateAcquired: LotDate,
  dateSold: LotDate,
  term: Term,
  covered: Flag,
  reportedOn1099B: Flag,
  source: z.enum(["1099-b", "crypto"]),
  proceeds: Money,
  basis: Money,
  washSale: Money,
  marketDiscount: Money,
  gainLoss: Money,
  fedWithheld: Money,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1099GExtract = z.object({
  ...RecordIdentityShape,
  box1Unemployment: Money,
  box2StateLocalRefund: Money,
  box3RefundTaxYear: Year.nullish(),
  box4FedWithheld: Money,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1098TExtract = z.object({
  ...RecordIdentityShape,
  box1PaymentsReceived: Money,
  box4PriorYearAdjustments: Money,
  box5ScholarshipsGrants: Money,
  box6PriorYearScholarshipAdjustments: Money,
  box7NextYearAcademicPeriod: Flag,
  box8AtLeastHalfTime: Flag,
  box9GraduateStudent: Flag,
});

export const Form1099RExtract = z.object({
  ...RecordIdentityShape,
  box1GrossDistribution: Money,
  box2aTaxableAmount: Money,
  box2bTaxableNotDetermined: Flag,
  box2bTotalDistribution: Flag,
  box4FedWithheld: Money,
  box7DistributionCode: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase().replace(/\s+/g, ""))
    .pipe(z.string().regex(/^[0-9A-Z]{1,3}$/))
    .nullish(),
  box7IraSepSimple: Flag,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1099NecExtract = z.object({
  ...RecordIdentityShape,
  box1NonemployeeComp: Money,
  box4FedWithheld: Money,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1098Extract = z.object({
  ...RecordIdentityShape,
  box1MortgageInterest: Money,
  box2OutstandingPrincipal: Money,
  box5MortgageInsurancePremiums: Money,
  box6PointsPaid: Money,
  propertyTax: Money,
});

export const PriorYearForm1040Extract = z.object({
  variant: z.enum(["1040", "1040-sr", "1040-x", "1040-es", "1040-nr", "other"]).nullish(),
  filingStatus: z.enum(["single", "mfj", "hoh", "mfs"]).nullish(),
  dependentCount: z.number().int().min(0).max(100).nullish(),
  adjustedGrossIncome: Money,
  totalTax: Money,
  capitalGainOrLoss: Money,
  taxableInterest: Money,
  retirementDistributions: Money,
  shortTermLossCarryforward: Money,
  longTermLossCarryforward: Money,
  qbiLossCarryforward: Money,
  charitableCarryover: Money,
  detectedPayers: z.array(Text(120)).max(40).optional(),
  hadBrokerage: Flag,
  hadBankInterest: Flag,
  hadSideGig: Flag,
  hadRetirement: Flag,
});

export const PAGE_KINDS = ["tax_form", "continuation", "summary", "instructions", "prior_year_return", "blank", "unsupported"] as const;

export const NativePageExtractionSchema = z.object({
  pageKind: z.enum(PAGE_KINDS),
  taxYear: Year.nullable(),
  legibility: z.enum(["clear", "degraded", "illegible"]),
  formTypes: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
  uncertainFields: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
  note: z.string().trim().max(200).optional(),
  w2s: z.array(W2Extract).max(6).optional(),
  form1099Ints: z.array(Form1099IntExtract).max(12).optional(),
  form1099Divs: z.array(Form1099DivExtract).max(12).optional(),
  form1099BSummaries: z.array(Form1099BSummaryExtract).max(24).optional(),
  capitalLots: z.array(CapitalLotExtract).max(200).optional(),
  form1099Gs: z.array(Form1099GExtract).max(6).optional(),
  form1098Ts: z.array(Form1098TExtract).max(6).optional(),
  form1099Rs: z.array(Form1099RExtract).max(6).optional(),
  form1099Necs: z.array(Form1099NecExtract).max(6).optional(),
  form1099Miscs: z.array(Form1099MiscExtract).max(6).optional(),
  form3921s: z.array(Form3921Extract).max(6).optional(),
  form3922s: z.array(Form3922Extract).max(6).optional(),
  form1098s: z.array(Form1098Extract).max(6).optional(),
  form1099Ks: z.array(Form1099KExtract).max(6).optional(),
  formW2Gs: z.array(FormW2GExtract).max(6).optional(),
  form1098Es: z.array(Form1098EExtract).max(6).optional(),
  form1099Qs: z.array(Form1099QExtract).max(6).optional(),
  form1099SAs: z.array(Form1099SaExtract).max(6).optional(),
  form1095As: z.array(Form1095AExtract).max(6).optional(),
  ssa1099s: z.array(FormSsa1099Extract).max(6).optional(),
  form1099Ltcs: z.array(Form1099LtcExtract).max(6).optional(),
  form1099Cs: z.array(Form1099CExtract).max(6).optional(),
  scheduleK1s: z.array(ScheduleK1Extract).max(6).optional(),
  priorYearForm1040: PriorYearForm1040Extract.nullish(),
});

export type NativePageExtraction = z.infer<typeof NativePageExtractionSchema>;

export const RECORD_ARRAY_KEYS = [
  "w2s",
  "form1099Ints",
  "form1099Divs",
  "form1099BSummaries",
  "capitalLots",
  "form1099Gs",
  "form1098Ts",
  "form1099Rs",
  "form1099Necs",
  "form1099Miscs",
  "form3921s",
  "form3922s",
  "form1098s",
  "form1099Ks",
  "formW2Gs",
  "form1098Es",
  "form1099Qs",
  "form1099SAs",
  "form1095As",
  "ssa1099s",
  "form1099Ltcs",
  "form1099Cs",
  "scheduleK1s",
] as const satisfies readonly (keyof NativePageExtraction)[];

export const RECORDLESS_PAGE_KINDS = new Set<NativePageExtraction["pageKind"]>([
  "instructions",
  "prior_year_return",
  "blank",
  "unsupported",
]);

function schemaKeys(schema: unknown, keys = new Set<string>(), seen = new Set<unknown>()): Set<string> {
  if (!isFields(schema) || !isFields(schema._zod) || seen.has(schema)) return keys;
  const def = schema._zod.def;
  if (!isFields(def)) return keys;
  seen.add(schema);
  const shape = isFields(def.shape) ? def.shape : undefined;
  for (const [key, child] of Object.entries(shape ?? {})) schemaKeys(child, keys.add(key), seen);
  for (const child of [def.element, def.innerType, def.in, def.out]) schemaKeys(child, keys, seen);
  return keys;
}

const SCHEMA_KEYS = schemaKeys(NativePageExtractionSchema);
const TYPE_NAMES = new Set(["string", "number", "boolean", "object", "array", "null", "undefined", "bigint", "date", "nan", "int"]);
const ISSUE_CODE = /^[a-z][a-z_]{0,39}$/;

function typeName(value: unknown): string | undefined {
  return typeof value === "string" && TYPE_NAMES.has(value) ? value : undefined;
}

export function sanitizeSchemaIssues(err: unknown, limit = 5): string[] {
  const issues = isFields(err) ? err.issues : undefined;
  if (!Array.isArray(issues)) return [];
  return issues.slice(0, limit).map((issue: Record<string, unknown>) => {
    const raw = Array.isArray(issue.path) ? issue.path : typeof issue.path === "string" ? issue.path.split(/[.[\]]+/) : [];
    const path = raw
      .filter((segment) => segment !== "")
      .map((segment) =>
        typeof segment === "number" || /^\d+$/.test(String(segment)) ? "*" : SCHEMA_KEYS.has(String(segment)) ? segment : "?",
      )
      .join(".");
    const code = typeof issue.code === "string" && ISSUE_CODE.test(issue.code) ? issue.code : "unknown";
    const expected = typeName(issue.expected) ?? typeName(issue.origin);
    const received = typeName(issue.received) ?? typeName(/received (\w+)$/.exec(String(issue.message ?? ""))?.[1]);
    return [path || "$", code, ...(expected ? [`expected=${expected}`] : []), ...(received ? [`received=${received}`] : [])].join("|");
  });
}
