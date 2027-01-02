import { z } from "zod";
import { isRecord } from "./core/guards.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { CentsSchema, type FilingStatus, NonNegativeCentsSchema, type TaxReturnInput, TaxReturnInputSchema } from "./core/schemas.js";

import { buildMfsSplitInputs, buildSpouseMfsInput, hasSpouseDataOnReturn } from "./scenario-plan-mfs.js";

export { buildSpouseMfsInput };

export const MAX_PLAN_SCENARIOS = 20;

const OwnerSchema = z.enum(["primary", "spouse"]);
const LotOwnerSchema = z.enum(["primary", "spouse", "joint"]);
const BaseScenarioFields = { id: z.string().trim().min(1).max(64).optional(), label: z.string().trim().min(1).max(120).optional() };

const ScenarioSpecSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...BaseScenarioFields,
    kind: z.literal("roth_conversion"),
    amountCents: NonNegativeCentsSchema,
    owner: OwnerSchema.optional(),
  }),
  z.strictObject({
    ...BaseScenarioFields,
    kind: z.literal("capital_gain_harvest"),
    amountCents: CentsSchema,
    term: z.enum(["long", "short"]).optional(),
    owner: LotOwnerSchema.optional(),
  }),
  z.strictObject({
    ...BaseScenarioFields,
    kind: z.literal("traditional_401k_or_ira"),
    amountCents: NonNegativeCentsSchema,
    accountType: z.enum(["401k", "ira"]).optional(),
    owner: OwnerSchema.optional(),
  }),
  z.strictObject({
    ...BaseScenarioFields,
    kind: z.literal("hsa_contribution"),
    amountCents: NonNegativeCentsSchema,
    owner: OwnerSchema.optional(),
    coverage: z.enum(["self", "family"]).optional(),
  }),
  z.strictObject({ ...BaseScenarioFields, kind: z.literal("charitable_gift"), amountCents: NonNegativeCentsSchema }),
  z.strictObject({
    ...BaseScenarioFields,
    kind: z.literal("filing_status_compare"),
    targetFilingStatus: z.enum(["mfj", "mfs"]).optional(),
  }),
  z.strictObject({ ...BaseScenarioFields, kind: z.literal("custom_patch"), patch: z.record(z.string(), z.unknown()) }),
]);

export type ScenarioSpec = z.infer<typeof ScenarioSpecSchema>;
export const ScenarioListSchema = z.array(ScenarioSpecSchema).min(1).max(MAX_PLAN_SCENARIOS);

const MARRIED_COUNTERPART: Partial<Record<FilingStatus, "mfj" | "mfs">> = { mfj: "mfs", mfs: "mfj" };
const FORBIDDEN_MERGE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const STATES_TAXING_401K_DEFERRALS: ReadonlySet<string> = new Set(["PA"]);
const EXPLICIT_ALLOCATION_KEYS = ["totalCents", "taxpayerCents", "spouseCents"] as const;

function hasExplicitAllocationKey(value: Record<string, unknown>): boolean {
  return EXPLICIT_ALLOCATION_KEYS.some((key) => Object.hasOwn(value, key));
}

function isForm8958AllocationVariantSwitch(
  path: readonly string[],
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
): boolean {
  if (path.length !== 3 || path[0] !== "form8958") return false;
  if (path[1] !== "stateWithholding" && path[1] !== "stateEstimatedPayments") return false;
  return (
    (hasExplicitAllocationKey(patch) && Object.hasOwn(existing, "ownershipItems")) ||
    (Object.hasOwn(patch, "ownershipItems") && hasExplicitAllocationKey(existing))
  );
}

export function mergeCustomPatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const existing = out[key];
    const nextPath = [...path, key];
    out[key] =
      isRecord(value) && isRecord(existing) && !isForm8958AllocationVariantSwitch(nextPath, existing, value)
        ? mergeCustomPatch(existing, value, nextPath)
        : value;
  }
  return out;
}

