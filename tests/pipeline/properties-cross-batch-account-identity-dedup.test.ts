import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { mergeReconciledWithDraft } from "../../src/mcp/submit/assembly.js";
import {
  form1098EDedupKey,
  form1099DivDedupKey,
  form1099GDedupKey,
  form1099IntDedupKey,
  form1099KDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099QDedupKey,
  form1099RDedupKey,
  form1099SaDedupKey,
  formSsa1099DedupKey,
  formW2GDedupKey,
  w2DedupKey,
} from "../../src/pipeline/dedupe.js";
import type { PostExtractionAssemblyResult } from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch, RECORD_KEYS } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import {
  Form1098ESchema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  Form1099SaSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  type TaxReturnInput,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { Form1099QSchema } from "../../src/tax/core/schemas-forms.js";
import { runProperty } from "../helpers/property-harness.js";

type InfoReturnKind =
  | "w2s"
  | "form1099Ints"
  | "form1099Divs"
  | "form1099Rs"
  | "form1099Necs"
  | "form1099Miscs"
  | "form1099Gs"
  | "form1099Ks"
  | "formW2Gs"
  | "form1098Es"
  | "form1099Qs"
  | "form1099SAs"
  | "ssa1099s";

interface IdentityFields {
  accountLast4?: string;
  recipientName?: string;
}

interface InfoReturnSpec {
  kind: InfoReturnKind;
  make: (id: string, amountCents: number, identity: IdentityFields) => Partial<TaxReturnInput>;
  readCount: (input: Partial<TaxReturnInput>) => number;
  readTotalCents: (input: Partial<TaxReturnInput>) => number;
  baseKey: (input: TaxReturnInput) => string;
}

function idFields(identity: IdentityFields): Partial<{ accountLast4: string; recipientName: string }> {
  return {
    ...(identity.accountLast4 !== undefined ? { accountLast4: identity.accountLast4 } : {}),
    ...(identity.recipientName !== undefined ? { recipientName: identity.recipientName } : {}),
  };
}

const ALL_THIRTEEN_INFO_RETURNS: readonly InfoReturnSpec[] = [
  {
    kind: "w2s",
    make: (id, amountCents, identity) => ({
      w2s: [
        W2Schema.parse({
          id,
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: amountCents,
          box2FedWithheldCents: 0,
          ...idFields(identity),
        }),
      ],
    }),
    readCount: (d) => d.w2s?.length ?? 0,
    readTotalCents: (d) => (d.w2s ?? []).reduce((sum, r) => sum + r.box1WagesCents, 0),
    baseKey: (d) => w2DedupKey(d.w2s![0]!),
  },
  {
    kind: "form1099Ints",
    make: (id, amountCents, identity) => ({
      form1099Ints: [Form1099IntSchema.parse({ id, payer: "Chase Bank", box1InterestCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1099Ints?.length ?? 0,
    readTotalCents: (d) => (d.form1099Ints ?? []).reduce((sum, r) => sum + r.box1InterestCents, 0),
    baseKey: (d) => form1099IntDedupKey(d.form1099Ints![0]!),
  },
  {
    kind: "form1099Divs",
    make: (id, amountCents, identity) => ({
      form1099Divs: [Form1099DivSchema.parse({ id, payer: "Vanguard", box1aOrdinaryDividendsCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1099Divs?.length ?? 0,
    readTotalCents: (d) => (d.form1099Divs ?? []).reduce((sum, r) => sum + r.box1aOrdinaryDividendsCents, 0),
    baseKey: (d) => form1099DivDedupKey(d.form1099Divs![0]!),
  },
  {
    kind: "form1099Rs",
    make: (id, amountCents, identity) => ({
      form1099Rs: [
        Form1099RSchema.parse({
          id,
          payer: "Fidelity",
          box1GrossDistributionCents: amountCents,
          box2aTaxableAmountCents: amountCents,
          box7DistributionCode: "7",
          ...idFields(identity),
        }),
      ],
    }),
    readCount: (d) => d.form1099Rs?.length ?? 0,
    readTotalCents: (d) => (d.form1099Rs ?? []).reduce((sum, r) => sum + r.box1GrossDistributionCents, 0),
    baseKey: (d) => form1099RDedupKey(d.form1099Rs![0]!),
  },
  {
    kind: "form1099Necs",
    make: (id, amountCents, identity) => ({
      form1099Necs: [
        Form1099NecSchema.parse({ id, payer: "Client LLC", box1NonemployeeCompensationCents: amountCents, ...idFields(identity) }),
      ],
    }),
    readCount: (d) => d.form1099Necs?.length ?? 0,
    readTotalCents: (d) => (d.form1099Necs ?? []).reduce((sum, r) => sum + r.box1NonemployeeCompensationCents, 0),
    baseKey: (d) => form1099NecDedupKey(d.form1099Necs![0]!),
  },
  {
    kind: "form1099Miscs",
    make: (id, amountCents, identity) => ({
      form1099Miscs: [Form1099MiscSchema.parse({ id, payer: "Publisher Co", box2RoyaltiesCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1099Miscs?.length ?? 0,
    readTotalCents: (d) => (d.form1099Miscs ?? []).reduce((sum, r) => sum + (r.box2RoyaltiesCents ?? 0), 0),
    baseKey: (d) => form1099MiscDedupKey(d.form1099Miscs![0]!),
  },
  {
    kind: "form1099Gs",
    make: (id, amountCents, identity) => ({
      form1099Gs: [Form1099GSchema.parse({ id, payerName: "State Labor", box1UnemploymentCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1099Gs?.length ?? 0,
    readTotalCents: (d) => (d.form1099Gs ?? []).reduce((sum, r) => sum + (r.box1UnemploymentCents ?? 0), 0),
    baseKey: (d) => form1099GDedupKey(d.form1099Gs![0]!),
  },
  {
    kind: "form1099Ks",
    make: (id, amountCents, identity) => ({
      form1099Ks: [Form1099KSchema.parse({ id, payerName: "Stripe", box1aGrossAmountCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1099Ks?.length ?? 0,
    readTotalCents: (d) => (d.form1099Ks ?? []).reduce((sum, r) => sum + (r.box1aGrossAmountCents ?? 0), 0),
    baseKey: (d) => form1099KDedupKey(d.form1099Ks![0]!),
  },
  {
    kind: "formW2Gs",
    make: (id, amountCents, identity) => ({
      formW2Gs: [FormW2GSchema.parse({ id, payerName: "Casino Inc", box1GrossWinningsCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.formW2Gs?.length ?? 0,
    readTotalCents: (d) => (d.formW2Gs ?? []).reduce((sum, r) => sum + (r.box1GrossWinningsCents ?? 0), 0),
    baseKey: (d) => formW2GDedupKey(d.formW2Gs![0]!),
  },
  {
    kind: "form1098Es",
    make: (id, amountCents, identity) => ({
      form1098Es: [Form1098ESchema.parse({ id, lenderName: "Navient", box1StudentLoanInterestCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1098Es?.length ?? 0,
    readTotalCents: (d) => (d.form1098Es ?? []).reduce((sum, r) => sum + (r.box1StudentLoanInterestCents ?? 0), 0),
    baseKey: (d) => form1098EDedupKey(d.form1098Es![0]!),
  },
  {
    kind: "form1099Qs",
    make: (id, amountCents, identity) => ({
      form1099Qs: [
        Form1099QSchema.parse({
          id,
          payerName: "529 Plan",
          box1GrossDistributionCents: amountCents,
          box2EarningsCents: Math.floor(amountCents / 4),
          box3BasisCents: amountCents - Math.floor(amountCents / 4),
          ...idFields(identity),
        }),
      ],
    }),
    readCount: (d) => d.form1099Qs?.length ?? 0,
    readTotalCents: (d) => (d.form1099Qs ?? []).reduce((sum, r) => sum + r.box1GrossDistributionCents, 0),
    baseKey: (d) => form1099QDedupKey(d.form1099Qs![0]!),
  },
  {
    kind: "form1099SAs",
    make: (id, amountCents, identity) => ({
      form1099SAs: [Form1099SaSchema.parse({ id, payerName: "HSA Bank", box1GrossDistributionCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.form1099SAs?.length ?? 0,
    readTotalCents: (d) => (d.form1099SAs ?? []).reduce((sum, r) => sum + r.box1GrossDistributionCents, 0),
    baseKey: (d) => form1099SaDedupKey(d.form1099SAs![0]!),
  },
  {
    kind: "ssa1099s",
    make: (id, amountCents, identity) => ({
      ssa1099s: [FormSSA1099Schema.parse({ id, recipient: "primary", box5NetBenefitsCents: amountCents, ...idFields(identity) })],
    }),
    readCount: (d) => d.ssa1099s?.length ?? 0,
    readTotalCents: (d) => (d.ssa1099s ?? []).reduce((sum, r) => sum + r.box5NetBenefitsCents, 0),
    baseKey: (d) => formSsa1099DedupKey(d.ssa1099s![0]!),
  },
];

function draftOf(overrides: Partial<TaxReturnInput> = {}): TaxReturnInput {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "none", ...overrides });
}

function emptyReconciled(overrides: Partial<PostExtractionAssemblyResult["reconciled"]> = {}): PostExtractionAssemblyResult["reconciled"] {
  return {
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    form1099Gs: [],
    form1099Ks: [],
    formW2Gs: [],
    form1098Es: [],
    form1099Qs: [],
    form1099SAs: [],
    ssa1099s: [],
    form1098s: [],
    form3921s: [],
    form3922s: [],
    form1095As: [],
    form1098Ts: [],
    form1099Ltcs: [],
    form1099Cs: [],
    scheduleK1s: [],
    capitalLots: [],
    supersededCount: 0,
    warnings: [],
    ...overrides,
  };
}

function makeStructuredSink(records: { ints?: TaxReturnInput["form1099Ints"]; divs?: TaxReturnInput["form1099Divs"] }) {
  const sink = createStructuredIngestSink({
    taxYear: 2025,
    importWarnings: [],
    sources: new WeakMap(),
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });
  if (records.ints) sink.structured1099Ints.push(...records.ints);
  if (records.divs) sink.structured1099Divs.push(...records.divs);
  return sink;
}

describe("Cross-batch account and recipient identity deduplication across all 13 information-return kinds", () => {
  it("preserves distinct accountLast4 and distinct recipientName across all 13 kinds in mergeDraftBatch and mergeReconciledWithDraft", () => {
    runProperty({
      name: "distinct account or recipient identity preserved across batches",
      runs: 40,
      baseSeed: 0xca11_0001,
      generate: (rng) => {
        const spec = ALL_THIRTEEN_INFO_RETURNS[rng.int(0, ALL_THIRTEEN_INFO_RETURNS.length - 1)]!;
        const amountCents = rng.int(100, 500_000);
        const acctA = String(rng.int(1000, 4999));
        const acctB = String(rng.int(5000, 9999));
        const names = ["Alice Smith", "Bob Jones", "Carol Lee", "David Kim"] as const;
        const idxA = rng.int(0, names.length - 1);
        const idxB = (idxA + rng.int(1, names.length - 1)) % names.length;
        return { spec, amountCents, acctA, acctB, nameA: names[idxA]!, nameB: names[idxB]! };
      },
      check: ({ spec, amountCents, acctA, acctB, nameA, nameB }) => {
        const firstAcct = spec.make("rec-a", amountCents, { accountLast4: acctA });
        const secondAcct = spec.make("rec-b", amountCents, { accountLast4: acctB });
        const draftAcct = mergeDraftBatch(
          { taxInput: draftOf(firstAcct), audit: [], fileKeys: ["batch-1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf(secondAcct), fileKeys: ["batch-2.pdf:1"] },
        );
        const parsedDraftAcct = TaxReturnInputSchema.parse(draftAcct.taxInput);
        expect(spec.readCount(parsedDraftAcct)).toBe(2);
        expect(spec.readTotalCents(parsedDraftAcct)).toBe(amountCents * 2);
        expect(draftAcct.stats.recordsAdded).toBe(1);
        expect(draftAcct.stats.duplicatesSkipped).toBe(0);

        const submitAcct = mergeReconciledWithDraft(
          draftOf(firstAcct),
          emptyReconciled(secondAcct as Partial<PostExtractionAssemblyResult["reconciled"]>),
          "primary",
        );
        expect(spec.readCount(submitAcct.records)).toBe(2);
        expect(spec.readTotalCents(submitAcct.records)).toBe(amountCents * 2);

        const firstName = spec.make("rec-na", amountCents, { recipientName: nameA });
        const secondName = spec.make("rec-nb", amountCents, { recipientName: nameB });
        const draftName = mergeDraftBatch(
          { taxInput: draftOf(firstName), audit: [], fileKeys: ["batch-n1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf(secondName), fileKeys: ["batch-n2.pdf:1"] },
        );
        const parsedDraftName = TaxReturnInputSchema.parse(draftName.taxInput);
        expect(spec.readCount(parsedDraftName)).toBe(2);
        expect(spec.readTotalCents(parsedDraftName)).toBe(amountCents * 2);

        const submitName = mergeReconciledWithDraft(
          draftOf(firstName),
          emptyReconciled(secondName as Partial<PostExtractionAssemblyResult["reconciled"]>),
          "primary",
        );
        expect(spec.readCount(submitName.records)).toBe(2);
        expect(spec.readTotalCents(submitName.records)).toBe(amountCents * 2);
      },
    });
  });

  it("stays idempotent and drops duplicates when accountLast4, recipientName, or omitted identity matches", () => {
    runProperty({
      name: "matching or omitted identity deduplicates across batches",
      runs: 40,
      baseSeed: 0xca11_0002,
      generate: (rng) => {
        const spec = ALL_THIRTEEN_INFO_RETURNS[rng.int(0, ALL_THIRTEEN_INFO_RETURNS.length - 1)]!;
        const amountCents = rng.int(100, 500_000);
        const acct = String(rng.int(1000, 9999));
        return { spec, amountCents, acct };
      },
      check: ({ spec, amountCents, acct }) => {
        const withAcctA = spec.make("dup-a1", amountCents, { accountLast4: acct, recipientName: "Jane Doe" });
        const withAcctB = spec.make("dup-a2", amountCents, { accountLast4: `****${acct}`, recipientName: "  jane   doe " });
        const mergedSame = mergeDraftBatch(
          { taxInput: draftOf(withAcctA), audit: [], fileKeys: ["f1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf(withAcctB), fileKeys: ["f2.pdf:1"] },
        );
        const parsedSame = TaxReturnInputSchema.parse(mergedSame.taxInput);
        expect(spec.readCount(parsedSame)).toBe(1);
        expect(spec.readTotalCents(parsedSame)).toBe(amountCents);
        expect(mergedSame.stats.duplicatesSkipped).toBe(1);

        const omittedA = spec.make("dup-o1", amountCents, {});
        const omittedB = spec.make("dup-o2", amountCents, {});
        const mergedOmitted = mergeDraftBatch(
          { taxInput: draftOf(omittedA), audit: [], fileKeys: ["o1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf(omittedB), fileKeys: ["o2.pdf:1"] },
        );
        const parsedOmittedMerged = TaxReturnInputSchema.parse(mergedOmitted.taxInput);
        expect(spec.readCount(parsedOmittedMerged)).toBe(1);
        expect(mergedOmitted.stats.duplicatesSkipped).toBe(1);

        const parsedOmitted = draftOf(omittedA);
        const record = (parsedOmitted[spec.kind] as unknown[])[0];
        expect(RECORD_KEYS[spec.kind](record)).toBe(spec.baseKey(parsedOmitted));
      },
    });
  });

  it("treats placeholder, redacted, and tokenized accountLast4 values as absent so duplicates still suppress", () => {
    const placeholders = ["unknown", "N/A", "na", "none", "redacted", "missing", "unassigned", "-", "[PII:acct]", "<account_1234abcd>"];
    for (const placeholder of placeholders) {
      const bare = Form1099IntSchema.parse({ id: "int-bare", payer: "Chase Bank", box1InterestCents: 50_000 });
      const tagged = Form1099IntSchema.parse({ id: "int-tag", payer: "Chase Bank", box1InterestCents: 50_000, accountLast4: placeholder });
      expect(RECORD_KEYS.form1099Ints(tagged)).toBe(form1099IntDedupKey(bare));
      const merged = mergeDraftBatch(
        { taxInput: draftOf({ form1099Ints: [bare] }), audit: [], fileKeys: ["p1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
        { taxInput: draftOf({ form1099Ints: [tagged] }), fileKeys: ["p2.pdf:1"] },
      );
      expect(merged.taxInput.form1099Ints).toHaveLength(1);
      expect(merged.stats.duplicatesSkipped).toBe(1);
    }
  });

  it("preserves distinct accounts in mergeStructuredIngest and deduplicates one-sided missing-account overlap", () => {
    const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" };
    const intA = Form1099IntSchema.parse({ id: "int-1", payer: "Chase Bank", box1InterestCents: 50_000, accountLast4: "1111" });
    const intB = Form1099IntSchema.parse({ id: "int-2", payer: "Chase Bank", box1InterestCents: 50_000, accountLast4: "2222" });
    const divA = Form1099DivSchema.parse({ id: "div-1", payer: "Vanguard", box1aOrdinaryDividendsCents: 120_000, accountLast4: "4444" });
    const divB = Form1099DivSchema.parse({ id: "div-2", payer: "Vanguard", box1aOrdinaryDividendsCents: 120_000, accountLast4: "5555" });

    const first = mergeStructuredIngest(
      { taxYear: 2025, filingStatus: "mfj", state: "none" },
      makeStructuredSink({ ints: [intA], divs: [divA] }),
      [],
      meta,
    );
    const secondWarnings: Array<{ filename: string; message: string }> = [];
    const second = mergeStructuredIngest(first.merged, makeStructuredSink({ ints: [intB], divs: [divB] }), secondWarnings, meta);
    const parsedSecond = TaxReturnInputSchema.parse(second.merged);
    expect(parsedSecond.form1099Ints).toHaveLength(2);
    expect(parsedSecond.form1099Divs).toHaveLength(2);
    expect(second.duplicatesDropped).toBe(0);
    expect(secondWarnings).toHaveLength(0);

    const reupload = mergeStructuredIngest(second.merged, makeStructuredSink({ ints: [intB], divs: [divB] }), [], meta);
    const parsedReupload = TaxReturnInputSchema.parse(reupload.merged);
    expect(parsedReupload.form1099Ints).toHaveLength(2);
    expect(parsedReupload.form1099Divs).toHaveLength(2);
    expect(reupload.duplicatesDropped).toBe(2);

    const csvNoAcct = Form1099IntSchema.parse({ id: "int-csv", payer: "Chase Bank", box1InterestCents: 50_000 });
    const overlapWarnings: Array<{ filename: string; message: string }> = [];
    const crossFormat = mergeStructuredIngest(first.merged, makeStructuredSink({ ints: [csvNoAcct] }), overlapWarnings, meta);
    const parsedCross = TaxReturnInputSchema.parse(crossFormat.merged);
    expect(parsedCross.form1099Ints).toHaveLength(1);
    expect(crossFormat.duplicatesDropped).toBe(1);
    expect(overlapWarnings).toHaveLength(0);
  });
});
