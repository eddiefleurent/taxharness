import { describe, expect, it } from "vitest";
import { handleMcpRequest, type McpToolCallResult } from "../../src/mcp/core/server.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { interviewChecklist } from "../../src/tax/index.js";
import type { Inventory } from "../../src/tax/interview/inventory.js";
import type { Answers, PriorHints, planInterview } from "../../src/tax/interview/plan.js";
import type { DraftStorage } from "../../src/ui/draft/draft-keys.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";

type InterviewPlan = ReturnType<typeof planInterview>;

const PRIMARY_EMPLOYER = "Synthetic Primary Employer ZZ9";
const SPOUSE_EMPLOYER = "Synthetic Spouse Employer ZZ9";
const CLOSED_BANK = "Synthetic Closed Bank ZZ9";
const OPEN_BANK = "Synthetic Open Bank ZZ9";
const CLOSED_NICKNAME = "closed-savings-zz9";
const SPOUSE_NICKNAME = "spouse-job-zz9";
const PRIMARY_W2_ID = "primary-w2-secret-zz9";
const INTEREST_ID = "interest-secret-zz9";
const WAGES_CENTS = 987_654_321;
const WITHHELD_CENTS = 876_543_210;
const INTEREST_CENTS = 765_432_109;
const SECRETS = [
  PRIMARY_EMPLOYER,
  SPOUSE_EMPLOYER,
  CLOSED_BANK,
  OPEN_BANK,
  CLOSED_NICKNAME,
  SPOUSE_NICKNAME,
  PRIMARY_W2_ID,
  INTEREST_ID,
  String(WAGES_CENTS),
  String(WITHHELD_CENTS),
  String(INTEREST_CENTS),
] as const;

const INPUT: TaxReturnInputDraft = {
  taxYear: 2026,
  filingStatus: "mfj",
  state: "NC",
  roundingMode: "cents",
  w2s: [
    { id: PRIMARY_W2_ID, owner: "primary", employer: PRIMARY_EMPLOYER, box1WagesCents: WAGES_CENTS, box2FedWithheldCents: WITHHELD_CENTS },
  ],
  form1099Ints: [{ id: INTEREST_ID, payer: OPEN_BANK, box1InterestCents: INTEREST_CENTS }],
};

const INVENTORY: Inventory = [
  { form: "primaryW2", issuer: PRIMARY_EMPLOYER, status: "corrected" },
  { form: "spouseW2", issuer: SPOUSE_EMPLOYER, nickname: SPOUSE_NICKNAME, status: "expected" },
  { form: "interest", issuer: CLOSED_BANK, nickname: CLOSED_NICKNAME, status: "expected" },
  { form: "interest", issuer: OPEN_BANK, status: "expected" },
];

const FULL_ANSWERS: Answers = { states: "no", household: "no", jobs: "1", spouseJobs: "1", banks: "2", closed: "yes", other: "no" };

const PARTIAL_ANSWERS: Answers = { states: "no", household: "no", jobs: "1", spouseJobs: "1" };
const HINTS: PriorHints = { priorTaxYear: 2025, hadBankInterest: true };
const EXPECTED = ["bank_interest"] as const;

function callInterview(input: TaxReturnInputDraft, answers: Answers, inventory: Inventory) {
  const response = handleMcpRequest({
    jsonrpc: "2.0",
    id: 41,
    method: "tools/call",
    params: { name: "taxharness_interview", arguments: { input, answers, prior: HINTS, expected: [...EXPECTED], inventory } },
  });
  if (response === null || "error" in response) throw new Error(`Expected MCP success, got: ${JSON.stringify(response)}`);
  const result = response.result as McpToolCallResult;
  expect(result.isError).toBeUndefined();
  const rawText = result.content[0]?.text ?? "";
  return { payload: JSON.parse(rawText) as InterviewPlan, rawText, responseText: JSON.stringify(response) };
}

function surfaces(input: TaxReturnInputDraft, answers: Answers, inventory: Inventory) {
  const mcp = callInterview(input, answers, inventory);
  const checklist = interviewChecklist(input.taxYear, mcp.payload, answers);
  return { ...mcp, checklist };
}

function expectNoSecrets(text: string) {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
}

