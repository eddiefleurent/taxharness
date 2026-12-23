import { z } from "zod";
import { PACKET_FORMS } from "../tax/index.js";

export const FILED_CARRYOVER_KINDS = [
  "shortTermLossCarryforward",
  "longTermLossCarryforward",
  "passiveLossCarryforward",
  "nolPre2018Carryforward",
  "nolPost2017Carryforward",
  "amtCreditCarryforward",
  "qbiLossCarryforward",
  "qbiSstbLossCarryforward",
  "primaryIraBasis",
  "spouseIraBasis",
  "priorYearAgi",
  "priorYearTax",
  "foreignTaxCreditVintage",
  "charitableVintage",
] as const;

const printedAmount = z.string().trim().min(1).max(40);
const printedYear = z
  .string()
  .trim()
  .regex(/^\d{4}$/);
const legibility = z.enum(["clear", "degraded", "illegible"]);
const page = z.int().min(1).max(500);

const FiledReturnWireLineSchema = z.strictObject({
  form: z.enum(PACKET_FORMS),
  line: z.string().trim().min(1).max(64),
  state: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/)
    .optional(),
  page,
  printedLabel: z.string().trim().min(1).max(160),
  printedAmount: printedAmount.optional(),
  legibility,
});

const FiledReturnWireCarryoverSchema = z.strictObject({
  kind: z.enum(FILED_CARRYOVER_KINDS),
  basket: z.enum(["passive", "general", "foreign_branch"]).optional(),
  charityKind: z.enum(["cash", "nonCash", "conservation"]).optional(),
  originYear: printedYear.optional(),
  page,
  printedLabel: z.string().trim().min(1).max(160),
  printedAmount: printedAmount.optional(),
  legibility,
});

const FiledReturnWireSchema = z.strictObject({
  taxYear: printedYear.optional(),
  filingStatus: z.enum(["single", "mfj", "mfs", "hoh"]).optional(),
  lines: z.array(FiledReturnWireLineSchema).max(500),
  carryovers: z.array(FiledReturnWireCarryoverSchema).max(200).optional(),
  unreadablePages: z.array(page).max(500).optional(),
  needs_escalation: z.boolean(),
});
export type FiledReturnWire = z.output<typeof FiledReturnWireSchema>;
export type FiledReturnWireLine = z.output<typeof FiledReturnWireLineSchema>;
export type FiledReturnWireCarryover = z.output<typeof FiledReturnWireCarryoverSchema>;

const FiledReturnJudgeSchema = z.strictObject({
  readings: z.array(z.strictObject({ key: z.string().min(1).max(200), printedAmount: printedAmount.optional(), legibility })).max(700),
});

export function parseFiledReturnWire(text: string): FiledReturnWire {
  return FiledReturnWireSchema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")));
}

export function parseFiledReturnJudge(text: string) {
  return FiledReturnJudgeSchema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")));
}
