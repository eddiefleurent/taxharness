import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import type { TaxBreakPatchHint } from "../../src/mcp/core/tax-break-shapes.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (amount: number): number => amount * 100;

interface FieldShape {
  type: string;
  required?: readonly string[];
  requiredFields?: Readonly<Record<string, FieldShape>>;
  enum?: readonly string[];
}

function minimalValueForField(field: FieldShape, enumPick: number): unknown {
  if (field.enum && field.enum.length > 0) {
    return field.enum[enumPick % field.enum.length];
  }
  if (field.type === "integer" || field.type === "number") return 0;
  if (field.type === "boolean") return true;
  if (field.type === "string") return "item-1";
  if (field.type === "object") {
    const obj: Record<string, unknown> = {};
    for (const key of field.required ?? []) {
      const child = field.requiredFields?.[key] ?? { type: "string" };
      obj[key] = minimalValueForField(child, enumPick);
    }
    return obj;
  }
  if (field.type === "array") {
    if (field.required && field.required.length > 0) {
      return [minimalValueForField({ type: "object", required: field.required, requiredFields: field.requiredFields }, enumPick)];
    }
    return [];
  }
  return null;
}

function minimalPatchValue(hint: TaxBreakPatchHint, enumPick: number): unknown {
  const buildObject = (): Record<string, unknown> => {
    const obj: Record<string, unknown> = {};
    for (const key of hint.required) {
      const field = hint.requiredFields?.[key];
      if (field) {
        obj[key] = minimalValueForField(field, enumPick);
      } else if (hint.enums?.[key] && hint.enums[key].length > 0) {
        obj[key] = hint.enums[key][enumPick % hint.enums[key].length];
      } else {
        obj[key] = 0;
      }
    }
    return obj;
  };
  return hint.type === "array" ? [buildObject()] : buildObject();
}

function setNestedField(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (part === "__proto__" || part === "constructor" || part === "prototype") {
      throw new Error(`unsafe property key: ${part}`);
    }
    const existing = Object.hasOwn(cursor, part) ? cursor[part] : undefined;
    if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
      cursor[part] = {};
    }
    cursor = cursor[part] as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1];
  if (!leaf) return;
  if (leaf === "__proto__" || leaf === "constructor" || leaf === "prototype") {
    throw new Error(`unsafe property key: ${leaf}`);
  }
  cursor[leaf] = value;
}

function discoverFor(draft: TaxReturnInputDraft): EligibleTaxBreak[] {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  return discoverEligibleTaxBreaks(input, result);
}

