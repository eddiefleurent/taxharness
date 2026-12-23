import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { documentKey, type Inventory, InventorySchema, reconcileInventory } from "../../src/tax/interview/inventory.js";
import { type Answers, planInterview } from "../../src/tax/interview/plan.js";
import { AnswersSchema, InterviewArgs } from "../../src/tax/interview/schema.js";

const EMPLOYER = "Synthetic Co ZZQ";
const BANK = "Synthetic Bank ZZQ";
const primaryW2 = {
  id: "w2-primary-zzq",
  employer: EMPLOYER,
  owner: "primary",
  box1WagesCents: 987_654_321,
  box2FedWithheldCents: 0,
} as const;
const spouseW2 = { ...primaryW2, id: "w2-spouse-zzq", owner: "spouse" as const };
const joint: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "mfj", w2s: [primaryW2] };
const complete: Answers = { states: "no", household: "no", jobs: "1", spouseJobs: "0", banks: "0", other: "no" };
const questionIdsOf = (plan: ReturnType<typeof planInterview>) => plan.questions.map((q) => q.id);

describe("cross-owner W-2 counting", () => {
  it("never lets one spouse's same-employer W-2 satisfy the other spouse in the plan", () => {
    const onlyPrimary = planInterview(joint, { ...complete, spouseJobs: "1" });
    expect(onlyPrimary.missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
    expect(onlyPrimary.review).not.toContain("Check who earned each W-2 before counting it.");

    const onlySpouse = planInterview({ ...joint, w2s: [spouseW2] }, { ...complete, jobs: "1", spouseJobs: "1" });
    expect(onlySpouse.missing).toEqual(["Your W-2s · 0 of 1 entered"]);

    const bothSameEmployer = planInterview({ ...joint, w2s: [primaryW2, spouseW2] }, { ...complete, spouseJobs: "1" });
    expect(bothSameEmployer.missing).toEqual([]);
    expect(bothSameEmployer.review).toEqual([]);
  });

  it("excludes an owner-uncertain W-2 from both spouses' counts and flags who earned it", () => {
    const uncertain = { ...spouseW2, ownerUncertain: true };
    const plan = planInterview({ ...joint, w2s: [uncertain] }, { ...complete, spouseJobs: "1" });
    expect(plan.missing).toEqual(["Your W-2s · 0 of 1 entered", "Spouse W-2s · 0 of 1 entered"]);
    expect(plan.review).toContain("Check who earned each W-2 before counting it.");
  });

  it("asks no spouse-jobs question and credits no spouse W-2 outside MFJ, but flags the stray W-2", () => {
    for (const filingStatus of ["single", "mfs", "hoh"] as const) {
      const plan = planInterview({ taxYear: 2026, filingStatus, w2s: [primaryW2, spouseW2] }, { ...complete, spouseJobs: "3" });
      expect(questionIdsOf(plan)).not.toContain("spouseJobs");
      expect(plan.missing).toEqual([]);
      expect(plan.next).toBeNull();
      expect(plan.review).toContain("Check who earned each W-2 before counting it.");
    }
  });

  it("reconciles each spouse's expected W-2 only against that spouse's certain W-2s from the same employer", () => {
    const rows: Inventory = [
      { form: "primaryW2", issuer: EMPLOYER, status: "expected" },
      { form: "spouseW2", issuer: EMPLOYER, status: "expected" },
    ];
    expect(reconcileInventory({ ...joint, w2s: [spouseW2] }, rows).map((r) => r.result)).toEqual(["missing", "matched"]);
    expect(reconcileInventory({ ...joint, w2s: [primaryW2] }, rows).map((r) => r.result)).toEqual(["matched", "missing"]);
    expect(reconcileInventory({ ...joint, w2s: [primaryW2, spouseW2] }, rows).map((r) => r.result)).toEqual(["matched", "matched"]);
  });

  it("holds both spouses' rows for review when an uncertain W-2 from that employer exists, whatever its nominal owner", () => {
    const rows: Inventory = [
      { form: "primaryW2", issuer: EMPLOYER, status: "expected" },
      { form: "spouseW2", issuer: EMPLOYER, status: "expected" },
    ];
    for (const uncertain of [
      { ...spouseW2, ownerUncertain: true },
      { ...primaryW2, id: "w2-uncertain-zzq", ownerUncertain: true },
    ]) {
      const results = reconcileInventory({ ...joint, w2s: [primaryW2, spouseW2, uncertain] }, rows).map((r) => r.result);
      expect(results).toEqual(["review", "review"]);
    }
    const otherEmployer = { ...spouseW2, id: "w2-other-zzq", employer: "Other Co ZZQ", ownerUncertain: true };
    expect(reconcileInventory({ ...joint, w2s: [primaryW2, otherEmployer] }, [rows[0]!])[0]?.result).toBe("matched");
  });
});

describe("ambiguous issuer matching", () => {
  const interest = (id: string, payer: string) => ({ id, payer, box1InterestCents: 100 });

  it("sends duplicate copies of one issuer statement to review instead of matching any of them", () => {
    const evidence: TaxReturnInputDraft = { ...joint, form1099Ints: [interest("i1", BANK), interest("i2", "  synthetic   bank zzq ")] };
    const rows: Inventory = [{ form: "interest", issuer: BANK, status: "expected" }];
    expect(reconcileInventory(evidence, rows).map((r) => r.result)).toEqual(["review"]);
  });

  it("keeps same-issuer accounts indistinguishable (both review) and both missing when no copy exists", () => {
    const rows: Inventory = [
      { form: "interest", issuer: BANK, nickname: "Checking", status: "expected" },
      { form: "interest", issuer: BANK, nickname: "Savings", status: "expected" },
    ];
    const oneCopy: TaxReturnInputDraft = { ...joint, form1099Ints: [interest("i1", BANK)] };
    expect(reconcileInventory(oneCopy, rows).map((r) => r.result)).toEqual(["review", "review"]);
    expect(reconcileInventory({ ...joint, form1099Ints: [] }, rows).map((r) => r.result)).toEqual(["missing", "missing"]);
    const dup: Inventory = [rows[0]!, rows[0]!];
    expect(reconcileInventory(oneCopy, dup).map((r) => r.result)).toEqual(["review", "review"]);
  });

  it("never satisfies one form with another form's document from the same issuer", () => {
    const evidence: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      w2s: [],
      form1099Divs: [{ id: "d1", payer: BANK, box1aOrdinaryDividendsCents: 100 }],
      form1099Rs: [{ id: "r1", payer: "Pension Co ZZQ", box1GrossDistributionCents: 100 }],
      form1099Necs: [{ id: "n1", payer: "Client Co ZZQ", box1NonemployeeCompensationCents: 100 }],
      form1099Miscs: [{ id: "m1", payer: "Misc Co ZZQ", box1RentsCents: 100 }],
    };
    const rows: Inventory = [
      { form: "interest", issuer: BANK, status: "expected" },
      { form: "dividends", issuer: BANK, status: "expected" },
      { form: "pension", issuer: "Pension Co ZZQ", status: "expected" },
      { form: "contractor", issuer: "Client Co ZZQ", status: "expected" },
      { form: "miscellaneous", issuer: "Misc Co ZZQ", status: "expected" },
    ];
    expect(reconcileInventory(evidence, rows).map((r) => r.result)).toEqual(["missing", "matched", "matched", "matched", "matched"]);
  });

  it("resolves every status with and without a matching copy without ever false-matching", () => {
    const withCopy: TaxReturnInputDraft = { ...joint, form1099Ints: [interest("i1", BANK)] };
    const withoutCopy: TaxReturnInputDraft = { ...joint, form1099Ints: [] };
    const expected: Array<[Inventory[number]["status"], string, string]> = [
      ["expected", "matched", "missing"],
      ["waiting", "review", "waiting"],
      ["corrected", "review", "review"],
      ["inapplicable", "review", "excluded"],
    ];
    for (const [status, withResult, withoutResult] of expected) {
      const rows: Inventory = [{ form: "interest", issuer: BANK, status }];
      expect(reconcileInventory(withCopy, rows)[0]?.result).toBe(withResult);
      expect(reconcileInventory(withoutCopy, rows)[0]?.result).toBe(withoutResult);
    }
  });

  it("normalizes case, spacing, NBSP and fullwidth issuer text, but not punctuation", () => {
    const rows: Inventory = [{ form: "primaryW2", issuer: EMPLOYER, status: "expected" }];
    for (const employer of ["  SYNTHETIC   CO ZZQ ", "Synthetic\u00A0Co ZZQ", "Ｓｙｎｔｈｅｔｉｃ Co ZZQ"]) {
      const evidence: TaxReturnInputDraft = { ...joint, w2s: [{ ...primaryW2, employer }] };
      expect(reconcileInventory(evidence, rows)[0]?.result).toBe("matched");
    }
    const punctuated: TaxReturnInputDraft = { ...joint, w2s: [{ ...primaryW2, employer: `${EMPLOYER}.` }] };
    expect(reconcileInventory(punctuated, rows)[0]?.result).toBe("missing");
  });

  it("rejects normalized-duplicate inventory keys while keeping distinct nicknames and forms distinct", () => {
    const duplicateVariants: Inventory[] = [
      [
        { form: "interest", issuer: BANK, nickname: "My Acct", status: "expected" },
        { form: "interest", issuer: " synthetic  bank zzq ", nickname: "my acct", status: "waiting" },
      ],
      [
        { form: "interest", issuer: BANK, status: "expected" },
        { form: "interest", issuer: BANK, status: "inapplicable" },
      ],
    ];
    for (const items of duplicateVariants) expect(InventorySchema.safeParse(items).success).toBe(false);

    expect(
      InventorySchema.safeParse([
        { form: "interest", issuer: BANK, nickname: "Checking", status: "expected" },
        { form: "interest", issuer: BANK, nickname: "Savings", status: "expected" },
        { form: "dividends", issuer: BANK, status: "expected" },
      ]).success,
    ).toBe(true);

    const base = { form: "interest" as const, issuer: BANK, nickname: "My Acct", status: "expected" as const };
    expect(documentKey({ ...base, issuer: " SYNTHETIC   BANK ZZQ ", nickname: " my  acct " })).toBe(documentKey(base));
    expect(documentKey({ ...base, form: "dividends" })).not.toBe(documentKey(base));
    expect(documentKey({ ...base, nickname: "Other" })).not.toBe(documentKey(base));
  });

  it("enforces inventory size and text bounds at their exact edges", () => {
    const many = (n: number): Inventory =>
      Array.from({ length: n }, (_, i) => ({ form: "interest", issuer: `Bank ${i} ZZQ`, status: "expected" }));
    expect(InventorySchema.safeParse(many(64)).success).toBe(true);
    expect(InventorySchema.safeParse(many(65)).success).toBe(false);

    const one = (extra: object) => [{ form: "interest", issuer: BANK, status: "expected", ...extra }];
    expect(InventorySchema.safeParse([{ form: "interest", issuer: `  ${"x".repeat(80)}  `, status: "expected" }]).success).toBe(true);
    expect(InventorySchema.safeParse([{ form: "interest", issuer: "x".repeat(81), status: "expected" }]).success).toBe(false);
    expect(InventorySchema.safeParse([{ form: "interest", issuer: "   ", status: "expected" }]).success).toBe(false);
    expect(InventorySchema.safeParse(one({ nickname: "n".repeat(32) })).success).toBe(true);
    expect(InventorySchema.safeParse(one({ nickname: "n".repeat(33) })).success).toBe(false);
    expect(InventorySchema.safeParse(one({ amountCents: 1 })).success).toBe(false);
    expect(InventorySchema.safeParse(one({ form: "1099-INT" })).success).toBe(false);
    expect(InventorySchema.safeParse(one({ status: "received" })).success).toBe(false);
  });
});

