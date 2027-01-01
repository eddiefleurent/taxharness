import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { receiptAliasSelectors } from "../../src/mcp/core/receipt-aliases.js";
import { readMcpResource } from "../../src/mcp/core/resources.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { amendmentSchema } from "../../src/mcp/packet/amend-filer.js";
import { LOCAL_FILING_PACKET_TOOL } from "../../src/mcp/packet/states.js";
import { applyOperations, parseOperations } from "../../src/workspace/patch.js";

interface ContainedLine {
  requested: string;
  receiptId: string;
  factId: string;
  amountCents: number;
}

interface ReceiptInput {
  factId: string;
  label: string;
  amountCents: number;
}

interface ReceiptsPayload {
  receipts: Array<{ id: string; amountCents: number; inputs: ReceiptInput[] }>;
  containedLines?: ContainedLine[];
  unmatchedLines?: string[];
}

interface ObjectSchema {
  properties: Record<string, ObjectSchema>;
  required: string[];
}

const FILER: Record<string, string> = {
  firstName: "Test",
  lastName: "Filer",
  ssn: "000000000",
  spouseFirstName: "Other",
  spouseLastName: "Filer",
  spouseSsn: "000000001",
  streetAddress: "1 Example St",
  apt: "2",
  city: "Raleigh",
  state: "NC",
  zip: "27601",
  routingNumber: "000000000",
  accountNumber: "12345",
  accountType: "checking",
};

function payload<T>(name: string, args: Record<string, unknown>): T {
  const result = dispatchToolCall(name, args);
  expect(result.isError).not.toBe(true);
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

const investor = (wages: number, interest: number, extra: Record<string, unknown> = {}) => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
  form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: interest * 100 }],
  ...extra,
});

const schemaOf = (value: unknown) => value as ObjectSchema;