describe("Property: schema-derived patchHint on complex EligibleTaxBreak entries", () => {
  it("emits required keys and enum options for all six complex tax breaks and omits patchHint on scalar breaks", () => {
    const federalDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(17_500), box2FedWithheldCents: dollars(1_500) }],
    };
    const caDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(40_000), box2FedWithheldCents: dollars(3_000) }],
    };
    const nyDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(15_000), box2FedWithheldCents: dollars(1_500) }],
    };

    const fedMap = new Map(discoverFor(federalDraft).map((b) => [b.id, b]));
    const caMap = new Map(discoverFor(caDraft).map((b) => [b.id, b]));
    const nyMap = new Map(discoverFor(nyDraft).map((b) => [b.id, b]));

    const eitc = fedMap.get("eitc");
    expect(eitc?.inputField).toBe("earnedIncomeCredit");
    expect(eitc?.patchHint?.type).toBe("object");
    expect(eitc?.patchHint?.required).toEqual(["qualifyingChildrenCount"]);

    const savers = fedMap.get("savers_credit");
    expect(savers?.inputField).toBe("saversCredit");
    expect(savers?.patchHint?.type).toBe("object");
    expect(savers?.patchHint?.required).toEqual(["primary"]);
    expect(savers?.patchHint?.requiredFields?.primary?.type).toBe("object");
    expect(savers?.patchHint?.requiredFields?.primary?.required).toEqual(["contributionsCents"]);
    expect(savers?.patchHint?.requiredFields?.primary?.requiredFields?.contributionsCents?.type).toBe("integer");
    expect(savers?.patchHint?.enums?.["primary.ableJurisdiction"]).toEqual(["contiguous", "alaska", "hawaii"]);

    const edu = fedMap.get("education_credits");
    expect(edu?.inputField).toBe("form8863.students");
    expect(edu?.patchHint?.type).toBe("array");
    expect(edu?.patchHint?.required).toEqual(["id", "creditType", "qualifiedExpensesCents"]);
    expect(edu?.patchHint?.enums?.creditType).toEqual(["aotc", "llc"]);

    const hsa = fedMap.get("hsa_contribution");
    expect(hsa?.inputField).toBe("hsa");
    expect(hsa?.patchHint?.type).toBe("object");
    expect(hsa?.patchHint?.required).toEqual(["coverage", "directContributionsCents"]);
    expect(hsa?.patchHint?.requiredFields?.directContributionsCents?.type).toBe("integer");
    expect(hsa?.patchHint?.enums?.coverage).toEqual(["self", "family"]);

    const caRent = caMap.get("ca_renters_credit");
    expect(caRent?.inputField).toBe("caRentersCredit");
    expect(caRent?.patchHint?.type).toBe("object");
    expect(caRent?.patchHint?.required).toEqual(["fullMonthsRented"]);
    expect(caRent?.patchHint?.enums?.homeownersExemption).toEqual(["none", "taxpayer", "spouse", "both"]);

    const nyProp = nyMap.get("ny_real_property_tax_credit");
    expect(nyProp?.inputField).toBe("nyRealPropertyTaxCredit");
    expect(nyProp?.patchHint?.type).toBe("object");
    expect(nyProp?.patchHint?.required).toEqual(["tenure", "rentPaidCents", "propertyTaxesPaidCents"]);
    expect(nyProp?.patchHint?.requiredFields?.rentPaidCents?.type).toBe("integer");
    expect(nyProp?.patchHint?.requiredFields?.propertyTaxesPaidCents?.type).toBe("integer");
    expect(nyProp?.patchHint?.enums?.tenure).toEqual(["renter", "homeowner"]);

    for (const scalarId of [
      "student_loan_interest",
      "traditional_ira",
      "educator_expenses",
      "obbb_tips",
      "obbb_overtime",
      "obbb_senior",
      "obbb_auto_loan_interest",
    ]) {
      const entry = fedMap.get(scalarId);
      expect(entry?.id, scalarId).toBe(scalarId);
      expect(entry?.patchHint, scalarId).toBeUndefined();
      expect(entry !== undefined && "patchHint" in entry, scalarId).toBe(false);
    }
  });

  it("constructs minimal patches from every emitted patchHint that pass TaxReturnInputSchema.safeParse on the first attempt", () => {
    const scenarios: readonly TaxReturnInputDraft[] = [
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(17_500), box2FedWithheldCents: dollars(1_500) }],
      },
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(40_000), box2FedWithheldCents: dollars(3_000) }],
      },
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "NY",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(15_000), box2FedWithheldCents: dollars(1_500) }],
      },
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        primaryAge: 42,
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        scheduleCNetProfitCents: dollars(80_000),
      },
    ];

    const expectedComplexFields = new Set([
      "earnedIncomeCredit",
      "saversCredit",
      "form8863.students",
      "hsa",
      "caRentersCredit",
      "nyRealPropertyTaxCredit",
    ]);
    const validatedComplexFields = new Set<string>();

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 7 }), (enumPick) => {
        for (const baseDraft of scenarios) {
          const res = dispatchReasoningTool("taxharness_check_gaps", { input: baseDraft, detail: "full" });
          expect(res.isError).not.toBe(true);
          const payload = JSON.parse(res.content[0]?.text ?? "{}") as { eligibleTaxBreaks?: EligibleTaxBreak[] };
          const breaks = payload.eligibleTaxBreaks ?? [];
          for (const item of breaks) {
            if (item.patchHint === undefined) continue;
            const patched = structuredClone(baseDraft) as Record<string, unknown>;
            setNestedField(patched, item.inputField, minimalPatchValue(item.patchHint, enumPick));
            const parsed = TaxReturnInputSchema.safeParse(patched);
            expect(parsed.success, `${item.id} (${item.inputField})`).toBe(true);
            validatedComplexFields.add(item.inputField);
          }
        }
      }),
      { numRuns: 8 },
    );

    for (const field of expectedComplexFields) {
      expect(validatedComplexFields.has(field), field).toBe(true);
    }
  });

  it("populates positive claim amounts from emitted Saver's Credit and sibling patchHints to produce strictly positive tax benefit", () => {
    const populatePositive = (field: FieldShape, positiveCents: number): unknown => {
      if (field.enum && field.enum.length > 0) return field.enum[0];
      if (field.type === "integer" || field.type === "number") return positiveCents;
      if (field.type === "boolean") return true;
      if (field.type === "string") return "item-1";
      if (field.type === "object") {
        const obj: Record<string, unknown> = {};
        for (const key of field.required ?? []) {
          obj[key] = populatePositive(field.requiredFields?.[key] ?? { type: "string" }, positiveCents);
        }
        return obj;
      }
      if (field.type === "array") {
        return field.required && field.required.length > 0
          ? [populatePositive({ type: "object", required: field.required, requiredFields: field.requiredFields }, positiveCents)]
          : [];
      }
      return null;
    };

    const saversBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(20_000), box2FedWithheldCents: dollars(2_000) }],
    };
    const saversBaseline = calculateReturn(TaxReturnInputSchema.parse(saversBase));
    const saversBreak = discoverFor(saversBase).find((b) => b.id === "savers_credit");
    expect(saversBreak?.inputField).toBe("saversCredit");
    expect(saversBreak?.patchHint?.required).toEqual(["primary"]);

    fc.assert(
      fc.property(fc.integer({ min: 100, max: 2_000 }), (contributionDollars) => {
        const hint = saversBreak?.patchHint;
        if (!hint) throw new Error("expected savers_credit patchHint");
        const value = populatePositive(
          { type: hint.type, required: hint.required, requiredFields: hint.requiredFields },
          dollars(contributionDollars),
        );
        const patched = structuredClone(saversBase) as Record<string, unknown>;
        setNestedField(patched, "saversCredit", value);
        const parsed = TaxReturnInputSchema.safeParse(patched);
        expect(parsed.success).toBe(true);
        if (!parsed.success) return;
        const result = calculateReturn(parsed.data);
        expect(result.federal.individualBreaks?.saversCredit?.creditCents ?? 0).toBeGreaterThan(0);
        expect(result.federal.refundOrOwedCents).toBeGreaterThan(saversBaseline.federal.refundOrOwedCents);
      }),
      { numRuns: 10 },
    );

    const seBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 42,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      scheduleCNetProfitCents: dollars(80_000),
    };
    const seBreaks = new Map(discoverFor(seBase).map((b) => [b.id, b]));
    expect(seBreaks.get("se_retirement")?.patchHint?.required).toEqual(["planType", "employerContributionCents", "employeeDeferralCents"]);
    expect(seBreaks.get("se_retirement")?.patchHint?.requiredFields?.planType?.enum).toEqual(["sep_ira", "solo_401k"]);
    expect(seBreaks.get("se_health_insurance")?.patchHint?.required).toEqual(["premiumsPaidCents"]);
    expect(seBreaks.get("home_office")?.patchHint?.required).toEqual(["squareFeet"]);

    const solo401kDraft = structuredClone(seBase) as Record<string, unknown>;
    setNestedField(solo401kDraft, "seRetirement", {
      planType: "solo_401k",
      employerContributionCents: 0,
      employeeDeferralCents: dollars(10_000),
    });
    const solo401kParsed = TaxReturnInputSchema.safeParse(solo401kDraft);
    expect(solo401kParsed.success).toBe(true);
    expect(calculateReturn(solo401kParsed.data!).federal.individualBreaks?.seRetirement?.deductionCents ?? 0).toBe(dollars(10_000));

    const hsaBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(50_000), box2FedWithheldCents: dollars(6_000) }],
    };
    const hsaBaseline = calculateReturn(TaxReturnInputSchema.parse(hsaBase));
    const hsaBreak = discoverFor(hsaBase).find((b) => b.id === "hsa_contribution");
    expect(hsaBreak?.patchHint?.required).toContain("directContributionsCents");
    const hsaPatched = structuredClone(hsaBase) as Record<string, unknown>;
    setNestedField(
      hsaPatched,
      hsaBreak!.inputField,
      populatePositive(
        { type: hsaBreak!.patchHint!.type, required: hsaBreak!.patchHint!.required, requiredFields: hsaBreak!.patchHint!.requiredFields },
        dollars(1_000),
      ),
    );
    const hsaParsed = TaxReturnInputSchema.safeParse(hsaPatched);
    expect(hsaParsed.success).toBe(true);
    expect(calculateReturn(hsaParsed.data!).federal.refundOrOwedCents).toBeGreaterThan(hsaBaseline.federal.refundOrOwedCents);
  });

  it("includes both primary and spouse fields in qcd and saversCredit patchHints for joint filers", () => {
    const mfjQcdDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 65,
      spouseAge: 75,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [
        {
          id: "r-spouse",
          owner: "spouse",
          payer: "IRA Custodian",
          box1GrossDistributionCents: dollars(60_000),
          box2aTaxableAmountCents: dollars(60_000),
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
    };
    const qcdBreak = discoverFor(mfjQcdDraft).find((b) => b.id === "qcd");
    expect(qcdBreak?.inputField).toBe("qcd");
    expect(qcdBreak?.patchHint?.required).toEqual(["primary", "spouse"]);
    expect(qcdBreak?.patchHint?.requiredFields?.primary?.required).toEqual(["distributionCents"]);
    expect(qcdBreak?.patchHint?.requiredFields?.spouse?.required).toEqual(["distributionCents"]);

    const qcdPatched = structuredClone(mfjQcdDraft) as Record<string, unknown>;
    setNestedField(qcdPatched, "qcd", { primary: { distributionCents: 0 }, spouse: { distributionCents: dollars(5_000) } });
    const qcdParsed = TaxReturnInputSchema.safeParse(qcdPatched);
    expect(qcdParsed.success).toBe(true);
    expect(calculateReturn(qcdParsed.data!).federal.individualBreaks?.qcd?.excludedQcdCents ?? 0).toBe(dollars(5_000));

    const mfjSaversDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(35_000), box2FedWithheldCents: dollars(3_000) }],
    };
    const saversBreak = discoverFor(mfjSaversDraft).find((b) => b.id === "savers_credit");
    expect(saversBreak?.patchHint?.required).toEqual(["primary", "spouse"]);
    expect(saversBreak?.patchHint?.requiredFields?.primary?.required).toEqual(["contributionsCents"]);
    expect(saversBreak?.patchHint?.requiredFields?.spouse?.required).toEqual(["contributionsCents"]);
  });

  it("rejects prototype-polluting keys in setNestedField", () => {
    for (const badPath of ["__proto__.polluted", "constructor.prototype.polluted", "nested.prototype.bad"]) {
      const target: Record<string, unknown> = {};
      expect(() => setNestedField(target, badPath, 1)).toThrow(/unsafe property key/);
    }
  });

  it("emits spouse-only HSA guidance and patchHint that yields a positive deduction with zero Form 5329 excise tax", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2022 | 2023 | 2024 | 2025>(2022, 2023, 2024, 2025),
        fc.constantFrom<"self" | "family">("self", "family"),
        fc.integer({ min: 100, max: 3_000 }),
        (taxYear, coverage, contributionDollars) => {
          const baseDraft: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "mfj",
            state: "TX",
            primaryClaimable: true,
            spouseClaimable: false,
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [
              { id: "w-spouse", owner: "spouse", employer: "Acme", box1WagesCents: dollars(80_000), box2FedWithheldCents: dollars(8_000) },
            ],
          };
          const baseline = calculateReturn(TaxReturnInputSchema.parse(baseDraft));
          const hsaBreak = discoverFor(baseDraft).find((b) => b.id === "hsa_contribution");
          expect(hsaBreak?.inputField).toBe("hsa");
          expect(hsaBreak?.question.toLowerCase()).toContain("only your spouse");
          expect(hsaBreak?.patchHint?.required).toEqual(["coverage", "eligibleMonths", "spouseCoverage", "spouseDirectContributionsCents"]);
          expect(hsaBreak?.patchHint?.required).not.toContain("directContributionsCents");

          const contributionCents = dollars(contributionDollars);
          const patchFromHint: Record<string, unknown> = {};
          for (const key of hsaBreak!.patchHint!.required) {
            if (key === "spouseDirectContributionsCents") patchFromHint[key] = contributionCents;
            else if (key === "eligibleMonths") patchFromHint[key] = 0;
            else patchFromHint[key] = coverage;
          }
          for (const extra of [{}, { directContributionsCents: 0, eligibleMonths: 0 }]) {
            const patched = structuredClone(baseDraft) as Record<string, unknown>;
            setNestedField(patched, "hsa", { ...patchFromHint, ...extra });
            const parsed = TaxReturnInputSchema.safeParse(patched);
            expect(parsed.success).toBe(true);
            if (!parsed.success) continue;
            const res = calculateReturn(parsed.data);
            expect(res.federal.hsa?.spouse?.deductionCents ?? 0).toBe(contributionCents);
            expect(res.federal.hsa?.primary?.excessContributionExciseCents ?? 0).toBe(0);
            expect(res.federal.hsa?.spouse?.excessContributionExciseCents ?? 0).toBe(0);
            expect(res.federal.totalTaxCents).toBeLessThan(baseline.federal.totalTaxCents);
          }
        },
      ),
      { numRuns: 16 },
    );
  });

  it("includes owner in patchHint.required and owner guidance in question for spouse-only MFJ self-employment breaks", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 40_000, max: 100_000 }),
        fc.integer({ min: 1_000, max: 6_000 }),
        fc.integer({ min: 50, max: 300 }),
        (profitDollars, claimDollars, squareFeet) => {
          const baseDraft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "TX",
            primaryAge: 40,
            spouseAge: 40,
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            scheduleCBusinesses: [
              { id: "sc-spouse", owner: "spouse", businessName: "Spouse Studio", grossReceiptsCents: dollars(profitDollars) },
            ],
          };
          const baseline = calculateReturn(TaxReturnInputSchema.parse(baseDraft));
          const breakMap = new Map(discoverFor(baseDraft).map((b) => [b.id, b]));

          for (const id of ["se_health_insurance", "se_retirement", "home_office"] as const) {
            const entry = breakMap.get(id);
            expect(entry?.id, id).toBe(id);
            expect(entry?.question, id).toMatch(/\.owner to "spouse"/);
            expect(entry?.patchHint?.required, id).toContain("owner");
            expect(entry?.patchHint?.requiredFields?.owner?.enum, id).toEqual(["primary", "spouse"]);
          }

          const seHealthPatched = structuredClone(baseDraft) as Record<string, unknown>;
          setNestedField(seHealthPatched, "seHealthInsurance", { owner: "spouse", premiumsPaidCents: dollars(claimDollars) });
          const seHealthRes = calculateReturn(TaxReturnInputSchema.parse(seHealthPatched));
          expect(seHealthRes.federal.individualBreaks?.seHealthInsurance?.deductionCents ?? 0).toBe(dollars(claimDollars));
          expect(seHealthRes.federal.totalTaxCents).toBeLessThan(baseline.federal.totalTaxCents);

          const seRetPatched = structuredClone(baseDraft) as Record<string, unknown>;
          setNestedField(seRetPatched, "seRetirement", {
            owner: "spouse",
            planType: "solo_401k",
            employerContributionCents: 0,
            employeeDeferralCents: dollars(claimDollars),
          });
          const seRetRes = calculateReturn(TaxReturnInputSchema.parse(seRetPatched));
          expect(seRetRes.federal.individualBreaks?.seRetirement?.deductionCents ?? 0).toBe(dollars(claimDollars));
          expect(seRetRes.federal.totalTaxCents).toBeLessThan(baseline.federal.totalTaxCents);

          const homeOfficePatched = structuredClone(baseDraft) as Record<string, unknown>;
          setNestedField(homeOfficePatched, "homeOffice", { owner: "spouse", squareFeet });
          const homeOfficeRes = calculateReturn(TaxReturnInputSchema.parse(homeOfficePatched));
          expect(homeOfficeRes.federal.individualBreaks?.form8829?.deductionCents ?? 0).toBe(squareFeet * 500);
          expect(homeOfficeRes.federal.totalTaxCents).toBeLessThan(baseline.federal.totalTaxCents);
        },
      ),
      { numRuns: 10 },
    );

    const necDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 40,
      spouseAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      form1099Necs: [{ id: "nec-spouse", owner: "spouse", payer: "Client LLC", box1NonemployeeCompensationCents: dollars(60_000) }],
    };
    const necBreaks = new Map(discoverFor(necDraft).map((b) => [b.id, b]));
    expect(necBreaks.get("se_health_insurance")?.patchHint?.required).toContain("owner");
    expect(necBreaks.get("se_health_insurance")?.question).toMatch(/\.owner to "spouse"/);
    expect(necBreaks.get("se_retirement")?.patchHint?.required).toContain("owner");
    expect(necBreaks.get("home_office")?.patchHint?.required).toContain("owner");
  });

  it("emits active Form 5695 cost fields in patchHint.required that produce positive credits across active tax years", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2022 | 2023 | 2024 | 2025>(2022, 2023, 2024, 2025),
        fc.integer({ min: 1_000, max: 10_000 }),
        (taxYear, costDollars) => {
          const baseDraft: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state: "TX",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(90_000), box2FedWithheldCents: dollars(12_000) }],
          };
          const baseline = calculateReturn(TaxReturnInputSchema.parse(baseDraft));
          const f5695Break = discoverFor(baseDraft).find((b) => b.id === "residential_energy_credits");
          expect(f5695Break?.inputField).toBe("form5695");
          const required = f5695Break?.patchHint?.required ?? [];
          expect(required.length).toBeGreaterThan(0);

          const allPatched = structuredClone(baseDraft) as Record<string, unknown>;
          const allPayload: Record<string, number> = {};
          for (const field of required) {
            allPayload[field] = dollars(costDollars);
          }
          setNestedField(allPatched, "form5695", allPayload);
          const allParsed = TaxReturnInputSchema.safeParse(allPatched);
          expect(allParsed.success).toBe(true);
          if (!allParsed.success) return;
          const allRes = calculateReturn(allParsed.data);
          expect(allRes.federal.individualBreaks?.form5695?.totalCreditCents ?? 0).toBeGreaterThan(0);
          expect(allRes.federal.totalTaxCents).toBeLessThan(baseline.federal.totalTaxCents);

          for (const field of required) {
            const singlePatched = structuredClone(baseDraft) as Record<string, unknown>;
            setNestedField(singlePatched, "form5695", { [field]: dollars(costDollars) });
            const singleRes = calculateReturn(TaxReturnInputSchema.parse(singlePatched));
            expect(singleRes.federal.individualBreaks?.form5695?.totalCreditCents ?? 0, `${taxYear}:${field}`).toBeGreaterThan(0);
            expect(singleRes.federal.totalTaxCents, `${taxYear}:${field}`).toBeLessThan(baseline.federal.totalTaxCents);
          }
        },
      ),
      { numRuns: 12 },
    );

    const repealed2026Draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(90_000), box2FedWithheldCents: dollars(12_000) }],
    };
    expect(discoverFor(repealed2026Draft).find((b) => b.id === "residential_energy_credits")).toBeUndefined();
  });
});
