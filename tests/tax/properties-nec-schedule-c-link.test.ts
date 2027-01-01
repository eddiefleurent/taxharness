import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { removeScheduleCBusiness } from "../../src/ui/review/business-edits.js";

type Draft = TaxReturnInputDraft;
const COMBINED = "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED";
const UNMATCHED = "SCHEDULE_C_NEC_LINK_UNMATCHED";
const MULTIPLE = "SE_MULTIPLE_BUSINESSES_REVIEW";

const BUSINESS = {
  id: "biz",
  businessName: "Data Consulting",
  owner: "primary" as const,
  suppliesCents: 90_000,
  legalAndProfessionalCents: 150_000,
  travelCents: 560_000,
};

const BASE: Draft = {
  taxYear: 2026,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  primaryAge: 42,
  federalDependentCredits: { dependents: [] },
  seRetirement: {
    owner: "primary",
    planType: "solo_401k",
    scheduleCBusinessId: "biz",
    employeeDeferralCents: 2_450_000,
    employerContributionCents: 1_200_000,
  },
  form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0, priorYearFilingStatus: "single" },
};

const nec = (id: string, cents: number, link?: string) => ({
  id,
  payer: `Client ${id}`,
  box1NonemployeeCompensationCents: cents,
  ...(link ? { scheduleCBusinessId: link } : {}),
});
const codesOf = (input: Draft) => calculateReturn(input).warnings.map((w) => w.code);

const splitArb = fc
  .record({
    totalCents: fc.integer({ min: 9_000_000, max: 25_000_000 }),
    cuts: fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 4 }),
  })
  .map(({ totalCents, cuts }) => {
    const points = [0, ...cuts.map((cut) => Math.floor(cut * totalCents)).sort((a, b) => a - b), totalCents];
    const parts = points.slice(1).map((point, i) => point - (points[i] ?? 0));
    return { totalCents, direct: parts[0] ?? 0, slips: parts.slice(1) };
  });

