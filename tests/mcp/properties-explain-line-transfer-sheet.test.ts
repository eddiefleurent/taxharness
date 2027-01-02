import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { d } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function parseJson<T>(res: McpToolCallResult): T {
  const text = res.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing MCP tool text");
  return JSON.parse(text) as T;
}

interface TransferSheetPayload {
  lines: Array<{ form: string; line: string; label: string; amountCents: number }>;
}

interface ExplainPayload {
  line: { form: string; line: string; label: string; amountCents: number };
  note?: string;
}

describe("taxharness_explain_line transfer-sheet syntax round-trip", () => {
  it("resolves 100% of Form 1040 rows emitted by taxharness_transfer_sheet across TY2025 and TY2026", () => {
    const coveredLines = new Set<string>();
    runProperty({
      name: "transfer-sheet-form1040-explain-line-roundtrip",
      runs: 24,
      baseSeed: 0x2026_1040,
      generate: (rng) => {
        const taxYear = rng.pick([2025, 2026] as const);
        const filingStatus = rng.pick(["single", "mfj", "hoh"] as const);
        const highIncome = rng.bool(0.5);
        const wagesCents = highIncome ? d(rng.int(220_000, 320_000)) : d(rng.int(35_000, 95_000));
        const hasTips = rng.bool(0.7);
        const hasOvertime = rng.bool(0.7);
        const hasSenior = rng.bool(0.6);
        const hasCharity = taxYear === 2026 && rng.bool(0.7);
        const hasHsa = rng.bool(0.8);
        const hasQbi = rng.bool(0.8);
        const hasIra = rng.bool(0.6);
        const hasChild = rng.bool(0.6);
        const hasEdu = rng.bool(0.6);
        const hasFtc = rng.bool(0.6);
        const hasAdoption = rng.bool(0.5);
        const hasScheduleH = rng.bool(0.5);
        const hasSsa = rng.bool(0.5);
        const has1099R = rng.bool(0.5);
        const hasExcessSs = highIncome && rng.bool(0.6);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "none",
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          ...(hasSenior ? { primaryAge: 67 } : {}),
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer One",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: d(rng.int(8_000, 40_000)),
              box5MedicareWagesCents: wagesCents,
              box6MedicareWithheldCents: Math.round(wagesCents * 0.0145),
              ...(hasExcessSs ? { socialSecurityTaxWithheldCents: d(10_500) } : {}),
            },
            ...(hasExcessSs
              ? [
                  {
                    id: "w2",
                    owner: "primary" as const,
                    employer: "Employer Two",
                    box1WagesCents: d(60_000),
                    box2FedWithheldCents: d(8_000),
                    socialSecurityTaxWithheldCents: d(3_720),
                  },
                ]
              : []),
          ],
          form1099Ints: [
            {
              id: "int1",
              payer: "Bank",
              box1InterestCents: d(rng.int(200, 5_000)),
              box2EarlyWithdrawalPenaltyCents: rng.bool(0.5) ? d(150) : 0,
              box8TaxExemptInterestCents: rng.bool(0.5) ? d(400) : 0,
            },
          ],
          form1099Divs: [
            {
              id: "div1",
              payer: "Broker",
              box1aOrdinaryDividendsCents: d(rng.int(500, 4_000)),
              box1bQualifiedDividendsCents: d(300),
              ...(hasQbi ? { section199aDividendsCents: d(800) } : {}),
              ...(hasFtc ? { box7ForeignTaxPaidCents: d(200) } : {}),
            },
          ],
          ...(hasQbi ? { scheduleCNetProfitCents: d(rng.int(10_000, 40_000)) } : {}),
          ...(hasHsa ? { hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: d(2_000) } } : {}),
          ...(hasIra ? { iraDeduction: { primary: { traditionalContributionCents: d(2_000), coveredByWorkplacePlan: false } } } : {}),
          ...(has1099R
            ? {
                form1099Rs: [
                  {
                    id: "r1",
                    payer: "Custodian",
                    box1GrossDistributionCents: d(3_000),
                    box2aTaxableAmountCents: d(3_000),
                    box7DistributionCode: "7",
                    iraSepSimple: true,
                  },
                ],
              }
            : {}),
          ...(hasSsa
            ? { ssa1099s: [{ recipient: "primary" as const, box5NetBenefitsCents: d(12_000), box6FederalTaxWithheldCents: 0 }] }
            : {}),
          ...(hasChild
            ? {
                federalDependentCredits: {
                  specialSituations: false,
                  primaryTin: "work_ssn",
                  spouseTin: "work_ssn",
                  dependents: [{ age: 7, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
                },
              }
            : { federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] } }),
          ...(hasEdu
            ? {
                form8863: {
                  students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(2_500), meetsAotcEligibility: true }],
                  underAge24KiddieTaxIneligible: false,
                },
              }
            : {}),
          ...(hasAdoption
            ? { adoptionCredit: { children: [{ id: "a1", qualifiedExpensesCents: d(10_000), specialNeedsFinalized: false }] } }
            : {}),
          ...(hasScheduleH ? { scheduleH: { cashWagesCents: d(4_000), federalIncomeTaxWithheldCents: 0 } } : {}),
          obbbDeductions: {
            ...(hasTips ? { qualifiedTipsCents: d(2_000) } : {}),
            ...(hasOvertime ? { qualifiedOvertimeCents: d(1_500) } : {}),
            ...(hasCharity ? { nonItemizerCharitableCashCents: d(500) } : {}),
          },
          fedEstimatedPaymentsCents: d(1_000),
        };
        return draft;
      },
      check: (draft) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const calc = calculateReturn(parsed);
        const sheetRows = buildFilingTransferSheet(calc).filter((row) => row.form === "Form 1040");
        expect(sheetRows.length).toBeGreaterThan(10);

        for (const row of sheetRows) {
          coveredLines.add(row.line);
          const withForm = dispatchReasoningTool("taxharness_explain_line", { input: draft, form: row.form, line: row.line });
          expect(withForm.isError, `TY${draft.taxYear} form=${row.form} line=${row.line}`).toBeUndefined();
          const explained = parseJson<ExplainPayload>(withForm);
          if (!explained.note) {
            expect(explained.line.amountCents, `TY${draft.taxYear} ${row.form} ${row.line}`).toBe(row.amountCents);
          }
        }
      },
    });

    for (const expected of ["13a (Sch 1-A)", "13b (Sch 1-A)", "Sch 1 L13", "Sch 1 L3", "Sch 2 L4"]) {
      expect(coveredLines.has(expected), `expected coverage of ${expected}`).toBe(true);
    }
  });

  it("resolves taxharness_transfer_sheet MCP rows for 13a (Sch 1-A), 13b (Sch 1-A), and supporting parenthetical lines without form or with form", () => {
    for (const taxYear of [2025, 2026] as const) {
      const input: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        primaryAge: 67,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Co",
            box1WagesCents: d(65_000),
            box2FedWithheldCents: d(9_000),
            box3SsWagesCents: d(65_000),
          },
        ],
        scheduleCNetProfitCents: d(15_000),
        hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: d(2_000) },
        obbbDeductions: { qualifiedTipsCents: d(2_000), ...(taxYear === 2026 ? { nonItemizerCharitableCashCents: d(500) } : {}) },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      };
      const sheetRes = dispatchExportToolCall("taxharness_transfer_sheet", { input });
      expect(sheetRes?.isError).toBeUndefined();
      const { lines } = parseJson<TransferSheetPayload>(sheetRes!);
      const sch1ALine = taxYear === 2026 ? "13a (Sch 1-A)" : "13b (Sch 1-A)";
      const sch1ARow = lines.find((r) => r.form === "Form 1040" && r.line === sch1ALine);
      expect(sch1ARow?.amountCents).toBeGreaterThan(0);

      for (const args of [
        { input, form: "Form 1040", line: sch1ALine },
        { input, line: sch1ALine },
      ]) {
        const res = dispatchReasoningTool("taxharness_explain_line", args);
        expect(res.isError, `TY${taxYear} ${JSON.stringify(args.line)}`).toBeUndefined();
        const explained = parseJson<ExplainPayload>(res);
        expect(explained.line.form).toBe("Form 1040");
        expect(explained.line.line).toBe(taxYear === 2026 ? "13a" : "13b");
        expect(explained.line.amountCents).toBe(sch1ARow!.amountCents);
      }

      const f8889Row = lines.find((r) => r.form === "Form 8889" && r.line === "13 (Sch 1 L13)");
      expect(f8889Row?.amountCents).toBe(d(2_000));
      const f8889Res = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 8889", line: "13 (Sch 1 L13)" });
      expect(f8889Res.isError).toBeUndefined();
      const f8889Explained = parseJson<ExplainPayload>(f8889Res);
      expect(f8889Explained.line.form).toBe("Form 8889");
      expect(f8889Explained.line.line).toBe("13");
      expect(f8889Explained.line.amountCents).toBe(f8889Row!.amountCents);
    }
  });

  it("resolves Form 1040 lines 1c/1e/1g/1h, 28 ($0), 29 ($0), 30 (Form 8839 L13), and supporting parenthetical cross-references while rejecting bogus lines", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(150_000), box2FedWithheldCents: d(25_000) }],
      form4137: { employers: [{ employerName: "Cafe", cashTipsReceivedCents: d(1_000), tipsReportedToEmployerCents: d(200) }] },
      form8919: { employers: [{ employerName: "Gig", reasonCode: "G", totalWagesCents: d(2_000) }] },
      federalDependentCredits: {
        specialSituations: false,
        primaryTin: "work_ssn",
        dependents: [{ age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      form8863: { students: [{ id: "s1", creditType: "llc", qualifiedExpensesCents: d(4_000) }], underAge24KiddieTaxIneligible: false },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
      saversCredit: { primary: { contributionsCents: d(1_000), distributionsCents: 0 } },
      adoptionCredit: { children: [{ id: "a1", qualifiedExpensesCents: d(12_000), specialNeedsFinalized: false }] },
      form8396: { mortgageInterestPaidCents: d(10_000), certificateCreditRatePercent: 20 },
      form5695: { solarElectricCostCents: d(8_000) },
    };

    const calc = calculateReturn(TaxReturnInputSchema.parse(input));
    const sheet = buildFilingTransferSheet(calc);
    for (const row of sheet.filter((r) => r.form === "Form 1040")) {
      const res = dispatchReasoningTool("taxharness_explain_line", { input, form: row.form, line: row.line });
      expect(res.isError, `Form 1040 ${row.line}`).toBeUndefined();
    }

    for (const [form, line, expectedForm, expectedLine] of [
      ["Form 2441", "11 (Sch 3 L2)", "Schedule 3", "2"],
      ["Form 8863", "19 (Sch 3 L3)", "Schedule 3", "3"],
      ["Form 8863", "8 (1040 L29)", "Form 1040", "29"],
      ["Form 8839", "18a (Sch 3 L6c)", "Schedule 3", "6c"],
      ["Form 8396", "9 (Sch 3 L6g)", "Schedule 3", "6g"],
      ["Form 5695", "15 (Sch 3 L5a)", "Form 5695", "15"],
    ] as const) {
      const row = sheet.find((r) => r.form === form && r.line === line);
      expect(row !== undefined, `sheet should contain ${form} ${line}`).toBe(true);
      const res = dispatchReasoningTool("taxharness_explain_line", { input, form, line });
      expect(res.isError, `${form} ${line}`).toBeUndefined();
      const explained = parseJson<ExplainPayload>(res);
      expect(explained.line.form).toBe(expectedForm);
      expect(explained.line.line).toBe(expectedLine);
      expect(explained.line.amountCents).toBe(row!.amountCents);
    }

    for (const bogus of [
      { input, form: "Form 1040", line: "999 (Sch 1-A)" },
      { input, form: "Form 1040", line: "Sch 1 L99" },
      { input, form: "Form 1040", line: "Sch 9 L1" },
      { input, form: "Schedule 2", line: "Sch 1 L3" },
    ]) {
      const res = dispatchReasoningTool("taxharness_explain_line", bogus);
      expect(res.isError, `expected error for ${JSON.stringify(bogus.line)}`).toBe(true);
    }
  });
});
