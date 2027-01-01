import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const PRINTED_2025_FORM_1040_ORDER = [
  "1a",
  "1b",
  "1c",
  "1d",
  "1e",
  "1f",
  "1g",
  "1h",
  "1i",
  "1z",
  "2a",
  "2b",
  "3a",
  "3b",
  "4a",
  "4b",
  "5a",
  "5b",
  "6a",
  "6b",
  "6c",
  "6d",
  "7a",
  "7b",
  "8",
  "9",
  "10",
  "11a",
  "11b",
  "12a",
  "12b",
  "12c",
  "12d",
  "12e",
  "13a",
  "13b",
  "14",
  "15",
  "16",
  "17",
  "18",
  "19",
  "20",
  "21",
  "22",
  "23",
  "24",
  "25a",
  "25b",
  "25c",
  "25d",
  "26",
  "27a",
  "27b",
  "27c",
  "28",
  "29",
  "30",
  "31",
  "32",
  "33",
  "34",
  "35a",
  "35b",
  "35c",
  "35d",
  "36",
  "37",
  "38",
] as const;

const POSITIONS = new Map(PRINTED_2025_FORM_1040_ORDER.map((line, index) => [line, index]));

function printedPosition(rawLine: string): number | undefined {
  const match = /^(\d{1,2}[a-z]?)/.exec(rawLine.trim().toLowerCase());
  if (!match?.[1]) return undefined;
  return POSITIONS.get(match[1] as (typeof PRINTED_2025_FORM_1040_ORDER)[number]);
}

function makeW2(id: string, employer: string, wagesCents: number, rng: SeededRng, excessSocialSecurityEmployer: boolean) {
  return {
    id,
    owner: "primary" as const,
    employer,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: rng.int(0, Math.floor(wagesCents / 4)),
    ...(excessSocialSecurityEmployer ? { socialSecurityTaxWithheldCents: 8_000_00 } : {}),
  };
}

function makeCase(rng: SeededRng): TaxReturnInputDraft {
  const profile = rng.pick(["low", "mixed", "high"] as const);
  const wagesCents =
    profile === "high" ? rng.cents(260_000, 320_000) : profile === "low" ? rng.cents(12_000, 22_000) : rng.cents(18_000, 95_000);
  const w2s = [makeW2("w2-1", "Ordering Employer", wagesCents, rng, profile === "high")];
  if (profile === "high") {
    w2s.push(makeW2("w2-2", "Ordering Employer Two", rng.cents(120_000, 160_000), rng, true));
  }
  const input: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
    state: "none",
    roundingMode: rng.pick(["cents", "wholeDollar"] as const),
    federalDependentCredits:
      profile === "low"
        ? {
            specialSituations: false,
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 8 }],
          }
        : { dependents: [] },
    ...(profile === "low" ? { earnedIncomeCredit: { qualifyingChildrenCount: 1 } } : {}),
    w2s,
    form1099Ints: [{ id: "int-1", payer: "Ordering Bank", box1InterestCents: rng.cents(100, 4_000) }],
    form1099Divs: [
      {
        id: "div-1",
        payer: "Ordering Broker",
        box1aOrdinaryDividendsCents: rng.cents(100, 4_000),
        box1bQualifiedDividendsCents: 0,
        box7ForeignTaxPaidCents: rng.bool(0.7) ? rng.cents(10, 500) : 0,
      },
    ],
    fedEstimatedPaymentsCents: rng.bool(0.8) ? rng.cents(100, 12_000) : 0,
  };
  if (rng.bool(0.6)) {
    input.form8863 = {
      students: [{ id: "student-1", creditType: "aotc", qualifiedExpensesCents: rng.cents(1_000, 4_000), meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    };
  }
  return input;
}

describe("transfer sheet Form 1040 ordering", () => {
  it("property: emitted 2025 Form 1040 lines are monotonic in the printed form sequence", () => {
    const covered = new Set<string>();
    runProperty({
      name: "transfer-sheet-2025-form-order",
      runs: 40,
      baseSeed: 20_251_040,
      generate: makeCase,
      check: (input) => {
        const sheet = buildFilingTransferSheet(calculateReturn(input));
        const form1040Rows = sheet.filter((row) => row.form === "Form 1040");
        for (const row of form1040Rows) covered.add(row.line);
        const positioned = form1040Rows.flatMap((row) => {
          const position = printedPosition(row.line);
          return position === undefined ? [] : [{ line: row.line, position }];
        });
        expect(positioned.length).toBeGreaterThan(10);
        for (let index = 1; index < positioned.length; index += 1) {
          expect(positioned[index]!.position, `${positioned[index - 1]!.line} before ${positioned[index]!.line}`).toBeGreaterThanOrEqual(
            positioned[index - 1]!.position,
          );
        }
        const positions = new Map(positioned.map(({ line, position }) => [line, position]));
        expect(positions.get("24")).toBeLessThan(positions.get("25d") ?? -1);
        expect(positions.get("25d")).toBeLessThan(positions.get("26") ?? -1);
        expect(positions.get("26")).toBeLessThan(positions.get("33") ?? -1);
      },
    });
    for (const line of ["23", "27a", "28", "29", "31", "32", "33"]) {
      expect(covered.has(line), `coverage for Form 1040 line ${line}`).toBe(true);
    }
  });
});