describe("receipt lookups for amounts that live inside another receipt", () => {
  it("answers every NIIT name with 3.8% of the lesser of interest and MAGI over $200,000", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 400 }),
        fc.integer({ min: 1, max: 100 }),
        fc.constantFrom("niit", "NIIT", "f8960", "Form 8960", "8960"),
        (wageThousands, interestThousands, selector) => {
          const result = payload<ReceiptsPayload>("taxharness_receipts", {
            input: investor(wageThousands * 1_000, interestThousands * 1_000),
            lines: [selector],
          });
          const excessThousands = wageThousands + interestThousands - 200;
          const baseThousands = Math.max(0, Math.min(excessThousands, interestThousands));
          expect(result.unmatchedLines).toBeUndefined();
          expect(result.receipts.map((receipt) => receipt.id)).toEqual(["f1040.24"]);
          expect(result.containedLines).toEqual([
            { requested: selector, receiptId: "f1040.24", factId: "f8960.tax", amountCents: baseThousands * 3_800 },
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("answers every estimated tax penalty name with the entered penalty and still reports unknown lines", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 30_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.constantFrom("38", "line 38", "f1040.38", "2210", "Form 2210", "estimatedTaxPenaltyCents"),
        (priorTaxDollars, withheldDollars, selector) => {
          const input = investor(150_000, 1_000, {
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Co",
                box1WagesCents: 15_000_000,
                box2FedWithheldCents: withheldDollars * 100,
              },
            ],
            form2210: {
              priorYearTaxCents: priorTaxDollars * 100,
              priorYearAgiCents: 12_000_000,
              penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
            },
          });
          const { federal } = payload<{ federal: Record<string, number> }>("taxharness_calculate", { input });
          const penalty = (federal.amountDueWithPenaltyCents ?? 0) - (federal.totalTaxCents ?? 0) + (federal.totalPaymentsCents ?? 0);
          expect(penalty).toBeGreaterThan(0);
          const result = payload<ReceiptsPayload>("taxharness_receipts", { input, lines: [selector, "not-a-line"], detail: "full" });
          expect(result.unmatchedLines).toEqual(["not-a-line"]);
          expect(result.containedLines).toEqual([
            { requested: selector, receiptId: "f1040.34_or_37", factId: "f2210.penalty", amountCents: penalty },
          ]);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("Schedule 1-A line lookup beside the line 12f charitable deduction", () => {
  it("reports no Schedule 1-A amount when the only extra deduction is non-itemizer charity", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000 }), fc.constantFrom("13a", "f1040.13a"), (dollars, selector) => {
        const input = investor(80_000, 1_000, { taxYear: 2026, obbbDeductions: { nonItemizerCharitableCashCents: dollars * 100 } });
        const { federal } = payload<{ federal: Record<string, number> }>("taxharness_calculate", { input });
        expect(federal.obbbDeductionsCents).toBe(dollars * 100);
        const result = payload<ReceiptsPayload>("taxharness_receipts", { input, lines: [selector], detail: "full" });
        expect(result.containedLines).toEqual([
          { requested: selector, receiptId: "f1040.15", factId: "f1040.schedule_1a_deductions", amountCents: 0 },
        ]);
        const target = result.receipts.find((receipt) => receipt.id === "f1040.15");
        expect(target?.inputs.find((item) => item.factId === "f1040.schedule_1a_deductions")?.amountCents).toBe(0);
      }),
      { numRuns: 20 },
    );
  });

  it("backs every contained line 13a or 13b fact with a matching receipt input for 2025 and 2026", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(2025, 2026),
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 0, max: 2_000 }),
        fc.constantFrom("13a", "f1040.13a", "13b", "f1040.13b"),
        (taxYear, charityDollars, tipsDollars, selector) => {
          const input = investor(80_000, 1_000, {
            taxYear,
            obbbDeductions: {
              ...(taxYear === 2026 && charityDollars > 0 ? { nonItemizerCharitableCashCents: charityDollars * 100 } : {}),
              ...(tipsDollars > 0 ? { qualifiedTipsCents: tipsDollars * 100 } : {}),
            },
          });
          const result = payload<ReceiptsPayload>("taxharness_receipts", { input, lines: [selector], detail: "full" });
          for (const contained of result.containedLines ?? []) {
            const target = result.receipts.find((receipt) => receipt.id === contained.receiptId);
            const supportingFact = target?.inputs.find((item) => item.factId === contained.factId);
            expect(supportingFact?.amountCents).toBe(contained.amountCents);
          }
          if (tipsDollars > 0) {
            const f15 = payload<ReceiptsPayload>("taxharness_receipts", { input, lines: ["15"], detail: "full" }).receipts.find(
              (receipt) => receipt.id === "f1040.15",
            );
            expect(f15?.inputs.find((item) => item.factId === "f1040.schedule_1a_deductions")?.amountCents).toBe(tipsDollars * 100);
          }
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("contained receipt lines are always backed by receipt inputs", () => {
  const aliasReturn = (taxYear: 2025 | 2026, mode: "zero" | "deductions" | "high", amountDollars: number) => {
    if (mode === "zero") {
      return { taxYear, filingStatus: "single", state: "none", roundingMode: "wholeDollar" };
    }
    const high = mode === "high";
    return investor(high ? 320_000 : 80_000, high ? 60_015 : 1_000, {
      taxYear,
      ...(high
        ? {
            w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 32_000_000, box2FedWithheldCents: 0 }],
            form2210: {
              priorYearTaxCents: 5_000_000,
              priorYearAgiCents: 20_000_000,
              penaltyTiming: { estimatedPayments: [], asOfDate: `${taxYear + 1}-04-15` },
            },
          }
        : {}),
      obbbDeductions: { qualifiedTipsCents: amountDollars * 100 },
      qbiTrades: [
        {
          id: "trade-1",
          qbiCents: (high ? 80_000 : 20_000) * 100,
          w2WagesCents: high ? 20_000_000 : 0,
          ubiaCents: 0,
          isSstb: false,
          materialParticipation: true,
        },
      ],
    });
  };

  it("backs every contained fact with an exact receipt input for zero and nonzero returns", () => {
    fc.assert(
      fc.property(fc.constantFrom(2025, 2026) as fc.Arbitrary<2025 | 2026>, fc.integer({ min: 1, max: 300 }), (taxYear, amountDollars) => {
        for (const mode of ["zero", "deductions", "high"] as const) {
          const input = aliasReturn(taxYear, mode, amountDollars);
          const selectors = receiptAliasSelectors(taxYear);
          const result = payload<ReceiptsPayload>("taxharness_receipts", { input, lines: selectors, detail: "full" });
          expect(result.unmatchedLines).toBeUndefined();
          expect(result.containedLines?.length).toBeGreaterThan(0);
          for (const contained of result.containedLines ?? []) {
            const target = result.receipts.find((receipt) => receipt.id === contained.receiptId);
            expect(target?.id, contained.requested).toBe(contained.receiptId);
            const supportingFact = target?.inputs.find((item) => item.factId === contained.factId);
            expect(supportingFact?.factId, contained.requested).toBe(contained.factId);
            expect(supportingFact?.amountCents).toBe(contained.amountCents);
          }
          const amountOf = (factId: string) => result.containedLines?.find((entry) => entry.factId === factId)?.amountCents ?? 0;
          if (mode === "zero") {
            expect(result.containedLines?.every((entry) => entry.amountCents === 0)).toBe(true);
          } else if (mode === "deductions") {
            expect(amountOf("f1040.qbi_deduction")).toBeGreaterThan(0);
            const scheduleOneA = result.receipts.find((receipt) => /^f1040\.13[ab]$/.test(receipt.id));
            expect(scheduleOneA?.amountCents).toBeGreaterThan(0);
            const line15 = result.receipts.find((receipt) => receipt.id === "f1040.15");
            expect(line15?.inputs.find((item) => item.factId === "f1040.schedule_1a_deductions")?.amountCents).toBeGreaterThan(0);
          } else {
            expect(amountOf("f8960.tax")).toBeGreaterThan(0);
            expect(amountOf("f2210.penalty")).toBeGreaterThan(0);
            expect(amountOf("f1040.qbi_deduction")).toBeGreaterThan(0);
          }
        }
      }),
      { numRuns: 12 },
    );
  });
});

