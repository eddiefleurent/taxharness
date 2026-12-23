#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import type { LawViolation } from "./eval-synthetic-checks.js";
import { buildSmokeCases } from "./synthetic-colab-cases.js";

export type { LawViolation } from "./eval-synthetic-checks.js";

export interface EvalSummary {
  total: number;
  schemaPassed: number;
  schemaFailed: number;
  centsPassed: number;
  wholeDollarPassed: number;
  distinctCombinations: number;
  coverage: Record<string, number>;
  violations: LawViolation[];
}

export { checkAccounting, checkTransferSheet, isRecord, type Mode, walkNumbers } from "./eval-synthetic-checks.js";

import { checkAccounting, checkTransferSheet, isRecord, type Mode, walkNumbers } from "./eval-synthetic-checks.js";
export function checkCaseResult(caseId: string, result: TaxCalculationResult, mode: Mode = "cents"): LawViolation[] {
  const violations: LawViolation[] = [];
  const tag = (law: string) => (mode === "wholeDollar" ? `${law} [wholeDollar]` : law);
  walkNumbers(result, "", (path, value) => {
    if (!Number.isFinite(value)) violations.push({ caseId, law: tag("finite-number"), detail: path });
    if (path.endsWith("Cents") && !Number.isSafeInteger(value)) {
      violations.push({ caseId, law: tag("integer-cents"), detail: `${path}=${value}` });
    }
  });
  if (mode === "wholeDollar") {
    walkNumbers(result.federal, "", (path, value) => {
      if (path.endsWith("Cents") && Math.abs(value) % 100 !== 0) {
        violations.push({ caseId, law: tag("whole-dollar-integrality"), detail: `${path}=${value}` });
      }
    });
  }
  if (result.invariants.length > 0) {
    violations.push({ caseId, law: tag("empty-invariants"), detail: result.invariants.map((entry) => entry.code).join(",") });
  }
  const f = result.federal;
  const breaks = f.individualBreaks;
  const nonNegative: [string, number][] = [
    ["incomeTax", f.incomeTaxCents],
    ["amt", f.amtCents],
    ["seTax", f.seTaxCents],
    ["niit", f.niitCents],
    ["additionalMedicare", f.additionalMedicareTaxCents],
    ["earlyDistributionPenalty", f.earlyDistributionPenaltyCents],
    ["foreignTaxCredit", f.foreignTaxCreditCents],
    ["childAndDependentCareCredit", f.childAndDependentCareCreditCents],
    ["educationNonrefundableCredit", f.educationNonrefundableCreditCents],
    ["educationRefundableCredit", f.educationRefundableCreditCents],
    ["netPremiumTaxCredit", f.netPremiumTaxCreditCents],
    ["excessAptcRepayment", f.excessAptcRepaymentCents],
    ["earnedIncomeCredit", f.earnedIncomeCreditCents],
    ["excessSocialSecurityCredit", f.excessSocialSecurityCreditCents],
    ["childTaxCreditAndOdc", f.childTaxCreditAndOdcCents],
    ["additionalChildTaxCredit", f.additionalChildTaxCreditCents],
    ["totalTax", f.totalTaxCents],
    ["totalPayments", f.totalPaymentsCents],
    ["saversCredit", breaks?.saversCredit?.creditCents ?? 0],
    ["adoptionNonrefundable", breaks?.adoptionCredit?.nonrefundableCreditCents ?? 0],
    ["adoptionRefundable", breaks?.adoptionCredit?.refundableCreditCents ?? 0],
    ["form8863Nonrefundable", f.form8863?.nonrefundableCreditCents ?? 0],
    ["form8863Refundable", f.form8863?.refundableAotcCents ?? 0],
  ];
  for (const [name, value] of nonNegative) {
    if (value < 0) violations.push({ caseId, law: tag("non-negative"), detail: `${name}=${value}` });
  }
  checkAccounting(violations, caseId, f);
  checkTransferSheet(violations, caseId, result);
  return violations;
}

function formTags(input: TaxReturnInputDraft): string[] {
  const tags: string[] = [];
  const parsed = TaxReturnInputSchema.parse(input);
  if (parsed.w2s.length > 0) tags.push("w2");
  if (parsed.form1099Ints.length > 0) tags.push("1099-int");
  if (parsed.form1099Divs.length > 0) tags.push("1099-div");
  if (parsed.form1099Rs.length > 0) tags.push("1099-r");
  if (parsed.form1099Necs.length > 0) tags.push("1099-nec");
  if (parsed.form1099Miscs.length > 0) tags.push("1099-misc");
  if (parsed.capitalLots.length > 0) tags.push("1099-b");
  if (parsed.scheduleCNetProfitCents !== 0) tags.push("schedule-c");
  if (parsed.studentLoanInterest) tags.push("1098-e");
  if (parsed.educatorExpenses) tags.push("educator");
  if (parsed.saversCredit) tags.push("savers");
  if (parsed.adoptionCredit) tags.push("adoption");
  if (parsed.earnedIncomeCredit) tags.push("eic");
  if (parsed.form8863) tags.push("8863");
  if (parsed.form8962) tags.push("8962");
  if (parsed.obbbDeductions) tags.push("obbba");
  if (parsed.hsa) tags.push("hsa");
  if (parsed.form8606 || parsed.spouseForm8606) tags.push("8606");
  if (parsed.partYearStates) tags.push("multi-state");
  if (parsed.scheduleA) tags.push("schedule-a");
  return tags.sort();
}

