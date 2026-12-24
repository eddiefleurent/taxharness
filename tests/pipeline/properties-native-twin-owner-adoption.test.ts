import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { createNativeRecordSinks, pushNativeRecords } from "../../src/pipeline/ingest-records.js";
import { adoptNativeAttribution, type RecordTwinGroups } from "../../src/pipeline/native-attribution.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerNativeBatchMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import type { RecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import type { RecordIdentities, RecordOwners, W2OwnerHints } from "../../src/pipeline/types.js";
import {
  Form1099DivSchema,
  Form1099IntSchema,
  Form1099MiscSchema,
  Form1099RSchema,
  FormSSA1099Schema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { Form1099QSchema } from "../../src/tax/core/schemas-forms.js";

type NativePageInput = Record<string, unknown>;

const MFJ_HINTS: W2OwnerHints = { primaryNames: ["Alice Smith"], spouseNames: ["Bob Smith"] };

const permutationsOf = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, i) => permutationsOf(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));

function assembleMfjNativePages(
  pages: readonly { doc: number; page: number; payload: NativePageInput }[],
  hints: W2OwnerHints | undefined = MFJ_HINTS,
) {
  const sinks = createNativeRecordSinks();
  const meta = createNativeAssemblyMeta();
  for (const spec of pages) {
    const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...spec.payload });
    const { page } = normalizePageToCents(parsed);
    for (const batch of nativePageRecords(page, `native-${spec.doc}-${spec.page}`, hints, "mfj")) {
      pushNativeRecords(batch, sinks);
      registerNativeBatchMeta(meta, batch, { documentIndex: spec.doc, pageIndex: spec.page, pageIdentity: "native-pdf" });
    }
  }
  const assembled = assemblePostExtractionRecords({ sinks, capitalLots: [], meta });
  return { assembled, meta, sinks };
}

