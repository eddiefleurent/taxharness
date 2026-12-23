import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { createNativeRecordSinks, pushNativeRecords } from "../../src/pipeline/ingest-records.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerNativeBatchMeta,
} from "../../src/pipeline/post-extract-assembly.js";

type NativePageInput = Record<string, unknown>;

function assembleNativePages(pages: readonly { doc: number; page: number; payload: NativePageInput }[]) {
  const sinks = createNativeRecordSinks();
  const meta = createNativeAssemblyMeta();
  for (const spec of pages) {
    const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...spec.payload });
    const { page } = normalizePageToCents(parsed);
    for (const batch of nativePageRecords(page, `native-${spec.doc}-${spec.page}`)) {
      pushNativeRecords(batch, sinks);
      registerNativeBatchMeta(meta, batch, { documentIndex: spec.doc, pageIndex: spec.page, pageIdentity: "native-pdf" });
    }
  }
  return assemblePostExtractionRecords({ sinks, capitalLots: [], meta });
}

const permutationsOf = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, i) => permutationsOf(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));

describe("native identity keys preserve recipient, employeeName, ownerHint, and corrected", () => {
  it("preserves equal-amount spousal records with distinct recipientName or W-2 employeeName across all affected form types", () => {
    const spousePage = (name: string): NativePageInput => ({
      w2s: [{ payerOrEmployerName: "Acme Corp", employeeName: name, box1Wages: "100000.00", box2FedWithheld: "15000.00" }],
      form1099Ints: [{ payerOrEmployerName: "Chase Bank", recipientName: name, accountLast4: "1234", box1Interest: "500.00" }],
      form1099Divs: [
        {
          payerOrEmployerName: "Vanguard",
          recipientName: name,
          accountLast4: "5678",
          box1aOrdinaryDividends: "1000.00",
          box1bQualifiedDividends: "400.00",
        },
      ],
      form1099Rs: [
        {
          payerOrEmployerName: "Fidelity Retirement",
          recipientName: name,
          box1GrossDistribution: "10000.00",
          box2aTaxableAmount: "10000.00",
          box7DistributionCode: "7",
        },
      ],
      form1099Necs: [{ payerOrEmployerName: "Client LLC", recipientName: name, box1NonemployeeComp: "25000.00" }],
      form1099Miscs: [{ payerOrEmployerName: "Publisher Inc", recipientName: name, box3OtherIncome: "3000.00" }],
      form3921s: [
        {
          payerOrEmployerName: "Startup Inc",
          recipientName: name,
          dateGranted: "2021-01-15",
          dateExercised: "2025-03-01",
          exercisePricePerShare: "10.00",
          fmvPerShareAtExercise: "50.00",
          sharesTransferred: "100",
        },
      ],
      form3922s: [
        {
          payerOrEmployerName: "Public Corp",
          recipientName: name,
          dateGranted: "2024-07-01",
          datePurchased: "2025-01-02",
          fmvAtGrant: "20.00",
          fmvAtPurchase: "25.00",
          purchasePricePerShare: "17.00",
          sharesTransferred: "50",
        },
      ],
      form1098s: [{ payerOrEmployerName: "Home Lender", recipientName: name, box1MortgageInterest: "12000.00" }],
    });

    const assembled = assembleNativePages([
      { doc: 0, page: 0, payload: spousePage("Alice Smith") },
      { doc: 1, page: 0, payload: spousePage("Bob Smith") },
    ]);

    expect(assembled.deduped.duplicatesDropped).toBe(0);
    expect(assembled.duplicateWarnings).toEqual([]);
    expect(assembled.reconciled.w2s).toHaveLength(2);
    expect(assembled.reconciled.form1099Ints).toHaveLength(2);
    expect(assembled.reconciled.form1099Divs).toHaveLength(2);
    expect(assembled.reconciled.form1099Rs).toHaveLength(2);
    expect(assembled.reconciled.form1099Necs).toHaveLength(2);
    expect(assembled.reconciled.form1099Miscs).toHaveLength(2);
    expect(assembled.reconciled.form3921s).toHaveLength(2);
    expect(assembled.reconciled.form3922s).toHaveLength(2);
    expect(assembled.reconciled.form1098s).toHaveLength(2);
    expect(assembled.isoBargainElementCents).toBe(800_000);
  });

  it("preserves equal-amount Form 3921, Form 3922, and Form 1098 distinguished only by ownerHint", () => {
    const ownerPage = (ownerHint: "primary" | "spouse"): NativePageInput => ({
      form3921s: [
        {
          payerOrEmployerName: "Startup Inc",
          ownerHint,
          dateGranted: "2021-01-15",
          dateExercised: "2025-03-01",
          exercisePricePerShare: "10.00",
          fmvPerShareAtExercise: "50.00",
          sharesTransferred: "100",
        },
      ],
      form3922s: [
        {
          payerOrEmployerName: "Public Corp",
          ownerHint,
          dateGranted: "2024-07-01",
          datePurchased: "2025-01-02",
          fmvAtGrant: "20.00",
          fmvAtPurchase: "25.00",
          purchasePricePerShare: "17.00",
          sharesTransferred: "50",
        },
      ],
      form1098s: [{ payerOrEmployerName: "Home Lender", ownerHint, box1MortgageInterest: "12000.00" }],
    });

    const assembled = assembleNativePages([
      { doc: 0, page: 0, payload: ownerPage("primary") },
      { doc: 1, page: 0, payload: ownerPage("spouse") },
    ]);

    expect(assembled.deduped.duplicatesDropped).toBe(0);
    expect(assembled.reconciled.form3921s).toHaveLength(2);
    expect(assembled.reconciled.form3922s).toHaveLength(2);
    expect(assembled.reconciled.form1098s).toHaveLength(2);
    expect(assembled.isoBargainElementCents).toBe(800_000);
  });

  it("collapses exact duplicate W-2s with the same employeeName across pages", () => {
    const row = { payerOrEmployerName: "Acme Corp", employeeName: "Alice Smith", box1Wages: "100000.00", box2FedWithheld: "15000.00" };
    const assembled = assembleNativePages([
      { doc: 0, page: 0, payload: { w2s: [row] } },
      { doc: 0, page: 1, payload: { w2s: [row] } },
    ]);
    expect(assembled.reconciled.w2s).toHaveLength(1);
    expect(assembled.deduped.duplicatesDropped).toBe(1);
  });

  it("keeps equal-amount original and corrected 1099-INT through dedupe so lifecycle supersedes the original (with and without accountLast4)", () => {
    for (const extra of [{}, { accountLast4: "4321" }] as const) {
      const assembled = assembleNativePages([
        {
          doc: 0,
          page: 0,
          payload: { form1099Ints: [{ payerOrEmployerName: "Ally Bank", recipientName: "Alice Smith", box1Interest: "500.00", ...extra }] },
        },
        {
          doc: 1,
          page: 0,
          payload: {
            form1099Ints: [
              { payerOrEmployerName: "Ally Bank", recipientName: "Alice Smith", box1Interest: "500.00", corrected: true, ...extra },
            ],
          },
        },
      ]);

      expect(assembled.deduped.form1099Ints).toHaveLength(2);
      expect(assembled.deduped.duplicatesDropped).toBe(0);
      expect(assembled.duplicateWarnings).toEqual([]);
      expect(assembled.reconciled.form1099Ints).toHaveLength(1);
      expect(assembled.reconciled.supersededCount).toBe(1);
      expect(assembled.lifecycleWarnings.length).toBeGreaterThan(0);
    }
  });

  it("keeps equal-amount original and corrected 1099-DIV through dedupe so lifecycle supersedes the original (with and without accountLast4)", () => {
    for (const extra of [{}, { accountLast4: "9876" }] as const) {
      const assembled = assembleNativePages([
        {
          doc: 0,
          page: 0,
          payload: {
            form1099Divs: [
              {
                payerOrEmployerName: "Vanguard",
                recipientName: "Alice Smith",
                box1aOrdinaryDividends: "1000.00",
                box1bQualifiedDividends: "400.00",
                ...extra,
              },
            ],
          },
        },
        {
          doc: 1,
          page: 0,
          payload: {
            form1099Divs: [
              {
                payerOrEmployerName: "Vanguard",
                recipientName: "Alice Smith",
                box1aOrdinaryDividends: "1000.00",
                box1bQualifiedDividends: "400.00",
                corrected: true,
                ...extra,
              },
            ],
          },
        },
      ]);

      expect(assembled.deduped.form1099Divs).toHaveLength(2);
      expect(assembled.deduped.duplicatesDropped).toBe(0);
      expect(assembled.duplicateWarnings).toEqual([]);
      expect(assembled.reconciled.form1099Divs).toHaveLength(1);
      expect(assembled.reconciled.supersededCount).toBe(1);
      expect(assembled.lifecycleWarnings.length).toBeGreaterThan(0);
    }
  });

  it("drops same-document unattributed duplicate when one recipientName is present, but preserves two distinct attributed recipients", () => {
    for (const extra of [{}, { accountLast4: "1234" }] as const) {
      const singlePair = [
        { payerOrEmployerName: "Chase", box1Interest: "250.00", ...extra },
        { payerOrEmployerName: "Chase", recipientName: "Alice Smith", box1Interest: "250.00", ...extra },
      ];
      for (const ordered of permutationsOf(singlePair)) {
        const out = assembleNativePages(ordered.map((row, page) => ({ doc: 0, page, payload: { form1099Ints: [row] } })));
        expect(out.reconciled.form1099Ints).toHaveLength(1);
        expect(out.deduped.duplicatesDropped).toBe(1);
      }
    }

    const threeIntRows = [
      { payerOrEmployerName: "Chase", box1Interest: "250.00" },
      { payerOrEmployerName: "Chase", recipientName: "Alice Smith", box1Interest: "250.00" },
      { payerOrEmployerName: "Chase", recipientName: "Bob Smith", box1Interest: "250.00" },
    ];
    for (const perm of permutationsOf(threeIntRows)) {
      const out = assembleNativePages([{ doc: 0, page: 0, payload: { form1099Ints: perm } }]);
      expect(out.reconciled.form1099Ints).toHaveLength(2);
    }

    const richerUnattributedDiv = [
      { payerOrEmployerName: "Vanguard", box1aOrdinaryDividends: "100.00", box1bQualifiedDividends: "40.00" },
      { payerOrEmployerName: "Vanguard", recipientName: "Alice Smith", box1aOrdinaryDividends: "100.00" },
      { payerOrEmployerName: "Vanguard", recipientName: "Bob Smith", box1aOrdinaryDividends: "100.00" },
    ];
    for (const perm of permutationsOf(richerUnattributedDiv)) {
      const out = assembleNativePages([{ doc: 0, page: 0, payload: { form1099Divs: perm } }]);
      expect(out.reconciled.form1099Divs).toHaveLength(3);
    }
  });

  it("does not supersede or merge same-document copies with conflicting recipients", () => {
    const assembled = assembleNativePages([
      {
        doc: 0,
        page: 0,
        payload: {
          w2s: [
            {
              payerOrEmployerName: "Acme Corp",
              employeeName: "Alice Smith",
              box1Wages: "100000.00",
              box2FedWithheld: "15000.00",
              states: [{ box15State: "CA", box16StateWages: "100000.00", box17StateWithheld: "5000.00" }],
            },
          ],
          form1099Ints: [
            {
              payerOrEmployerName: "Chase",
              recipientName: "Alice Smith",
              box1Interest: "500.00",
              states: [{ state: "CA", stateTaxWithheld: "25.00" }],
            },
          ],
        },
      },
      {
        doc: 0,
        page: 1,
        payload: {
          w2s: [{ payerOrEmployerName: "Acme Corp", employeeName: "Bob Smith", box1Wages: "100000.00", box2FedWithheld: "15000.00" }],
          form1099Ints: [{ payerOrEmployerName: "Chase", recipientName: "Bob Smith", box1Interest: "500.00" }],
        },
      },
    ]);

    expect(assembled.reconciled.w2s).toHaveLength(2);
    expect(assembled.reconciled.form1099Ints).toHaveLength(2);
    expect(assembled.deduped.duplicatesDropped).toBe(0);
  });

  it("counts a copy with missing recipient or ownerHint once alongside its attributed copy, in any order and across documents", () => {
    const forms = [
      ["w2s", "employeeName", { payerOrEmployerName: "Acme", box1Wages: "1000.00", box2FedWithheld: "100.00" }],
      ["form1099Ints", "recipientName", { payerOrEmployerName: "Chase", box1Interest: "500.00" }],
      [
        "form1099Rs",
        "recipientName",
        { payerOrEmployerName: "Fidelity", box1GrossDistribution: "10.00", box2aTaxableAmount: "10.00", box7DistributionCode: "7" },
      ],
      ["form1099Necs", "recipientName", { payerOrEmployerName: "Client", box1NonemployeeComp: "250.00" }],
      ["form1098s", "recipientName", { payerOrEmployerName: "Lender", box1MortgageInterest: "120.00" }],
    ] as const;
    for (const [key, nameKey, base] of forms) {
      const named = { ...base, [nameKey]: "Alice Smith" };
      for (const pair of [
        [base, named],
        [named, { ...named, ownerHint: "primary" }],
      ]) {
        for (const ordered of permutationsOf(pair)) {
          for (const docs of [1, 2]) {
            const out = assembleNativePages(ordered.map((row, page) => ({ doc: page % docs, page, payload: { [key]: [row] } })));
            expect(out.reconciled[key]).toHaveLength(1);
            expect(out.deduped.duplicatesDropped).toBe(1);
          }
        }
      }
    }
  });
});
