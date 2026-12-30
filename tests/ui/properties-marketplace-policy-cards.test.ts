import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LEGACY_CORRECTED_1095A_WARNING, mergeDraftForm1095AsAndForm8962 } from "../../src/pipeline/dedupe-form1095a.js";
import { type Form1095A, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AdvancedFormsEditor } from "../../src/ui/review/AdvancedFormsEditor.js";
import { setMarketplaceCoverage } from "../../src/ui/review/advanced-edits.js";
import { addForm1095APolicy, removeForm1095APolicy, setForm1095AAnnual, setForm1095AMeta } from "../../src/ui/review/marketplace-edits.js";
import { applyOperations, parseOperations } from "../../src/workspace/patch.js";
import { runProperty } from "../helpers/property-harness.js";

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 4_500_000, box2FedWithheldCents: 450_000 }],
};

function makeAnnualPolicy(
  id: string,
  marketplaceIdentifier: string,
  policyNumber: string,
  enrollmentPremiumsCents: number,
  slcspCents: number,
  aptcCents: number,
  extra?: Partial<Form1095A>,
): Form1095A {
  return { id, marketplaceIdentifier, policyNumber, months: [], annual: { enrollmentPremiumsCents, slcspCents, aptcCents }, ...extra };
}

function makeMonthlyPolicy(
  id: string,
  marketplaceIdentifier: string,
  policyNumber: string,
  monthCount: number,
  enrollmentPremiumsCents: number,
  slcspCents: number,
  aptcCents: number,
  extra?: Partial<Form1095A>,
): Form1095A {
  return {
    id,
    marketplaceIdentifier,
    policyNumber,
    months: Array.from({ length: monthCount }, (_, index) => ({ month: index + 1, enrollmentPremiumsCents, slcspCents, aptcCents })),
    ...extra,
  };
}

function patch1095AsOracle(base: TaxReturnInputDraft, rawOps: readonly Record<string, unknown>[]) {
  const parsedBase = TaxReturnInputSchema.parse(base);
  const parsedOps = parseOperations(rawOps);
  if (!parsedOps.ok) throw new Error(`parseOperations failed: ${JSON.stringify(parsedOps.issues)}`);
  const applied = applyOperations(parsedBase, parsedOps.operations);
  if (!applied.ok) throw new Error(`applyOperations failed: ${JSON.stringify(applied.issues)}`);
  return TaxReturnInputSchema.parse(applied.input).form8962;
}

