import { z } from "zod";
import type { EngineWarning } from "./engine-warning.js";
import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./return-tax-params.js";
import { type FilingStatus, NonNegativeCentsSchema, nonEmpty } from "./schemas-forms.js";
import { ratioPhaseoutCents, taperRoundingFor } from "./tapers.js";

const Form8863StudentSchema = z.object({
  details: z
    .object({
      name: z.string().optional(),
      ssn: z.string().optional(),
      noSecondInstitution: z.boolean().optional(),
      institution: z.string().optional(),
      address: z.string().optional(),
      ein: z.string().optional(),
      received1098T: z.boolean().optional(),
      prior1098TBox7: z.boolean().optional(),
      fourPriorYears: z.boolean().optional(),
      halfTime: z.boolean().optional(),
      completedFourYears: z.boolean().optional(),
      felony: z.boolean().optional(),
    })
    .optional(),
  id: nonEmpty,
  creditType: z.enum(["aotc", "llc"]),
  qualifiedExpensesCents: NonNegativeCentsSchema,
  nyQualifiedTuitionCents: NonNegativeCentsSchema.optional(),
  meetsAotcEligibility: z.boolean().default(true),
});

export const Form8863InputSchema = z.object({
  students: z.array(Form8863StudentSchema).max(20),
  underAge24KiddieTaxIneligible: z.boolean().default(false),
});

export type Form8863Student = z.infer<typeof Form8863StudentSchema>;
export type Form8863Input = z.infer<typeof Form8863InputSchema>;

export interface Form8863StudentResult {
  id: string;
  creditType: "aotc" | "llc";
  qualifiedExpensesCents: number;
  aotcEligible: boolean;
  tentativeAotcCents: number;
}

export interface Form8863Result {
  students: Form8863StudentResult[];
  filingStatusEligible: boolean;
  magiCents: number;
  section911AddBackCents: number;
  phaseoutStartCents: number;
  phaseoutEndCents: number;
  eligibleAotcStudentCount: number;
  tentativeAotcCents: number;
  llcQualifiedExpensesCents: number;
  tentativeLlcCents: number;
  phasedOutAotcCents: number;
  phasedOutLlcCents: number;
  refundableAotcCents: number;
  nonrefundableAotcTentativeCents: number;
  tentativeNonrefundableCents: number;
  nonrefundableCreditCents: number;
}

interface PhaseoutRow {
  eligible: boolean;
  phaseoutStartCents: number;
  phaseoutEndCents: number;
}

const SINGLE_LIKE: PhaseoutRow = { eligible: true, phaseoutStartCents: 8_000_000, phaseoutEndCents: 9_000_000 };

const PHASEOUT_BY_STATUS: Record<FilingStatus, PhaseoutRow> = {
  single: SINGLE_LIKE,
  hoh: SINGLE_LIKE,
  mfj: { eligible: true, phaseoutStartCents: 16_000_000, phaseoutEndCents: 18_000_000 },
  mfs: { eligible: false, phaseoutStartCents: 0, phaseoutEndCents: 0 },
};

const AOTC_FIRST_TIER_CENTS = 200_000;
const AOTC_SECOND_TIER_CENTS = 200_000;
const AOTC_SECOND_TIER_RATE = 0.25;
const AOTC_REFUNDABLE_RATE = 0.4;
const LLC_EXPENSE_CAP_CENTS = 1_000_000;
const LLC_RATE = 0.2;

function tentativeAotcForStudent(student: Form8863Student, math: LineMath): number {
  if (student.creditType !== "aotc" || !student.meetsAotcEligibility) return 0;
  const expenses = math.line(student.qualifiedExpensesCents);
  const firstTier = Math.min(AOTC_FIRST_TIER_CENTS, expenses);
  const secondTier = Math.min(AOTC_SECOND_TIER_CENTS, Math.max(0, expenses - AOTC_FIRST_TIER_CENTS));
  return sumSafeCents([firstTier, math.applyRate(secondTier, AOTC_SECOND_TIER_RATE)]);
}