export function evaluateSyntheticCases(rawCases: readonly unknown[]): EvalSummary {
  const summary: EvalSummary = {
    total: rawCases.length,
    schemaPassed: 0,
    schemaFailed: 0,
    centsPassed: 0,
    wholeDollarPassed: 0,
    distinctCombinations: 0,
    coverage: {},
    violations: [],
  };
  const combinations = new Set<string>();
  rawCases.forEach((rawCase, index) => {
    const record = isRecord(rawCase) ? rawCase : {};
    const caseId = typeof record.id === "string" && record.id.length > 0 ? record.id : `case-${index}`;
    const parsed = TaxReturnInputSchema.safeParse(record.taxInput);
    if (!parsed.success) {
      summary.schemaFailed += 1;
      summary.violations.push({
        caseId,
        law: "schema",
        detail: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      });
      return;
    }
    summary.schemaPassed += 1;
    const tags = formTags(parsed.data);
    combinations.add(tags.join("+"));
    for (const tag of tags) summary.coverage[tag] = (summary.coverage[tag] ?? 0) + 1;
    for (const mode of ["cents", "wholeDollar"] as const) {
      try {
        const result = calculateReturn({ ...parsed.data, roundingMode: mode });
        if (mode === "cents") summary.centsPassed += 1;
        else summary.wholeDollarPassed += 1;
        summary.violations.push(...checkCaseResult(caseId, result, mode));
      } catch (error) {
        summary.violations.push({
          caseId,
          law: mode === "cents" ? "engine-crash" : "engine-crash [wholeDollar]",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });
  summary.distinctCombinations = combinations.size;
  return summary;
}

export function parseJsonl(text: string): unknown[] {
  const cases: unknown[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim().length === 0) return;
    try {
      cases.push(JSON.parse(line));
    } catch (error) {
      cases.push({ id: `json-error-line-${index + 1}`, taxInput: null, parseError: String(error) });
    }
  });
  return cases;
}

export function formatSummary(summary: EvalSummary): string {
  const lines: string[] = [];
  const pct = summary.total === 0 ? 0 : (summary.schemaPassed / summary.total) * 100;
  lines.push(`synthetic taxpayer eval: ${summary.total} cases`);
  lines.push(`schema: ${summary.schemaPassed}/${summary.total} passed (${pct.toFixed(1)}%), ${summary.schemaFailed} failed`);
  lines.push(`engine: cents ${summary.centsPassed}/${summary.total}, wholeDollar ${summary.wholeDollarPassed}/${summary.total}`);
  lines.push(`form coverage: ${summary.distinctCombinations} distinct combinations`);
  for (const [tag, count] of Object.entries(summary.coverage).sort()) lines.push(`  ${tag}: ${count}`);
  lines.push(`invariant/reconciliation failures: ${summary.violations.length}`);
  for (const violation of summary.violations.slice(0, 40)) {
    lines.push(`  FAIL ${violation.caseId} [${violation.law}] ${violation.detail}`);
  }
  if (summary.violations.length > 40) lines.push(`  ... ${summary.violations.length - 40} more`);
  return lines.join("\n");
}

function main(argv: string[]): number {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: bun scripts/eval/eval-synthetic-colab.ts [--input <jsonl> | --smoke] [--json <path>] (defaults to --smoke)");
    return 0;
  }
  const inputIndex = argv.indexOf("--input");
  const jsonIndex = argv.indexOf("--json");
  const inputPath = inputIndex >= 0 ? argv[inputIndex + 1] : undefined;
  const jsonPath = jsonIndex >= 0 ? argv[jsonIndex + 1] : undefined;
  const cases = inputPath ? parseJsonl(readFileSync(inputPath, "utf8")) : buildSmokeCases();
  const summary = evaluateSyntheticCases(cases);
  console.log(formatSummary(summary));
  if (jsonPath) {
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`);
  }
  const failed =
    summary.schemaFailed > 0 ||
    summary.centsPassed !== summary.total ||
    summary.wholeDollarPassed !== summary.total ||
    summary.violations.length > 0;
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
