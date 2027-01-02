import { isDeepStrictEqual } from "node:util";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { attributeEngineRow } from "../../src/mcp/submit/owner.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import {
  CapitalLotSchema,
  type FilingStatus,
  Form1099DivSchema,
  Form1099IntSchema,
  type TaxReturnInput,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { submitRecordMerge } from "./submit-record-merge.js";

const STATUSES = ["single", "mfj", "mfs"] as const;
const OWNERS = ["primary", "spouse", "joint", "unknown", "conflicting"] as const;
const ACCOUNTS = ["full", "masked", "empty"] as const;
const KINDS = ["w2s", "form1099Ints", "form1099Divs", "capitalLots"] as const;
const HINTS = { primaryNames: ["Ada Example"], spouseNames: ["Mina Example"] };
const ORDERS = [
  [[0, 1], [1, 0]],
  [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]],
] as const;

type Batch = Pick<TaxReturnInput, (typeof KINDS)[number]>;
type Owner = (typeof OWNERS)[number];
type Account = (typeof ACCOUNTS)[number];
type Placement = { rows: Batch; digest: string; label: string };
type Survivor = { owner: Owner; amount: number; corrected?: boolean };

function batchAt(batches: readonly Placement[], index: number | undefined): Placement {
  const placed = index === undefined ? undefined : batches[index];
  if (!placed) throw new Error(`No batch at permutation index ${index}`);
  return placed;
}

function batch(
  status: FilingStatus,
  owner: Owner,
  account: Account,
  suffix: string,
  amount: number,
  document: number,
  corrected = false,
): Placement {
  const digest = document.toString(16).padStart(16, "0");
  const accountLast4 = account === "empty" ? undefined : account === "masked" ? `****${suffix}` : suffix;
  const accountId = account === "empty" ? undefined : account === "masked" ? `****${suffix}` : `ACCT-90-${suffix}`;
  const identity = { accountLast4, ...(corrected ? { corrected: true } : {}) };
  const w2Evidence =
    owner === "unknown" ? { ownerHint: "unknown" } :
    owner === "conflicting" ? { recipientName: "Mina Example", ownerHint: "primary" } :
    owner === "joint" ? { ownerHint: "primary" } : { ownerHint: owner };
  const wages = attributeEngineRow("w2s", {
    ...identity, ...w2Evidence, id: `w-${digest}`, employer: "Example Payer", box1WagesCents: amount, box2FedWithheldCents: 13,
  }, 0, HINTS, status);
  const investmentOwner = owner === "unknown" ? undefined : owner === "conflicting" ? "spouse" : owner;
  const investment = { ...identity, owner: investmentOwner, payer: "Example Payer" };
  return {
    digest,
    label: `${owner}/${account}/${suffix}/${amount}/${corrected ? "corrected" : "original"}/${document}`,
    rows: {
      w2s: [W2Schema.parse(wages.row)],
      form1099Ints: [Form1099IntSchema.parse({ ...investment, id: `i-${digest}`, box1InterestCents: amount })],
      form1099Divs: [Form1099DivSchema.parse({ ...investment, id: `d-${digest}`, box1aOrdinaryDividendsCents: amount })],
      capitalLots: [CapitalLotSchema.parse({
        ...identity, id: `doc:${digest}:sale`, owner: investmentOwner, source: "1099-b", broker: "Example Payer",
        description: "Example security", term: "long", accountId, proceedsCents: amount, costBasisCents: 29,
      })],
    },
  };
}

function structuredStep(draft: TaxReturnInput, { rows }: Placement): TaxReturnInput {
  const sink = createStructuredIngestSink({ taxYear: draft.taxYear, importWarnings: [], sources: new WeakMap(),
    pdfSources: new WeakMap(), lifecycles: new WeakMap(), accountIds: new WeakMap() });
  sink.structured1099Ints.push(...rows.form1099Ints);
  sink.structured1099Divs.push(...rows.form1099Divs);
  sink.capitalLots.push(...rows.capitalLots);
  const { merged } = mergeStructuredIngest(draft, sink, [], draft);
  return { ...draft, ...merged };
}

