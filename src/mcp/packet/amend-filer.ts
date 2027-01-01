import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { isJointSpouseReturn } from "../../tax/states/joint-spouse.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import { applyFilerToFederalPacket, applyFilerToPrefixedStatePacket } from "../filer/fields.js";
import { type FilerIdentity, parseFiler } from "../filer/input.js";

const stringField = { type: "string" };
const taxInput = { type: "object" };
const amount = { type: "integer", minimum: 0 };
const filedValueProperty = { type: "object" };

export const amendmentSchema = {
  type: "object",
  additionalProperties: false,
  required: ["amendment"],
  oneOf: [{ required: ["input"] }, { required: ["inputPath"] }, { required: ["workspace"] }],
  properties: {
    input: taxInput,
    inputPath: { type: "string" },
    workspace: { type: "string" },
    intent: INTENT_SCHEMA_PROPERTY,
    outputDir: { type: "string" },
    packet: { type: "boolean" },
    filer: {
      description: "As in taxharness_filing_packet",
      type: "object",
      properties: {
        firstName: stringField,
        lastName: stringField,
        ssn: stringField,
        streetAddress: stringField,
        city: stringField,
        state: stringField,
        zip: stringField,
        spouseFirstName: stringField,
        spouseLastName: stringField,
        spouseSsn: stringField,
        apt: stringField,
      },
      required: ["firstName", "lastName", "ssn", "streetAddress", "city", "state", "zip"],
    },
    filedValues: filedValueProperty,
    amendment: {
      type: "object",
      additionalProperties: false,
      required: ["original", "previouslyAdjusted", "paidCents", "overpaymentCents", "reason", "confirmed"],
      properties: {
        original: {
          type: "object",
          description: "TaxReturnInput as filed",
          properties: { taxYear: { type: "integer" }, filingStatus: stringField, state: stringField, roundingMode: stringField },
          required: ["taxYear", "filingStatus", "state", "roundingMode"],
        },
        adjusted: taxInput,
        previouslyAdjusted: { type: "boolean" },
        paidCents: amount,
        overpaymentCents: amount,
        statePayments: {
          description: "{ST:{paidCents,overpaymentCents}} for packet",
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { paidCents: amount, overpaymentCents: amount },
            required: ["paidCents", "overpaymentCents"],
          },
        },
        filedValues: filedValueProperty,
        reason: { type: "string", enum: ["income", "deductions", "credits", "payments", "other"] },
        confirmed: { type: "boolean", const: true },
      },
    },
  },
};

export function parseAmendFiler(
  rawFiler: unknown,
  input: TaxReturnInput,
): { ok: true; filer: FilerIdentity | undefined } | { ok: false; error: string } {
  const parsed = parseFiler(rawFiler);
  if (!parsed.ok) return parsed;
  const filer = parsed.filer;
  if (filer) {
    if (isJointSpouseReturn(input) && !filer.spouse) {
      return { ok: false, error: "Invalid filer: spouseFirstName, spouseLastName, and spouseSsn are required for a joint (mfj) return." };
    }
    if (filer.spouse && !isJointSpouseReturn(input) && input.filingStatus !== "mfs") {
      return { ok: false, error: "Invalid filer: spouse fields cannot be provided for a non-joint return." };
    }
  }
  return { ok: true, filer };
}

export function applyAmendFilerToFederal(bytes: Uint8Array, filer: FilerIdentity, input: TaxReturnInput): Promise<Uint8Array> {
  return applyFilerToFederalPacket(bytes, filer, false, input, undefined, "f1040x");
}

export function applyAmendFilerToState(
  bytes: Uint8Array,
  templateKeys: readonly string[],
  filer: FilerIdentity,
  input: TaxReturnInput,
): Promise<Uint8Array> {
  return applyFilerToPrefixedStatePacket(bytes, templateKeys, filer, input);
}
