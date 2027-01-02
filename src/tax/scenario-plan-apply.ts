import { z } from "zod";
import { isRecord } from "./core/guards.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { CentsSchema, type FilingStatus, NonNegativeCentsSchema, type TaxReturnInput, TaxReturnInputSchema } from "./core/schemas.js";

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

function deepMergePatch(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const existing = out[key];
    out[key] = isRecord(value) && isRecord(existing) ? deepMergePatch(existing, value) : value;
  }
  return out;
}

function flipOwner(owner: "primary" | "spouse"): "primary" | "spouse" {
  return owner === "primary" ? "spouse" : "primary";
}

function flipOptionalOwner(owner: "primary" | "spouse" | undefined): "primary" | "spouse" | undefined {
  return owner === undefined ? undefined : flipOwner(owner);
}

function flipLotOwner(owner: "primary" | "spouse" | "joint" | undefined): "primary" | "spouse" | "joint" | undefined {
  if (owner === "primary") return "spouse";
  if (owner === "spouse") return "primary";
  return owner;
}

export function buildSpouseMfsInput(base: TaxReturnInput): TaxReturnInput {
  return TaxReturnInputSchema.parse({
    ...base,
    filingStatus: "mfs",
    qualifyingSurvivingSpouse: false,
    primaryAge: base.spouseAge,
    spouseAge: base.primaryAge,
    primaryBlind: base.spouseBlind,
    spouseBlind: base.primaryBlind,
    primaryClaimable: base.spouseClaimable,
    spouseClaimable: base.primaryClaimable,
    w2s: base.w2s.map((w) => ({ ...w, owner: flipOwner(w.owner) })),
    form1099Ints: base.form1099Ints.map((f) => ({ ...f, owner: flipLotOwner(f.owner) })),
    form1099Divs: base.form1099Divs.map((f) => ({ ...f, owner: flipLotOwner(f.owner) })),
    form1099Rs: base.form1099Rs.map((f) => ({ ...f, owner: flipOwner(f.owner ?? "primary") })),
    form1099Necs: base.form1099Necs.map((f) => ({ ...f, owner: flipOwner(f.owner) })),
    form1099Miscs: base.form1099Miscs.map((f) => ({ ...f, owner: flipOptionalOwner(f.owner) })),
    form1099Gs: base.form1099Gs.map((f) => ({ ...f, owner: flipOwner(f.owner) })),
    form1099Ks: base.form1099Ks.map((f) => ({ ...f, owner: flipOwner(f.owner) })),
    formW2Gs: base.formW2Gs.map((f) => ({ ...f, owner: flipOwner(f.owner) })),
    form1098Es: base.form1098Es.map((f) => ({ ...f, owner: flipOwner(f.owner) })),
    capitalLots: base.capitalLots.map((lot) => ({ ...lot, owner: flipLotOwner(lot.owner) })),
    scheduleCNetProfitCents: base.spouseScheduleCNetProfitCents,
    spouseScheduleCNetProfitCents: base.scheduleCNetProfitCents,
    scheduleCOwner: flipOwner(base.scheduleCOwner),
  });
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
}

export function applyScenarioToInput(baseInput: TaxReturnInput, spec: ScenarioSpec, index: number): AppliedScenario {
  const notes: string[] = [];
  if (spec.kind === "roth_conversion") {
    if (spec.amountCents === 0) return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
    const owner = spec.owner ?? "primary";
    const existing8606 = owner === "spouse" ? baseInput.spouseForm8606 : baseInput.form8606;
    const updated8606 =
      existing8606 && existing8606.rothConversionCents > 0
        ? { ...existing8606, rothConversionCents: sumSafeCents([existing8606.rothConversionCents, spec.amountCents]) }
        : existing8606;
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
        const nextBox16 = w.box16StateWagesCents > 0 ? Math.max(0, sumSafeCents([w.box16StateWagesCents, -deferral])) : 0;
        const nextBox5 = w.box5MedicareWagesCents ?? ((w.rrtaCompensationCents ?? 0) > 0 ? undefined : w.box1WagesCents);
        return {
          ...w,
          box1WagesCents: nextBox1,
          box16StateWagesCents: nextBox16,
          ...(nextBox5 !== undefined ? { box5MedicareWagesCents: nextBox5 } : {}),
          box12: [...(w.box12 ?? []), { code: "D", amountCents: deferral }],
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
    const params = taxParamsFor(baseInput.taxYear, baseInput.filingStatus, baseInput.qualifyingSurvivingSpouse === true);
    const existingHsa = baseInput.hsa;
    const defaultCoverage = spec.coverage ?? (params.includesSpouseWages ? "family" : "self");
    const nextHsa =
      owner === "spouse"
        ? {
            ...existingHsa,
            spouseCoverage: existingHsa?.spouseCoverage ?? existingHsa?.coverage ?? defaultCoverage,
            spouseDirectContributionsCents: sumSafeCents([existingHsa?.spouseDirectContributionsCents ?? 0, spec.amountCents]),
          }
        : {
            ...existingHsa,
            coverage: existingHsa?.coverage ?? defaultCoverage,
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
    const target = spec.targetFilingStatus ?? MARRIED_COUNTERPART[baseStatus];
    if (!target || target === baseStatus) {
      if (!MARRIED_COUNTERPART[baseStatus]) {
        notes.push("Filing status comparison defaults to MFJ vs MFS for married returns; base return left unchanged.");
      }
      return { input: baseInput, actionIncomeDeltaCents: null, notes, computeMfsHousehold: false };
    }
    const next = TaxReturnInputSchema.parse({
      ...baseInput,
      filingStatus: target,
      ...(target === "mfs" ? { qualifyingSurvivingSpouse: false } : {}),
    });
    return { input: next, actionIncomeDeltaCents: null, notes, computeMfsHousehold: baseStatus === "mfj" && target === "mfs" };
  }

  if (Object.keys(spec.patch).length === 0) {
    return { input: baseInput, actionIncomeDeltaCents: 0, notes, computeMfsHousehold: false };
  }
  const merged = deepMergePatch(Object.fromEntries(Object.entries(baseInput)), spec.patch);
  const parsed = TaxReturnInputSchema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") || "patch";
    throw new RangeError(`Invalid custom_patch at ${path}: ${issue?.message ?? "validation failed"}`);
  }
  return { input: parsed.data, actionIncomeDeltaCents: null, notes, computeMfsHousehold: false };
}
