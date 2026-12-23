import { expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const base = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
  foreignPassiveIncomeCents: 10_000_000,
} satisfies TaxReturnInputDraft;

it("uses year ten before newer taxes and keeps expired and general balances out of passive credit", () => {
  const limit = calculateReturn(base).federal.incomeTaxCents;
  expect(limit).toBeGreaterThan(10000);
  runProperty({
    name: "Schedule B oldest first",
    runs: 50,
    baseSeed: 111601,
    generate: (r) => ({ extra: r.int(1, 9999), expired: r.int(1, 9999), general: r.int(1, 9999) }),
    check: ({ extra, expired, general }) => {
      const newest = { basket: "passive" as const, taxYear: 2023, amountCents: extra };
      const old = { basket: "passive" as const, taxYear: 2014, amountCents: expired };
      const separate = { basket: "general" as const, taxYear: 2021, amountCents: general };
      const result = calculateReturn({
        ...base,
        foreignGeneralIncomeCents: 0,
        foreignGeneralTaxPaidCents: 123,
        foreignTaxCreditVintages: [
          newest,
          old,
          separate,
          { basket: "passive", taxYear: 2015, amountCents: limit + 1 },
          { basket: "passive", taxYear: 2015, amountCents: extra },
        ],
      });
      const p = result.federal.form1116!;
      expect(p.allowedCreditCents).toBe(limit);
      expect(p.vintages).toEqual({
        expiredVintages: [old],
        expiredCents: expired,
        appliedCarryforwardCents: limit,
        currentExcessCents: 0,
        remainingVintages: [{ basket: "passive", taxYear: 2015, amountCents: sumSafeCents([1, extra]) }, newest],
      });
      expect(result.federal.form1116General!.vintages?.remainingVintages).toEqual([
        separate,
        { basket: "general", taxYear: 2025, amountCents: 123 },
      ]);
      expect(result.warnings.map((w) => w.code)).toContain("FTC_FORM_1116_EXPIRED");
      expect(result.invariants).toEqual([]);
    },
  });
});

it("conserves each Schedule B pool after the combined regular tax cap", () => {
  runProperty({
    name: "capped basket balances",
    runs: 60,
    baseSeed: 111602,
    generate: (r) => ({ prior: r.int(1_500_000, 3_000_000), paid: r.int(0, 2_000_000) }),
    check: ({ prior, paid }) => {
      const f = calculateReturn({
        ...base,
        foreignGeneralIncomeCents: 10_000_000,
        foreignGeneralTaxPaidCents: paid,
        foreignTaxCreditVintages: (["general", "passive"] as const).flatMap((basket) => [
          { basket, taxYear: 2014, amountCents: 7 },
          { basket, taxYear: 2016, amountCents: prior },
        ]),
      }).federal;
      expect(f.form1116Baskets!.regularTaxCapAppliedCents).toBeGreaterThan(0);
      for (const row of [f.form1116!, f.form1116General!]) {
        const ledger = row.vintages!;
        const remaining = sumSafeCents(ledger.remainingVintages.map((v) => v.amountCents));
        expect(remaining).toBe(row.carryforwardOutCents);
        expect(sumSafeCents([prior, 7, ledger.currentExcessCents])).toBe(
          sumSafeCents([remaining, ledger.appliedCarryforwardCents, ledger.expiredCents]),
        );
        expect(sumSafeCents([row.foreignTaxPaidCents, prior])).toBe(sumSafeCents([row.allowedCreditCents, remaining]));
      }
    },
  });
});

it("reproduces manual Form 8958 rows from signed community and separate amounts", () => {
  runProperty({
    name: "community ownership",
    runs: 80,
    baseSeed: 895801,
    generate: (r) => ({ half: r.int(1, 2000000), mine: r.int(1, 10000), theirs: r.int(1, 10000), odd: r.int(0, 1) }),
    check: ({ half, mine, theirs, odd }) => {
      const community = sumSafeCents([half, half, odd]);
      const wages = sumSafeCents([half, odd, mine]);
      const input = {
        taxYear: 2025,
        filingStatus: "mfs",
        state: "TX",
        roundingMode: "cents",
        w2s: [{ ...base.w2s[0]!, box1WagesCents: wages, box2FedWithheldCents: half }],
      } satisfies TaxReturnInputDraft;
      const manual = calculateReturn({
        ...input,
        form8958: {
          spouseAllocationConfirmed: true,
          wages: { totalCents: sumSafeCents([community, mine, theirs]), taxpayerCents: wages, spouseCents: sumSafeCents([half, theirs]) },
          taxesWithheld: { totalCents: half, taxpayerCents: half, spouseCents: 0 },
        },
      }).federal.form8958!;
      const ownershipItems = [
        { category: "wages", ownership: "community", amountCents: 1 },
        { category: "wages", ownership: "community", amountCents: community - 1 },
        { category: "wages", ownership: "taxpayer", amountCents: mine },
        { category: "wages", ownership: "spouse", amountCents: theirs },
        { category: "taxesWithheld", ownership: "taxpayer", amountCents: half },
      ] as const;
      const actual = calculateReturn({ ...input, form8958: { spouseAllocationConfirmed: true, ownershipItems: [...ownershipItems] } })
        .federal.form8958!;
      expect(actual.isComplete).toBe(true);
      expect(actual).toEqual(manual);
      const loss = calculateReturn({
        ...input,
        form8958: { ownershipItems: [{ category: "capitalGains", ownership: "community", amountCents: -community }] },
      }).federal.form8958!;
      expect(loss.lines[0]).toMatchObject({ taxpayerCents: -half - odd, spouseCents: -half, balanced: true });
    },
  });
});

