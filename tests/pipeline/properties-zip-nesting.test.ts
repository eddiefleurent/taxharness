import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createZipBudget, unpackZipRecursive, ZipSafetyError } from "../../src/parsers/index.js";
import { makeZip } from "../helpers/import-fixtures.js";

const SAMPLE_CSV = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n1 sh AAPL,01/15/2024,06/15/2025,200.00,150.00\n";

const safeStem = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,10}$/);
const unsupportedExt = fc.constantFrom(".png", ".jpg", ".jpeg", ".webp", ".docx", ".heic", ".bin");

describe("Property: recursive ZIP unpacking and skip warning completeness", () => {
  it("Property: every non-metadata unsupported entry produces a skip warning and metadata entries produce zero warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(safeStem, unsupportedExt), { minLength: 1, maxLength: 5, selector: ([stem, ext]) => `${stem}${ext}` }),
        fc.uniqueArray(safeStem, { minLength: 0, maxLength: 3 }),
        fc.boolean(),
        async (unsupportedSpecs, dotStems, nestInSubArchive) => {
          const unsupportedNames = unsupportedSpecs.map(([stem, ext]) => `${stem}${ext}`);
          const metadataEntries = [
            ...dotStems.map((stem) => ({ name: `.${stem}`, content: "dotfile", method: 0 as const })),
            { name: "__MACOSX/._trades.csv", content: "macos", method: 0 as const },
            { name: "folder/", content: "", method: 0 as const },
          ];
          const unsupportedEntries = unsupportedNames.map((name) => ({ name, content: "raw-bytes", method: 0 as const }));
          const archive = nestInSubArchive
            ? makeZip([
                { name: "trades.csv", content: SAMPLE_CSV, method: 0 },
                ...metadataEntries,
                { name: "nested.zip", content: makeZip(unsupportedEntries), method: 0 },
              ])
            : makeZip([{ name: "trades.csv", content: SAMPLE_CSV, method: 0 }, ...metadataEntries, ...unsupportedEntries]);

          const unpacked = await unpackZipRecursive(archive, "bundle.zip", createZipBudget());
          expect(unpacked.files.map((f) => f.filename)).toEqual(["trades.csv"]);
          expect(unpacked.warnings).toHaveLength(unsupportedNames.length);
          for (const name of unsupportedNames) {
            const expectedPath = nestInSubArchive ? `bundle.zip/nested.zip/${name}` : `bundle.zip/${name}`;
            expect(unpacked.warnings.some((w) => w.filename === expectedPath)).toBe(true);
          }
          expect(unpacked.warnings.some((w) => w.filename.includes("__MACOSX") || /\/\./.test(w.filename))).toBe(false);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("Property: nested archives deeper than depth 2 always emit a nesting-limit warning and never expand deeper files", async () => {
    await fc.assert(
      fc.asyncProperty(safeStem, safeStem, async (innerName, leafName) => {
        const level3 = makeZip([{ name: `${leafName}.csv`, content: SAMPLE_CSV, method: 0 }]);
        const level2 = makeZip([
          { name: "ok-depth2.csv", content: SAMPLE_CSV, method: 0 },
          { name: `${innerName}.zip`, content: level3, method: 0 },
        ]);
        const level1 = makeZip([{ name: "l2.zip", content: level2, method: 0 }]);
        const outer = makeZip([{ name: "l1.zip", content: level1, method: 0 }]);

        const unpacked = await unpackZipRecursive(outer, "root.zip", createZipBudget());
        expect(unpacked.files.map((f) => f.filename)).toEqual(["l1.zip/l2.zip/ok-depth2.csv"]);
        expect(unpacked.warnings).toHaveLength(1);
        expect(unpacked.warnings[0]?.filename).toBe(`root.zip/l1.zip/l2.zip/${innerName}.zip`);
        expect(unpacked.warnings[0]?.message).toMatch(/nesting depth of 2/i);
      }),
      { numRuns: 25 },
    );
  });

  it("Property: shared ZipBudget entry cap fails closed across outer and nested ZIP levels", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 6 }), fc.integer({ min: 2, max: 6 }), async (outerCount, innerCount) => {
        const inner = makeZip(
          Array.from({ length: innerCount }, (_, i) => ({ name: `in-${i}.csv`, content: SAMPLE_CSV, method: 0 as const })),
        );
        const outer = makeZip([
          ...Array.from({ length: outerCount }, (_, i) => ({ name: `out-${i}.csv`, content: SAMPLE_CSV, method: 0 as const })),
          { name: "inner.zip", content: inner, method: 0 },
        ]);
        const totalEntries = outerCount + 1 + innerCount;

        const exactBudget = createZipBudget(totalEntries, 10 * 1024 * 1024);
        const ok = await unpackZipRecursive(outer, "exact.zip", exactBudget);
        expect(ok.files).toHaveLength(outerCount + innerCount);

        const tightBudget = createZipBudget(totalEntries - 1, 10 * 1024 * 1024);
        await expect(unpackZipRecursive(outer, "tight.zip", tightBudget)).rejects.toBeInstanceOf(ZipSafetyError);
      }),
      { numRuns: 20 },
    );
  });
  it("applies the default entry cap cumulatively across nesting levels when no budget is supplied", async () => {
    const inner = makeZip(Array.from({ length: 120 }, (_, i) => ({ name: `in-${i}.csv`, content: SAMPLE_CSV, method: 0 as const })));
    const outer = makeZip([
      ...Array.from({ length: 120 }, (_, i) => ({ name: `out-${i}.csv`, content: SAMPLE_CSV, method: 0 as const })),
      { name: "inner.zip", content: inner, method: 0 },
    ]);
    await expect(unpackZipRecursive(outer, "bomb.zip")).rejects.toBeInstanceOf(ZipSafetyError);
  });
});