describe("invalid years and prior-year hints", () => {
  it("accepts only the five supported tax years at the schema boundary the planner relies on", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026]) {
      expect(TaxReturnInputSchema.safeParse({ taxYear, w2s: [] }).success).toBe(true);
    }
    for (const taxYear of [2021, 2027, 0, 2026.5, Number.NaN, "2026", undefined]) {
      expect(TaxReturnInputSchema.safeParse({ taxYear, w2s: [] }).success).toBe(false);
    }
  });

  it("an unsupported tax year reaching the planner raises an explicit year error", () => {
    const bad = { ...joint, taxYear: 2027 } as unknown as TaxReturnInputDraft;
    expect(() => planInterview(bad, complete)).toThrow(/unsupported tax year|invalid tax year/i);
  });

  it("uses prior hints only for the immediately preceding year, for every supported year", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const input: TaxReturnInputDraft = { taxYear, filingStatus: "mfj", w2s: [primaryW2] };
      const adjacent = planInterview(input, complete, { priorTaxYear: taxYear - 1, hadBankInterest: true, hadRetirement: true });
      expect(questionIdsOf(adjacent)).toEqual(expect.arrayContaining(["closed", "rollover"]));
      expect(adjacent.questions.find((q) => q.id === "banks")?.hint).toContain("Last year showed interest.");

      for (const priorTaxYear of [taxYear - 2, taxYear, taxYear + 1]) {
        const stale = planInterview(input, complete, { priorTaxYear, hadBankInterest: true, hadRetirement: true });
        expect(questionIdsOf(stale)).not.toContain("closed");
        expect(questionIdsOf(stale)).not.toContain("rollover");
        expect(stale.questions.find((q) => q.id === "banks")?.hint).not.toContain("Last year showed interest.");
      }
    }
  });

  it("ignores fractional, NaN, infinite and string prior years instead of treating them as adjacent", () => {
    for (const priorTaxYear of [2025.5, Number.NaN, Number.POSITIVE_INFINITY, "2025" as unknown as number]) {
      const plan = planInterview(joint, complete, { priorTaxYear, hadBankInterest: true, hadRetirement: true });
      expect(questionIdsOf(plan)).not.toContain("closed");
      expect(questionIdsOf(plan)).not.toContain("rollover");
      expect(plan.questions.find((q) => q.id === "other")?.hint).not.toContain("Last year suggests");
    }
  });

  it("rejects malformed prior/expected/answers at the InterviewArgs boundary while accepting in-range values", () => {
    for (const priorTaxYear of [2025.5, Number.NaN, "2025"]) {
      expect(InterviewArgs.safeParse({ input: {}, prior: { priorTaxYear } }).success).toBe(false);
    }
    expect(InterviewArgs.safeParse({ input: {}, prior: { priorTaxYear: 2025, hadSideGig: true } }).success).toBe(true);
    expect(InterviewArgs.safeParse({ input: {}, prior: { priorTaxYear: 2025, extra: true } }).success).toBe(false);
    expect(InterviewArgs.safeParse({ input: {}, expected: ["bank_interest", "retirement_hsa", "bank_interest"] }).success).toBe(false);
    expect(InterviewArgs.safeParse({ input: {}, expected: ["bogus"] }).success).toBe(false);
    expect(InterviewArgs.safeParse({ expected: [] }).success).toBe(false);
  });

  it("rejects answers meant for the wrong question kind, field by field", () => {
    for (const answers of [
      { banks: "yes" },
      { banks: "no" },
      { jobs: "6" },
      { jobs: "" },
      { spouseJobs: "unsure " },
      { closed: "1" },
      { closed: "0" },
      { rollover: "more" },
      { states: "more" },
    ]) {
      expect(AnswersSchema.safeParse(answers).success).toBe(false);
    }
    for (const answers of [{ jobs: "more" }, { jobs: "unsure" }, { banks: "5" }, { closed: "unsure" }, { states: "yes" }]) {
      expect(AnswersSchema.safeParse(answers).success).toBe(true);
    }
  });

  it("treats unrecognized direct-planner answers as unanswered without inventing missing documents", () => {
    const badJobs = planInterview(joint, { ...complete, jobs: "6" } as Answers);
    expect(badJobs.next).toBe("jobs");
    expect(badJobs.missing).toEqual([]);
    const badStates = planInterview(joint, { ...complete, states: "banana" } as Answers);
    expect(badStates.next).toBe("states");
    expect(badStates.review).toEqual([]);
  });

  it("an unrecognized banks answer does not summon the closed-accounts question", () => {
    for (const banks of ["banana", "yes", "1 ", 1] as Array<string | number>) {
      const plan = planInterview({ ...joint, form1099Ints: [] }, { banks } as unknown as Answers);
      expect(questionIdsOf(plan)).not.toContain("closed");
    }
  });
});