it("preserves direct credit eligibility when every vintage has expired", () => {
  const draft = {
    ...base,
    foreignPassiveIncomeCents: undefined,
    form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 100000, box7ForeignTaxPaidCents: 1000 }],
  };
  const expiredInput = {
    ...draft,
    foreignTaxCreditVintages: [
      { basket: "general" as const, taxYear: 2014, amountCents: 413 },
      { basket: "passive" as const, taxYear: 2014, amountCents: 119 },
    ],
  };
  const result = calculateReturn(expiredInput);
  const plan = buildFilingPlan(expiredInput, result);
  expect(result.federal.foreignTaxCreditCents).toBe(1000);
  expect(result.federal.form1116?.vintages?.expiredCents).toBe(119);
  expect(result.federal.form1116General?.vintages?.expiredCents).toBe(413);
  expect(plan.options.find((option) => option.id === "cashapp")?.eligible).toBe(true);
  expect(result.invariants).toEqual([]);
});

it("rejects scalar carryforwards only for baskets with explicit vintages", () => {
  runProperty({
    name: "exclusive carryforward sources",
    runs: 20,
    baseSeed: 111603,
    generate: (r) => r.int(1, 100000),
    check: (amountCents) => {
      for (const basket of ["passive", "general"]) {
        const draft = { ...base, foreignTaxCreditVintages: [{ basket, taxYear: 2024, amountCents }] };
        for (const [source, field] of [
          ["passive", "priorForeignTaxCreditCarryforwardCents"],
          ["general", "priorForeignGeneralTaxCreditCarryforwardCents"],
        ] as const) {
          expect(TaxReturnInputSchema.safeParse({ ...draft, [field]: amountCents }).success).toBe(source !== basket);
        }
      }
    },
  });
});

it.each([2025, 2026])("reports the invalid vintage year %i at its input path", (taxYear) => {
  const entry = { basket: "general", amountCents: 1 };
  const parsed = TaxReturnInputSchema.safeParse({
    ...base,
    foreignTaxCreditVintages: [
      { ...entry, taxYear: 2024 },
      { ...entry, taxYear },
    ],
  });
  expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([["foreignTaxCreditVintages", 1, "taxYear"]]);
});

it("assigns self-employment tax and its deduction to an individual spouse", () => {
  runProperty({
    name: "separate self-employment amounts",
    runs: 20,
    baseSeed: 895802,
    generate: (r) => r.int(1, 100000),
    check: (amountCents) => {
      for (const category of ["seTax", "seTaxDeduction"]) {
        for (const ownership of ["community", "taxpayer", "spouse"]) {
          const form8958 = { ownershipItems: [{ category, ownership, amountCents }] };
          expect(TaxReturnInputSchema.safeParse({ ...base, filingStatus: "mfs", form8958 }).success).toBe(ownership !== "community");
        }
      }
    },
  });
});

it("combines duplicate years before whole-dollar rounding so split entries match combined entries", () => {
  const vintage = (taxYear: number, amountCents: number) => ({ basket: "passive" as const, taxYear, amountCents });
  const split = calculateReturn({
    ...base,
    roundingMode: "wholeDollar",
    foreignPassiveIncomeCents: 0,
    foreignTaxCreditVintages: [vintage(2023, 149), vintage(2024, 150), vintage(2023, 149)],
  }).federal.form1116!;
  const combined = calculateReturn({
    ...base,
    roundingMode: "wholeDollar",
    foreignPassiveIncomeCents: 0,
    foreignTaxCreditVintages: [vintage(2023, 298), vintage(2024, 150)],
  }).federal.form1116!;
  expect(split.carryforwardOutCents).toBe(500);
  expect(split.vintages?.remainingVintages).toEqual([vintage(2023, 300), vintage(2024, 200)]);
  expect(split.vintages?.remainingVintages).toEqual(combined.vintages?.remainingVintages);
});
