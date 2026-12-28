import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LOCAL_INGEST_TOOL } from "../../src/mcp/ingest/definition.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "../../src/mcp/submit/definition.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

type Row = Record<string, unknown>;
type Finding = { code: string; path?: string; pageNumber?: number };

const PRIMARY = "Jordan Primary";
const SPOUSE = "Alex Spouse";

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

  it("advertises the owner-name, year and PDF page constraints callers rely on", () => {
    const ingest = LOCAL_INGEST_TOOL.inputSchema.properties as Record<string, Row>;
    const direct = LOCAL_SUBMIT_EXTRACTION_TOOL.inputSchema.properties as Record<string, Row>;
    const batch = direct.batch?.properties as Record<string, Row>;
    for (const properties of [ingest, direct, batch])
      for (const field of ["primaryNames", "spouseNames"])
        expect(properties[field]).toEqual({ type: ["string", "array"], maxLength: 8192, items: { type: "string" } });
    expect(ingest.taxYear).toEqual({ type: "integer", enum: [2022, 2023, 2024, 2025, 2026] });
    expect(ingest.pdfPages?.description).toBe("PDF triage/read/render");
  });
});