function submitStep(draft: TaxReturnInput, { rows, digest }: Placement): TaxReturnInput {
  return { ...draft, ...submitRecordMerge(draft, rows, digest) };
}

function memoize(step: typeof submitStep) {
  const transitions = new WeakMap<TaxReturnInput, Map<Placement, TaxReturnInput>>();
  return (draft: TaxReturnInput, batch: Placement) => {
    const next = transitions.get(draft) ?? new Map();
    const cached = next.get(batch);
    if (cached) return cached;
    const merged = step(draft, batch);
    const result = isDeepStrictEqual(draft, merged) ? draft : merged;
    next.set(batch, result);
    transitions.set(draft, next);
    return result;
  };
}

function observed(input: TaxReturnInput) {
  return {
    w2s: input.w2s.map((r) => [r.owner, r.box1WagesCents, r.box2FedWithheldCents, r.corrected === true, r.ownerUncertain === true]),
    form1099Ints: input.form1099Ints.map((r) => [r.owner ?? "primary", r.box1InterestCents, r.corrected === true]),
    form1099Divs: input.form1099Divs.map((r) => [r.owner ?? "primary", r.box1aOrdinaryDividendsCents, r.corrected === true]),
    capitalLots: input.capitalLots.map((r) => [r.owner ?? "primary", r.proceedsCents, r.costBasisCents, r.corrected === true]),
  };
}

function expected(status: FilingStatus, survivors: readonly Survivor[], lotSurvivors: readonly Survivor[], structured: boolean): ReturnType<typeof observed> {
  const investmentOwner = ({ owner }: Survivor) => owner === "unknown" ? "primary" : owner === "conflicting" ? "spouse" : owner;
  const money = (r: Survivor) => [investmentOwner(r), r.amount, r.corrected === true];
  return {
    w2s: structured ? [] : survivors.map((r) => [
      r.owner === "spouse" || r.owner === "conflicting" ? "spouse" : "primary",
      r.amount, 13, r.corrected === true, r.owner === "unknown" && status === "mfj",
    ]),
    form1099Ints: survivors.map(money),
    form1099Divs: survivors.map(money),
    capitalLots: lotSurvivors.map((r) => [investmentOwner(r), r.amount, 29, r.corrected === true]),
  };
}

function fingerprint(rows: ReturnType<typeof observed>): string {
  return JSON.stringify(KINDS.map((kind) => rows[kind].map((row) => JSON.stringify(row)).sort()));
}