describe("adoptNativeAttribution direct unit behavior", () => {
  it("propagates owner, ownerUncertain, and recordOwners from named spouse donor to unnamed W-2 twin", () => {
    const donor = W2Schema.parse({
      id: "w2-donor",
      employer: "Acme Corp",
      owner: "spouse",
      ownerUncertain: false,
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_000_000,
    });
    const adopted = W2Schema.parse({
      id: "w2-unnamed",
      employer: "Acme Corp",
      owner: "primary",
      ownerUncertain: true,
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_000_000,
    });
    const groups: RecordTwinGroups = new Map([["twin-w2", [adopted, donor]]]);
    const identities: RecordIdentities = new WeakMap([
      [donor, "id-donor"],
      [adopted, "id-adopted"],
    ]);
    const lifecycles: RecordLifecycles = new WeakMap([
      [donor, { lifecycle: "normal", account: null, recipient: "bob smith", documentIndex: 0, pageIndex: 1 }],
      [adopted, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 }],
    ]);
    const recordOwners: RecordOwners = new WeakMap();
    const sinks = createNativeRecordSinks();
    sinks.w2s.push(adopted, donor);

    adoptNativeAttribution(groups, identities, lifecycles, sinks, recordOwners);

    expect(adopted.owner).toBe("spouse");
    expect(adopted.ownerUncertain).toBe(false);
    expect(recordOwners.get(adopted)).toBe("spouse");
    expect(identities.get(adopted)).toBe("id-donor");
    expect(lifecycles.get(adopted)?.recipient).toBe("bob smith");
    expect(sinks.w2s[0]).toBe(donor);
  });

  it("propagates optional owner on 1099-INT, 1099-DIV, 1099-R, 1099-MISC, 1099-Q and recipient on FormSSA1099", () => {
    const intDonor = Form1099IntSchema.parse({ id: "i1", payer: "Chase", owner: "spouse", box1InterestCents: 50_000 });
    const intAdopted = Form1099IntSchema.parse({ id: "i2", payer: "Chase", box1InterestCents: 50_000 });
    const divDonor = Form1099DivSchema.parse({ id: "d1", payer: "Vanguard", owner: "spouse", box1aOrdinaryDividendsCents: 80_000 });
    const divAdopted = Form1099DivSchema.parse({ id: "d2", payer: "Vanguard", box1aOrdinaryDividendsCents: 80_000 });
    const rDonor = Form1099RSchema.parse({
      id: "r1",
      payer: "Fidelity",
      owner: "spouse",
      box1GrossDistributionCents: 1_000_000,
      box2aTaxableAmountCents: 1_000_000,
      box7DistributionCode: "7",
    });
    const rAdopted = Form1099RSchema.parse({
      id: "r2",
      payer: "Fidelity",
      box1GrossDistributionCents: 1_000_000,
      box2aTaxableAmountCents: 1_000_000,
      box7DistributionCode: "7",
    });
    const miscDonor = Form1099MiscSchema.parse({ id: "m1", payer: "Pub", owner: "spouse", box3OtherIncomeCents: 300_000 });
    const miscAdopted = Form1099MiscSchema.parse({ id: "m2", payer: "Pub", box3OtherIncomeCents: 300_000 });
    const qDonor = Form1099QSchema.parse({ id: "q1", payerName: "529 Plan", owner: "spouse", box1GrossDistributionCents: 200_000 });
    const qAdopted = Form1099QSchema.parse({ id: "q2", payerName: "529 Plan", box1GrossDistributionCents: 200_000 });
    const ssaDonor = FormSSA1099Schema.parse({
      recipient: "spouse",
      box5NetBenefitsCents: 2_400_000,
      box6FederalTaxWithheldCents: 240_000,
    });
    const ssaAdopted = FormSSA1099Schema.parse({
      recipient: "primary",
      box5NetBenefitsCents: 2_400_000,
      box6FederalTaxWithheldCents: 240_000,
    });

    const pairs: Array<[string, object, object]> = [
      ["int", intDonor, intAdopted],
      ["div", divDonor, divAdopted],
      ["r", rDonor, rAdopted],
      ["misc", miscDonor, miscAdopted],
      ["q", qDonor, qAdopted],
      ["ssa", ssaDonor, ssaAdopted],
    ];
    const groups: RecordTwinGroups = new Map();
    const identities: RecordIdentities = new WeakMap();
    const lifecycles: RecordLifecycles = new WeakMap();
    const recordOwners: RecordOwners = new WeakMap();
    const sinks = createNativeRecordSinks();
    for (const [key, donor, target] of pairs) {
      groups.set(key, [target, donor]);
      identities.set(donor, `id-${key}-donor`);
      identities.set(target, `id-${key}-target`);
      lifecycles.set(donor, { lifecycle: "normal", account: null, recipient: "bob smith", documentIndex: 0, pageIndex: 0 });
      lifecycles.set(target, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 1 });
    }

    adoptNativeAttribution(groups, identities, lifecycles, sinks, recordOwners);

    expect(intAdopted.owner).toBe("spouse");
    expect(divAdopted.owner).toBe("spouse");
    expect(rAdopted.owner).toBe("spouse");
    expect(miscAdopted.owner).toBe("spouse");
    expect(qAdopted.owner).toBe("spouse");
    expect(ssaAdopted.recipient).toBe("spouse");
    for (const [, , target] of pairs) {
      expect(recordOwners.get(target)).toBe("spouse");
    }
  });

  it("skips owner propagation when twins have conflicting explicit recipient names or conflicting explicit owner hints", () => {
    const primaryW2 = W2Schema.parse({
      id: "w2-p",
      employer: "Acme Corp",
      owner: "primary",
      ownerUncertain: false,
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
    });
    const spouseW2 = W2Schema.parse({
      id: "w2-s",
      employer: "Acme Corp",
      owner: "spouse",
      ownerUncertain: false,
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
    });
    const unnamedW2 = W2Schema.parse({
      id: "w2-u",
      employer: "Acme Corp",
      owner: "primary",
      ownerUncertain: true,
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
    });

    const nameConflictGroups: RecordTwinGroups = new Map([["conflict-names", [primaryW2, spouseW2, unnamedW2]]]);
    const identities: RecordIdentities = new WeakMap([
      [primaryW2, "id-p"],
      [spouseW2, "id-s"],
      [unnamedW2, "id-u"],
    ]);
    const lifecycles: RecordLifecycles = new WeakMap([
      [primaryW2, { lifecycle: "normal", account: null, recipient: "alice smith", documentIndex: 0, pageIndex: 0 }],
      [spouseW2, { lifecycle: "normal", account: null, recipient: "bob smith", documentIndex: 0, pageIndex: 1 }],
      [unnamedW2, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 2 }],
    ]);
    const recordOwners: RecordOwners = new WeakMap();
    const sinks = createNativeRecordSinks();
    sinks.w2s.push(primaryW2, spouseW2, unnamedW2);

    adoptNativeAttribution(nameConflictGroups, identities, lifecycles, sinks, recordOwners);

    expect(primaryW2.owner).toBe("primary");
    expect(spouseW2.owner).toBe("spouse");
    expect(unnamedW2.owner).toBe("primary");
    expect(unnamedW2.ownerUncertain).toBe(true);
    expect(recordOwners.get(unnamedW2)).toBeUndefined();

    const hintPrimary = W2Schema.parse({
      id: "w2-hp",
      employer: "Beta LLC",
      owner: "primary",
      ownerUncertain: false,
      box1WagesCents: 9_000_000,
      box2FedWithheldCents: 1_200_000,
    });
    const hintSpouse = W2Schema.parse({
      id: "w2-hs",
      employer: "Beta LLC",
      owner: "spouse",
      ownerUncertain: false,
      box1WagesCents: 9_000_000,
      box2FedWithheldCents: 1_200_000,
    });
    const hintUnnamed = W2Schema.parse({
      id: "w2-hu",
      employer: "Beta LLC",
      owner: "primary",
      ownerUncertain: true,
      box1WagesCents: 9_000_000,
      box2FedWithheldCents: 1_200_000,
    });
    const hintConflictGroups: RecordTwinGroups = new Map([["conflict-hints", [hintPrimary, hintSpouse, hintUnnamed]]]);
    const hintIdentities: RecordIdentities = new WeakMap([
      [hintPrimary, "id-hp"],
      [hintSpouse, "id-hs"],
      [hintUnnamed, "id-hu"],
    ]);
    const hintLifecycles: RecordLifecycles = new WeakMap([
      [hintPrimary, { lifecycle: "normal", account: null, recipient: null, ownerHint: "primary", documentIndex: 0, pageIndex: 0 }],
      [hintSpouse, { lifecycle: "normal", account: null, recipient: null, ownerHint: "spouse", documentIndex: 0, pageIndex: 1 }],
      [hintUnnamed, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 2 }],
    ]);
    const hintOwners: RecordOwners = new WeakMap([
      [hintPrimary, "primary"],
      [hintSpouse, "spouse"],
    ]);

    adoptNativeAttribution(hintConflictGroups, hintIdentities, hintLifecycles, createNativeRecordSinks(), hintOwners);

    expect(hintPrimary.owner).toBe("primary");
    expect(hintSpouse.owner).toBe("spouse");
    expect(hintUnnamed.owner).toBe("primary");
    expect(hintUnnamed.ownerUncertain).toBe(true);
    expect(hintOwners.get(hintUnnamed)).toBeUndefined();
  });
});

