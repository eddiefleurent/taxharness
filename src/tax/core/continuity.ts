import { z } from "zod";
import { BASIS_LOSS_CATEGORIES } from "./schemas-pass-through.js";
import { NonNegativeCentsSchema as amount } from "./schemas-primitives.js";

const carryKinds = [
  "shortTerm",
  "longTerm",
  "qbi",
  "nol",
  "sstb",
  "amt",
  "ira",
  "spouseIra",
  "charityCash",
  "charityNonCash",
  "charityConservation",
  "ftcPassive",
  "ftcGeneral",
  "ftcForeignBranch",
  "passive",
  "depreciation",
  "section179",
  "installment",
  "wash",
  "basis",
  "at_risk",
  "investmentInterest",
  "mortgageCredit",
  "adoptionCredit",
  "homeOfficeOperating",
  "homeOfficeDepreciation",
  "cleanEnergyCredit",
  "form2555HousingDeduction",
  "depletion",
] as const;
export type CarryKind = (typeof carryKinds)[number];
export const FTC_BASKET_KINDS = { passive: "ftcPassive", general: "ftcGeneral", foreign_branch: "ftcForeignBranch" } as const;
const year = z.int().min(1980).max(2100);
const CarryEvidenceSchema = z.strictObject({
  page: z.int().min(1).max(500),
  printedLabel: z.string().trim().min(1).max(160),
  legibility: z.enum(["clear", "degraded"]),
  sourceKind: z.enum(["acroform", "byok_pdf", "local_mcp", "manual"]).optional(),
});
const CarryRowSchema = z.strictObject({
  kind: z.enum(carryKinds),
  amountCents: amount,
  originYear: year.optional(),
  source: z.string().min(1).optional(),
  lossCategory: z.enum(BASIS_LOSS_CATEGORIES).optional(),
  provenance: z.enum(["calculated", "user_attested"]),
  evidence: z.array(CarryEvidenceSchema).min(1).max(8).optional(),
  wash: z
    .strictObject({
      acquisitionId: z.string(),
      lossLotId: z.string(),
      securityKey: z.string(),
      microShares: z.int().positive(),
      tackedAcquiredDate: z.string(),
      replacementAcquiredDate: z.string().optional(),
    })
    .optional(),
});
export type CarryRow = z.infer<typeof CarryRowSchema>;
export const DOCUMENT_FORMS = [
  "primaryW2",
  "spouseW2",
  "interest",
  "dividends",
  "pension",
  "contractor",
  "miscellaneous",
  "brokerage",
  "socialSecurity",
  "digitalAssets",
  "hsaDistribution",
  "studentLoanInterest",
  "paymentCard",
] as const;
export const CarryoverLedgerSchema = z
  .strictObject({
    version: z.literal(1),
    reviewed: z.boolean().optional(),
    sourceYear: year,
    provenance: z.enum(["calculated", "user_attested"]),
    entries: z.array(CarryRowSchema).max(12000),
    expectedDocuments: z.array(z.strictObject({ form: z.enum(DOCUMENT_FORMS), issuer: z.string().trim().min(1) })).max(1400),
    warnings: z.array(z.string().max(500)).max(32),
  })
  .superRefine((ledger, ctx) => {
    for (const [i, row] of ledger.entries.entries()) {
      const age = row.originYear === undefined ? undefined : ledger.sourceYear + 1 - row.originYear;
      const term =
        row.kind === "charityConservation" ? 15 : row.kind.startsWith("charity") ? 5 : row.kind.startsWith("ftc") ? 10 : undefined;
      if (
        (age !== undefined && (age < 1 || (term !== undefined && age > term))) ||
        (term && age === undefined && row.provenance !== "user_attested") ||
        (row.kind === "wash") !== !!row.wash
      )
        ctx.addIssue({ code: "custom", path: ["entries", i], message: "Invalid carryover year or lot evidence." });
    }
    if ((ledger.provenance === "user_attested" || ledger.entries.some((r) => r.provenance === "user_attested")) && !ledger.warnings.length)
      ctx.addIssue({ code: "custom", path: ["warnings"], message: "Attested history needs a review warning." });
  });
export type CarryoverLedger = z.infer<typeof CarryoverLedgerSchema>;