export function defaultLabelFor(spec: ScenarioSpec): string {
  switch (spec.kind) {
    case "roth_conversion":
      return `Roth conversion +$${(spec.amountCents / 100).toLocaleString("en-US")}`;
    case "capital_gain_harvest":
      return `${spec.term === "short" ? "STCG" : "LTCG"} harvest ${spec.amountCents >= 0 ? "+" : "-"}$${(Math.abs(spec.amountCents) / 100).toLocaleString("en-US")}`;
    case "traditional_401k_or_ira":
      return `${spec.accountType === "ira" ? "Traditional IRA" : "Pre-tax 401(k)/IRA"} +$${(spec.amountCents / 100).toLocaleString("en-US")}`;
    case "hsa_contribution":
      return `HSA contribution +$${(spec.amountCents / 100).toLocaleString("en-US")}`;
    case "charitable_gift":
      return `Charitable cash gift +$${(spec.amountCents / 100).toLocaleString("en-US")}`;
    case "filing_status_compare":
      return `Filing status compare (${(spec.targetFilingStatus ?? "mfs").toUpperCase()})`;
    case "custom_patch":
      return "Custom scenario patch";
  }
}

interface AppliedScenario {
  input: TaxReturnInput;
  actionIncomeDeltaCents: number | null;
  notes: string[];
  computeMfsHousehold: boolean;
  spouseMfsInput?: TaxReturnInput;
}

function inapplicableSpouseScenario(baseInput: TaxReturnInput, actionName: string): AppliedScenario | undefined {
  const params = taxParamsFor(baseInput.taxYear, baseInput.filingStatus, baseInput.qualifyingSurvivingSpouse === true);
  if (params.includesSpouseWages) return undefined;
  const statusLabel = baseInput.qualifyingSurvivingSpouse === true ? "QSS" : baseInput.filingStatus.toUpperCase();
  return {
    input: baseInput,
    actionIncomeDeltaCents: 0,
    notes: [`Spouse ${actionName} is not applicable on a ${statusLabel} return; base return left unchanged.`],
    computeMfsHousehold: false,
  };
}

