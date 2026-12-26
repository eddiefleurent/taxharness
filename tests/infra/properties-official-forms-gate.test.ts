import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { missingOfficialForms, skipsWithoutOfficialForms } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const root = mkdtempSync(join(tmpdir(), "th-official-forms-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("tests that need the official 2025 PDFs", () => {
  it("run when every form is there, skip when one is missing, and never skip when CI requires the forms", () => {
    const every = missingOfficialForms(2025, root);
    expect(every).toEqual(expect.arrayContaining(["f1040.pdf", "f8915f.pdf", "states/ca_540.pdf", "states/ny_it201.pdf"]));
    for (const path of every) {
      const file = join(root, "assets/forms/2025", path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "%PDF-");
    }
    expect(missingOfficialForms(2025, root)).toEqual([]);
    expect(skipsWithoutOfficialForms([], {})).toBe(false);
    runProperty({
      name: "missing official forms",
      runs: 40,
      baseSeed: 0x2025_f0f0,
      generate: (rng) => Array.from({ length: rng.int(1, 5) }, () => rng.pick(every)),
      check: (removed) => {
        for (const path of removed) rmSync(join(root, "assets/forms/2025", path), { force: true });
        const missing = missingOfficialForms(2025, root);
        expect(new Set(missing)).toEqual(new Set(removed));
        expect(skipsWithoutOfficialForms(missing, {})).toBe(true);
        expect(skipsWithoutOfficialForms(missing, { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "0" })).toBe(true);
        expect(skipsWithoutOfficialForms(missing, { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" })).toBe(false);
        for (const path of removed) writeFileSync(join(root, "assets/forms/2025", path), "%PDF-");
      },
    });
  });
});