function phaseOut(tentativeCents: number, agiCents: number, row: PhaseoutRow, math: LineMath): number {
  if (!row.eligible || tentativeCents <= 0) return 0;
  return ratioPhaseoutCents({
    maxCents: math.line(tentativeCents),
    floorCents: 0,
    incomeCents: agiCents,
    startCents: row.phaseoutStartCents,
    rangeCents: sumSafeCents([row.phaseoutEndCents, -row.phaseoutStartCents]),
    rounding: taperRoundingFor(math),
    basis: "remaining",
  });
}

function form8863Warnings(input: Form8863Input, row: PhaseoutRow): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (!row.eligible && input.students.length > 0) {
    warnings.push({
      code: "FORM_8863_MFS_INELIGIBLE",
      message:
        "Married filing separately returns cannot claim the American opportunity or lifetime learning credit under IRC section 25A(g)(6). No education credit is claimed.",
    });
  }
  for (const student of input.students) {
    if (student.creditType === "aotc" && !student.meetsAotcEligibility) {
      warnings.push({
        code: "FORM_8863_AOTC_STUDENT_INELIGIBLE",
        message: `Student ${student.id} does not meet the American opportunity credit eligibility requirements. No American opportunity credit is claimed for this student.`,
      });
    }
  }
  return warnings;
}

export function calculateForm8863(
  input: Form8863Input,
  params: ReturnTaxParams,
  magiCents: number,
  taxLimitCents: number,
  math: LineMath,
  section911AddBackCents = 0,
): { result: Form8863Result; warnings: EngineWarning[] } {
  const row = PHASEOUT_BY_STATUS[params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus];
  const students: Form8863StudentResult[] = input.students.map((student) => ({
    id: student.id,
    creditType: student.creditType,
    qualifiedExpensesCents: math.line(student.qualifiedExpensesCents),
    aotcEligible: student.creditType === "aotc" && student.meetsAotcEligibility,
    tentativeAotcCents: tentativeAotcForStudent(student, math),
  }));
  const tentativeAotcCents = sumSafeCents(students.map((s) => s.tentativeAotcCents));
  const llcQualifiedExpensesCents = Math.min(
    LLC_EXPENSE_CAP_CENTS,
    sumSafeCents(input.students.filter((s) => s.creditType === "llc").map((s) => math.line(s.qualifiedExpensesCents))),
  );
  const tentativeLlcCents = math.applyRate(llcQualifiedExpensesCents, LLC_RATE);
  const phasedOutAotcCents = phaseOut(tentativeAotcCents, magiCents, row, math);
  const phasedOutLlcCents = phaseOut(tentativeLlcCents, magiCents, row, math);
  const refundableAotcCents = input.underAge24KiddieTaxIneligible ? 0 : math.applyRate(phasedOutAotcCents, AOTC_REFUNDABLE_RATE);
  const nonrefundableAotcTentativeCents = sumSafeCents([phasedOutAotcCents, -refundableAotcCents]);
  const tentativeNonrefundableCents = sumSafeCents([nonrefundableAotcTentativeCents, phasedOutLlcCents]);
  const nonrefundableCreditCents = Math.min(Math.max(0, taxLimitCents), tentativeNonrefundableCents);
  return {
    result: {
      students,
      filingStatusEligible: row.eligible,
      magiCents,
      section911AddBackCents,
      phaseoutStartCents: row.phaseoutStartCents,
      phaseoutEndCents: row.phaseoutEndCents,
      eligibleAotcStudentCount: students.filter((s) => s.aotcEligible).length,
      tentativeAotcCents,
      llcQualifiedExpensesCents,
      tentativeLlcCents,
      phasedOutAotcCents,
      phasedOutLlcCents,
      refundableAotcCents,
      nonrefundableAotcTentativeCents,
      tentativeNonrefundableCents,
      nonrefundableCreditCents,
    },
    warnings: form8863Warnings(input, row),
  };
}
