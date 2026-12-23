import { describe, expect, it } from "vitest";
import { ExtractedForm1099SaSchema, toEngine1099Sa } from "../../src/ai/index.js";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import { diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { FORM_8889_FIELDS, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import { dedupeInfoReturnRecords } from "../../src/pipeline/dedupe-info-returns.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { ownerForRecipient } from "../../src/pipeline/owner.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type IngestBatch, mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { parse1040Names } from "../helpers/parse-1040-names.js";

const va1040Text = [
  "Your first name and middle initial Last name Your social security number",
  "Married Withholdingtest 900-45-6789",
  "If joint return, spouse’s first name and middle initial Last name Spouse’s social security number",
  "Spouse Alongfortheride 900-45-6789",
  "Home address (number and street)",
].join("\n");

function nativePage(body: Record<string, unknown>) {
  return parseNativeTranscription(JSON.stringify({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...body })).page;
}

function wagesOnly(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
  };
}

describe("Form 1099-SA extraction", () => {
  it("validates the extracted schema and maps distribution codes onto Form 8889 fields", () => {
    const base = {
      id: "sa-1",
      payerName: "HSA Bank",
      owner: "primary" as const,
      box1GrossDistributionCents: 100_000,
      box2EarningsOnExcessCents: 1_000,
    };
    const normal = toEngine1099Sa(ExtractedForm1099SaSchema.parse({ ...base, distributionCode: "1", accountType: "hsa" }));
    expect(normal).toMatchObject({
      box1GrossDistributionCents: 100_000,
      box2EarningsOnExcessCents: 1_000,
      timelyExcessContributionWithdrawalCents: 0,
      additionalTaxException: false,
      distributionCode: "1",
      accountType: "hsa",
    });
    const excess = toEngine1099Sa(ExtractedForm1099SaSchema.parse({ ...base, distributionCode: "2" }));
    expect(excess.timelyExcessContributionWithdrawalCents).toBe(99_000);
    expect(excess.box2EarningsOnExcessCents).toBe(1_000);
    expect(
      toEngine1099Sa(ExtractedForm1099SaSchema.parse({ ...base, box2EarningsOnExcessCents: 150_000, distributionCode: "2" }))
        .timelyExcessContributionWithdrawalCents,
    ).toBe(0);
    const death = toEngine1099Sa(ExtractedForm1099SaSchema.parse({ ...base, distributionCode: "4", box4FmvOnDateOfDeathCents: 85_500 }));
    expect(death.additionalTaxException).toBe(true);
    expect(death.box4FmvOnDateOfDeathCents).toBe(85_500);
    expect(() => ExtractedForm1099SaSchema.parse({ ...base, distributionCode: "9" })).toThrow();
  });

  it("flows a native 1099-SA page into form1099SAs with spouse owner matching", () => {
    const hints = parse1040Names(va1040Text);
    const page = nativePage({
      formTypes: ["1099-SA"],
      form1099SAs: [
        {
          payerOrEmployerName: "HSA Bank",
          recipientName: "Spouse Alongfortheride",
          box1GrossDistribution: "855.00",
          box3DistributionCode: "4",
          box4FmvOnDateOfDeath: "855.00",
          box5AccountType: "hsa",
        },
      ],
    });
    const batches = nativePageRecords(page, "doc-0-0", hints, "mfj");
    const sa = batches.find((batch) => batch.kind === "1099_sa");
    expect(sa?.records).toEqual([
      expect.objectContaining({
        payerName: "HSA Bank",
        owner: "spouse",
        box1GrossDistributionCents: 85_500,
        distributionCode: "4",
        box4FmvOnDateOfDeathCents: 85_500,
        accountType: "hsa",
        additionalTaxException: true,
      }),
    ]);
  });

  it("disputes dual reads that disagree on printed 1099-SA amounts and agrees on equal amounts", () => {
    const wire = (box2: string) =>
      JSON.stringify({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        form1099SAs: [
          { payerOrEmployerName: "Bank", box1GrossDistribution: "1500.00", box2EarningsOnExcess: box2, box3DistributionCode: "1" },
        ],
      });
    const a = parseNativeTranscription(wire("0.00")).page;
    const same = parseNativeTranscription(wire("$0.00")).page;
    const different = parseNativeTranscription(wire("0.01")).page;
    expect(diffNativePages(a, same)).toEqual([]);
    expect(diffNativePages(a, different)).toContain("form1099SAs (printed amounts)");
  });

  it("deduplicates identical 1099-SA records but keeps different distribution codes", () => {
    const first = toEngine1099Sa(
      ExtractedForm1099SaSchema.parse({
        id: "sa-1",
        payerName: "Bank",
        owner: "primary",
        box1GrossDistributionCents: 10_000,
        distributionCode: "1",
      }),
    );
    const duplicate = { ...first, id: "sa-2" };
    const otherCode = toEngine1099Sa(
      ExtractedForm1099SaSchema.parse({
        id: "sa-3",
        payerName: "Bank",
        owner: "primary",
        box1GrossDistributionCents: 10_000,
        distributionCode: "2",
      }),
    );
    const deduped = dedupeInfoReturnRecords({ form1099SAs: [first, duplicate, otherCode] });
    expect(deduped.form1099SAs).toHaveLength(2);
    expect(deduped.duplicatesDropped).toBe(1);
  });

  it("preserves form1099SAs on document-append merge and skips exact repeats", () => {
    const batch: IngestBatch = {
      taxInput: {
        taxYear: 2025,
        form1099SAs: [{ id: "sa-1", payerName: "Bank", owner: "primary", box1GrossDistributionCents: 100_000 }],
      } as TaxReturnInputDraft,
      records: { form1099SAs: { 0: { uploadIndex: 0, physicalPage: 1 } } } as unknown as IngestBatch["records"],
    };
    const merged = mergeIngestBatch({ taxInput: { taxYear: 2025 }, audit: [], importWarnings: [], totalCostUsd: 0 }, batch);
    expect(merged.taxInput.form1099SAs?.map((record) => record.id)).toEqual(["sa-1"]);
    expect(merged.importSources?.records?.form1099SAs?.[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    const again = mergeIngestBatch({ ...merged, taxInput: merged.taxInput }, batch);
    expect(again.stats.recordsAdded).toBe(0);
    expect(again.stats.duplicatesSkipped).toBe(1);
    expect(again.taxInput.form1099SAs).toHaveLength(1);
  });

  it("taxes a normal distribution, excludes a timely excess withdrawal, and waives the additional tax for code 4", () => {
    const engine = (code: "1" | "2" | "4") =>
      toEngine1099Sa(
        ExtractedForm1099SaSchema.parse({
          id: `sa-${code}`,
          payerName: "Bank",
          owner: "primary",
          box1GrossDistributionCents: 100_000,
          box2EarningsOnExcessCents: 500,
          distributionCode: code,
        }),
      );
    const run = (code: "1" | "2" | "4") => calculateReturn(TaxReturnInputSchema.parse({ ...wagesOnly(), form1099SAs: [engine(code)] }));
    expect(run("1").invariants).toEqual([]);
    expect(run("1").federal.hsa?.primary.taxableDistributionCents).toBe(99_500);
    expect(run("1").federal.hsa?.primary.distributionAdditionalTaxCents).toBe(19_900);
    expect(run("2").federal.hsa?.primary.taxableDistributionCents).toBe(0);
    expect(run("2").federal.hsa?.primary.earningsOnExcessCents).toBe(500);
    expect(run("4").federal.hsa?.primary.taxableDistributionCents).toBe(99_500);
    expect(run("4").federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
  });

  it("waives the 20% additional tax for disability code 3 and excludes death code 6 distributions", () => {
    const runCode = (code: "3" | "6") =>
      calculateReturn(
        TaxReturnInputSchema.parse({
          ...wagesOnly(),
          hsa: { coverage: "self", eligibleMonths: 12 },
          form1099SAs: [
            toEngine1099Sa(
              ExtractedForm1099SaSchema.parse({
                id: `sa-${code}`,
                payerName: "Bank",
                owner: "primary",
                box1GrossDistributionCents: 100_000,
                distributionCode: code,
              }),
            ),
          ],
        }),
      );
    const disability = runCode("3");
    expect(disability.invariants).toEqual([]);
    expect(disability.federal.hsa?.primary.taxableDistributionCents).toBe(100_000);
    expect(disability.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
    expect(disability.federal.hsa?.additionalTaxesCents).toBe(0);
    const deathAfter = runCode("6");
    expect(deathAfter.invariants).toEqual([]);
    expect(deathAfter.federal.hsa?.primary.grossDistributionCents).toBe(0);
    expect(deathAfter.federal.hsa?.primary.taxableDistributionCents).toBe(0);
    expect(deathAfter.federal.hsa?.primary.distributionAdditionalTaxCents).toBe(0);
    expect(deathAfter.federal.hsa?.additionalTaxesCents).toBe(0);
    expect(deathAfter.warnings.map((warning) => warning.code)).toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
  });

  it("excludes Archer MSA and MA MSA distributions from Form 8889 and warns to use Form 8853", () => {
    for (const accountType of ["archerMsa", "maMsa"] as const) {
      const input = TaxReturnInputSchema.parse({
        ...wagesOnly(),
        hsa: { coverage: "self", eligibleMonths: 12 },
        form1099SAs: [
          toEngine1099Sa(
            ExtractedForm1099SaSchema.parse({
              id: `sa-${accountType}`,
              payerName: "Bank",
              owner: "primary",
              box1GrossDistributionCents: 100_000,
              distributionCode: "1",
              accountType,
            }),
          ),
        ],
      });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.hsa?.primary.grossDistributionCents ?? 0).toBe(0);
      expect(result.federal.hsa?.primary.taxableDistributionCents ?? 0).toBe(0);
      expect(result.federal.hsa?.primary.distributionAdditionalTaxCents ?? 0).toBe(0);
      expect(result.federal.hsa?.taxableIncomeCents ?? 0).toBe(0);
      expect(result.federal.hsa?.additionalTaxesCents ?? 0).toBe(0);
      expect(result.warnings.map((warning) => warning.code)).toContain("FORM_1099SA_MSA_FORM_8853_REVIEW");
      const mapped = mapForm8889Fields(input, result);
      expect(mapped.text[FORM_8889_FIELDS.line14aDistributions]).toBeUndefined();
      expect(mapped.text[FORM_8889_FIELDS.line16TaxableDistributions]).toBeUndefined();
      expect(mapped.text[FORM_8889_FIELDS.line17bAdditionalTax]).toBeUndefined();
    }
  });

  it("warns for death distributions and Box 4 FMV without putting the warning in invariants", () => {
    const runVariant = (extra: Record<string, unknown>) =>
      calculateReturn(
        TaxReturnInputSchema.parse({
          ...wagesOnly(),
          form1099SAs: [
            toEngine1099Sa(
              ExtractedForm1099SaSchema.parse({
                id: "sa-death",
                payerName: "Bank",
                owner: "primary",
                box1GrossDistributionCents: 100_000,
                ...extra,
              }),
            ),
          ],
        }),
      );
    for (const extra of [
      { distributionCode: "4" },
      { distributionCode: "6" },
      { distributionCode: "1", box4FmvOnDateOfDeathCents: 85_500 },
    ] as const) {
      const result = runVariant(extra);
      expect(result.invariants).toEqual([]);
      expect(result.warnings.map((warning) => warning.code)).toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
    }
    const normal = runVariant({ distributionCode: "1" });
    expect(normal.warnings.map((warning) => warning.code)).not.toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
  });

  it("suppresses MSA and death warnings for spouse-owned 1099-SAs on nonjoint returns", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        w2s: [{ id: "w2-1", employer: "Acme", owner: "primary", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
        form1099SAs: [
          {
            owner: "spouse",
            box1GrossDistributionCents: 100_000,
            distributionCode: "4",
            box4FmvOnDateOfDeathCents: 100_000,
            accountType: "archerMsa",
          },
        ],
      }),
    );
    expect(result.invariants).toEqual([]);
    const codes = result.warnings.map((warning) => warning.code);
    expect(codes).not.toContain("FORM_1099SA_MSA_FORM_8853_REVIEW");
    expect(codes).not.toContain("FORM_1099SA_DEATH_DISTRIBUTION_REVIEW");
  });
});

describe("va-005 household owner matching", () => {
  it("parses a spouse whose first name is the literal word Spouse from 1040 text", () => {
    expect(parse1040Names(va1040Text)).toEqual({ primaryNames: ["Married Withholdingtest"], spouseNames: ["Spouse Alongfortheride"] });
  });

  it("skips pure label lines while still parsing the spouse name", () => {
    const text = [
      "Your first name and middle initial Last name Your social security number",
      "Primary Person",
      "If joint return, spouse’s first name and middle initial Last name Spouse’s social security number",
      "Your social security number",
      "If a joint return",
      "Spouse Alongfortheride",
    ].join("\n");
    expect(parse1040Names(text).spouseNames).toEqual(["Spouse Alongfortheride"]);
    expect(parse1040Names(text).primaryNames).toEqual(["Primary Person"]);
  });

  it("matches comma-formatted reversed names but not unpunctuated reversed names", () => {
    const spouseHints = { spouseNames: ["Spouse Alongfortheride"] };
    expect(ownerForRecipient("Alongfortheride, Spouse Marie", spouseHints, undefined)).toEqual({ owner: "spouse", uncertain: false });
    expect(ownerForRecipient("Alongfortheride, Spouse", spouseHints, undefined)).toEqual({ owner: "spouse", uncertain: false });
    const primaryHints = { primaryNames: ["Jordan Taylor"] };
    expect(ownerForRecipient("Taylor, Jordan", primaryHints, undefined)).toEqual({ owner: "primary", uncertain: false });
    expect(ownerForRecipient("Taylor Jordan", primaryHints, undefined).uncertain).toBe(true);
  });

  it("attributes the spouse W-2 and spouse 1099-MISC/1099-K recipients to the spouse", () => {
    const hints = parse1040Names(va1040Text);
    expect(ownerForRecipient("Spouse Alongfortheride", hints, undefined)).toEqual({ owner: "spouse", uncertain: false });
    expect(ownerForRecipient("Alongfortheride, Spouse", hints, undefined)).toEqual({ owner: "spouse", uncertain: false });
    const page = nativePage({
      w2s: [{ payerOrEmployerName: "Twenty dollars", employeeName: "Spouse Alongfortheride", box1Wages: "20.00", box2FedWithheld: "0.00" }],
      form1099Miscs: [{ payerOrEmployerName: "Mikes eighty dollar spouse", recipientName: "Spouse Alongfortheride", box1Rents: "80.00" }],
      form1099Ks: [
        { payerOrEmployerName: "Kay seventy dollar spouse", recipientName: "Spouse Alongfortheride", box1aGrossAmount: "70.00" },
      ],
    });
    const batches = nativePageRecords(page, "doc-0-0", hints, "mfj");
    const w2 = batches.find((batch) => batch.kind === "w2")?.records[0];
    expect(w2).toMatchObject({ owner: "spouse", ownerUncertain: false });
    expect(batches.find((batch) => batch.kind === "1099_misc")?.records[0]).toMatchObject({ owner: "spouse" });
    expect(batches.find((batch) => batch.kind === "1099_k")?.records[0]).toMatchObject({ owner: "spouse" });
  });
});
