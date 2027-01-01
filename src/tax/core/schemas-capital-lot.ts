import { z } from "zod";
import { additionalStates } from "./schemas-forms.js";
import { CentsSchema, NonNegativeCentsSchema, nonEmpty, optText, STATEMENT_LIFECYCLE_FIELDS, zeroCents } from "./schemas-primitives.js";

const LOT_BASIS_FIELDS = {
  esppOrdinaryIncomeCents: NonNegativeCentsSchema.optional(),
  washBasisAdjustmentCents: NonNegativeCentsSchema.optional(),
  basisReductionCents: NonNegativeCentsSchema.optional(),
  basisAcquisitionId: optText,
};

const QSBS_LOT_FIELDS = {
  isQsbs: z.boolean().optional(),
  qsbsIssuer: optText,
  qsbsAcquiredDate: z.string().optional(),
  qsbsExclusionPercent: z.union([z.literal(50), z.literal(75), z.literal(100)]).optional(),
  qsbsPriorEligibleGainCents: NonNegativeCentsSchema.optional().describe(
    "Aggregate IRC section 1202(b)(1)(A) eligible gain taken into account for this issuer in prior taxable years, in integer cents.",
  ),
  qsbsPriorExcludedCents: NonNegativeCentsSchema.optional().describe(
    "Retired legacy alias for qsbsPriorEligibleGainCents; kept so saved drafts load.",
  ),
  qsbsAggregateBasisCents: NonNegativeCentsSchema.optional(),
  section1045RolloverCostCents: NonNegativeCentsSchema.optional(),
  section1045ReplacementDate: z.string().optional(),
  section1045ReplacementIssuer: optText,
};

const QOF_LOT_FIELDS = {
  qofDeferredGainCents: NonNegativeCentsSchema.optional(),
  qofEin: optText,
  qofInvestmentDate: z.string().optional(),
  isMarkToMarket: z.boolean().optional(),
};

const LOT_WITHHOLDING_FIELDS = {
  box4FedWithheldCents: NonNegativeCentsSchema.optional().describe(
    "Form 1099-B or 1099-DA Box 4 federal income tax withheld on this sale in integer cents. Enter a payer-level total on one lot only.",
  ),
  state: z.string().optional().describe("Form 1099-B or 1099-DA Box 14 state for Box 16 withholding."),
  box16StateWithholdingCents: NonNegativeCentsSchema.optional().describe(
    "Form 1099-B or 1099-DA Box 16 state tax withheld on this sale in integer cents. Enter a payer-level total on one lot only.",
  ),
  additionalStates,
};

export const CapitalAdjustmentCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z](?:[ ,]*[A-Z])*$/)
  .transform((codes) => [...new Set(codes.replace(/[ ,]/g, ""))].sort().join(""));

export const CapitalLotSchema = z.object({
  id: nonEmpty,
  source: z.enum(["1099-b", "crypto"]),
  broker: nonEmpty,
  description: nonEmpty,
  symbol: optText,
  cusip: optText,
  accountId: optText,
  accountType: optText,
  quantity: z.number().positive().optional(),
  term: z.enum(["short", "long"]),
  covered: z
    .boolean()
    .default(true)
    .describe(
      "Whether cost basis was reported to the IRS (Form 8949 Box A/D for 1099-B or G/J for crypto when true; B/E/C/F or H/K/I/L when false).",
    ),
  reportedOn1099B: z
    .boolean()
    .optional()
    .describe(
      "Whether the transaction was reported on Form 1099-B or 1099-DA (true for Box B/E/H/K, false for Box C/F/I/L). TaxReturnInput derives the Form 8949 box from source, term, covered, and reportedOn1099B (form8949Box is accepted only by taxharness_submit_extraction).",
    ),
  dateAcquired: z.string().optional(),
  dateSold: z.string().optional(),
  proceedsCents: CentsSchema,
  costBasisCents: CentsSchema,
  washSaleDisallowedCents: zeroCents,
  ...LOT_BASIS_FIELDS,
  adjustmentCents: CentsSchema.optional().describe(
    "Signed Form 8949 column (g) gain/loss adjustment in integer cents — NEGATIVE increases basis (e.g. Code B on a $0-basis RSU lot with $18,000 FMV is -1800000, opposite FreeTaxUSA's positive corrected basis).",
  ),
  adjustmentCode: CapitalAdjustmentCodeSchema.optional().describe(
    'Form 8949 column (f) adjustment code(s), e.g. "B" for RSU/ESPP basis adjustment.',
  ),
  ...QSBS_LOT_FIELDS,
  ...QOF_LOT_FIELDS,
  ...LOT_WITHHOLDING_FIELDS,
  owner: z.enum(["primary", "spouse", "joint"]).optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});

export type CapitalLot = z.infer<typeof CapitalLotSchema>;