export function verifyIngestAlgebra(): number {
  let sequences = 0;
  for (const status of STATUSES) {
    const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: status, state: "NC", roundingMode: "wholeDollar" });
    for (const owner of OWNERS) {
      for (const account of ACCOUNTS) {
        const submit = memoize(submitStep);
        const ingest = memoize(structuredStep);
        const original = batch(status, owner, account, "1111", 101, 1);
        const correction = batch(status, owner, account, "1111", 203, 2, true);
        const duplicate = batch(status, owner, account, "1111", 101, 3);
        const distinct = batch(status, owner, "full", "2222", 101, 4);
        const alternate = account === "empty" ? original : batch(status, owner, account === "full" ? "masked" : "full", "1111", 101, 1);
        const before = { owner, amount: 101 };
        const corrected = { owner, amount: 203, corrected: true };
        const scenarios = [
          { batches: [original, original], survivors: [before] },
          { batches: [original, duplicate], survivors: [before], ambiguousCopies: true },
          { batches: [original, correction], survivors: [corrected] },
          ...(account === "empty" ? [{ batches: [original, correction, original], survivors: [corrected] }] : []),
          ...(account === "empty" ? [] : [
            { batches: [original, alternate], survivors: [before] },
            { batches: [original, distinct], survivors: [before, before], distinct: true },
            { batches: [alternate, correction, distinct], survivors: [corrected, before], distinct: true },
          ]),
        ];
        for (const { batches, survivors, ambiguousCopies, distinct } of scenarios) {
          for (const [step, cachedStep, structured] of [[submitStep, submit, false], [structuredStep, ingest, true]] as const) {
            const lotSurvivors = !structured && ambiguousCopies && account !== "full" ? [before, before] : survivors;
            const want = fingerprint(expected(status, survivors, lotSurvivors, structured));
            for (const order of ORDERS[batches.length === 2 ? 0 : 1]) {
              let draft = base;
              for (const index of order) draft = cachedStep(draft, batchAt(batches, index));
              const actual = fingerprint(observed(draft));
              const label = () => `${step.name}/${status}: ${order.map((index) => batchAt(batches, index).label).join(" -> ")}`;
              if (want !== actual) throw new Error(`${label()}\nexpected ${want}\nactual   ${actual}`);
              if (distinct) {
                for (const kind of structured ? KINDS.slice(1) : KINDS) {
                  const accounts = draft[kind].map((row) => row.accountLast4?.slice(-4)).sort();
                  if (accounts.join(",") !== "1111,2222") throw new Error(`${label()}: lost a distinct ${kind} account`);
                }
              }
              if (draft !== cachedStep(draft, batchAt(batches, order.at(-1)))) {
                throw new Error(`${label()}: repeating the last batch changed the canonical return input`);
              }
              sequences++;
            }
          }
        }
      }
    }
  }
  return sequences + verifyBatchUnions() + verifyPartialAccountEvidence() + verifyOwnerAttribution();
}

function verifyPartialAccountEvidence(): number {
  let sequences = 0;
  for (const status of STATUSES) {
    const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: status, state: "NC", roundingMode: "wholeDollar" });
    const batches = [
      batch(status, "primary", "empty", "", 101, 1),
      batch(status, "primary", "masked", "1111", 101, 2),
      batch(status, "primary", "full", "2222", 101, 3),
    ].map(({ rows, ...rest }) => ({ ...rest, rows: { ...rows, capitalLots: [] } }));
    for (const [step, kinds] of [
      [submitStep, ["w2s", "form1099Ints", "form1099Divs"]],
      [structuredStep, ["form1099Ints", "form1099Divs"]],
    ] as const) {
      const survivor = { owner: "primary", amount: 101 } as const;
      const want = fingerprint(expected(status, [survivor, survivor], [], step === structuredStep));
      for (const order of ORDERS[1]) {
        const draft = order.reduce((input, index) => step(input, batchAt(batches, index)), base);
        for (const kind of kinds) {
          const accounts = draft[kind].map((row) => row.accountLast4?.slice(-4)).sort();
          if (accounts.join(",") !== "1111,2222") {
            throw new Error(`${step.name}/${status}: lost identified ${kind} in blank-account order ${order.join(",")}`);
          }
        }
        if (want !== fingerprint(observed(draft)) || !isDeepStrictEqual(draft, step(draft, batchAt(batches, order.at(-1))))) {
          throw new Error(`${step.name}/${status}: blank-account merge law failed in order ${order.join(",")}`);
        }
        sequences++;
      }
    }
  }
  return sequences;
}