export function applyScenarioToInput(baseInput: TaxReturnInput, spec: ScenarioSpec, index: number): AppliedScenario {
  const notes: string[] = [];
  if (spec.kind === "roth_conversion") {
    if (spec.amountCents === 0) return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
    const owner = spec.owner ?? "primary";
    if (owner === "spouse") {
      const inapplicable = inapplicableSpouseScenario(baseInput, "Roth conversion");
      if (inapplicable) return inapplicable;
    }
    const existing8606 = owner === "spouse" ? baseInput.spouseForm8606 : baseInput.form8606;
    if (
      existing8606 &&
      existing8606.yearEndTraditionalIraValueCents > 0 &&
      spec.amountCents > existing8606.yearEndTraditionalIraValueCents
    ) {
      notes.push(
        "Requested Roth conversion exceeded the entered year-end traditional IRA balance; projected year-end traditional IRA value was floored at $0.",
      );
    }
    const updated8606 = existing8606
      ? {
          ...existing8606,
          yearEndTraditionalIraValueCents: Math.max(0, sumSafeCents([existing8606.yearEndTraditionalIraValueCents, -spec.amountCents])),
          ...(existing8606.rothConversionCents > 0
            ? { rothConversionCents: sumSafeCents([existing8606.rothConversionCents, spec.amountCents]) }
            : {}),
        }
      : undefined;
    const next = TaxReturnInputSchema.parse({
      ...baseInput,
      form1099Rs: [
        ...baseInput.form1099Rs,
        {
          id: `scenario-roth-${index + 1}`,
          payer: "Scenario Roth Conversion",
          box1GrossDistributionCents: spec.amountCents,
          box2aTaxableAmountCents: spec.amountCents,
          box4FedWithheldCents: 0,
          box7DistributionCode: "2",
          iraSepSimple: true,
          isRothConversion: true,
          earlyDistributionException: true,
          owner,
        },
      ],
      ...(owner === "spouse" ? { spouseForm8606: updated8606 } : { form8606: updated8606 }),
    });
    return { input: next, actionIncomeDeltaCents: spec.amountCents, notes, computeMfsHousehold: false };
  }

  if (spec.kind === "capital_gain_harvest") {
    if (spec.amountCents === 0) return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
    const term = spec.term ?? "long";
    const owner = spec.owner ?? "primary";
    if (owner === "spouse") {
      const inapplicable = inapplicableSpouseScenario(baseInput, "capital gain harvest");
      if (inapplicable) return inapplicable;
    }
    const next = TaxReturnInputSchema.parse({
      ...baseInput,
      capitalLots: [
        ...baseInput.capitalLots,
        {
          id: `scenario-cg-${index + 1}`,
          source: "1099-b",
          broker: "Scenario Planner",
          description: "Scenario Capital Gain Harvest",
          term,
          covered: true,
          dateAcquired: term === "long" ? `${baseInput.taxYear - 2}-01-15` : `${baseInput.taxYear}-01-15`,
          dateSold: `${baseInput.taxYear}-06-15`,
          proceedsCents: Math.max(0, spec.amountCents),
          costBasisCents: Math.max(0, -spec.amountCents),
          owner,
        },
      ],
    });
    return { input: next, actionIncomeDeltaCents: spec.amountCents, notes, computeMfsHousehold: false };
  }

  if (spec.kind === "traditional_401k_or_ira") {
    if (spec.amountCents === 0) return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
    const owner = spec.owner ?? "primary";
    if (owner === "spouse") {
      const inapplicable = inapplicableSpouseScenario(baseInput, "traditional 401(k)/IRA contribution");
      if (inapplicable) return inapplicable;
    }
    const ownerHasW2 = baseInput.w2s.some((w) => w.owner === owner && w.box1WagesCents > 0);
    const accountType = spec.accountType ?? (ownerHasW2 ? "401k" : "ira");
    if (accountType === "401k") {
      if (!ownerHasW2) {
        notes.push(`No positive W-2 Box 1 wages for ${owner}; pre-tax 401(k) deferral requires W-2 wages.`);
        return { input: baseInput, actionIncomeDeltaCents: -spec.amountCents, notes, computeMfsHousehold: false };
      }
      let remaining = spec.amountCents;
      const updatedW2s = baseInput.w2s.map((w) => {
        if (w.owner !== owner || remaining <= 0 || w.box1WagesCents <= 0) return w;
        const deferral = Math.min(remaining, w.box1WagesCents);
        remaining = sumSafeCents([remaining, -deferral]);
        const nextBox1 = sumSafeCents([w.box1WagesCents, -deferral]);
        const w2State = (w.state.trim() || (baseInput.state !== "none" ? baseInput.state : "")).toUpperCase();
        const nextBox16 =
          w.box16StateWagesCents > 0
            ? STATES_TAXING_401K_DEFERRALS.has(w2State)
              ? w.box16StateWagesCents
              : Math.max(0, sumSafeCents([w.box16StateWagesCents, -deferral]))
            : 0;
        const nextBox5 = w.box5MedicareWagesCents ?? ((w.rrtaCompensationCents ?? 0) > 0 ? undefined : w.box1WagesCents);
        return {
          ...w,
          box1WagesCents: nextBox1,
          box16StateWagesCents: nextBox16,
          ...(nextBox5 !== undefined ? { box5MedicareWagesCents: nextBox5 } : {}),
          box12: [...(w.box12 ?? []), { code: "D", amountCents: deferral }],
          box13: { ...w.box13, retirementPlan: true },
        };
      });
      if (remaining > 0) {
        notes.push(`Requested 401(k) deferral exceeded available ${owner} W-2 Box 1 wages by ${remaining} cents.`);
      }
      return {
        input: TaxReturnInputSchema.parse({ ...baseInput, w2s: updatedW2s }),
        actionIncomeDeltaCents: -sumSafeCents([spec.amountCents, -remaining]),
        notes,
        computeMfsHousehold: false,
      };
    }
    const existingIra = baseInput.iraDeduction;
    const ownerEntry = owner === "spouse" ? existingIra?.spouse : existingIra?.primary;
    const nextOwner = {
      ...ownerEntry,
      traditionalContributionCents: sumSafeCents([ownerEntry?.traditionalContributionCents ?? 0, spec.amountCents]),
    };
    const nextIra = owner === "spouse" ? { ...existingIra, spouse: nextOwner } : { ...existingIra, primary: nextOwner };
    return {
      input: TaxReturnInputSchema.parse({ ...baseInput, iraDeduction: nextIra }),
      actionIncomeDeltaCents: -spec.amountCents,
      notes,
      computeMfsHousehold: false,
    };
  }

  if (spec.kind === "hsa_contribution") {
    if (spec.amountCents === 0) return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
    const owner = spec.owner ?? "primary";
    if (owner === "spouse") {
      const inapplicable = inapplicableSpouseScenario(baseInput, "HSA contribution");
      if (inapplicable) return inapplicable;
    }
    const params = taxParamsFor(baseInput.taxYear, baseInput.filingStatus, baseInput.qualifyingSurvivingSpouse === true);
    const existingHsa = baseInput.hsa;
    const fallbackCoverage = params.includesSpouseWages ? "family" : "self";
    const resolvedExistingCoverage = owner === "spouse" ? (existingHsa?.spouseCoverage ?? existingHsa?.coverage) : existingHsa?.coverage;
    if (spec.coverage === undefined && resolvedExistingCoverage === undefined && fallbackCoverage === "family") {
      notes.push(
        'Assumed "family" HDHP coverage because coverage was omitted on a joint return; specify coverage: "self" if only self-only HDHP coverage applies.',
      );
    }
    const nextHsa =
      owner === "spouse"
        ? {
            ...existingHsa,
            spouseCoverage: spec.coverage ?? existingHsa?.spouseCoverage ?? existingHsa?.coverage ?? fallbackCoverage,
            spouseDirectContributionsCents: sumSafeCents([existingHsa?.spouseDirectContributionsCents ?? 0, spec.amountCents]),
          }
        : {
            ...existingHsa,
            coverage: spec.coverage ?? existingHsa?.coverage ?? fallbackCoverage,
            directContributionsCents: sumSafeCents([existingHsa?.directContributionsCents ?? 0, spec.amountCents]),
          };
    return {
      input: TaxReturnInputSchema.parse({ ...baseInput, hsa: nextHsa }),
      actionIncomeDeltaCents: -spec.amountCents,
      notes,
      computeMfsHousehold: false,
    };
  }

  if (spec.kind === "charitable_gift") {
    if (spec.amountCents === 0) return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
    const existingA = baseInput.scheduleA;
    if (!existingA && baseInput.itemizedDeductionsCents > 0) {
      notes.push(
        "Preserved existing itemizedDeductionsCents subtotal and added the cash gift directly; supply a detailed scheduleA breakdown to apply IRC section 170 charitable AGI limits.",
      );
      return {
        input: TaxReturnInputSchema.parse({
          ...baseInput,
          itemizedDeductionsCents: sumSafeCents([baseInput.itemizedDeductionsCents, spec.amountCents]),
        }),
        actionIncomeDeltaCents: -spec.amountCents,
        notes,
        computeMfsHousehold: false,
      };
    }
    if (
      !existingA &&
      baseInput.itemizedDeductionsCents === 0 &&
      (baseInput.form1098s?.length ?? 0) === 0 &&
      baseInput.electItemized !== true &&
      baseInput.spouseItemizes !== true &&
      baseInput.primaryClaimable !== true
    ) {
      const params = taxParamsFor(baseInput.taxYear, baseInput.filingStatus, baseInput.qualifyingSurvivingSpouse === true);
      const charityCap = params.federal.obbbDeductions?.[params.filingStatus]?.charityCap ?? 0;
      if (charityCap > 0) {
        const totalGiftCents = sumSafeCents([baseInput.obbbDeductions?.nonItemizerCharitableCashCents ?? 0, spec.amountCents]);
        if (totalGiftCents <= params.federal.standardDeductionCents) {
          return {
            input: TaxReturnInputSchema.parse({
              ...baseInput,
              obbbDeductions: { ...baseInput.obbbDeductions, nonItemizerCharitableCashCents: totalGiftCents },
            }),
            actionIncomeDeltaCents: -spec.amountCents,
            notes,
            computeMfsHousehold: false,
          };
        }
        return {
          input: TaxReturnInputSchema.parse({ ...baseInput, scheduleA: { charitableCashCents: totalGiftCents } }),
          actionIncomeDeltaCents: -spec.amountCents,
          notes,
          computeMfsHousehold: false,
        };
      }
    }
    return {
      input: TaxReturnInputSchema.parse({
        ...baseInput,
        scheduleA: { ...existingA, charitableCashCents: sumSafeCents([existingA?.charitableCashCents ?? 0, spec.amountCents]) },
      }),
      actionIncomeDeltaCents: -spec.amountCents,
      notes,
      computeMfsHousehold: false,
    };
  }

  if (spec.kind === "filing_status_compare") {
    const baseStatus = baseInput.filingStatus;
    if (!MARRIED_COUNTERPART[baseStatus] || baseInput.qualifyingSurvivingSpouse === true) {
      const statusLabel = baseInput.qualifyingSurvivingSpouse === true ? "QSS" : baseStatus.toUpperCase();
      const requested = spec.targetFilingStatus ? ` to ${spec.targetFilingStatus.toUpperCase()}` : "";
      notes.push(
        `Filing status comparison${requested} is not applicable on a ${statusLabel} return (MFJ vs MFS comparison applies only to married returns); base return left unchanged with zero tax delta.`,
      );
      return { input: baseInput, actionIncomeDeltaCents: null, notes, computeMfsHousehold: false };
    }
    const target = spec.targetFilingStatus ?? MARRIED_COUNTERPART[baseStatus];
    if (!target || target === baseStatus) {
      return { input: baseInput, actionIncomeDeltaCents: null, notes, computeMfsHousehold: false };
    }
    if (baseStatus === "mfj" && target === "mfs") {
      const split = buildMfsSplitInputs(baseInput);
      notes.push(...split.notes);
      return { input: split.primary, actionIncomeDeltaCents: null, notes, computeMfsHousehold: true, spouseMfsInput: split.spouse };
    }
    if (baseStatus === "mfs" && target === "mfj") {
      notes.push(
        hasSpouseDataOnReturn(baseInput)
          ? "MFJ comparison uses only the items present on the base MFS return; confirm both spouses' income and deductions are included."
          : "MFJ comparison reflects only one spouse's entered data because the base MFS return contains no spouse income records; supply both spouses' income and deductions for a complete joint estimate.",
      );
    }
    const next = TaxReturnInputSchema.parse({
      ...baseInput,
      filingStatus: target,
      ...(target === "mfs" ? { qualifyingSurvivingSpouse: false } : {}),
    });
    return { input: next, actionIncomeDeltaCents: null, notes, computeMfsHousehold: false };
  }

  if (Object.keys(spec.patch).length === 0) {
    return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
  }
  const merged = mergeCustomPatch(Object.fromEntries(Object.entries(baseInput)), spec.patch);
  const parsed = TaxReturnInputSchema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") || "patch";
    throw new RangeError(`Invalid custom_patch at ${path}: ${issue?.message ?? "validation failed"}`);
  }
  return { input: parsed.data, actionIncomeDeltaCents: null, notes, computeMfsHousehold: false };
}
