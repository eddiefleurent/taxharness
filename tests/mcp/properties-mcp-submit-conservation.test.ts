import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prototypes, recordCache } from "../../formal/conservation/conservation-harness.js";
import {
  createDraftSubmitPath,
  createStagedSubmitPath,
  submitBaseline,
  verifyMcpSubmitConservation,
} from "../../formal/conservation/conservation-mcp-submit.js";
import { assertMergedConserved, makeObs } from "../../formal/conservation/conservation-multibatch-assert.js";
import type { Observation } from "../../formal/conservation/conservation-types.js";
import { submitRecordMerge, verifySubmitRecordMerge } from "../../formal/pipeline/submit-record-merge.js";
import { RECORD_KINDS } from "../../src/pipeline/return-merge.js";
import { runAsyncProperty, type SeededRng } from "../helpers/property-harness.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-submit-conservation-")));
  roots.push(root);
  return root;
}

const PARTIES = ["<NAME_aaaa1111>", "<NAME_bbbb2222>", "<NAME_cccc3333>"] as const;
const AMOUNT_KEYS = {
  "1099_int": { list: "form1099Ints", party: "payer", amount: "box1InterestCents" },
  "1099_nec": { list: "form1099Necs", party: "payer", amount: "box1NonemployeeCompensationCents" },
  form_1098e: { list: "form1098Es", party: "lenderName", amount: "box1StudentLoanInterestCents" },
} as const;
type SampledKind = keyof typeof AMOUNT_KEYS;

interface Step {
  source: number;
  amountCents: number;
  mode: "original" | "replay" | "correction";
}

interface History {
  kind: SampledKind;
  steps: Step[];
}

function generateHistory(rng: SeededRng): History {
  const latest = new Map<number, number>();
  const original = new Map<number, number>();
  const steps: Step[] = [];
  const length = rng.int(3, 7);
  for (let index = 0; index < length; index++) {
    const source = rng.int(0, PARTIES.length - 1);
    const current = latest.get(source);
    const first = original.get(source);
    if (current === undefined || first === undefined) {
      const amountCents = rng.int(1_000, 90_000) * 100 + rng.int(0, 99);
      latest.set(source, amountCents);
      original.set(source, amountCents);
      steps.push({ source, amountCents, mode: "original" });
    } else if (rng.bool(0.4)) {
      steps.push({ source, amountCents: first, mode: "replay" });
    } else {
      const amountCents = current + rng.int(1, 50_000);
      latest.set(source, amountCents);
      steps.push({ source, amountCents, mode: "correction" });
    }
  }
  return { kind: rng.pick(["1099_int", "1099_nec", "form_1098e"] as const), steps };
}

function observationFor(kind: SampledKind, step: Step, index: number): Observation {
  const party = PARTIES[step.source] ?? PARTIES[0];
  return makeObs(
    `step-${index}`,
    kind,
    `source-${step.source}`,
    party,
    step.amountCents,
    step.mode === "correction" ? "corrected" : "normal",
  );
}

function survivingAmounts(kind: SampledKind, taxInput: Record<string, unknown>): string[] {
  const keys = AMOUNT_KEYS[kind];
  const rows = (taxInput[keys.list] ?? []) as Array<Record<string, unknown>>;
  return rows.map((row) => `${String(row[keys.party])}=${String(row[keys.amount])}`).sort();
}