describe("Marketplace Form 1095-A policy cards", () => {
  it("Property: the first card retains manual annual or monthly coverage through metadata edits", () => {
    runProperty({
      name: "manual Marketplace coverage survives conversion to a policy",
      runs: 15,
      baseSeed: 0x1095a_004,
      generate: (rng) => ({ premium: rng.int(1, 900_000), index: rng.int(0, 11) }),
      check: ({ premium, index }) => {
        const annual = { enrollmentPremiumsCents: premium, slcspCents: 600_000, aptcCents: 123_456 };
        const months = Array.from({ length: 12 }, (_, i) =>
          i === index ? annual : { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
        );
        for (const coverage of [{ annual }, { months }]) {
          const start = { ...BASE, form8962: { familySize: 3, ...coverage } };
          const added = addForm1095APolicy(start);
          expect(added.form8962).toEqual(start.form8962);
          expect(setForm1095AMeta(added, 0, "policyNumber", "P1").form8962).toEqual(start.form8962);
        }
      },
    });
  });

  it("Property: mixed cards count every premium and advance credit exactly once and retain monthly benchmarks", () => {
    runProperty({
      name: "mixed Form 1095-A cards conserve cents",
      runs: 15,
      baseSeed: 0x1095a_005,
      generate: (rng) => ({ premium: rng.int(1, 900_000), credit: rng.int(1, 300_000) }),
      check: ({ premium, credit }) => {
        const monthly = makeMonthlyPolicy("monthly", "MKT", "P1", 1, 50_000, 65_000, 25_000);
        let draft = addForm1095APolicy({ ...BASE, form1095As: [monthly] });
        draft = setForm1095AAnnual(draft, 1, "enrollmentPremiumsCents", premium);
        draft = setForm1095AAnnual(draft, 1, "slcspCents", 600_000);
        draft = setForm1095AAnnual(draft, 1, "aptcCents", credit);
        const result = calculateReturn(draft).federal.form8962;
        expect(result?.totalEnrollmentPremiumsCents).toBe(50_000 + premium);
        expect(result?.totalAptcCents).toBe(25_000 + credit);
        expect(result?.totalSlcspCents).toBe(615_000);
        expect(removeForm1095APolicy(draft, 0).form8962?.annual).toEqual(draft.form1095As?.[1]?.annual);
      },
    });
  });

  it("Property: annual policy edits and removals match workspace patch Form 8962 derivation", () => {
    runProperty({
      name: "1095-A policy card edits match patch.ts Form 8962 derivation",
      runs: 25,
      baseSeed: 0x1095a_001,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        state: rng.pick(["none", "AK", "HI", "CA"] as const),
        a1: rng.int(100_000, 900_000),
        b1: rng.int(100_000, 900_000),
        c1: rng.int(0, 500_000),
        a2: rng.int(100_000, 900_000),
        b2: rng.int(100_000, 900_000),
        c2: rng.int(0, 500_000),
        editedA1: rng.int(100_000, 900_000),
        editedC1: rng.int(0, 500_000),
      }),
      check: ({ filingStatus, state, a1, b1, c1, a2, b2, c2, editedA1, editedC1 }) => {
        const start: TaxReturnInputDraft = { ...BASE, filingStatus, state };
        let draft = addForm1095APolicy(start);
        draft = setForm1095AMeta(draft, 0, "marketplaceIdentifier", "MKT-FFM");
        draft = setForm1095AMeta(draft, 0, "policyNumber", "POL-100");
        draft = setForm1095AAnnual(draft, 0, "enrollmentPremiumsCents", a1);
        draft = setForm1095AAnnual(draft, 0, "slcspCents", b1);
        draft = setForm1095AAnnual(draft, 0, "aptcCents", c1);

        draft = addForm1095APolicy(draft);
        draft = setForm1095AMeta(draft, 1, "marketplaceIdentifier", "MKT-CA");
        draft = setForm1095AMeta(draft, 1, "policyNumber", "POL-200");
        draft = setForm1095AAnnual(draft, 1, "enrollmentPremiumsCents", a2);
        draft = setForm1095AAnnual(draft, 1, "slcspCents", b2);
        draft = setForm1095AAnnual(draft, 1, "aptcCents", c2);

        const edited = setForm1095AAnnual(setForm1095AAnnual(draft, 0, "enrollmentPremiumsCents", editedA1), 0, "aptcCents", editedC1);
        expect(TaxReturnInputSchema.safeParse(edited).success).toBe(true);
        expect(edited.form1095As).toHaveLength(2);
        expect(TaxReturnInputSchema.parse(edited).form8962).toEqual(
          patch1095AsOracle(start, [{ op: "set", field: "form1095As", value: edited.form1095As }]),
        );

        const afterRemoveFirst = removeForm1095APolicy(edited, 0);
        expect(TaxReturnInputSchema.safeParse(afterRemoveFirst).success).toBe(true);
        expect(afterRemoveFirst.form1095As).toHaveLength(1);
        expect(TaxReturnInputSchema.parse(afterRemoveFirst).form8962).toEqual(
          patch1095AsOracle(edited, [{ op: "remove", collection: "form1095As", id: edited.form1095As?.[0]?.id }]),
        );

        const afterRemoveLast = removeForm1095APolicy(afterRemoveFirst, 0);
        expect(TaxReturnInputSchema.safeParse(afterRemoveLast).success).toBe(true);
        expect(afterRemoveLast.form1095As).toBeUndefined();
        expect(afterRemoveLast.form8962).toBeUndefined();
      },
    });
  });

  it("Property: policy edits and last-policy removal preserve familySize, region, and manual Form 8962 elections", () => {
    runProperty({
      name: "1095-A policy card edits preserve manual Form 8962 elections",
      runs: 20,
      baseSeed: 0x1095a_002,
      generate: (rng) => ({
        familySize: rng.int(1, 6),
        region: rng.pick(["contiguous", "alaska", "hawaii"] as const),
        dependentMagi: rng.int(100_000, 400_000),
        marriageMonth: rng.int(2, 11),
        nextPremium: rng.int(150_000, 800_000),
      }),
      check: ({ familySize, region, dependentMagi, marriageMonth, nextPremium }) => {
        const policy = makeAnnualPolicy("1095a-1", "MKT-AK", "POL-ELEC", 500_000, 600_000, 200_000);
        const start: TaxReturnInputDraft = {
          ...BASE,
          filingStatus: "mfj",
          form1095As: [policy],
          form8962: {
            familySize,
            region,
            dependentModifiedAgiCents: dependentMagi,
            mfsDomesticAbuseOrAbandonmentException: false,
            sharedPolicyAllocation: true,
            sharedPolicyAllocations: [{ month: 1, taxpayerAllocationBps: 5_000 }],
            alternativeMarriageCalculation: true,
            alternativeMarriageYear: { marriageMonth, taxpayerPreMarriageFamilySize: 1, spousePreMarriageFamilySize: 1 },
            annual: { enrollmentPremiumsCents: 500_000, slcspCents: 600_000, aptcCents: 200_000 },
          },
        };

        const edited = setForm1095AAnnual(start, 0, "enrollmentPremiumsCents", nextPremium);
        expect(edited.form8962?.familySize).toBe(familySize);
        expect(edited.form8962?.region).toBe(region);
        expect(edited.form8962?.dependentModifiedAgiCents).toBe(dependentMagi);
        expect(edited.form8962?.sharedPolicyAllocation).toBe(true);
        expect(edited.form8962?.sharedPolicyAllocations).toEqual([{ month: 1, taxpayerAllocationBps: 5_000 }]);
        expect(edited.form8962?.alternativeMarriageCalculation).toBe(true);
        expect(edited.form8962?.alternativeMarriageYear?.marriageMonth).toBe(marriageMonth);
        expect(edited.form8962?.annual?.enrollmentPremiumsCents).toBe(nextPremium);

        const removedLast = removeForm1095APolicy(edited, 0);
        expect(removedLast.form1095As).toBeUndefined();
        expect(removedLast.form8962?.annual).toBeUndefined();
        expect(removedLast.form8962?.months).toBeUndefined();
        expect(removedLast.form8962?.familySize).toBe(familySize);
        expect(removedLast.form8962?.region).toBe(region);
        expect(removedLast.form8962?.dependentModifiedAgiCents).toBe(dependentMagi);
        expect(removedLast.form8962?.sharedPolicyAllocation).toBe(true);
        expect(removedLast.form8962?.alternativeMarriageCalculation).toBe(true);
        expect(TaxReturnInputSchema.parse(removedLast).form8962).toEqual(
          patch1095AsOracle(edited, [{ op: "remove", collection: "form1095As", id: edited.form1095As?.[0]?.id }]),
        );
      },
    });
  });

  it("Property: importing a corrected Form 1095-A after a UI policy card edit reconciles without legacy warnings", () => {
    runProperty({
      name: "corrected Form 1095-A reconciles cleanly after UI policy card edits",
      runs: 20,
      baseSeed: 0x1095a_003,
      generate: (rng) => ({
        origPremium: rng.int(300_000, 700_000),
        uiEditedPremium: rng.int(300_000, 700_000),
        slcsp: rng.int(400_000, 800_000),
        origAptc: rng.int(100_000, 300_000),
        correctedAptc: rng.int(100_000, 300_000),
      }),
      check: ({ origPremium, uiEditedPremium, slcsp, origAptc, correctedAptc }) => {
        const finalAptc = correctedAptc === origAptc ? origAptc + 10_000 : correctedAptc;
        const initial: TaxReturnInputDraft = {
          ...BASE,
          form1095As: [makeAnnualPolicy("1095a-1", "MKT-FFM", "POL-777", origPremium, slcsp, origAptc)],
          form8962: {
            familySize: 2,
            region: "contiguous",
            annual: { enrollmentPremiumsCents: origPremium, slcspCents: slcsp, aptcCents: origAptc },
          },
        };
        const afterUiEdit = setForm1095AAnnual(initial, 0, "enrollmentPremiumsCents", uiEditedPremium);
        expect(afterUiEdit.form1095As).toHaveLength(1);
        expect(afterUiEdit.form8962?.annual?.enrollmentPremiumsCents).toBe(uiEditedPremium);

        const correctedIncoming = makeAnnualPolicy("1095a-corr", "MKT-FFM", "POL-777", uiEditedPremium, slcsp, finalAptc, {
          corrected: true,
        });
        const merged = mergeDraftForm1095AsAndForm8962({
          baseForm1095As: afterUiEdit.form1095As,
          incomingForm1095As: [correctedIncoming],
          baseForm8962: afterUiEdit.form8962,
          incomingForm8962: {
            familySize: 1,
            region: "contiguous",
            annual: { enrollmentPremiumsCents: uiEditedPremium, slcspCents: slcsp, aptcCents: finalAptc },
          },
          distinctFiles: true,
        });
        expect(merged.changed).toBe(true);
        expect(merged.warnings.some((warning) => warning.message === LEGACY_CORRECTED_1095A_WARNING)).toBe(false);
        expect(merged.form1095As).toHaveLength(1);
        expect(merged.form1095As?.[0]?.corrected).toBe(true);
        expect(merged.form8962?.familySize).toBe(2);
        expect(merged.form8962?.annual).toEqual({ enrollmentPremiumsCents: uiEditedPremium, slcspCents: slcsp, aptcCents: finalAptc });
      },
    });
  });

  it("renders annual, monthly, corrected, and voided policy cards while hiding direct annual inputs", () => {
    const annualPolicy = makeAnnualPolicy("1095a-annual", "MKT-FFM", "POL-ANN", 480_000, 600_000, 240_000, { corrected: true });
    const monthlyPolicy = makeMonthlyPolicy("1095a-monthly", "MKT-CA", "POL-MON", 6, 50_000, 65_000, 25_000);
    const voidedPolicy = makeAnnualPolicy("1095a-void", "MKT-NY", "POL-VOID", 0, 0, 0, { corrected: true });
    const withPolicies: TaxReturnInputDraft = {
      ...BASE,
      form1095As: [annualPolicy, monthlyPolicy, voidedPolicy],
      form8962: {
        familySize: 2,
        region: "contiguous",
        months: Array.from({ length: 12 }, (_, index) =>
          index < 6
            ? { enrollmentPremiumsCents: 50_000, slcspCents: 65_000, aptcCents: 25_000 }
            : { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
        ),
      },
    };
    const html = renderToStaticMarkup(
      createElement(AdvancedFormsEditor, { input: withPolicies, result: calculateReturn(withPolicies), onChange: () => undefined }),
    );
    expect(html).toContain('data-testid="advanced-marketplace-policies"');
    expect(html).toContain('data-testid="advanced-marketplace-policy-0"');
    expect(html).toContain('data-testid="advanced-marketplace-policy-1"');
    expect(html).toContain('data-testid="advanced-marketplace-policy-2"');
    expect(html).toContain("MKT-FFM");
    expect(html).toContain("POL-ANN");
    expect(html).toContain('data-testid="advanced-marketplace-policy-0-corrected"');
    expect(html).toContain('data-testid="advanced-marketplace-policy-2-voided"');
    expect(html).toContain('id="advanced-marketplace-policy-0-enrollmentPremiumsCents"');
    expect(html).toContain('data-testid="advanced-marketplace-policy-1-monthly-summary"');
    expect(html).toContain("$3,000.00");
    expect(html).toContain("$3,900.00");
    expect(html).toContain("$1,500.00");
    expect(html).toContain('data-testid="advanced-marketplace-policy-1-monthly-hint"');
    expect(html).not.toContain('id="advanced-marketplace-enrollmentPremiumsCents"');
    expect(html).toContain('data-testid="advanced-marketplace-add-policy"');

    const untouchedMonthly = setForm1095AAnnual(withPolicies, 1, "enrollmentPremiumsCents", 999_999);
    expect(untouchedMonthly).toBe(withPolicies);

    const updatedMonthlyMeta = setForm1095AMeta(withPolicies, 1, "policyNumber", "POL-MON-2");
    expect(updatedMonthlyMeta.form1095As?.[1]?.policyNumber).toBe("POL-MON-2");
    expect(updatedMonthlyMeta.form1095As?.[1]?.months).toHaveLength(6);

    const clearedMeta = setForm1095AMeta(withPolicies, 0, "marketplaceIdentifier", "   ");
    expect(clearedMeta.form1095As?.[0]?.marketplaceIdentifier).toBeUndefined();
    expect(TaxReturnInputSchema.safeParse(clearedMeta).success).toBe(true);
  });

  it("shows direct annual inputs and add-policy action when form1095As is empty", () => {
    const manualOnly = setMarketplaceCoverage(BASE, true);
    const html = renderToStaticMarkup(
      createElement(AdvancedFormsEditor, { input: manualOnly, result: calculateReturn(manualOnly), onChange: () => undefined }),
    );
    expect(html).not.toContain('data-testid="advanced-marketplace-policies"');
    expect(html).toContain('id="advanced-marketplace-enrollmentPremiumsCents"');
    expect(html).toContain('data-testid="advanced-marketplace-add-policy"');
  });
});