function expectSharedTasks(payload: InterviewPlan, checklist: string, answers: Answers) {
  for (const task of [...payload.missing, ...payload.review]) {
    expect(checklist).toContain(`[ ] ${task}`);
  }
  for (const question of payload.questions) {
    if (!question.options.includes(answers[question.id] ?? "")) expect(checklist).toContain(`[ ] ${question.label}`);
  }
}

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

describe("interview parity across MCP and text checklist", () => {
  it("agrees on a joint household missing the spouse W-2, with a closed interest account and a corrected form", () => {
    const { payload, rawText, responseText, checklist } = surfaces(INPUT, FULL_ANSWERS, INVENTORY);

    expect(payload.questions.map((question) => question.id)).toEqual([
      "states",
      "household",
      "jobs",
      "spouseJobs",
      "banks",
      "closed",
      "other",
    ]);
    expect(payload.next).toBeNull();
    expect(payload.missing).toEqual(["Spouse W-2s · 0 of 1 entered", "Interest statements · 1 of 2 entered"]);
    expect(payload.review).toEqual(["Check final interest from closed accounts."]);
    expect(payload.documents).toEqual([
      { index: 0, form: "primaryW2", result: "review" },
      { index: 1, form: "spouseW2", result: "missing" },
      { index: 2, form: "interest", result: "missing" },
      { index: 3, form: "interest", result: "matched" },
    ]);

    expectSharedTasks(payload, checklist, FULL_ANSWERS);

    expect(checklist).toContain("1. My W-2 — Check manually");
    expect(checklist).toContain("2. Spouse’s W-2 — Missing");
    expect(checklist).toContain("3. 1099-INT — Missing");
    expect(checklist).toContain("4. 1099-INT — Issuer match");
    expect(checklist).toContain("[ ] Spouse W-2s · 0 of 1 entered");
    expect(checklist).toContain("[ ] Interest statements · 1 of 2 entered");
    expect(checklist).toContain("[ ] Check final interest from closed accounts.");

    expectNoSecrets(rawText);
    expectNoSecrets(responseText);
    expectNoSecrets(checklist);
    expectNoSecrets(JSON.stringify(payload));
  });

  it("agrees on the next unanswered question when bank and closed-account answers are still open", () => {
    const { payload, rawText, responseText, checklist } = surfaces(INPUT, PARTIAL_ANSWERS, INVENTORY);

    expect(payload.next).toBe("banks");
    expect(payload.missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
    expect(payload.review).toEqual([]);
    expect(payload.documents.map((document) => document.result)).toEqual(["review", "missing", "missing", "matched"]);

    expectSharedTasks(payload, checklist, PARTIAL_ANSWERS);
    expect(checklist).toContain("[ ] How many bank interest statements do you expect?");
    expect(checklist).toContain("[ ] Did you close or switch any interest-bearing accounts?");
    expect(checklist).toContain("[ ] Did you receive other income, even without a form?");

    expectNoSecrets(rawText);
    expectNoSecrets(responseText);
    expectNoSecrets(checklist);
  });

  it("reproduces the same plan on every surface after a real draft save and load", () => {
    const before = surfaces(INPUT, FULL_ANSWERS, INVENTORY);
    const storage = memoryStorage();
    const owner = { ownerId: "synthetic-interview-owner", isSample: false };
    const savedAt = saveDraft(
      {
        taxInput: INPUT,
        options: { taxYear: 2026, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
        confirmations: {},
        importWarnings: [],
        answers: FULL_ANSWERS,
        inventory: INVENTORY,
        expectedIncomeTypes: [...EXPECTED],
      },
      storage,
      owner,
    );
    expect(typeof savedAt).toBe("string");

    const restored = loadDraft(storage, null, { ownerId: owner.ownerId });
    expect(restored).not.toBeNull();
    if (restored === null || restored.taxInput === null) throw new Error("Expected the saved draft to load");
    expect(restored.taxInput).toEqual(INPUT);
    expect(restored.answers).toEqual(FULL_ANSWERS);
    expect(restored.inventory).toEqual(INVENTORY);
    expect(restored.expectedIncomeTypes).toEqual([...EXPECTED]);

    const after = surfaces(restored.taxInput, restored.answers ?? {}, restored.inventory ?? []);
    expect(after.payload).toEqual(before.payload);
    expect(after.checklist).toBe(before.checklist);
    expectNoSecrets(after.rawText);
    expectNoSecrets(after.responseText);
    expectNoSecrets(after.checklist);
  });
});
