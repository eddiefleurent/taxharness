import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { interviewChecklist } from "../../src/tax/index.js";
import { type Inventory, InventorySchema, reconcileInventory } from "../../src/tax/interview/inventory.js";
import { planInterview } from "../../src/tax/interview/plan.js";
import { AnswersSchema, InterviewArgs } from "../../src/tax/interview/schema.js";
import { INCOME_CHECKLIST_ITEMS } from "../../src/ui/draft/setup-wizard.js";
import { applyPrior1040TextBatch } from "../../src/ui/upload/prior-return-ui.js";
import { runProperty } from "../helpers/property-harness.js";

const wages = { id: "a", employer: "Synthetic Co", owner: "primary", box1WagesCents: 100000, box2FedWithheldCents: 0 } as const;
const joint: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "mfj", w2s: [wages] };

describe("annual interview evidence", () => {
  it("only applies prior-year tax amounts for the immediately preceding year", async () => {
    for (const year of [2022, 2023, 2024, 2025, 2026, ""]) {
      const file = new File([`Form 1040 ${year}\nAdjusted gross income: 11,000\nTotal tax: 900`], "prior.txt", { type: "text/plain" });
      const result = await applyPrior1040TextBatch([file], () => ({ taxInput: joint, options: joint }));
      if (year === 2025) expect(result.nextInput?.form2210?.priorYearTaxCents).toBe(90000);
      else {
        expect(result.nextInput).toBeNull();
        expect(result.status?.kind).toBe("error");
        expect(result.remaining).toEqual([]);
      }
    }
  });

  it("never clears the spouse's W-2 with the primary's forms, even from the same employer", () => {
    for (let count = 0; count <= 5; count++) {
      const w2s = Array.from({ length: count }, (_, i) => ({ ...wages, id: String(i) }));
      const answers = { jobs: String(count), spouseJobs: "1" };
      const spouse = { ...wages, id: "b", owner: "spouse" as const };
      expect(planInterview({ ...joint, w2s }, answers).missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
      expect(planInterview({ ...joint, w2s: [...w2s, spouse] }, answers).missing).toEqual([]);
      const uncertain = planInterview({ ...joint, w2s: [...w2s, { ...spouse, ownerUncertain: true }] }, answers);
      expect(uncertain.missing).toHaveLength(1);
      expect(uncertain.review.join()).toContain("who earned");
    }
  });
  it("uses only adjacent prior-year hints and reopens branches as evidence changes", () => {
    const answers = { states: "no", household: "no", jobs: "1", spouseJobs: "0", banks: "0", other: "no" };
    const prior = { priorTaxYear: 2025, hadBankInterest: true, hadRetirement: true };
    expect(planInterview(joint, answers, prior).next).toBe("closed");
    expect(planInterview(joint, { ...answers, closed: "no" }, prior).next).toBe("rollover");
    expect(planInterview(joint, answers, { ...prior, priorTaxYear: 2024 }).next).toBeNull();
    expect(planInterview(joint, { ...answers, banks: "1" }).missing).toEqual(["Interest statements · 0 of 1 entered"]);
    expect(planInterview(joint, { ...answers, states: "yes", household: "yes", other: "unsure" }).review).toHaveLength(3);
    expect(planInterview({ ...joint, filingStatus: "single" }, { ...answers, spouseJobs: "3" }).missing).toEqual([]);
  });
  it("rejects foreign fields and invalid answer types in saved plans", () => {
    for (const invalid of [{ jobs: "yes" }, { states: "0" }, { states: false }, { payer: "example" }, { other: "possibly" }]) {
      expect(AnswersSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("document reconciliation", () => {
  it("keeps two spouses, two banks and two same-issuer accounts distinct", () => {
    const items: Inventory = [
      { form: "primaryW2", issuer: "Synthetic Co", status: "expected" },
      { form: "spouseW2", issuer: "Synthetic Co", status: "expected" },
      { form: "interest", issuer: "Bank A", nickname: "Checking", status: "expected" },
      { form: "interest", issuer: "Bank A", nickname: "Savings", status: "expected" },
      { form: "interest", issuer: "Bank B", status: "waiting" },
      { form: "interest", issuer: "Bank C", status: "inapplicable" },
    ];
    const evidence = { ...joint, form1099Ints: [{ id: "a", payer: "BANK   A", box1InterestCents: 100 }] };
    expect(reconcileInventory(evidence, items).map((r) => r.result)).toEqual([
      "matched",
      "missing",
      "review",
      "review",
      "waiting",
      "excluded",
    ]);
    expect(InventorySchema.safeParse([...items, items[0]]).success).toBe(false);
    expect(JSON.stringify(reconcileInventory(evidence, items))).not.toContain("Synthetic");
  });
  it("reopens matching when a document disappears, duplicates or needs correction", () => {
    const row = { form: "primaryW2", issuer: "synthetic co", status: "expected" } as const;
    expect(reconcileInventory(joint, [row])[0]?.result).toBe("matched");
    expect(reconcileInventory({ ...joint, w2s: [] }, [row])[0]?.result).toBe("missing");
    expect(reconcileInventory({ ...joint, w2s: [wages, { ...wages, id: "duplicate" }] }, [row])[0]?.result).toBe("review");
    for (const status of ["corrected", "waiting", "inapplicable"] as const)
      expect(reconcileInventory(joint, [{ ...row, status }])[0]?.result).toBe("review");
  });
});

it("exports open tasks without issuer names, nicknames, source IDs or payment amounts", () => {
  for (const issuer of ["Private Employer", "Acme\nFake task", "example@invalid.test"]) {
    const answers = { jobs: "1", spouseJobs: "1", states: "no" };
    const plan = planInterview(joint, answers, null, [], [{ form: "interest", issuer, nickname: "private nickname", status: "waiting" }]);
    const checklist = interviewChecklist(2026, plan, answers);
    expect(checklist).toContain("1. 1099-INT — Waiting");
    expect(checklist).toContain("Spouse W-2s · 0 of 1 entered");
    expect(checklist).toContain("Did your marriage");
    expect(checklist).not.toContain("Did you live");
    for (const secret of [issuer, "private nickname", wages.employer, String(wages.box1WagesCents)])
      expect(checklist).not.toContain(secret);
  }
});

it("honors every income checklist category in planInterview and InterviewArgs", () => {
  const empty: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single" };
  const baseline = planInterview(empty, {}, null, []);
  const baselineQuestions = baseline.questions.map((q) => q.id);
  const baselineReview = baseline.review;
  expect(InterviewArgs.safeParse({ input: empty, expected: INCOME_CHECKLIST_ITEMS.map((item) => item.id) }).success).toBe(true);
  for (const item of INCOME_CHECKLIST_ITEMS) {
    const plan = planInterview(empty, {}, null, [item.id]);
    const questionsChanged = JSON.stringify(plan.questions.map((q) => q.id)) !== JSON.stringify(baselineQuestions);
    const reviewChanged = JSON.stringify(plan.review) !== JSON.stringify(baselineReview);
    expect(questionsChanged || reviewChanged, `expected ${item.id} to affect interview questions or reminders`).toBe(true);
  }
});

it("validates and reconciles 1099-B, SSA-1099, 1099-DA, 1099-SA, 1098-E, and 1099-K documents", () => {
  const items: Inventory = [
    { form: "brokerage", issuer: "Fidelity", status: "expected" },
    { form: "socialSecurity", issuer: "SSA", status: "expected" },
    { form: "digitalAssets", issuer: "Coinbase", status: "expected" },
    { form: "hsaDistribution", issuer: "Optum Bank", status: "expected" },
    { form: "studentLoanInterest", issuer: "Aidvantage", status: "expected" },
    { form: "paymentCard", issuer: "Stripe", status: "expected" },
  ];
  expect(InventorySchema.safeParse(items).success).toBe(true);
  const empty: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single" };
  expect(reconcileInventory(empty, items).map((r) => r.result)).toEqual(["missing", "missing", "missing", "missing", "missing", "missing"]);
  const matchedInput: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Fidelity",
        description: "VTI",
        term: "long",
        covered: true,
        proceedsCents: 200_00,
        costBasisCents: 100_00,
      },
      {
        id: "lot-2",
        source: "1099-b",
        broker: "FIDELITY",
        description: "VXUS",
        term: "short",
        covered: true,
        proceedsCents: 300_00,
        costBasisCents: 250_00,
      },
      {
        id: "lot-3",
        source: "crypto",
        broker: "Coinbase",
        description: "0.1 BTC",
        term: "short",
        covered: false,
        proceedsCents: 500_00,
        costBasisCents: 400_00,
      },
    ],
    ssa1099s: [{ box5NetBenefitsCents: 1_200_000 }],
    form1099SAs: [{ payerName: "Optum Bank", box1GrossDistributionCents: 500_00 }],
    form1098Es: [{ id: "e1", lenderName: "Aidvantage", box1StudentLoanInterestCents: 800_00 }],
    form1099Ks: [{ id: "k1", payerName: "Stripe", box1aGrossAmountCents: 2_500_00 }],
  };
  expect(reconcileInventory(matchedInput, items).map((r) => r.result)).toEqual([
    "matched",
    "matched",
    "matched",
    "matched",
    "matched",
    "matched",
  ]);
});

it("property: any 1099-K payment triggers the breaksSelfEmployed interview question for first-time freelancers", () => {
  runProperty({
    name: "1099-K triggers breaksSelfEmployed",
    runs: 25,
    baseSeed: 0x1099_000b,
    generate: (rng) => ({
      grossCents: rng.int(100, 500_000) * 100,
      owner: rng.pick(["primary", "spouse"] as const),
      filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
    }),
    check: ({ grossCents, owner, filingStatus }) => {
      const plan = planInterview({
        taxYear: 2025,
        filingStatus,
        form1099Ks: [{ id: "k1", owner, payerName: "Payment Processor", box1aGrossAmountCents: grossCents }],
      });
      expect(plan.questions.map((q) => q.id)).toContain("breaksSelfEmployed");
    },
  });
});

it("property: qualifying surviving spouse never asks spouseJobs and flags spouse-owned W-2s", () => {
  runProperty({
    name: "QSS interview omits spouseJobs",
    runs: 20,
    baseSeed: 0xc9_2025,
    generate: (rng) => ({ taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const), wagesCents: rng.int(10_000, 150_000) * 100 }),
    check: ({ taxYear, wagesCents }) => {
      const qssPlan = planInterview({
        taxYear,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      });
      expect(qssPlan.questions.map((q) => q.id)).not.toContain("spouseJobs");

      const mfjPlan = planInterview({
        taxYear,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: false,
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      });
      expect(mfjPlan.questions.map((q) => q.id)).toContain("spouseJobs");

      const qssSpouseW2 = planInterview({
        taxYear,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        w2s: [{ id: "ws", owner: "spouse", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      });
      expect(qssSpouseW2.review).toContain("Check who earned each W-2 before counting it.");
    },
  });
});