describe("conditional branches and count answers", () => {
  const noInts: TaxReturnInputDraft = { ...joint, form1099Ints: [] };

  it("asks about closed accounts only on positive interest evidence, including unsure/more bank answers", () => {
    expect(questionIdsOf(planInterview(noInts, { banks: "0" }))).not.toContain("closed");
    for (const banks of ["1", "5", "more", "unsure"]) {
      expect(questionIdsOf(planInterview(noInts, { banks }))).toContain("closed");
    }
    const withInt: TaxReturnInputDraft = { ...noInts, form1099Ints: [{ id: "i1", payer: BANK, box1InterestCents: 100 }] };
    expect(questionIdsOf(planInterview(withInt, { banks: "0" }))).toContain("closed");
    expect(questionIdsOf(planInterview(noInts, { banks: "0" }, null, ["bank_interest"]))).toContain("closed");
    expect(questionIdsOf(planInterview(noInts, { banks: "0" }, null, ["bogus"] as unknown as string[]))).not.toContain("closed");
  });

  it("asks about rollovers only on retirement evidence or the retirement expectation", () => {
    expect(questionIdsOf(planInterview(noInts, { banks: "0" }))).not.toContain("rollover");
    expect(questionIdsOf(planInterview(noInts, { banks: "0" }, null, ["retirement_hsa"]))).toContain("rollover");
    const withR: TaxReturnInputDraft = { ...noInts, form1099Rs: [{ id: "r1", payer: "Pension Co ZZQ", box1GrossDistributionCents: 100 }] };
    expect(questionIdsOf(planInterview(withR, { banks: "0" }))).toContain("rollover");
  });

  it("surfaces 'more', over-count and under-count count answers distinctly for each document kind", () => {
    expect(planInterview(joint, { jobs: "more" }).missing).toEqual([]);
    expect(planInterview(joint, { jobs: "more" }).review).toContain("Check all Your W-2s records individually.");
    expect(planInterview(joint, { jobs: "unsure" }).review).toContain("How many W-2s do you expect for yourself?");
    expect(planInterview(joint, { jobs: "0" }).review).toContain("More Your W-2s records than expected. Check duplicates and corrections.");
    expect(planInterview(joint, { jobs: "5" }).missing).toEqual(["Your W-2s · 1 of 5 entered"]);

    const both = { ...joint, w2s: [primaryW2, spouseW2] };
    expect(planInterview(both, { spouseJobs: "more" }).review).toContain("Check all Spouse W-2s records individually.");
    expect(planInterview(both, { spouseJobs: "0" }).review).toContain(
      "More Spouse W-2s records than expected. Check duplicates and corrections.",
    );

    const oneInt: TaxReturnInputDraft = { ...noInts, form1099Ints: [{ id: "i1", payer: BANK, box1InterestCents: 100 }] };
    expect(planInterview(oneInt, { banks: "5" }).missing).toEqual(["Interest statements · 1 of 5 entered"]);
    expect(planInterview(oneInt, { banks: "more" }).review).toContain("Check all Interest statements records individually.");
    expect(planInterview(oneInt, { banks: "0" }).review).toContain(
      "More Interest statements records than expected. Check duplicates and corrections.",
    );
  });

  it("tints the other-income hint only from adjacent side-gig/brokerage hints", () => {
    const hint = (prior: Parameters<typeof planInterview>[2]) =>
      planInterview(joint, {}, prior).questions.find((q) => q.id === "other")?.hint;
    expect(hint({ priorTaxYear: 2025, hadBrokerage: true })).toContain("Last year suggests business or investment income.");
    expect(hint({ priorTaxYear: 2024, hadBrokerage: true })).not.toContain("Last year suggests");
    expect(hint(null)).not.toContain("Last year suggests");
  });
});

