import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { LOCAL_INGEST_TOOL } from "../../src/mcp/ingest/definition.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "../../src/mcp/submit/definition.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

type Row = Record<string, unknown>;
type Finding = { code: string; message?: string; path?: string; pageNumber?: number; pathDigest?: string | null };

const PRIMARY = "Jordan Primary";
const SPOUSE = "Alex Spouse";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-owner-warnings-")));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

const FORMS: ReadonlyArray<{ key: string; ownerField: "owner" | "recipient"; native: Row; engine: Row; moneyField: string }> = [
  {
    key: "form1099Rs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Trust", box1GrossDistribution: "900.00", box2aTaxableAmount: "900.00" },
    engine: { payer: "Trust", box1GrossDistributionCents: 90_000, box2aTaxableAmountCents: 90_000 },
    moneyField: "box1GrossDistribution",
  },
  {
    key: "form1099Necs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Client", box1NonemployeeComp: "900.00" },
    engine: { payer: "Client", box1NonemployeeCompensationCents: 90_000 },
    moneyField: "box1NonemployeeComp",
  },
  {
    key: "form1099Miscs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Studio", box3OtherIncome: "900.00" },
    engine: { payer: "Studio", box3OtherIncomeCents: 90_000 },
    moneyField: "box3OtherIncome",
  },
  {
    key: "form1099Gs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Agency", box1Unemployment: "900.00" },
    engine: { payerName: "Agency", box1UnemploymentCents: 90_000 },
    moneyField: "box1Unemployment",
  },
  {
    key: "form1099Ks",
    ownerField: "owner",
    native: { payerOrEmployerName: "Processor", box1aGrossAmount: "900.00" },
    engine: { payerName: "Processor", box1aGrossAmountCents: 90_000 },
    moneyField: "box1aGrossAmount",
  },
  {
    key: "formW2Gs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Casino", box1GrossWinnings: "900.00" },
    engine: { payerName: "Casino", box1GrossWinningsCents: 90_000 },
    moneyField: "box1GrossWinnings",
  },
  {
    key: "form1098Es",
    ownerField: "owner",
    native: { payerOrEmployerName: "Lender", box1StudentLoanInterest: "900.00" },
    engine: { lenderName: "Lender", box1StudentLoanInterestCents: 90_000 },
    moneyField: "box1StudentLoanInterest",
  },
  {
    key: "form1099Qs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Plan", box1GrossDistribution: "900.00", box2Earnings: "100.00", box3Basis: "800.00" },
    engine: { box1GrossDistributionCents: 90_000, box2EarningsCents: 10_000, box3BasisCents: 80_000 },
    moneyField: "box1GrossDistribution",
  },
  {
    key: "form1099SAs",
    ownerField: "owner",
    native: { payerOrEmployerName: "Bank", box1GrossDistribution: "900.00" },
    engine: { payerName: "Bank", box1GrossDistributionCents: 90_000 },
    moneyField: "box1GrossDistribution",
  },
  {
    key: "ssa1099s",
    ownerField: "recipient",
    native: { payerOrEmployerName: "SSA", box5NetBenefits: "900.00" },
    engine: { box5NetBenefitsCents: 90_000 },
    moneyField: "box5NetBenefits",
  },
  {
    key: "scheduleK1s",
    ownerField: "owner",
    native: { payerOrEmployerName: "Venture", k1Form: "1065", k1OrdinaryBusiness: "900.00" },
    engine: { entityName: "Venture", form: "1065", ordinaryBusinessCents: 90_000 },
    moneyField: "k1OrdinaryBusiness",
  },
];

async function submit(args: Row): Promise<{ draft: Record<string, Row[]>; needs_review: Finding[]; warnings: Finding[] }> {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, ...args });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}
const ownerFindings = (rows: Finding[]) => rows.filter((entry) => entry.code === "owner_uncertain");