describe("MCP submission source conservation", () => {
  it("keeps exactly the latest statement per source across random originals, replays, and corrections", async () => {
    await runAsyncProperty({
      name: "submitted sources survive once at their latest amount on both submit paths",
      runs: 12,
      baseSeed: 0x5b_317,
      generate: generateHistory,
      check: async ({ kind, steps }) => {
        for (const path of [
          createDraftSubmitPath(submitBaseline(kind)),
          createStagedSubmitPath(submitBaseline(kind), tempRoot(), "history"),
        ]) {
          const model = new Map<string, number>();
          for (const [index, step] of steps.entries()) {
            const observation = observationFor(kind, step, index);
            const label = `${step.source}-${step.mode === "replay" ? "original" : step.mode}-${step.amountCents}`;
            const outcome = await path.submit(label, [observation]);
            const party = PARTIES[step.source] ?? PARTIES[0];
            if (step.mode !== "replay") model.set(party, step.amountCents);
            expect(outcome.appliedCount, `${path.label} step ${index}`).toBe(step.mode === "replay" ? 0 : 1);
            expect(survivingAmounts(kind, outcome.taxInput), `${path.label} step ${index}`).toEqual(
              [...model].map(([name, cents]) => `${name}=${cents}`).sort(),
            );
          }
        }
      },
    });
  });

  it("tells the user when a corrected Form 1098-E replaces an earlier one", async () => {
    const path = createDraftSubmitPath(submitBaseline("form_1098e"));
    await path.submit("original", [makeObs("original", "form_1098e", "source", PARTIES[0], 120_000)]);
    const corrected = await path.submit("corrected", [makeObs("corrected", "form_1098e", "source", PARTIES[0], 180_000, "corrected")]);
    expect(survivingAmounts("form_1098e", corrected.taxInput)).toEqual([`${PARTIES[0]}=180000`]);
    expect(
      corrected.notices.filter((notice) => notice.message.includes("Form 1098-E") && notice.message.includes("was replaced")),
    ).toHaveLength(1);
  });

  it("drops the stale no-match notice when a Form 1098-E correction replaces an original", async () => {
    for (const path of [
      createDraftSubmitPath(submitBaseline("form_1098e")),
      createStagedSubmitPath(submitBaseline("form_1098e"), tempRoot(), "stale-1098e"),
    ]) {
      await path.submit("original", [makeObs("original", "form_1098e", "source", PARTIES[0], 120_000)]);
      const corrected = await path.submit("corrected", [makeObs("corrected", "form_1098e", "source", PARTIES[0], 180_000, "corrected")]);
      expect(survivingAmounts("form_1098e", corrected.taxInput), path.label).toEqual([`${PARTIES[0]}=180000`]);
      expect(
        corrected.notices.filter((notice) => notice.message.includes("Form 1098-E") && notice.message.includes("was replaced")),
        path.label,
      ).toHaveLength(1);
      expect(
        corrected.notices.filter(
          (notice) => notice.message.includes("Form 1098-E") && notice.message.includes("does not match any original"),
        ),
        path.label,
      ).toEqual([]);
    }
  });

  it("reports a replaced Form 1098 once on both submit paths", async () => {
    for (const path of [
      createDraftSubmitPath(submitBaseline("form_1098")),
      createStagedSubmitPath(submitBaseline("form_1098"), tempRoot(), "mortgage"),
    ]) {
      await path.submit("original", [makeObs("original", "form_1098", "source", PARTIES[0], 1_400_050)]);
      const corrected = await path.submit("corrected", [makeObs("corrected", "form_1098", "source", PARTIES[0], 1_600_050, "corrected")]);
      expect(
        corrected.notices.filter((notice) => notice.message.includes("was replaced")),
        path.label,
      ).toHaveLength(1);
    }
  });

  it("holds the shared formal scenarios for record, Schedule A, education, and marketplace merges", async () => {
    expect(await verifyMcpSubmitConservation(["w2", "form_1098", "form_1098t", "form_1095a"])).toBe(64);
  });

  it("rejects submitted drafts that drop, double, or alter a source record", async () => {
    const recordFor = recordCache();
    const observations = [
      makeObs("a", "1099_int", "source-a", PARTIES[0], 8_000_000),
      makeObs("b", "1099_int", "source-b", PARTIES[1], 9_000_000),
    ];
    const protos = prototypes("1099_int", observations, recordFor);
    const { taxInput } = await createDraftSubmitPath(submitBaseline("1099_int")).submit("bundle", observations);
    const rows = taxInput.form1099Ints as Array<Record<string, unknown>>;
    const verify = (form1099Ints: unknown) =>
      assertMergedConserved("tampered", "1099_int", { ...taxInput, form1099Ints }, observations, recordFor, protos);
    expect(() => verify(rows)).not.toThrow();
    for (const tampered of [
      rows.slice(1),
      [...rows, { ...rows[0], id: "doubled" }],
      rows.map((row, index) => (index === 0 ? { ...row, box1InterestCents: Number(row.box1InterestCents) + 1 } : row)),
    ]) {
      expect(() => verify(tampered)).toThrow("record mismatch");
    }
  });

  it("covers every mergeable record kind and rejects a submit merge that omits or doubles one", () => {
    expect(verifySubmitRecordMerge()).toBe(RECORD_KINDS.length);
    for (const kind of RECORD_KINDS) {
      const omitting: typeof submitRecordMerge = (draft, incoming) => ({ ...submitRecordMerge(draft, incoming), [kind]: undefined });
      expect(() => verifySubmitRecordMerge(omitting), kind).toThrow(`omits record kind ${kind}`);
      const doubling: typeof submitRecordMerge = (draft, incoming) => {
        const merged = submitRecordMerge(draft, incoming);
        return { ...merged, [kind]: [...(merged[kind] ?? []), ...(merged[kind] ?? [])] };
      };
      expect(() => verifySubmitRecordMerge(doubling), kind).toThrow(`lost or doubled ${kind}`);
    }
  });
});
