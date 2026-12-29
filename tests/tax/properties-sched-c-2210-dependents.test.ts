import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Form2210InputSchema, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

const BASE: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" };

const necFor = (cents: number, owner: "primary" | "spouse" = "primary") => ({
  id: `nec-${owner}`,
  payer: "Client",
  owner,
  box1NonemployeeCompensationCents: cents,
});

const codesOf = (input: TaxReturnInputDraft) => calculateReturn(input).warnings.map((w) => w.code);

const blockersOf = (input: TaxReturnInputDraft) => filingReadiness(input, calculateReturn(input)).reasons.map((r) => r.code);

describe("sole Schedule C business paired with 1099-NEC receipts", () => {
  it("matches entering the same receipts as gross receipts and keeps the named retirement business", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 5_000_000, max: 20_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 0, max: 300 }),
        fc.boolean(),
        (necCents, expenseCents, squareFeet, joint) => {
          const owner = joint ? ("spouse" as const) : ("primary" as const);
          const shared: TaxReturnInputDraft = {
            ...BASE,
            filingStatus: joint ? "mfj" : "single",
            homeOffice: { owner, squareFeet, method: "simplified" },
            seRetirement: { planType: "sep_ira", owner, scheduleCBusinessId: "biz", employerContributionCents: 10_000_000 },
          };
          const paired = calculateReturn({
            ...shared,
            form1099Necs: [necFor(necCents, owner)],
            scheduleCBusinesses: [{ id: "biz", owner, suppliesCents: expenseCents }],
          });
          const direct = calculateReturn({
            ...shared,
            scheduleCBusinesses: [{ id: "biz", owner, grossReceiptsCents: necCents, suppliesCents: expenseCents }],
          });
          expect(paired.warnings.map((w) => w.code)).not.toContain("SE_MULTIPLE_BUSINESSES_REVIEW");
          expect(paired.federal.totalTaxCents).toBe(direct.federal.totalTaxCents);
          expect(paired.federal.scheduleCNetProfitCents).toBe(direct.federal.scheduleCNetProfitCents);
          expect(paired.federal.individualBreaks?.seRetirement).toEqual(direct.federal.individualBreaks?.seRetirement);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("does not report a business loss that the paired 1099-NEC receipts cover", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 100, max: 1_000_000 }), fc.integer({ min: 0, max: 1_000_000 }), (expenseCents, marginCents) => {
        const codes = codesOf({
          ...BASE,
          form1099Necs: [necFor(expenseCents + marginCents)],
          scheduleCBusinesses: [{ owner: "primary", suppliesCents: expenseCents, materialParticipation: false }],
        });
        expect(codes).not.toContain("BUSINESS_LOSS_LIMITATION_REQUIRED");
      }),
      { numRuns: 20 },
    );
  });
});

describe("Form 2210 without prior-year tax", () => {
  it("accepts IRS penalty billing alone and raises no underpayment blocker", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 5_000_000, max: 30_000_000 }), (necCents) => {
        const input: TaxReturnInputDraft = { ...BASE, form1099Necs: [necFor(necCents)] };
        expect(blockersOf(input)).toContain("FORM_2210_UNDERPAYMENT_REVIEW");
        const billedInput: TaxReturnInputDraft = { ...input, form2210: { letIrsCalculatePenalty: true } };
        const reasons = blockersOf(billedInput);
        expect(reasons).not.toContain("FORM_2210_UNDERPAYMENT_REVIEW");
        expect(reasons).not.toContain("FORM_2210_PENALTY_UNRESOLVED");
        const billed = calculateReturn(billedInput);
        expect(billed.federal.form2210).toBeUndefined();
      }),
      { numRuns: 15 },
    );
  });

  it("requires prior-year tax unless the IRS is billing the penalty", async () => {
    await fc.assert(
      fc.property(fc.option(fc.boolean(), { nil: undefined }), fc.option(fc.nat(10_000_000), { nil: undefined }), (billed, prior) => {
        const parsed = Form2210InputSchema.safeParse({
          ...(billed === undefined ? {} : { letIrsCalculatePenalty: billed }),
          ...(prior === undefined ? {} : { priorYearTaxCents: prior }),
        });
        expect(parsed.success).toBe(billed === true || prior !== undefined);
      }),
    );
  });
});

describe("Form 1098 property tax comparison", () => {
  it("flags entered real estate taxes only when Box 10 reports a different positive amount", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.constantFrom(0, 1, 250_000), (entered, box10) => {
        const codes = codesOf({
          ...BASE,
          scheduleA: { realEstateTaxesCents: entered },
          form1098s: [
            { id: "f1098", lender: "Bank", box1MortgageInterestCents: 900_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: box10 },
          ],
        });
        expect(codes.includes("FORM_1098_SCHEDULE_A_MISMATCH")).toBe(box10 > 0 && entered !== box10);
      }),
      { numRuns: 30 },
    );
  });
});

describe("dependent facts are reported in one round", () => {
  const dependentArb = fc.record(
    {
      tin: fc.constantFrom("work_ssn" as const, "other_timely_tin" as const, "none" as const),
      meetsCitizenshipRequirement: fc.boolean(),
      qualifyingChildUnder17: fc.boolean(),
    },
    { requiredKeys: [] },
  );

  it("names every missing field for every dependent, even while the filer TIN is missing", async () => {
    await fc.assert(
      fc.property(fc.array(dependentArb, { minLength: 1, maxLength: 4 }), fc.boolean(), (dependents, filerKnown) => {
        const input: TaxReturnInputDraft = {
          ...BASE,
          federalDependentCredits: { ...(filerKnown ? { primaryTin: "work_ssn" } : {}), specialSituations: false, dependents },
        };
        const reasons = familyFilingReadiness(input, calculateReturn(input)).reasons;
        const facts = reasons.find((r) => r.code === "DEPENDENT_CREDIT_DEPENDENT_FACTS")?.message ?? "";
        const expected = dependents.flatMap((d, index) => {
          if (d.tin === "none" || d.meetsCitizenshipRequirement === false) return [];
          const fields = [
            d.tin === undefined ? "tin" : "",
            d.meetsCitizenshipRequirement === undefined ? "meetsCitizenshipRequirement" : "",
            (d.tin ?? "work_ssn") === "work_ssn" && d.qualifyingChildUnder17 === undefined ? "qualifyingChildUnder17" : "",
          ].filter(Boolean);
          return fields.length > 0 ? [`dependent ${index + 1} (${fields.join(", ")})`] : [];
        });
        expect(facts).toBe(expected.length > 0 ? `Complete the eligibility facts for ${expected.join("; ")}.` : "");
        const tin = reasons.find((r) => r.code === "DEPENDENT_CREDIT_TAXPAYER_TIN")?.message ?? "";
        expect(tin.includes("federalDependentCredits.primaryTin")).toBe(!filerKnown);
      }),
      { numRuns: 60 },
    );
  });
});