describe("1099-NEC linked to a Schedule C business", () => {
  it("gives the same federal return however one business's receipts are split between the business and its 1099-NECs", async () => {
    await fc.assert(
      fc.property(splitArb, fc.constantFrom("biz", "Data Consulting"), ({ totalCents, direct, slips }, link) => {
        const whole = calculateReturn({ ...BASE, scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: totalCents }] });
        const input: Draft = {
          ...BASE,
          scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: direct }],
          form1099Necs: slips.map((cents, i) => nec(`n${i}`, cents, link)),
        };
        const split = calculateReturn(input);
        expect(split.federal).toEqual(whole.federal);
        expect(split.warnings).toEqual(whole.warnings);
        expect(split.federal.individualBreaks?.seRetirement?.deductionCents).toBe(3_650_000);
        expect(filingReadiness(input, split).reasons.map((r) => r.code)).toEqual(
          filingReadiness({ ...BASE, scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: totalCents }] }, whole).reasons.map(
            (r) => r.code,
          ),
        );
      }),
      { numRuns: 40 },
    );
  });

  it("reaches ready with the full Solo 401(k) deduction for an independently worked consulting return", () => {
    const input: Draft = {
      ...BASE,
      fedEstimatedPaymentsCents: 4_000_000,
      scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: 650_000 }],
      form1099Necs: [nec("acme", 11_800_000, "biz")],
    };
    const result = calculateReturn(input);
    expect(result.federal.scheduleCNetProfitCents).toBe(11_800_000 + 650_000 - 90_000 - 150_000 - 560_000);
    expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(2_450_000 + 1_200_000);
    expect(filingReadiness(input, result)).toMatchObject({ status: "ready", reasons: [] });
  });

  it("keeps every other business and owner unaffected by the link", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 100_000, max: 9_000_000 }), fc.constantFrom(0, 1), (cents, target) => {
        const businesses = [
          { id: "a", owner: "primary" as const, grossReceiptsCents: 5_000_000, suppliesCents: 200_000 },
          { id: "b", owner: "spouse" as const, grossReceiptsCents: 3_000_000, suppliesCents: 100_000 },
        ];
        const chosen = businesses[target];
        if (!chosen) return;
        const base: Draft = { taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "wholeDollar" };
        const linked = calculateReturn({
          ...base,
          scheduleCBusinesses: businesses,
          form1099Necs: [{ ...nec("n", cents, chosen.id), owner: chosen.owner }],
        });
        const direct = calculateReturn({
          ...base,
          scheduleCBusinesses: businesses.map((b, i) => (i === target ? { ...b, grossReceiptsCents: b.grossReceiptsCents + cents } : b)),
        });
        expect(linked.federal).toEqual(direct.federal);
        expect(linked.warnings).toEqual(direct.warnings);
      }),
      { numRuns: 30 },
    );
  });

  it("prints one Schedule C whose gross receipts include the linked 1099-NEC", async () => {
    await fc.assert(
      fc.property(splitArb, ({ totalCents, direct, slips }) => {
        const fieldsFor = (draft: Draft) => {
          const input = TaxReturnInputSchema.parse(draft);
          return mapScheduleCFields(input, calculateReturn(input));
        };
        const split = fieldsFor({
          ...BASE,
          scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: direct }],
          form1099Necs: slips.map((cents, i) => nec(`n${i}`, cents, "biz")),
        });
        expect(split).toEqual(fieldsFor({ ...BASE, scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: totalCents }] }));
      }),
      { numRuns: 15 },
    );
  });

  it("keeps Box 4 and state withholding from a linked 1099-NEC without a withholding anomaly", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1_000_000, max: 9_000_000 }), fc.integer({ min: 1, max: 200_000 }), (cents, withheld) => {
        const withheldDollars = withheld - (withheld % 100);
        const at = (fed: number) =>
          calculateReturn({
            ...BASE,
            scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: 8_000_000 }],
            form1099Necs: [{ ...nec("n", cents, "biz"), box4FedWithheldCents: fed }],
          });
        const [plain, withheldReturn] = [at(0), at(withheldDollars)];
        expect(withheldReturn.federal.refundOrOwedCents - plain.federal.refundOrOwedCents).toBe(withheldDollars);
        expect(withheldReturn.warnings.map((w) => w.code)).toEqual(plain.warnings.map((w) => w.code));
      }),
      { numRuns: 20 },
    );
  });

  it("counts unlinked or unmatched 1099-NECs as separate income and says how to link them", () => {
    const shared = { ...BASE, scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: 9_000_000 }] };
    const unlinked = calculateReturn({ ...shared, form1099Necs: [nec("n", 2_000_000)] });
    expect(unlinked.warnings.find((w) => w.code === COMBINED)?.message).toContain("link the 1099-NEC record to that business");
    for (const link of ["missing", "BIZ"]) {
      const result = calculateReturn({ ...shared, form1099Necs: [nec("n", 2_000_000, link)] });
      expect(result.federal).toEqual(unlinked.federal);
      expect(result.warnings.some((w) => w.code === UNMATCHED && w.message.includes("correct or clear the business link"))).toBe(true);
    }
    const wrongOwner = codesOf({ ...shared, filingStatus: "mfj", form1099Necs: [{ ...nec("n", 2_000_000, "biz"), owner: "spouse" }] });
    expect(wrongOwner).toContain(UNMATCHED);
  });

  it("keeps a broken link and possible duplicate income as separate confirmations", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom(COMBINED, UNMATCHED),
        (receipts, cents, confirmed) => {
          const input: Draft = {
            ...BASE,
            scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: receipts }],
            form1099Necs: [nec("n", cents, "missing")],
            reviewedWarnings: [confirmed],
          };
          const open = filingReadiness(input, calculateReturn(input)).reasons.map((r) => r.code);
          expect(open).not.toContain(confirmed);
          expect(open).toContain(confirmed === COMBINED ? UNMATCHED : COMBINED);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("never lets a link move 1099-NEC income onto a Schedule C that is exempt from self-employment tax", () => {
    for (const exempt of [{ statutoryEmployee: true }, { isTraderBusiness: true }]) {
      const shared: Draft = {
        taxYear: 2025,
        state: "none",
        filingStatus: "single",
        scheduleCBusinesses: [{ id: "x", owner: "primary", grossReceiptsCents: 1_000_000, ...exempt }],
      };
      const linked = calculateReturn({ ...shared, form1099Necs: [nec("n", 4_000_000, "x")] });
      expect(linked.federal.seTaxCents).toBe(calculateReturn({ ...shared, form1099Necs: [nec("n", 4_000_000)] }).federal.seTaxCents);
      expect(linked.federal.seTaxCents).toBeGreaterThan(0);
    }
  });

  it("unlinks on deletion exactly the 1099-NECs that pointed at the deleted business", async () => {
    const owners = fc.constantFrom("primary" as const, "spouse" as const);
    await fc.assert(
      fc.property(fc.array(fc.record({ owner: owners, byId: fc.boolean() }), { minLength: 1, maxLength: 5 }), owners, (slips, gone) => {
        const input: Draft = {
          ...BASE,
          filingStatus: "mfj",
          scheduleCBusinesses: [
            { id: "p", businessName: "Consulting", owner: "primary" },
            { id: "s", businessName: "Consulting", owner: "spouse" },
          ],
          form1099Necs: slips.map(({ owner, byId }, i) => ({ ...nec(`n${i}`, 100_000, byId ? owner.slice(0, 1) : "Consulting"), owner })),
        };
        const after = removeScheduleCBusiness(input, gone === "primary" ? 0 : 1);
        expect(after.form1099Necs?.map((row) => row.scheduleCBusinessId)).toEqual(
          input.form1099Necs?.map((row) => (row.owner === gone ? undefined : row.scheduleCBusinessId)),
        );
      }),
      { numRuns: 40 },
    );
  });

  it("does not ask which business sponsors the plan when every 1099-NEC belongs to the only business", () => {
    const { seRetirement, ...rest } = BASE;
    const { scheduleCBusinessId: _unnamed, ...plan } = seRetirement ?? {};
    const input: Draft = {
      ...rest,
      seRetirement: { planType: "solo_401k", ...plan },
      scheduleCBusinesses: [{ ...BUSINESS, grossReceiptsCents: 650_000 }],
      form1099Necs: [nec("n", 11_800_000, "biz")],
    };
    expect(codesOf(input)).not.toContain(MULTIPLE);
    expect(codesOf({ ...input, form1099Necs: [nec("n", 11_800_000)] })).toContain(MULTIPLE);
  });
});