describe("workspace patch on scalar collections", () => {
  it("makes one set on an empty collection equal to adding each value in order", async () => {
    const base = { taxYear: 2025, filingStatus: "single", state: "none" };
    await fc.assert(
      fc.property(fc.uniqueArray(fc.stringMatching(/^[A-Z]{3,12}$/), { minLength: 1, maxLength: 6 }), (codes) => {
        const run = (raw: unknown[]) => {
          const parsed = parseOperations(raw);
          if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
          return applyOperations(base, parsed.operations);
        };
        const set = run([{ op: "set", field: "reviewedWarnings", value: codes }]);
        const added = run(codes.map((value) => ({ op: "add", collection: "reviewedWarnings", value })));
        expect(set.ok && set.input).toEqual(added.ok && added.input);
        expect(set.ok && set.input.reviewedWarnings).toEqual(codes);
        const nested = run([{ op: "set", field: "reviewedWarnings", value: [...codes, { code: "X" }] }]);
        expect(nested.ok).toBe(false);
      }),
      { numRuns: 30 },
    );
  });
});

describe("published input shapes match what the tools accept", () => {
  it("publishes every filer field, and exactly the required ones are needed", () => {
    const filer = schemaOf(LOCAL_FILING_PACKET_TOOL.inputSchema).properties.filer as ObjectSchema;
    expect(Object.keys(filer.properties).sort()).toEqual(Object.keys(FILER).sort());
    expect(parseFiler(FILER).ok).toBe(true);
    const only = Object.fromEntries(filer.required.map((key) => [key, FILER[key]]));
    expect(parseFiler(only).ok).toBe(true);
    for (const key of filer.required) {
      const { [key]: _omitted, ...rest } = only;
      expect(parseFiler(rest).ok, key).toBe(false);
    }
    const amend = schemaOf(amendmentSchema);
    expect(amend.properties.filer).toMatchObject({ description: expect.stringContaining(LOCAL_FILING_PACKET_TOOL.name) });
    expect(amend.properties.amendment?.properties.original?.required).toEqual(["taxYear", "filingStatus", "state", "roundingMode"]);
  });

  it("names the allowed filer fields without echoing the rejected one", () => {
    const rejected = parseFiler({ ...FILER, privateNickname: "secret-value" });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.error).toContain("streetAddress");
    expect(rejected.error).not.toContain("privateNickname");
    expect(rejected.error).not.toContain("secret-value");
  });

  it("suggests the one real field for a right box number with a wrong name", () => {
    const input = { ...investor(50_000, 10), form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 0, box3SavingsBondCents: 100 }] };
    const text = dispatchToolCall("taxharness_validate", { input }).content[0]?.text ?? "";
    expect(text).toContain("box3UsTreasuryInterestCents");
    expect(text).toContain("taxharness_template");
  });

  it("serves the full schema resource without formatting whitespace and documents extra W-2 state rows", () => {
    const resource = readMcpResource("taxharness://schema/tax-return-input");
    if (!resource.ok) throw new Error("schema resource missing");
    expect(resource.content.text).toBe(JSON.stringify(JSON.parse(resource.content.text)));
    expect(Buffer.byteLength(resource.content.text)).toBeLessThan(250_000);
    const guide = readMcpResource("taxharness://guides/extraction-records", true);
    expect(guide.ok && guide.content.text).toContain("`additionalStates` (`[{state,incomeCents,withheldCents}]`)");
  });
});

describe("check_gaps readiness guidance", () => {
  it("keeps a ready return ready while optional suggestions are listed", () => {
    const result = dispatchReasoningTool("taxharness_check_gaps", {
      input: investor(90_000, 1_000, {
        w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
      }),
    });
    const gaps = JSON.parse(result.content[0]?.text ?? "{}") as {
      readinessNote: string;
      blockingReasons: unknown[];
      opportunities: unknown[];
    };
    expect(gaps.opportunities.length).toBeGreaterThan(0);
    expect(gaps.blockingReasons).toEqual([]);
    expect(gaps.readinessNote).toContain("blockingReasons");
    expect(gaps.readinessNote).toContain("optional");
  });
});