function verifyBatchUnions(): number {
  let sequences = 0;
  for (const status of STATUSES) {
    const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: status, state: "NC", roundingMode: "wholeDollar" });
    const a = batch(status, "primary", "full", "1111", 101, 1);
    const b = batch(status, "spouse", "masked", "2222", 203, 2);
    const c = batch(status, "joint", "empty", "", 307, 3);
    const d = batch(status, "primary", "full", "1111", 101, 4);
    const shared = {
      ...d,
      rows: {
        w2s: [...d.rows.w2s, ...c.rows.w2s],
        form1099Ints: [...d.rows.form1099Ints, ...c.rows.form1099Ints],
        form1099Divs: [...d.rows.form1099Divs, ...c.rows.form1099Divs],
        capitalLots: [...d.rows.capitalLots, ...c.rows.capitalLots.map((lot) => ({ ...lot, id: `doc:${d.digest}:second-sale` }))],
      },
    };
    const survivors = [{ owner: "primary", amount: 101 }, { owner: "spouse", amount: 203 }, { owner: "joint", amount: 307 }] as const;
    for (const batches of [[a, b, c], [a, b, shared]]) {
      for (const [step, structured] of [[submitStep, false], [structuredStep, true]] as const) {
        const want = fingerprint(expected(status, survivors, survivors, structured));
        for (const order of ORDERS[1]) {
          const draft = order.reduce((input, index) => step(input, batchAt(batches, index)), base);
          if (want !== fingerprint(observed(draft)) || !isDeepStrictEqual(draft, step(draft, batchAt(batches, order.at(-1))))) {
            throw new Error(`${step.name}/${status}: union of ${batches.map((batch) => batch.digest).join(",")} in order ${order.join(",")}`);
          }
          sequences++;
        }
      }
    }
  }
  return sequences;
}

function verifyOwnerAttribution(): number {
  let sequences = 0;
  for (const status of STATUSES) {
    const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: status, state: "NC" });
    for (const [recipientName, resolvedOwner] of [["Ada Example", "primary"], ["Mina Example", "spouse"], ["Other Example", undefined]] as const) {
      for (const [ownerHint, expected] of [["joint", "joint"], ["primary", resolvedOwner ?? "primary"], ["spouse", resolvedOwner ?? "spouse"]] as const) {
        const { page, issues } = normalizePageToCents(NativePageExtractionSchema.parse({
          pageKind: "tax_form", legibility: "clear", taxYear: 2025,
          form1099BSummaries: [{ recipientName, ownerHint, payerOrEmployerName: "Example Broker", term: "long", covered: true, proceeds: "2.03", basis: "0.29" }],
        }));
        const sales = reconcileNativeBrokerSales([{ pageIndex: 0, page }], 0, false, HINTS);
        const lots = sales.kept.map(({ lot }) => CapitalLotSchema.parse({ ...lot, id: "doc:0123456789abcdef:summary" }));
        const placement = { rows: { ...base, capitalLots: lots }, digest: "0123456789abcdef", label: `${recipientName}/${ownerHint}` };
        const first = submitStep(base, placement);
        if (issues.length || first.capitalLots.length !== 1 || first.capitalLots[0]?.owner !== expected ||
          first.capitalLots[0]?.proceedsCents !== 203 || !isDeepStrictEqual(first, submitStep(first, placement))) {
          throw new Error(`1099-B owner lattice: ${status}/${placement.label} should preserve ${expected}`);
        }
        sequences++;
      }
    }
    if (status === "mfj") continue;
    for (const owner of ["primary", "spouse", "conflicting"] as const) {
      for (const account of ACCOUNTS) {
        const wagesOnly = ({ rows, ...rest }: Placement): Placement => ({
          ...rest, rows: { ...rows, form1099Ints: [], form1099Divs: [], capitalLots: [] },
        });
        const batches = [
          wagesOnly(batch(status, "unknown", account, "1111", 101, 1)),
          wagesOnly(batch(status, owner, account, "1111", 101, 2)),
          wagesOnly(batch(status, "unknown", account, "1111", 101, 3)),
        ];
        for (const length of [2, 3] as const) {
          for (const order of ORDERS[length === 2 ? 0 : 1]) {
            const draft = order.reduce((input, index) => submitStep(input, batchAt(batches, index)), base);
            if (draft.w2s.length !== 1 || draft.w2s[0]?.owner !== (owner === "primary" ? "primary" : "spouse") ||
              draft.w2s[0]?.box1WagesCents !== 101 || draft.w2s[0]?.ownerFallback) {
              throw new Error(`W-2 owner lattice: ${status}/${owner}/${account}/${order.join(",")}`);
            }
            sequences++;
          }
        }
      }
    }
  }
  return sequences;
}
