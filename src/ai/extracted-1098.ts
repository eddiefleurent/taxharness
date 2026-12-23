import { z } from "zod";
import { sumSafeCents } from "../tax/core/money.js";
import { NonNegativeCentsSchema } from "../tax/core/schemas.js";

const BoxCents = NonNegativeCentsSchema.nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));

const EvidenceSchema = z.record(z.string(), z.string()).optional();

export const ExtractedForm1098Schema = z.object({
  id: z.string().min(1),
  lender: z.string().min(1),
  box1MortgageInterestCents: BoxCents,
  box2OutstandingPrincipalCents: BoxCents,
  box5MortgageInsurancePremiumsCents: BoxCents,
  box6PointsPaidCents: BoxCents,
  box10PropertyTaxesCents: BoxCents,
  accountLast4: z.string().trim().max(16).nullish(),
  recipientName: z.string().trim().max(120).nullish(),
  ownerHint: z.enum(["primary", "spouse", "joint", "unknown"]).nullish(),
  corrected: z.boolean().nullish(),
  evidence: EvidenceSchema,
});
export type ExtractedForm1098 = z.output<typeof ExtractedForm1098Schema>;

export interface Form1098Record {
  id: string;
  lender: string;
  box1MortgageInterestCents: number;
  box2OutstandingPrincipalCents?: number;
  box5MortgageInsurancePremiumsCents?: number;
  box6PointsPaidCents: number;
  box10PropertyTaxesCents: number;
  accountLast4?: string;
  recipientName?: string;
  ownerHint?: "primary" | "spouse" | "joint" | "unknown";
  corrected?: boolean;
}

const blankAsZero = (v: number | null | undefined): number => v ?? 0;

export function toEngine1098(r: ExtractedForm1098): Form1098Record {
  return {
    id: r.id,
    lender: r.lender,
    box1MortgageInterestCents: blankAsZero(r.box1MortgageInterestCents),
    box2OutstandingPrincipalCents: blankAsZero(r.box2OutstandingPrincipalCents),
    box5MortgageInsurancePremiumsCents: blankAsZero(r.box5MortgageInsurancePremiumsCents),
    box6PointsPaidCents: blankAsZero(r.box6PointsPaidCents),
    box10PropertyTaxesCents: blankAsZero(r.box10PropertyTaxesCents),
    ...(r.accountLast4 ? { accountLast4: r.accountLast4 } : {}),
    ...(r.recipientName ? { recipientName: r.recipientName } : {}),
    ...(r.ownerHint ? { ownerHint: r.ownerHint } : {}),
    ...(r.corrected ? { corrected: true } : {}),
  };
}

export function sumForm1098Totals(records: readonly Form1098Record[]): {
  mortgageInterestCents: number;
  box2OutstandingPrincipalCents: number;
  box5MortgageInsurancePremiumsCents: number;
  propertyTaxesCents: number;
} {
  return {
    mortgageInterestCents: sumSafeCents(records.flatMap((r) => [r.box1MortgageInterestCents, r.box6PointsPaidCents])),
    box2OutstandingPrincipalCents: sumSafeCents(records.map((r) => r.box2OutstandingPrincipalCents ?? 0)),
    box5MortgageInsurancePremiumsCents: sumSafeCents(records.map((r) => r.box5MortgageInsurancePremiumsCents ?? 0)),
    propertyTaxesCents: sumSafeCents(records.map((r) => r.box10PropertyTaxesCents)),
  };
}
