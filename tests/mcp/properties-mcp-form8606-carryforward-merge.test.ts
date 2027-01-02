import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { mergeCarryforwardFields, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { type Form8606Input, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty } from "../helpers/property-harness.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-f8606-merge-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function parsePayload(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function makeSink(form8606: Partial<Form8606Input>, spouseForm8606?: Partial<Form8606Input>) {
  const sink = createStructuredIngestSink({
    taxYear: 2025,
    importWarnings: [],
    sources: new WeakMap(),
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });
  sink.carryforwardTaxInput.form8606 = form8606;
  if (spouseForm8606 !== undefined) sink.carryforwardTaxInput.spouseForm8606 = spouseForm8606;
  return sink;
}

const ALL_FIVE_FIELDS = [
  "nondeductibleBasisCents",
  "priorBasisCents",
  "yearEndTraditionalIraValueCents",
  "traditionalIraDistributionsCents",
  "rothConversionCents",
] as const;

describe("Form 8606 carryforward merge regressions", () => {
  it("rejects taxharness_ingest_files when raw base draft has negative prior basis and malformed current-year IRA fields", async () => {
    const dir = tempDir();
    const basePath = join(dir, "base.json");
    const carryforwardPath = join(dir, "carryforward.json");

    writeFileSync(
      basePath,
      JSON.stringify({
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        form8606: {
          priorBasisCents: -200_000,
          yearEndTraditionalIraValueCents: "100000",
          nondeductibleBasisCents: 700_000,
          rothConversionCents: 900_000,
        },
      }),
    );
    writeFileSync(
      carryforwardPath,
      JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024, traditionalIraBasisCarryforwardCents: 200_000 }),
    );

    const result = await dispatchLocalIngestFiles({
      baseInputPath: basePath,
      paths: [carryforwardPath],
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      includeInput: true,
    });
    expect(result.isError).toBe(true);
    const payload = parsePayload(result);
    expect(payload.error).toBe("Merged TaxReturnInput is invalid.");
    const issues = Array.isArray(payload.issues) ? payload.issues : [];
    const issuePaths = issues.map((issue) => (issue as { path?: string }).path);
    expect(issuePaths).toContain("form8606.priorBasisCents");
    expect(issuePaths).toContain("form8606.yearEndTraditionalIraValueCents");
  });

  it("preserves untouched malformed raw Form 8606 fields across primary and spouse MCP carryforward merges", () => {
    runProperty({
      name: "mergeStructuredIngest preserves invalid raw form8606 and spouseForm8606 fields",
      runs: 150,
      baseSeed: 0x8606_bad0,
      generate: (rng) => {
        const key = rng.bool(0.5) ? ("form8606" as const) : ("spouseForm8606" as const);
        const badValues: readonly unknown[] = [-200_000, -1, 12.5, "100000", "0", null, false];
        const invalidField = rng.pick(ALL_FIVE_FIELDS);
        const rawForm: Record<string, unknown> = { [invalidField]: rng.pick(badValues) };
        for (const field of ALL_FIVE_FIELDS) {
          if (field === invalidField) continue;
          const choice = rng.int(0, 3);
          if (choice === 0) rawForm[field] = rng.bool(0.5) ? 0 : rng.int(1, 900_000);
          else if (choice === 1) rawForm[field] = rng.pick(badValues);
        }
        const incomingForm: Partial<Form8606Input> = {};
        for (const field of ALL_FIVE_FIELDS) {
          if (rng.bool(0.7)) incomingForm[field] = rng.bool(0.3) ? 0 : rng.int(1, 900_000);
        }
        return { key, rawForm, incomingForm, invalidField };
      },
      check: ({ key, rawForm, incomingForm }) => {
        const sink = key === "form8606" ? makeSink(incomingForm) : makeSink({}, incomingForm);
        const base: Record<string, unknown> = {
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "TX",
          [key]: { ...rawForm },
        };
        const out = mergeStructuredIngest(base, sink, [], { taxYear: 2025, filingStatus: "mfj", state: "TX" });
        const parsed = TaxReturnInputSchema.safeParse(out.merged);
        expect(parsed.success).toBe(false);
        const mergedForm = out.merged[key] as Record<string, unknown>;
        for (const [field, rawVal] of Object.entries(rawForm)) {
          if (rawVal !== undefined && rawVal !== 0) {
            expect(mergedForm[field]).toEqual(rawVal);
          }
        }
      },
    });
  });

  it("preserves non-record raw Form 8606 values for validation instead of replacing them", () => {
    for (const key of ["form8606", "spouseForm8606"] as const) {
      for (const badForm of [null, "bad", 42, []] as const) {
        const sink = key === "form8606" ? makeSink({ priorBasisCents: 200_000 }) : makeSink({}, { priorBasisCents: 200_000 });
        const out = mergeStructuredIngest(
          { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX", [key]: badForm },
          sink,
          [],
          { taxYear: 2025, filingStatus: "mfj", state: "TX" },
        );
        expect(out.merged[key]).toEqual(badForm);
        expect(TaxReturnInputSchema.safeParse(out.merged).success).toBe(false);
      }
    }
  });

  it("preserves zero Form 8606 when destination has none and keeps Form 8606 calculation semantics", () => {
    const covered1099R = {
      id: "1099r-1",
      payer: "Acme Custodian",
      owner: "primary" as const,
      box1GrossDistributionCents: 500_000,
      box2aTaxableAmountCents: 200_000,
      box7DistributionCode: "7",
      iraSepSimple: true,
    };

    for (const key of ["form8606", "spouseForm8606"] as const) {
      const incoming = { priorBasisCents: 0 };
      const update = mergeCarryforwardFields({}, { [key]: incoming });
      expect(update[key]).toEqual({ priorBasisCents: 0 });
      expect(update[key]).not.toBe(incoming);
      expect(mergeCarryforwardFields(update, { [key]: incoming })).toEqual({});

      const draftMerged = mergeDraftBatch(
        {
          taxInput: { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX" },
          audit: [],
          importWarnings: [],
          totalCostUsd: 0,
        },
        {
          taxInput: { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX", [key]: incoming },
          audit: [],
          importWarnings: [],
          totalCostUsd: 0,
        },
      );
      expect(draftMerged.taxInput[key]).toEqual({ priorBasisCents: 0 });
      expect(draftMerged.carryforwardChanged).toBe(true);

      const uiMerged = mergeIngestBatch(
        {
          taxInput: { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX" },
          audit: [],
          importWarnings: [],
          totalCostUsd: 0,
        },
        {
          taxInput: { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX", [key]: incoming },
          files: [new File(["z"], "zero.json", { lastModified: 1 })],
        },
      );
      expect(uiMerged.taxInput[key]).toEqual({ priorBasisCents: 0 });

      const sink = key === "form8606" ? makeSink(incoming) : makeSink({}, incoming);
      const mcpMerged = mergeStructuredIngest({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX" }, sink, [], {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "TX",
      });
      expect(mcpMerged.merged[key]).toEqual({ priorBasisCents: 0 });
    }

    const withoutForm = calculateReturn(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "TX", form1099Rs: [covered1099R] }),
    );
    const mergedZero = mergeCarryforwardFields(
      { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "TX", form1099Rs: [covered1099R] },
      { form8606: { priorBasisCents: 0 } },
    );
    const withMergedZero = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "TX",
        form1099Rs: [covered1099R],
        ...mergedZero,
      }),
    );
    const directZero = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "TX",
        form1099Rs: [covered1099R],
        form8606: { priorBasisCents: 0 },
      }),
    );
    expect(withMergedZero.federal.form8606).toEqual(directZero.federal.form8606);
    expect(withMergedZero.federal.agiCents).toBe(directZero.federal.agiCents);
    expect(withMergedZero.federal.agiCents).toBe(500_000);
    expect(withoutForm.federal.agiCents).toBe(200_000);
  });

  it("preserves explicit zero subsets across all five Form 8606 fields when destination has no form", () => {
    runProperty({
      name: "mergeCarryforwardFields preserves defined zero Form 8606 fields when existing is undefined",
      runs: 120,
      baseSeed: 0x8606_0000,
      generate: (rng) => {
        const key = rng.bool(0.5) ? ("form8606" as const) : ("spouseForm8606" as const);
        const incoming: Partial<Form8606Input> = {};
        for (const field of ALL_FIVE_FIELDS) {
          if (rng.bool(0.5)) incoming[field] = 0;
        }
        return { key, incoming };
      },
      check: ({ key, incoming }) => {
        const update = mergeCarryforwardFields({}, { [key]: incoming });
        expect(update[key]).toEqual(incoming);
        expect(update[key]).not.toBe(incoming);
        expect(mergeCarryforwardFields(update, { [key]: incoming })).toEqual({});
      },
    });
  });
});