describe("MFJ post-extraction assembly twin grouping and owner adoption", () => {
  it("collapses multi-copy spouse PDFs with one unnamed copy across W-2, 1099s, and info returns in both page orders", () => {
    const cases: Array<{
      label: string;
      payloadKey: string;
      nameField: "employeeName" | "recipientName";
      baseRow: NativePageInput;
      extract: (r: ReturnType<typeof assembleMfjNativePages>["assembled"]["reconciled"]) => readonly object[];
      ownerField: "owner" | "recipient";
    }> = [
      {
        label: "W-2",
        payloadKey: "w2s",
        nameField: "employeeName",
        baseRow: { payerOrEmployerName: "Acme Corp", box1Wages: "120000.00", box2FedWithheld: "18000.00" },
        extract: (r) => r.w2s,
        ownerField: "owner",
      },
      {
        label: "1099-NEC",
        payloadKey: "form1099Necs",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "Client LLC", box1NonemployeeComp: "50000.00" },
        extract: (r) => r.form1099Necs,
        ownerField: "owner",
      },
      {
        label: "1099-R",
        payloadKey: "form1099Rs",
        nameField: "recipientName",
        baseRow: {
          payerOrEmployerName: "Fidelity",
          box1GrossDistribution: "15000.00",
          box2aTaxableAmount: "15000.00",
          box7DistributionCode: "7",
        },
        extract: (r) => r.form1099Rs,
        ownerField: "owner",
      },
      {
        label: "1099-MISC",
        payloadKey: "form1099Miscs",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "Publisher Inc", box3OtherIncome: "4500.00" },
        extract: (r) => r.form1099Miscs,
        ownerField: "owner",
      },
      {
        label: "1099-INT",
        payloadKey: "form1099Ints",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "Chase Bank", accountLast4: "1234", box1Interest: "800.00" },
        extract: (r) => r.form1099Ints,
        ownerField: "owner",
      },
      {
        label: "1099-DIV",
        payloadKey: "form1099Divs",
        nameField: "recipientName",
        baseRow: {
          payerOrEmployerName: "Vanguard",
          accountLast4: "5678",
          box1aOrdinaryDividends: "2200.00",
          box1bQualifiedDividends: "1100.00",
        },
        extract: (r) => r.form1099Divs,
        ownerField: "owner",
      },
      {
        label: "1099-G",
        payloadKey: "form1099Gs",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "State Labor Dept", box1Unemployment: "6000.00" },
        extract: (r) => r.form1099Gs,
        ownerField: "owner",
      },
      {
        label: "1099-K",
        payloadKey: "form1099Ks",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "Stripe", box1aGrossAmount: "12500.00" },
        extract: (r) => r.form1099Ks,
        ownerField: "owner",
      },
      {
        label: "W-2G",
        payloadKey: "formW2Gs",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "Casino Corp", box1GrossWinnings: "5000.00" },
        extract: (r) => r.formW2Gs,
        ownerField: "owner",
      },
      {
        label: "1098-E",
        payloadKey: "form1098Es",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "Navient", box1StudentLoanInterest: "2500.00" },
        extract: (r) => r.form1098Es,
        ownerField: "owner",
      },
      {
        label: "1099-Q",
        payloadKey: "form1099Qs",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "State 529", box1GrossDistribution: "7000.00", box2Earnings: "1500.00", box3Basis: "5500.00" },
        extract: (r) => r.form1099Qs,
        ownerField: "owner",
      },
      {
        label: "1099-SA",
        payloadKey: "form1099SAs",
        nameField: "recipientName",
        baseRow: { payerOrEmployerName: "HSA Bank", box1GrossDistribution: "1200.00", box3DistributionCode: "1" },
        extract: (r) => r.form1099SAs,
        ownerField: "owner",
      },
      {
        label: "SSA-1099",
        payloadKey: "ssa1099s",
        nameField: "recipientName",
        baseRow: { box5NetBenefits: "24000.00", box6VoluntaryTaxWithheld: "2400.00" },
        extract: (r) => r.ssa1099s,
        ownerField: "recipient",
      },
    ];

    for (const c of cases) {
      const named = { ...c.baseRow, [c.nameField]: "Bob Smith" };
      const unnamed = { ...c.baseRow };
      for (const ordered of [
        [named, unnamed],
        [unnamed, named],
      ]) {
        const { assembled, meta } = assembleMfjNativePages(
          ordered.map((row, page) => ({ doc: 0, page, payload: { [c.payloadKey]: [row] } })),
        );
        expect(meta.twinGroups.size, c.label).toBe(1);
        const kept = c.extract(assembled.reconciled);
        expect(kept, c.label).toHaveLength(1);
        expect(assembled.deduped.duplicatesDropped, c.label).toBe(1);
        const record = kept[0] as Record<string, unknown>;
        expect(record[c.ownerField], c.label).toBe("spouse");
        if (c.label === "W-2") {
          expect(record.ownerUncertain).toBe(false);
        }
      }
    }
  });

  it("keeps distinct primary and spouse forms with identical amounts from the same payer separate", () => {
    const { assembled } = assembleMfjNativePages([
      {
        doc: 0,
        page: 0,
        payload: {
          w2s: [{ payerOrEmployerName: "Acme Corp", employeeName: "Alice Smith", box1Wages: "120000.00", box2FedWithheld: "18000.00" }],
          form1099Necs: [{ payerOrEmployerName: "Client LLC", recipientName: "Alice Smith", box1NonemployeeComp: "50000.00" }],
          form1099Ints: [{ payerOrEmployerName: "Chase Bank", recipientName: "Alice Smith", box1Interest: "800.00" }],
          ssa1099s: [{ recipientName: "Alice Smith", box5NetBenefits: "24000.00" }],
        },
      },
      {
        doc: 0,
        page: 1,
        payload: {
          w2s: [{ payerOrEmployerName: "Acme Corp", employeeName: "Bob Smith", box1Wages: "120000.00", box2FedWithheld: "18000.00" }],
          form1099Necs: [{ payerOrEmployerName: "Client LLC", recipientName: "Bob Smith", box1NonemployeeComp: "50000.00" }],
          form1099Ints: [{ payerOrEmployerName: "Chase Bank", recipientName: "Bob Smith", box1Interest: "800.00" }],
          ssa1099s: [{ recipientName: "Bob Smith", box5NetBenefits: "24000.00" }],
        },
      },
    ]);

    expect(assembled.deduped.duplicatesDropped).toBe(0);
    expect(assembled.reconciled.w2s.map((w) => w.owner).sort()).toEqual(["primary", "spouse"]);
    expect(assembled.reconciled.form1099Necs.map((f) => f.owner).sort()).toEqual(["primary", "spouse"]);
    expect(assembled.reconciled.form1099Ints.map((f) => f.owner).sort()).toEqual(["primary", "spouse"]);
    expect(assembled.reconciled.ssa1099s.map((f) => f.recipient).sort()).toEqual(["primary", "spouse"]);
  });

  it("preserves existing behavior when two unnamed copies have no named donor", () => {
    const row = { payerOrEmployerName: "Acme Corp", box1Wages: "120000.00", box2FedWithheld: "18000.00" };
    const { assembled } = assembleMfjNativePages([
      { doc: 0, page: 0, payload: { w2s: [row] } },
      { doc: 0, page: 1, payload: { w2s: [row] } },
    ]);

    expect(assembled.reconciled.w2s).toHaveLength(1);
    expect(assembled.deduped.duplicatesDropped).toBe(1);
    expect(assembled.reconciled.w2s[0]?.owner).toBe("primary");
    expect(assembled.reconciled.w2s[0]?.ownerUncertain).toBe(true);
  });

  it("does not merge twins across different accountLast4 or corrected flags", () => {
    const { assembled: diffAccount, meta: diffAccountMeta } = assembleMfjNativePages([
      {
        doc: 0,
        page: 0,
        payload: {
          form1099Ints: [{ payerOrEmployerName: "Chase", recipientName: "Bob Smith", accountLast4: "1111", box1Interest: "500.00" }],
        },
      },
      { doc: 0, page: 1, payload: { form1099Ints: [{ payerOrEmployerName: "Chase", accountLast4: "2222", box1Interest: "500.00" }] } },
    ]);
    expect(diffAccountMeta.twinGroups.size).toBe(2);
    expect(diffAccount.reconciled.form1099Ints).toHaveLength(2);

    const { assembled: diffCorrected, meta: diffCorrectedMeta } = assembleMfjNativePages([
      {
        doc: 0,
        page: 0,
        payload: { form1099Necs: [{ payerOrEmployerName: "Client LLC", recipientName: "Bob Smith", box1NonemployeeComp: "50000.00" }] },
      },
      {
        doc: 1,
        page: 0,
        payload: { form1099Necs: [{ payerOrEmployerName: "Client LLC", corrected: true, box1NonemployeeComp: "50000.00" }] },
      },
    ]);
    expect(diffCorrectedMeta.twinGroups.size).toBe(2);
    expect(diffCorrected.deduped.form1099Necs).toHaveLength(2);
  });

  it("counts an unnamed copy once alongside distinct spouse and primary W-2s with matching amounts", () => {
    const row = { payerOrEmployerName: "Acme Corp", box1Wages: "120000.00", box2FedWithheld: "18000.00" };
    const named = [{ ...row, employeeName: "Bob Smith" }, { ...row, employeeName: "Zoe Smith" }, row];
    const hints: W2OwnerHints = { primaryNames: ["Zoe Smith"], spouseNames: ["Bob Smith"] };
    for (const ordered of permutationsOf(named)) {
      const { assembled } = assembleMfjNativePages(
        ordered.map((r, page) => ({ doc: 0, page, payload: { w2s: [r] } })),
        hints,
      );
      expect(assembled.reconciled.w2s).toHaveLength(2);
      expect(assembled.reconciled.w2s.map((w) => w.owner).sort()).toEqual(["primary", "spouse"]);
      expect(assembled.reconciled.w2s.reduce((sum, w) => sum + w.box1WagesCents, 0)).toBe(24_000_000);
      expect(assembled.deduped.duplicatesDropped).toBe(1);
    }
  });

  it("keeps the primary filer W-2 when MCP receives same-employer equal-amount forms with different explicit owners", async () => {
    for (const reverse of [false, true]) {
      const rows = [
        { id: "w2-primary", employer: "Acme Corp", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 1_800_000 },
        {
          id: "w2-spouse",
          employer: "Acme Corp",
          owner: "spouse",
          ownerHint: "spouse",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 1_800_000,
        },
      ];
      const result = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "NC",
        documents: [{ sourcePath: "/tmp/twin-owner.pdf", w2s: reverse ? [...rows].reverse() : rows }],
      });
      expect(result.isError).toBeUndefined();
      const payload = JSON.parse(result.content[0]?.text ?? "{}") as { draft: { w2s: Array<{ owner: string; box1WagesCents: number }> } };
      expect(payload.draft.w2s).toHaveLength(2);
      expect(payload.draft.w2s.map((w) => w.owner).sort()).toEqual(["primary", "spouse"]);
      expect(payload.draft.w2s.reduce((sum, w) => sum + w.box1WagesCents, 0)).toBe(24_000_000);
    }
  });

  it("conserves exact spouse income regardless of copy order for randomized MFJ W-2 and 1099-NEC amounts", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 50_000_000 }),
        fc.integer({ min: 100, max: 20_000_000 }),
        fc.boolean(),
        (w2WagesCents, necCents, unnamedFirst) => {
          const w2Named = { payerOrEmployerName: "Acme Corp", employeeName: "Bob Smith", box1Wages: (w2WagesCents / 100).toFixed(2) };
          const w2Unnamed = { payerOrEmployerName: "Acme Corp", box1Wages: (w2WagesCents / 100).toFixed(2) };
          const necNamed = {
            payerOrEmployerName: "Client LLC",
            recipientName: "Bob Smith",
            box1NonemployeeComp: (necCents / 100).toFixed(2),
          };
          const necUnnamed = { payerOrEmployerName: "Client LLC", box1NonemployeeComp: (necCents / 100).toFixed(2) };
          const pages = unnamedFirst
            ? [
                { doc: 0, page: 0, payload: { w2s: [w2Unnamed], form1099Necs: [necUnnamed] } },
                { doc: 0, page: 1, payload: { w2s: [w2Named], form1099Necs: [necNamed] } },
              ]
            : [
                { doc: 0, page: 0, payload: { w2s: [w2Named], form1099Necs: [necNamed] } },
                { doc: 0, page: 1, payload: { w2s: [w2Unnamed], form1099Necs: [necUnnamed] } },
              ];
          const { assembled } = assembleMfjNativePages(pages);
          expect(assembled.reconciled.w2s).toHaveLength(1);
          expect(assembled.reconciled.w2s[0]?.owner).toBe("spouse");
          expect(assembled.reconciled.w2s[0]?.ownerUncertain).toBe(false);
          expect(assembled.reconciled.w2s[0]?.box1WagesCents).toBe(w2WagesCents);
          expect(assembled.reconciled.form1099Necs).toHaveLength(1);
          expect(assembled.reconciled.form1099Necs[0]?.owner).toBe("spouse");
          expect(assembled.reconciled.form1099Necs[0]?.box1NonemployeeCompensationCents).toBe(necCents);
          expect(assembled.deduped.duplicatesDropped).toBe(2);
        },
      ),
      { numRuns: 50 },
    );
  });
});
