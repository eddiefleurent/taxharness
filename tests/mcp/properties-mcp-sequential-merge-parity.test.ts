import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";

const dirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-seq-merge-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SubmitResponseSchema = z.object({
  draft: TaxReturnInputSchema,
  workspace: z.string().optional(),
  revision: z.number().optional(),
  appliedCount: z.number(),
  deduplicatedCount: z.number(),
  needs_review: z.array(z.object({ code: z.string(), message: z.string() })),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  documents: z.array(z.object({ pathDigest: z.string().nullable(), status: z.string() })),
});

function parseSubmit(result: McpToolCallResult) {
  expect(result.isError).toBeUndefined();
  return SubmitResponseSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

async function openWorkspace(root: string, workspace: string) {
  const opened = await dispatchWorkspaceTool(
    "taxharness_workspace_open",
    { workspace, taxYear: 2025, filingStatus: "mfj", state: "NC" },
    { root },
  );
  expect(opened.isError).toBeUndefined();
}

describe("sequential MCP workspace submissions delegated to shared return-merge core", () => {
  it("commits sequential W-2 submissions without explicit ids with unique disambiguated ids and appliedCount 1 each", async () => {
    const root = tempRoot();
    await openWorkspace(root, "seq-w2");

    const first = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-w2",
          documents: [
            {
              sourcePath: "/docs/w2-employer-a.pdf",
              formType: "w-2",
              record: {
                owner: "primary",
                employer: "Employer A",
                box1WagesCents: 8_000_000,
                box2FedWithheldCents: 1_200_000,
                box3SsWagesCents: 8_000_000,
                socialSecurityTaxWithheldCents: 496_000,
                box5MedicareWagesCents: 8_000_000,
                box6MedicareWithheldCents: 116_000,
              },
            },
          ],
        },
        { root },
      ),
    );
    expect(first.appliedCount).toBe(1);
    expect(first.revision).toBe(2);
    expect(first.documents[0]?.status).toBe("applied");
    expect(first.draft.w2s).toHaveLength(1);
    expect(first.draft.w2s[0]?.id).toBe("local-0-w2s-0");

    const second = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-w2",
          documents: [
            {
              sourcePath: "/docs/w2-employer-b.pdf",
              formType: "w-2",
              record: {
                owner: "primary",
                employer: "Employer B",
                box1WagesCents: 5_000_000,
                box2FedWithheldCents: 700_000,
                box3SsWagesCents: 5_000_000,
                socialSecurityTaxWithheldCents: 310_000,
                box5MedicareWagesCents: 5_000_000,
                box6MedicareWithheldCents: 72_500,
              },
            },
          ],
        },
        { root },
      ),
    );
    expect(second.appliedCount).toBe(1);
    expect(second.revision).toBe(3);
    expect(second.documents[0]?.status).toBe("applied");
    expect(second.draft.w2s).toHaveLength(2);
    expect(new Set(second.draft.w2s.map((w) => w.id)).size).toBe(2);
    expect(second.draft.w2s[0]?.id).toBe("local-0-w2s-0");
    expect(second.draft.w2s[1]?.id).toBe("local-0-w2s-0~2");

    const replay = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-w2",
          documents: [
            {
              sourcePath: "/docs/w2-employer-a.pdf",
              formType: "w-2",
              record: {
                owner: "primary",
                employer: "Employer A",
                box1WagesCents: 8_000_000,
                box2FedWithheldCents: 1_200_000,
                box3SsWagesCents: 8_000_000,
                socialSecurityTaxWithheldCents: 496_000,
                box5MedicareWagesCents: 8_000_000,
                box6MedicareWithheldCents: 116_000,
              },
            },
          ],
        },
        { root },
      ),
    );
    expect(replay.appliedCount).toBe(0);
    expect(replay.documents[0]?.status).toBe("duplicate");
    expect(replay.draft.w2s).toHaveLength(2);

    const calc = calculateReturn(second.draft);
    expect(calc.invariants).toEqual([]);
    expect(calc.federal.agiCents).toBe(13_000_000);
  });

  it("disambiguates sequential 1099, form1099Qs, native W-2, and capitalLots submissions without explicit ids", async () => {
    const root = tempRoot();
    await openWorkspace(root, "seq-multi-kinds");

    const call1 = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-multi-kinds",
          documents: [
            {
              w2s: [{ payerOrEmployerName: "Native Co 1", box1Wages: "40,000.00", box2FedWithheld: "4,000.00" }],
              form1099Ints: [{ payerOrEmployerName: "Bank One", box1Interest: "250.00" }],
              form1099Qs: [
                { payerName: "529 Plan A", box1GrossDistributionCents: 100_000, box2EarningsCents: 20_000, box3BasisCents: 80_000 },
              ],
              capitalLots: [
                {
                  payerOrEmployerName: "Broker A",
                  description: "10 sh AAA",
                  dateAcquired: "2024-01-10",
                  dateSold: "2025-02-01",
                  term: "long",
                  covered: true,
                  source: "1099-b",
                  proceeds: "1,000.00",
                  basis: "600.00",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(call1.appliedCount).toBe(4);
    expect(call1.revision).toBe(2);

    const call2 = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-multi-kinds",
          documents: [
            {
              w2s: [{ payerOrEmployerName: "Native Co 2", box1Wages: "55,000.00", box2FedWithheld: "6,000.00" }],
              form1099Ints: [{ payerOrEmployerName: "Bank Two", box1Interest: "450.00" }],
              form1099Qs: [
                { payerName: "529 Plan B", box1GrossDistributionCents: 200_000, box2EarningsCents: 50_000, box3BasisCents: 150_000 },
              ],
              capitalLots: [
                {
                  payerOrEmployerName: "Broker B",
                  description: "20 sh BBB",
                  dateAcquired: "2024-03-15",
                  dateSold: "2025-04-20",
                  term: "long",
                  covered: true,
                  source: "1099-b",
                  proceeds: "2,000.00",
                  basis: "1,200.00",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(call2.appliedCount).toBe(4);
    expect(call2.revision).toBe(3);
    expect(call2.draft.w2s).toHaveLength(2);
    expect(call2.draft.form1099Ints).toHaveLength(2);
    expect(call2.draft.form1099Qs).toHaveLength(2);
    expect(call2.draft.capitalLots).toHaveLength(2);
    expect(new Set(call2.draft.w2s.map((r) => r.id)).size).toBe(2);
    expect(new Set(call2.draft.form1099Ints.map((r) => r.id)).size).toBe(2);
    expect(new Set(call2.draft.form1099Qs.map((r) => r.id)).size).toBe(2);
    expect(new Set(call2.draft.capitalLots.map((r) => r.id)).size).toBe(2);
  });

  it("sums sequential distinct Form 1098 files into scheduleA without double-counting skipped W-2 state tax or replays", async () => {
    const root = tempRoot();
    await openWorkspace(root, "seq-1098");

    const w2Doc = {
      sourcePath: "/docs/w2-primary.pdf",
      w2s: [
        {
          payerOrEmployerName: "Acme Corp",
          box1Wages: "120,000.00",
          box2FedWithheld: "18,000.00",
          states: [{ box15State: "NC", box16StateWages: "120,000.00", box17StateWithheld: "5,000.00" }],
        },
      ],
    };
    const lenderADoc = {
      sourcePath: "/docs/1098-lender-a.pdf",
      form1098s: [
        {
          payerOrEmployerName: "Lender A",
          box1MortgageInterest: "10,000.00",
          box2OutstandingPrincipal: "300,000.00",
          box5MortgageInsurancePremiums: "1,200.00",
          propertyTax: "2,000.00",
        },
      ],
    };
    const lenderBDoc = {
      sourcePath: "/docs/1098-lender-b.pdf",
      form1098s: [
        {
          payerOrEmployerName: "Lender B",
          box1MortgageInterest: "4,000.00",
          box2OutstandingPrincipal: "200,000.00",
          box5MortgageInsurancePremiums: "600.00",
          propertyTax: "1,500.00",
        },
      ],
    };

    const first = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "seq-1098", documents: [w2Doc, lenderADoc] }, { root }));
    expect(first.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
    expect(first.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);
    expect(first.draft.scheduleA?.mortgageAverageBalanceCents).toBe(30_000_000);
    expect(first.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(120_000);
    expect(first.draft.scheduleA?.stateAndLocalTaxesCents).toBe(500_000);

    const second = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "seq-1098", documents: [w2Doc, lenderBDoc] }, { root }));
    expect(second.needs_review).toEqual([]);
    expect(second.draft.scheduleA?.mortgageInterestCents).toBe(1_400_000);
    expect(second.draft.scheduleA?.realEstateTaxesCents).toBe(350_000);
    expect(second.draft.scheduleA?.mortgageAverageBalanceCents).toBe(50_000_000);
    expect(second.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(180_000);
    expect(second.draft.scheduleA?.stateAndLocalTaxesCents).toBe(500_000);

    const uiFirst = mergeIngestBatch(
      { taxInput: { taxYear: 2025, filingStatus: "mfj", state: "NC" }, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: first.draft, files: [new File(["a"], "1098-lender-a.pdf")] },
    );
    const uiSecond = mergeIngestBatch(uiFirst, {
      taxInput: {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "NC",
        w2s: first.draft.w2s,
        scheduleA: {
          stateAndLocalTaxesCents: 500_000,
          mortgageInterestCents: 400_000,
          realEstateTaxesCents: 150_000,
          mortgageAverageBalanceCents: 20_000_000,
          mortgageInsurancePremiumsCents: 60_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      },
      files: [new File(["b"], "1098-lender-b.pdf")],
    });
    const uiParsed = TaxReturnInputSchema.parse(uiSecond.taxInput);
    expect(second.draft.scheduleA).toEqual(uiParsed.scheduleA);

    const replay = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "seq-1098", documents: [lenderADoc] }, { root }));
    expect(replay.appliedCount).toBe(0);
    expect(replay.needs_review).toEqual([]);
    expect(replay.documents[0]?.status).toBe("duplicate");
    expect(replay.draft.scheduleA).toEqual(second.draft.scheduleA);
  });

  it("merges sequential distinct Form 1095-A overlapping months with distinctFiles=true and skips replays", async () => {
    const root = tempRoot();
    await openWorkspace(root, "seq-1095a");

    const policy1 = {
      documentId: "taxharness-pdf-v1:1:1111111111111111111111111111111111111111111111111111111111111111",
      pageNumber: 1,
      form1095As: [
        {
          months: [
            { month: 1, enrollmentPremium: "500.00", slcsp: "600.00", aptc: "200.00" },
            { month: 2, enrollmentPremium: "500.00", slcsp: "600.00", aptc: "200.00" },
          ],
        },
      ],
    };
    const policy2 = {
      documentId: "taxharness-pdf-v1:1:2222222222222222222222222222222222222222222222222222222222222222",
      pageNumber: 1,
      form1095As: [
        {
          months: [
            { month: 1, enrollmentPremium: "400.00", slcsp: "600.00", aptc: "150.00" },
            { month: 2, enrollmentPremium: "400.00", slcsp: "600.00", aptc: "150.00" },
          ],
        },
      ],
    };

    const first = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "seq-1095a", documents: [policy1] }, { root }));
    expect(first.appliedCount).toBe(1);
    expect(first.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 20_000 });

    const second = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "seq-1095a", documents: [policy2] }, { root }));
    expect(second.appliedCount).toBe(1);
    expect(second.documents[0]?.status).toBe("applied");
    expect(second.needs_review).toEqual([]);
    expect(second.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 90_000, slcspCents: 60_000, aptcCents: 35_000 });
    expect(second.draft.form8962?.months?.[1]).toEqual({ enrollmentPremiumsCents: 90_000, slcspCents: 60_000, aptcCents: 35_000 });
    expect(second.warnings.some((w) => w.message.includes("Form 1095-A policies overlap in month(s) 1, 2"))).toBe(true);

    const coreFirst = mergeDraftBatch(
      { taxInput: { taxYear: 2025, filingStatus: "mfj", state: "NC" }, audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: first.draft, fileKeys: ["policy-1"] },
    );
    const coreSecond = mergeDraftBatch(
      {
        taxInput: coreFirst.taxInput,
        audit: coreFirst.audit,
        fileKeys: coreFirst.fileKeys,
        importWarnings: coreFirst.importWarnings,
        totalCostUsd: coreFirst.totalCostUsd,
      },
      {
        taxInput: {
          taxYear: 2025,
          form8962: {
            familySize: 2,
            months: Array.from({ length: 12 }, (_, i) =>
              i < 2
                ? { enrollmentPremiumsCents: 40_000, slcspCents: 60_000, aptcCents: 15_000 }
                : { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
            ),
          },
        },
        fileKeys: ["policy-2"],
      },
    );
    expect(second.draft.form8962).toEqual(coreSecond.taxInput.form8962);
    expect(coreSecond.importWarnings.some((w) => w.message.includes("Form 1095-A policies overlap in month(s) 1, 2"))).toBe(true);

    const replay = parseSubmit(await dispatchLocalSubmitExtraction({ workspace: "seq-1095a", documents: [policy1] }, { root }));
    expect(replay.appliedCount).toBe(0);
    expect(replay.documents[0]?.status).toBe("duplicate");
    expect(replay.needs_review).toEqual([]);
    expect(replay.draft.form8962).toEqual(second.draft.form8962);
  });

  it("strips standard extraction metadata from form1099Qs while rejecting unknown keys", async () => {
    const root = tempRoot();
    await openWorkspace(root, "seq-1099q-meta");

    const accepted = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-1099q-meta",
          documents: [
            {
              sourcePath: "/docs/1099q-valid.pdf",
              form1099Qs: [
                {
                  payerName: "529 Plan C",
                  box1GrossDistributionCents: 150_000,
                  box2EarningsCents: 30_000,
                  box3BasisCents: 120_000,
                  accountLast4: "4321",
                  copyLabel: "Copy B",
                  ownerHint: "primary",
                  corrected: true,
                  isSummary: false,
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(accepted.appliedCount).toBe(1);
    expect(accepted.needs_review).toEqual([]);
    expect(accepted.draft.form1099Qs).toHaveLength(1);
    expect(accepted.draft.form1099Qs[0]?.payerName).toBe("529 Plan C");

    const rejected = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-1099q-meta",
          documents: [
            {
              sourcePath: "/docs/1099q-unknown-key.pdf",
              form1099Qs: [
                {
                  payer: "Obsolete Payer Key",
                  box1GrossDistributionCents: 100_000,
                  box2EarningsCents: 20_000,
                  box3BasisCents: 80_000,
                  accountLast4: "9876",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(rejected.appliedCount).toBe(0);
    expect(rejected.needs_review.some((f) => f.code === "schema_validation")).toBe(true);
    expect(rejected.draft.form1099Qs).toHaveLength(1);
  });

  it("validates native form3921s and form3922s strictly while allowing RecordIdentityShape metadata", async () => {
    const root = tempRoot();
    await openWorkspace(root, "seq-3921-3922-strict");

    const valid3921 = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-3921-3922-strict",
          documents: [
            {
              sourcePath: "/docs/3921-valid.pdf",
              form3921s: [
                {
                  payerOrEmployerName: "Acme Corp",
                  accountLast4: "1234",
                  copyLabel: "Copy B",
                  ownerHint: "primary",
                  corrected: false,
                  dateGranted: "2022-01-15",
                  dateExercised: "2025-03-10",
                  exercisePricePerShare: "10.00",
                  fmvPerShareAtExercise: "25.00",
                  sharesTransferred: "100",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(valid3921.appliedCount).toBe(1);
    expect(valid3921.needs_review).toEqual([]);
    expect(valid3921.draft.isoBargainElementCents).toBe(150_000);

    const bogus3921 = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-3921-3922-strict",
          documents: [
            {
              sourcePath: "/docs/3921-bogus.pdf",
              form3921s: [
                {
                  payerOrEmployerName: "Acme Corp",
                  dateGranted: "2022-01-15",
                  dateExercised: "2025-03-10",
                  exercisePricePerShare: "10.00",
                  fmvPerShareAtExercise: "25.00",
                  sharesTransferred: "100",
                  bogusTypoField: "unexpected",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(bogus3921.appliedCount).toBe(0);
    expect(bogus3921.needs_review.some((f) => f.code === "schema_validation")).toBe(true);

    const valid3922 = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-3921-3922-strict",
          documents: [
            {
              sourcePath: "/docs/3922-valid.pdf",
              form3922s: [
                {
                  payerOrEmployerName: "Acme Corp",
                  accountLast4: "5678",
                  ownerHint: "primary",
                  fmvAtGrant: "10.00",
                  fmvAtPurchase: "12.00",
                  purchasePricePerShare: "8.50",
                  sharesTransferred: "50",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(valid3922.appliedCount).toBe(0);
    expect(valid3922.needs_review.some((f) => f.code === "unsupported_form")).toBe(true);
    expect(valid3922.needs_review.some((f) => f.code === "schema_validation")).toBe(false);

    const bogus3922 = parseSubmit(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "seq-3921-3922-strict",
          documents: [
            {
              sourcePath: "/docs/3922-bogus.pdf",
              form3922s: [
                {
                  payerOrEmployerName: "Acme Corp",
                  fmvAtGrant: "10.00",
                  fmvAtPurchase: "12.00",
                  purchasePricePerShare: "8.50",
                  sharesTransferred: "50",
                  bogusTypoField: "unexpected",
                },
              ],
            },
          ],
        },
        { root },
      ),
    );
    expect(bogus3922.appliedCount).toBe(0);
    expect(bogus3922.needs_review.some((f) => f.code === "schema_validation")).toBe(true);
  });
});

it("matches implicit self-employment income to the spouse who owns Schedule C", () => {
  const row = { id: "original", payer: "Example", subjectToSeTax: true, box3OtherIncomeCents: 12000 };
  const merged = mergeDraftBatch(
    { taxInput: { taxYear: 2025, scheduleCOwner: "spouse", form1099Miscs: [row] }, audit: [], importWarnings: [], totalCostUsd: 0 },
    {
      taxInput: {
        taxYear: 2025,
        form1099Miscs: [
          { ...row, id: "repeat", owner: "spouse" },
          { ...row, id: "distinct", owner: "primary" },
        ],
      },
    },
  );
  expect(merged.taxInput.form1099Miscs?.map((record) => record.id)).toEqual(["original", "distinct"]);
});
