import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FORM_8995A_FIELDS,
  fillOfficialIrsForms,
  form8995aPartOneRowFields,
  form8995aPartTwoColFields,
  mapForm8995AFields,
  type OfficialIrsTemplates,
} from "../../src/export/index.js";
import { parseExportInput } from "../../src/export/parse-export-input.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const TEMPLATE_KEYS = ["f1040", "f1040s1", "f1040s2", "f1040sb", "f1040sc", "f1040se", "f1040sse", "f8959", "f8960", "f8995a"] as const;
const HAS_TEMPLATES = TEMPLATE_KEYS.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`)));

function draftReturn(extra: Partial<TaxReturnInputDraft>, wagesCents: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: wagesCents, box2FedWithheldCents: 40_000_00 }],
    ...extra,
  };
}

function sCorpK1(id: string, qbiCents: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    entityName: `Entity ${id}`,
    form: "1120S" as const,
    materialParticipation: true,
    ordinaryBusinessCents: qbiCents,
    qbiIncomeCents: qbiCents,
    ...extra,
  };
}

function mapReturn(draft: TaxReturnInputDraft) {
  const input = parseExportInput(draft);
  const result = calculateReturn(draft);
  return { result, mapped: mapForm8995AFields(input, result) };
}

const dollars = (text: string | undefined) => Number((text ?? "0").replace(/,/g, ""));

function partTwoTotal(text: Record<string, string>, line: "line2Qbi" | "line15QbiComponent"): number {
  return [0, 1, 2].reduce((sum, col) => sum + dollars(text[form8995aPartTwoColFields(col)[line]]), 0);
}

describe("Form 8995-A includes Schedule K-1 qualified business income", () => {
  it("applies the phase-in reduction to a K-1 trade with no wages or UBIA", () => {
    const { result, mapped } = mapReturn(draftReturn({ scheduleK1s: [sCorpK1("a", 14_000_00)] }, 200_000_00));

    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[form8995aPartTwoColFields(0).line2Qbi]).toBe("14,000");
    expect(mapped.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe("2,747");
    expect(result.federal.qbiDeductionCents).toBe(2_747_00);
  });

  it("matches Form 1040 line 13a for any phase-in or fully limited K-1 return", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 215_000, max: 300_000 }),
        fc.integer({ min: 100, max: 40_000 }),
        fc.integer({ min: 1_000, max: 30_000 }),
        fc.boolean(),
        (wages, qbi, entityWages, isSstbFullyPhasedOut) => {
          const k1 = sCorpK1("a", qbi * 100, { qbiW2WagesCents: entityWages * 100 });
          const second = isSstbFullyPhasedOut ? [] : [sCorpK1("b", 5_000_00, { qbiW2WagesCents: 20_000_00 })];
          const { result, mapped } = mapReturn(draftReturn({ scheduleK1s: [k1, ...second] }, wages * 100));

          expect(mapped.divergence).toBeUndefined();
          expect(dollars(mapped.text[FORM_8995A_FIELDS.line39TotalQbiDeduction])).toBe(result.federal.qbiDeductionCents / 100);
          expect(partTwoTotal(mapped.text, "line2Qbi")).toBe(qbi + second.length * 5_000);
          expect(partTwoTotal(mapped.text, "line15QbiComponent")).toBe(dollars(mapped.text[FORM_8995A_FIELDS.line16TotalQbiComponent]));
        },
      ),
      { numRuns: 60 },
    );
  });

  it("maps a Schedule C business alongside a K-1 trade", () => {
    const { result, mapped } = mapReturn(
      draftReturn({ scheduleCNetProfitCents: 30_000_00, qbiW2WagesCents: 60_000_00, scheduleK1s: [sCorpK1("a", 14_000_00)] }, 260_000_00),
    );

    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[form8995aPartOneRowFields(1).name]).toBe("K-1 1");
    expect(mapped.text[form8995aPartTwoColFields(1).line2Qbi]).toBe("14,000");
    expect(dollars(mapped.text[form8995aPartTwoColFields(1).line15QbiComponent])).toBe(0);
    expect(dollars(mapped.text[form8995aPartTwoColFields(0).line2Qbi])).toBeGreaterThan(25_000);
    expect(dollars(mapped.text[FORM_8995A_FIELDS.line39TotalQbiDeduction])).toBe(result.federal.qbiDeductionCents / 100);
  });

  it("requires Schedule A when a K-1 trade is a specified service business", () => {
    const { mapped } = mapReturn(draftReturn({ scheduleK1s: [sCorpK1("a", 14_000_00, { qbiIsSstb: true })] }, 200_000_00));

    expect(mapped.divergence?.code).toBe("FORM_8995A_SCHEDULES_REQUIRED");
    expect(mapped.divergence?.message).toContain("Schedule A (Form 8995-A)");
  });

  it("exports without Schedule A when an SSTB K-1 is fully phased out beside a qualifying Schedule C", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 260_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 200_000 }),
        fc.integer({ min: 10_000, max: 90_000 }),
        (wages, sstbQbi, profit) => {
          const { result, mapped } = mapReturn(
            draftReturn(
              {
                scheduleCNetProfitCents: profit * 100,
                qbiW2WagesCents: 200_000_00,
                scheduleK1s: [sCorpK1("a", sstbQbi * 100, { qbiIsSstb: true, qbiW2WagesCents: 50_000_00 })],
              },
              wages * 100,
            ),
          );

          expect(mapped.divergence).toBeUndefined();
          expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
          expect(dollars(mapped.text[FORM_8995A_FIELDS.line39TotalQbiDeduction])).toBe(result.federal.qbiDeductionCents / 100);
          expect(mapped.text[form8995aPartOneRowFields(1).name]).toBeUndefined();
          expect(mapped.text[form8995aPartTwoColFields(1).line2Qbi]).toBeUndefined();
        },
      ),
      { numRuns: 40 },
    );
  });

  it("requires Schedule A for an SSTB K-1 inside the phase-in range", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 200_000, max: 245_000 }), (wages) => {
        const { mapped } = mapReturn(draftReturn({ scheduleK1s: [sCorpK1("a", 14_000_00, { qbiIsSstb: true })] }, wages * 100));

        expect(mapped.divergence?.message).toContain("Schedule A (Form 8995-A)");
      }),
      { numRuns: 20 },
    );
  });

  it("keeps the Schedule C business name in Part I when a K-1 is also present", async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Z][a-z]{2,10} (LLC|Studio|Consulting)$/),
        fc.integer({ min: 260_000, max: 400_000 }),
        fc.integer({ min: 10_000, max: 90_000 }),
        (businessName, wages, profit) => {
          const { mapped } = mapReturn(
            draftReturn(
              {
                scheduleCBusinesses: [{ businessName, grossReceiptsCents: profit * 100 }],
                qbiW2WagesCents: 200_000_00,
                scheduleK1s: [sCorpK1("a", 14_000_00)],
              },
              wages * 100,
            ),
          );

          expect(mapped.divergence).toBeUndefined();
          expect(mapped.text[form8995aPartOneRowFields(0).name]).toBe(businessName);
          expect(mapped.text[form8995aPartOneRowFields(1).name]).toBe("K-1 1");
        },
      ),
      { numRuns: 30 },
    );
  });

  it.skipIf(!HAS_TEMPLATES)("fills the official PDFs in strict mode with matching lines 39 and 13a", async () => {
    const draft = draftReturn({ scheduleK1s: [sCorpK1("a", 14_000_00)] }, 205_000_00);
    const result = calculateReturn(draft);
    const load = (key: (typeof TEMPLATE_KEYS)[number]) => new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
    const templates: OfficialIrsTemplates = {
      f1040: load("f1040"),
      f1040s1: load("f1040s1"),
      f1040s2: load("f1040s2"),
      f1040sb: load("f1040sb"),
      f1040sc: load("f1040sc"),
      f1040se: load("f1040se"),
      f1040sse: load("f1040sse"),
      f8959: load("f8959"),
      f8960: load("f8960"),
      f8995a: load("f8995a"),
    };

    const filled = await fillOfficialIrsForms(draft, result, templates, { strict: true });

    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f8995a");
  });
});
