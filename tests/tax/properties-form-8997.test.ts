import { describe, expect, it } from "vitest";
import {
  FORM_8997_FIELDS,
  FORM_8997_PART1_ROWS,
  FORM_8997_PART2_ROWS,
  FORM_8997_PART3_ROWS,
  FORM_8997_PART4_ROWS,
  mapForm8997Fields,
} from "../../src/export/index.js";
import { reconcileFormContinuations } from "../../src/export/reconcile/runtime-reconcile-continuations.js";
import { reconcileOverflowAndMultiCopyForms } from "../../src/export/reconcile/runtime-reconcile-overflow.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const VALID_CODES = ["", "A", "B", "C", "D", "E", "F", "G", "H"] as const;
const DATE_PATTERN = /^\d{2}\/\d{2}\/\d{4}$/;

describe("Property tests: Form 8997 codes, dates, and Line 1 overflow reconciliation", () => {
  it("outputs only valid Column (d) codes, MM/DD/YYYY dates, and reconciled Line 1/Line 2 totals across rounding modes", () => {
    runProperty({
      name: "Form 8997 overflow and code/date invariants",
      runs: 20,
      baseSeed: 0x8997_0001,
      generate: (rng) => {
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        const makePart = (count: number, part: number) =>
          Array.from({ length: count }, (_, idx) => {
            const month = String((idx % 12) + 1).padStart(2, "0");
            const day = String((idx % 28) + 1).padStart(2, "0");
            const rawCode = rng.pick(["", "A", "b", "H", "Z", "X"] as const);
            return {
              qofEin: `8${part}-${String(1000000 + idx)}`,
              dateAcquired: `2025-${month}-${day}`,
              description: `QOF P${part} #${idx + 1}`,
              ...(rawCode ? { code: rawCode } : {}),
              shortTermDeferredGainCents: rng.cents(0, 5_000, roundingMode === "cents"),
              longTermDeferredGainCents: rng.cents(0, 5_000, roundingMode === "cents"),
            };
          });
        return {
          roundingMode,
          beginningHoldings: makePart(rng.int(1, 9), 1),
          currentYearDeferrals: makePart(rng.int(1, 9), 2),
          inclusionEvents: makePart(rng.int(0, 8), 3),
          endingHoldings: makePart(rng.int(1, 9), 4),
        };
      },
      check: (g) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: g.roundingMode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 120_000_00, box2FedWithheldCents: 20_000_00 }],
          opportunityZones: {
            beginningHoldings: g.beginningHoldings,
            currentYearDeferrals: g.currentYearDeferrals,
            inclusionEvents: g.inclusionEvents,
            endingHoldings: g.endingHoldings,
          },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const f8997 = mapForm8997Fields(input, result);
        const allParts = [
          { rows: g.beginningHoldings, fields: FORM_8997_PART1_ROWS, cS: FORM_8997_FIELDS.part1ContinuationShortTerm },
          { rows: g.currentYearDeferrals, fields: FORM_8997_PART2_ROWS, cS: FORM_8997_FIELDS.part2ContinuationShortTerm },
          { rows: g.inclusionEvents, fields: FORM_8997_PART3_ROWS, cS: FORM_8997_FIELDS.part3ContinuationShortTerm },
          { rows: g.endingHoldings, fields: FORM_8997_PART4_ROWS, cS: FORM_8997_FIELDS.part4ContinuationShortTerm },
        ];

        let expectedContinuations = 0;
        for (const part of allParts) {
          const directCount = Math.min(part.rows.length, 5);
          for (let i = 0; i < directCount; i++) {
            const rf = part.fields[i];
            const printedDate = f8997.text[rf?.date ?? ""] ?? "";
            const printedCode = f8997.text[rf?.code ?? ""] ?? "";
            expect(DATE_PATTERN.test(printedDate)).toBe(true);
            expect((VALID_CODES as readonly string[]).includes(printedCode)).toBe(true);
          }
          if (part.rows.length > 5) {
            expectedContinuations += 1;
          } else {
            expect(f8997.text[part.cS]).toBeUndefined();
          }
        }
        expect(f8997.continuations?.length ?? 0).toBe(expectedContinuations);
        for (const stmt of f8997.continuations ?? []) {
          for (const row of stmt.rows) {
            expect(DATE_PATTERN.test(row[1] ?? "")).toBe(true);
            expect((VALID_CODES as readonly string[]).includes(row[3] ?? "")).toBe(true);
          }
        }

        const contIssues: ExportReconciliationIssue[] = [];
        reconcileFormContinuations("supporting", f8997, contIssues);
        expect(contIssues).toEqual([]);

        const overflowIssues: ExportReconciliationIssue[] = [];
        reconcileOverflowAndMultiCopyForms(result, { f8997 }, overflowIssues);
        expect(overflowIssues).toEqual([]);
      },
    });
  });
});
