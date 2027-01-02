import { z } from "zod";

const safeIntCents = (min = -Number.MAX_SAFE_INTEGER) =>
  z.number().int().min(min).max(Number.MAX_SAFE_INTEGER).refine(Number.isSafeInteger, "Must be a safe integer");

export const CentsSchema = safeIntCents();
export const NonNegativeCentsSchema = safeIntCents(0);
export const zeroCents = NonNegativeCentsSchema.default(0);
export const signedZeroCents = CentsSchema.default(0);
export const falseBool = z.boolean().default(false);
export const monthCount = z.number().int().min(0).max(12);
export const careMonths = monthCount.default(0);
export const MAX_TEXT_FIELD_LENGTH = 500;
export const nonEmpty = z.string().min(1).max(MAX_TEXT_FIELD_LENGTH);
export const optText = z.string().max(MAX_TEXT_FIELD_LENGTH).trim().min(1).optional();
export const vehicleVinSchema = z
  .string()
  .max(MAX_TEXT_FIELD_LENGTH)
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{17}$/, "Expected a 17-character vehicle identification number (letters and digits only).")
  .optional()
  .describe(
    "17-character VIN for Schedule 1-A car loan interest. Set it only when one vehicle accounts for all qualifiedAutoLoanInterestCents; omit it for two vehicles and split the rows by hand.",
  );
export const ownerSchema = z.enum(["primary", "spouse"]);
export const STATEMENT_LIFECYCLE_FIELDS = {
  accountLast4: optText,
  accountLast4Inferred: z.boolean().optional(),
  recipientName: optText,
  ownerHint: z.enum(["primary", "spouse", "joint", "unknown"]).optional(),
  corrected: z.boolean().optional(),
} as const;
export const QualifyingChildCountSchema = z.number().int().min(0).max(99);

export const FILING_STATUSES = ["single", "mfj", "hoh", "mfs"] as const;
export const FilingStatusSchema = z.enum(FILING_STATUSES);
export type FilingStatus = z.infer<typeof FilingStatusSchema>;

const usStatesA = ["AK", "AL", "AR", "AZ", "CA", "CO", "CT", "DC", "DE", "FL", "GA", "HI", "IA"] as const;
const usStatesB = ["ID", "IL", "IN", "KS", "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO", "MS"] as const;
const usStatesC = ["MT", "NC", "ND", "NE", "NH", "NJ", "NM", "NV", "NY", "OH", "OK", "OR", "PA"] as const;
const usStatesD = ["RI", "SC", "SD", "TN", "TX", "UT", "VA", "VT", "WA", "WI", "WV", "WY"] as const;
export const US_STATE_CODES = [...usStatesA, ...usStatesB, ...usStatesC, ...usStatesD] as const;
export const W2_STATE_POSTAL_CODES = [...US_STATE_CODES, "AS", "GU", "MP", "PR", "VI"] as const;
export const STATE_CODES = ["none", ...US_STATE_CODES] as const;
export const StateCodeSchema = z.enum(STATE_CODES);
export type StateCode = z.infer<typeof StateCodeSchema>;
