import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { missingOfficialForms, skipsWithoutOfficialForms } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const root = mkdtempSync(join(tmpdir(), "th-official-forms-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("tests that need the official PDFs", () => {
  it.each([2025, 2026])(
    "run when every %i form is there, skip when one is missing, and never skip when CI requires the forms",
    (taxYear) => {
      const every = missingOfficialForms(taxYear, root);
      expect(every).toEqual(expect.arrayContaining(["f1040.pdf", "f1040s1.pdf"]));
      for (const path of every) {
        const file = join(root, "assets/forms", String(taxYear), path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "%PDF-");
      }
      expect(missingOfficialForms(taxYear, root)).toEqual([]);
      expect(skipsWithoutOfficialForms([], {})).toBe(false);
      runProperty({
        name: "missing official forms",
        runs: 40,
        baseSeed: 0x2025_f0f0,
        generate: (rng) => Array.from({ length: rng.int(1, 5) }, () => rng.pick(every)),
        check: (removed) => {
          for (const path of removed) rmSync(join(root, "assets/forms", String(taxYear), path), { force: true });
          const missing = missingOfficialForms(taxYear, root);
          expect(new Set(missing)).toEqual(new Set(removed));
          expect(skipsWithoutOfficialForms(missing, {})).toBe(true);
          expect(skipsWithoutOfficialForms(missing, { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "0" })).toBe(true);
          expect(skipsWithoutOfficialForms(missing, { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" })).toBe(false);
          for (const path of removed) writeFileSync(join(root, "assets/forms", String(taxYear), path), "%PDF-");
        },
      });
    },
  );
});