describe("submitted owner review", () => {
  it("asks for the owner of engine-cent rows unless the return is not joint or the row, hint or roster settles it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...FORMS),
        fc.constantFrom(undefined, "mfj", "single", "hoh", "mfs"),
        fc.constantFrom("none", "declared-primary", "declared-spouse", "roster-spouse", "roster-primary"),
        fc.integer({ min: 1, max: 300 }),
        async (form, filingStatus, evidence, pageNumber) => {
          const [source, owner] = evidence.split("-");
          const roster = source === "roster";
          const payload = await submit({
            ...(filingStatus ? { filingStatus } : {}),
            ...(roster ? { primaryNames: PRIMARY, spouseNames: [SPOUSE] } : {}),
            documents: [
              {
                pageNumber,
                [form.key]: [
                  {
                    ...form.engine,
                    ...(source === "declared" ? { [form.ownerField]: owner } : {}),
                    ...(roster ? { recipientName: owner === "spouse" ? SPOUSE : PRIMARY } : {}),
                  },
                ],
              },
            ],
          });
          expect(payload.draft[form.key]).toHaveLength(1);
          const joint = filingStatus === undefined || filingStatus === "mfj";
          const expected = joint && evidence === "none" ? [pageNumber] : [];
          expect(ownerFindings(payload.needs_review).map((entry) => entry.pageNumber)).toEqual(expected);
          expect(ownerFindings(payload.warnings).map((entry) => entry.pageNumber)).toEqual(expected);
          if (joint && owner === "spouse") expect(payload.draft[form.key]?.[0]?.[form.ownerField]).toBe("spouse");
        },
      ),
      { numRuns: 200 },
    );
  });

  it("cites the submitted row and page when voided, rejected or engine-format rows precede unmatched records", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...FORMS),
        fc.array(fc.constantFrom("voided", "active", "rejected", "badMoney", "engineOwned"), { maxLength: 6 }),
        fc.integer({ min: 1, max: 300 }),
        async (form, tail, pageNumber) => {
          const kinds = ["voided", ...tail, "active", "active"];
          const rows = kinds.map((kind, index): Row => {
            const active = { ...form.native, recipientName: `Casey Unlisted${index}`, [form.moneyField]: `${900 + index}.00` };
            if (kind === "voided") return { ...active, voided: true };
            if (kind === "rejected") return { ...active, notAField: "x" };
            if (kind === "badMoney") return { ...active, [form.moneyField]: "12x4" };
            if (kind === "engineOwned") return { ...form.engine, [form.ownerField]: "primary" };
            return active;
          });
          const payload = await submit({ documents: [{ pageNumber, [form.key]: rows }] });
          const pathsOf = (kind: string) => kinds.flatMap((entry, index) => (entry === kind ? [`${form.key}[${index}]`] : []));
          const flagged = ownerFindings(payload.needs_review);
          expect(flagged.map((entry) => entry.path)).toEqual(pathsOf("active"));
          expect(new Set(flagged.map((entry) => entry.pageNumber))).toEqual(new Set([pageNumber]));
          const money = payload.needs_review.filter((entry) => entry.code.startsWith("money_"));
          expect(money.map((entry) => entry.path)).toEqual(pathsOf("badMoney").map((path) => `${path}.${form.moneyField}`));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("emits one owner warning per form type on a page while retaining every engine, native or mixed row finding with its original index", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...FORMS),
        fc.constantFrom(undefined, "mfj"),
        fc.array(fc.constantFrom("engine", "native", "owned", "voided", "rejected", "badMoney"), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 1, max: 300 }),
        async (form, filingStatus, prefix, pageNumber) => {
          const kinds = ["engine", "engine", ...prefix, "native"];
          const rows = kinds.map((kind, index): Row => {
            const payer = `Payer ${index}`;
            const engineBase = { ...form.engine, ...(form.key === "ssa1099s" ? {} : { recipientName: `Casey ${index}` }) };
            const nativeBase = { ...form.native, recipientName: `Casey ${index}`, [form.moneyField]: `${900 + index}.00` };
            if (kind === "engine") return { ...engineBase, ...(form.key === "form1099Rs" ? { payer } : {}) };
            if (kind === "native") return nativeBase;
            if (kind === "owned") return { ...engineBase, [form.ownerField]: "spouse" };
            if (kind === "voided") return { ...nativeBase, voided: true };
            if (kind === "rejected") return { ...nativeBase, notAField: "x" };
            return { ...nativeBase, [form.moneyField]: "12x4" };
          });
          const payload = await submit({ ...(filingStatus ? { filingStatus } : {}), documents: [{ pageNumber, [form.key]: rows }] });
          const expectedPaths = kinds.flatMap((kind, index) => (kind === "engine" || kind === "native" ? [`${form.key}[${index}]`] : []));
          const flagged = ownerFindings(payload.needs_review);
          expect(flagged.map((entry) => entry.path).sort()).toEqual(expectedPaths.sort());
          expect(flagged.every((entry) => entry.pageNumber === pageNumber)).toBe(true);
          const warned = ownerFindings(payload.warnings);
          expect(warned).toHaveLength(1);
          expect(warned[0]?.pageNumber).toBe(pageNumber);
          expect(warned[0]?.message).toBe(flagged[0]?.message);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("scopes owner warning deduplication by form type, page number and document identity", async () => {
    const formR = FORMS[0]!;
    const formNec = FORMS[1]!;
    const pairOfEngineRows = (form: (typeof FORMS)[number], tag: string) => [
      { ...form.engine, ...(form.key === "ssa1099s" ? {} : { payer: `${tag}-A` }) },
      { ...form.engine, ...(form.key === "ssa1099s" ? {} : { payer: `${tag}-B` }) },
    ];
    const docIdA = `taxharness-pdf-v1:2:${"a".repeat(64)}`;
    const docIdB = `taxharness-pdf-v1:1:${"b".repeat(64)}`;
    const payload = await submit({
      documents: [
        {
          documentId: docIdA,
          pageNumber: 1,
          [formR.key]: pairOfEngineRows(formR, "docA-p1-R"),
          [formNec.key]: [...pairOfEngineRows(formNec, "docA-p1-NEC"), { ...formNec.native, recipientName: "Unlisted Native" }],
        },
        { documentId: docIdA, pageNumber: 2, [formR.key]: pairOfEngineRows(formR, "docA-p2-R") },
        {
          documentId: docIdB,
          pageNumber: 1,
          [formR.key]: [
            { ...formR.engine, payer: "docB-p1-R-A" },
            { ...formR.native, payerOrEmployerName: "docB-p1-R-B", recipientName: "Unlisted B" },
          ],
        },
      ],
    });
    const flagged = ownerFindings(payload.needs_review);
    expect(flagged).toHaveLength(9);
    expect(flagged.map((entry) => [entry.pageNumber, entry.path, entry.pathDigest]).sort()).toEqual(
      [
        [1, "form1099Rs[0]", flagged[0]?.pathDigest],
        [1, "form1099Rs[1]", flagged[0]?.pathDigest],
        [1, "form1099Necs[0]", flagged[0]?.pathDigest],
        [1, "form1099Necs[1]", flagged[0]?.pathDigest],
        [1, "form1099Necs[2]", flagged[0]?.pathDigest],
        [2, "form1099Rs[0]", flagged[0]?.pathDigest],
        [2, "form1099Rs[1]", flagged[0]?.pathDigest],
        [1, "form1099Rs[0]", flagged[7]?.pathDigest],
        [1, "form1099Rs[1]", flagged[7]?.pathDigest],
      ].sort(),
    );
    expect(flagged[0]?.pathDigest).not.toBe(flagged[7]?.pathDigest);
    const warned = ownerFindings(payload.warnings);
    expect(warned).toHaveLength(4);
    expect(warned.filter((entry) => entry.pageNumber === 1 && entry.message?.startsWith("Form 1099-R"))).toHaveLength(2);
    expect(warned.filter((entry) => entry.pageNumber === 1 && entry.message?.startsWith("Form 1099-NEC"))).toHaveLength(1);
    expect(warned.filter((entry) => entry.pageNumber === 2 && entry.message?.startsWith("Form 1099-R"))).toHaveLength(1);
  });

  it("deduplicates owner warnings identically across staged batch fragments on the same page and separates pages", async () => {
    const formR = FORMS[0]!;
    const formNec = FORMS[1]!;
    const docId = `taxharness-pdf-v1:2:${"c".repeat(64)}`;
    for (const filingStatus of [undefined, "mfj"] as const) {
      const staged = createStagedSubmit({ root: makeTempDir() });
      const started = await staged.dispatch({
        action: "start",
        documentId: docId,
        taxYear: 2025,
        ...(filingStatus ? { filingStatus } : {}),
      });
      expect(started.isError).toBeUndefined();
      const token = String(JSON.parse(started.content[0]?.text ?? "{}").token ?? "");

      const frag0 = await staged.dispatch({
        action: "append",
        token,
        documents: [
          { documentId: docId, pageNumber: 1, fragmentIndex: 0, complete: false, [formR.key]: [{ ...formR.engine, payer: "Frag0-A" }] },
        ],
      });
      expect(frag0.isError).toBeUndefined();

      const frag1 = await staged.dispatch({
        action: "append",
        token,
        documents: [
          {
            documentId: docId,
            pageNumber: 1,
            fragmentIndex: 1,
            complete: true,
            [formR.key]: [
              { ...formR.engine, payer: "Frag1-B" },
              { ...formR.native, payerOrEmployerName: "Frag1-Native" },
            ],
            [formNec.key]: [{ ...formNec.engine, payer: "Nec-P1" }],
          },
          {
            documentId: docId,
            pageNumber: 2,
            [formR.key]: [
              { ...formR.engine, payer: "P2-A" },
              { ...formR.engine, payer: "P2-B" },
            ],
          },
        ],
      });
      expect(frag1.isError).toBeUndefined();

      const finalized = await staged.dispatch({ action: "finalize", token });
      expect(finalized.isError).toBeUndefined();
      const finalMeta = JSON.parse(finalized.content[0]?.text ?? "{}") as { reviewCount: number; warningCount: number };
      expect(finalMeta.reviewCount).toBe(6);
      expect(finalMeta.warningCount).toBe(3);
      let raw = "";
      let offset: number | null = 0;
      while (offset !== null) {
        const readRes = await staged.dispatch({ action: "read", token, offset });
        expect(readRes.isError).toBeUndefined();
        const page = JSON.parse(readRes.content[0]?.text ?? "{}") as { json: string; nextOffset: number | null };
        raw += page.json;
        offset = page.nextOffset;
      }
      const payload = JSON.parse(raw) as { needs_review: Finding[]; warnings: Finding[] };

      const flagged = ownerFindings(payload.needs_review);
      expect(flagged.map((entry) => [entry.pageNumber, entry.path]).sort()).toEqual(
        [
          [1, "form1099Rs[0]"],
          [1, "form1099Rs[1]"],
          [1, "form1099Rs[2]"],
          [1, "form1099Necs[0]"],
          [2, "form1099Rs[0]"],
          [2, "form1099Rs[1]"],
        ].sort(),
      );
      const warned = ownerFindings(payload.warnings);
      expect(warned).toHaveLength(3);
      expect(warned.filter((entry) => entry.pageNumber === 1 && entry.message?.startsWith("Form 1099-R"))).toHaveLength(1);
      expect(warned.filter((entry) => entry.pageNumber === 1 && entry.message?.startsWith("Form 1099-NEC"))).toHaveLength(1);
      expect(warned.filter((entry) => entry.pageNumber === 2 && entry.message?.startsWith("Form 1099-R"))).toHaveLength(1);
    }
  });

  it("advertises the owner-name, year and PDF page constraints callers rely on", () => {
    const ingest = LOCAL_INGEST_TOOL.inputSchema.properties as Record<string, Row>;
    const direct = LOCAL_SUBMIT_EXTRACTION_TOOL.inputSchema.properties as Record<string, Row>;
    const batch = direct.batch?.properties as Record<string, Row>;
    for (const properties of [ingest, direct, batch])
      for (const field of ["primaryNames", "spouseNames"])
        expect(properties[field]).toEqual({ type: ["string", "array"], maxLength: 8192, items: { type: "string" } });
    expect(ingest.taxYear).toEqual({ type: "integer", enum: [2022, 2023, 2024, 2025, 2026] });
    expect(ingest.pdfPages?.description).toContain("triage first for documentId");
  });
});
