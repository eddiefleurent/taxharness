import { z } from "zod";

export interface FilerPerson {
  first: string;
  last: string;
  ssn: string;
}

export interface FilerIdentity {
  primary: FilerPerson;
  spouse?: FilerPerson;
  streetAddress: string;
  apt?: string;
  city: string;
  state: string;
  zip: string;
  bank?: { routingNumber: string; accountNumber: string; accountType: "checking" | "savings" };
}

const text = (max: number) => z.string().trim().min(1, "required").max(max, "too long");
const ssn = z
  .string()
  .transform((value) => value.replace(/[\s-]/g, ""))
  .refine((value) => /^\d{9}$/.test(value), "must be 9 digits");
const zip = z
  .string()
  .transform((value) => value.replace(/[\s-]/g, ""))
  .refine((value) => /^\d{5}(\d{4})?$/.test(value), "must be a 5 or 9 digit ZIP")
  .transform((value) => (value.length === 9 ? `${value.slice(0, 5)}-${value.slice(5)}` : value));

const FilerSchema = z.strictObject({
  firstName: text(40),
  lastName: text(60),
  ssn,
  spouseFirstName: text(40).optional(),
  spouseLastName: text(60).optional(),
  spouseSsn: ssn.optional(),
  streetAddress: text(80),
  apt: text(20).optional(),
  city: text(40),
  state: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/, "must be a 2-letter state code")
    .transform((value) => value.toUpperCase()),
  zip,
  routingNumber: z
    .string()
    .transform((value) => value.replace(/[\s-]/g, ""))
    .refine((value) => /^\d{9}$/.test(value), "must be 9 digits")
    .optional(),
  accountNumber: z
    .string()
    .transform((value) => value.replace(/[\s-]/g, ""))
    .refine((value) => /^[A-Za-z0-9]{1,17}$/.test(value), "must be 1-17 letters or digits")
    .optional(),
  accountType: z.enum(["checking", "savings"]).optional(),
});

const textProperty = { type: "string" };

export const FILER_JSON_SCHEMA = {
  type: "object",
  properties: {
    firstName: textProperty,
    lastName: textProperty,
    ssn: textProperty,
    spouseFirstName: textProperty,
    spouseLastName: textProperty,
    spouseSsn: textProperty,
    streetAddress: textProperty,
    apt: textProperty,
    city: textProperty,
    state: textProperty,
    zip: textProperty,
    routingNumber: textProperty,
    accountNumber: textProperty,
    accountType: { type: "string", enum: ["checking", "savings"] },
  },
  required: ["firstName", "lastName", "ssn", "streetAddress", "city", "state", "zip"],
  additionalProperties: false,
};

const FILER_KEYS = Object.keys(FilerSchema.shape).join(", ");

type FilerParseResult = { ok: true; filer: FilerIdentity | undefined } | { ok: false; error: string };

function failure(message: string): FilerParseResult {
  return { ok: false, error: `Invalid filer: ${message}` };
}

export function parseFiler(raw: unknown): FilerParseResult {
  if (raw === undefined) return { ok: true, filer: undefined };
  const parsed = FilerSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((issue) =>
        issue.code === "unrecognized_keys"
          ? `filer has unexpected field (allowed: ${FILER_KEYS})`
          : `${issue.path.join(".") || "filer"} ${issue.message}`,
      )
      .join("; ");
    return failure(detail);
  }
  const data = parsed.data;
  const spouseParts = [data.spouseFirstName, data.spouseLastName, data.spouseSsn];
  if (spouseParts.some((part) => part !== undefined) && spouseParts.some((part) => part === undefined)) {
    return failure("spouseFirstName, spouseLastName, and spouseSsn must be provided together");
  }
  const bankParts = [data.routingNumber, data.accountNumber];
  if (bankParts.some((part) => part !== undefined) && bankParts.some((part) => part === undefined)) {
    return failure("routingNumber and accountNumber must be provided together");
  }
  if (data.accountType !== undefined && data.routingNumber === undefined) {
    return failure("accountType requires routingNumber and accountNumber");
  }
  const filer: FilerIdentity = {
    primary: { first: data.firstName, last: data.lastName, ssn: data.ssn },
    streetAddress: data.streetAddress,
    city: data.city,
    state: data.state,
    zip: data.zip,
  };
  if (data.apt !== undefined) filer.apt = data.apt;
  if (data.spouseFirstName !== undefined && data.spouseLastName !== undefined && data.spouseSsn !== undefined) {
    filer.spouse = { first: data.spouseFirstName, last: data.spouseLastName, ssn: data.spouseSsn };
  }
  if (data.routingNumber !== undefined && data.accountNumber !== undefined) {
    filer.bank = { routingNumber: data.routingNumber, accountNumber: data.accountNumber, accountType: data.accountType ?? "checking" };
  }
  return { ok: true, filer };
}