describe("repeat planning privacy and purity", () => {
  it("leaks no employer, payer, nickname, record id or amount into plans or document rows", () => {
    const inventory: Inventory = [
      { form: "primaryW2", issuer: EMPLOYER, nickname: "Private Nickname ZZQ", status: "expected" },
      { form: "spouseW2", issuer: EMPLOYER, status: "expected" },
      { form: "interest", issuer: BANK, nickname: "Private Bank Nickname ZZQ", status: "waiting" },
    ];
    const evidence: TaxReturnInputDraft = {
      ...joint,
      w2s: [primaryW2, spouseW2],
      form1099Ints: [{ id: "int-zzq", payer: BANK, box1InterestCents: 123_456_789 }],
    };
    const plan = planInterview(evidence, { ...complete, spouseJobs: "1", banks: "1" }, null, [], inventory);
    const serialized = JSON.stringify(plan);
    for (const marker of [
      EMPLOYER,
      BANK,
      "Private Nickname ZZQ",
      "Private Bank Nickname ZZQ",
      "w2-primary-zzq",
      "987654321",
      "123456789",
    ]) {
      expect(serialized).not.toContain(marker);
    }
    expect(serialized.toLowerCase()).not.toContain("zzq");
    for (const row of plan.documents) expect(Object.keys(row).sort()).toEqual(["form", "index", "result"]);
    expect(JSON.stringify(reconcileInventory(evidence, inventory)).toLowerCase()).not.toContain("zzq");
  });

  it("is repeatable and pure: identical plans, fresh document rows, and inputs untouched", () => {
    const inventory: Inventory = [
      { form: "primaryW2", issuer: EMPLOYER, status: "expected" },
      { form: "interest", issuer: BANK, status: "waiting" },
    ];
    const evidence: TaxReturnInputDraft = { ...joint, form1099Ints: [{ id: "int-zzq", payer: BANK, box1InterestCents: 100 }] };
    const answers: Answers = { ...complete, banks: "1" };
    const prior = { priorTaxYear: 2025, hadBankInterest: true };
    const expected = ["bank_interest"];
    const before = JSON.stringify({ evidence, answers, prior, expected, inventory });

    const first = planInterview(evidence, answers, prior, expected, inventory);
    const second = planInterview(evidence, answers, prior, expected, inventory);

    expect(second).toEqual(first);
    expect(second.documents).not.toBe(first.documents);
    expect(second.questions).not.toBe(first.questions);
    expect(JSON.stringify({ evidence, answers, prior, expected, inventory })).toBe(before);
  });

  it("re-plans from scratch as evidence changes: a new spouse W-2 clears only the spouse gap", () => {
    const answers: Answers = { ...complete, spouseJobs: "1" };
    expect(planInterview(joint, answers).missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
    expect(planInterview({ ...joint, w2s: [primaryW2, spouseW2] }, answers).missing).toEqual([]);
    expect(planInterview({ ...joint, w2s: [spouseW2] }, answers).missing).toEqual(["Your W-2s · 0 of 1 entered"]);
  });
});
