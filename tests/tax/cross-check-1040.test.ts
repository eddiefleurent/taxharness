import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { parseFiled1040LinesFromText as parseViaParsers } from "../../src/parsers/index.js";
import {
  buildSanitizedCrossCheckReport,
  type CrossCheckRow,
  compareAgainstFiled1040,
  FILED_1040_LINE_SPECS,
  type Filed1040LineKey,
  type Filed1040Lines,
  form1040CrossCheckLineSpecs,
  ROUNDING_TOLERANCE_CENTS,
} from "../../src/tax/cross-check-1040.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseFiled1040LinesFromText } from "../../src/tax/filed-1040-text.js";
import { makeRandomReturn, runProperty, SeededRng } from "../helpers/property-harness.js";

const FIELD_FOR_LINE: Partial<Record<Filed1040LineKey, string>> = {
  line1aWagesCents: FORM_1040_FIELDS.line1aWages,
  line13QbiDeductionCents: FORM_1040_FIELDS.line13aQbiDeduction,
  line13ScheduleOneADeductionCents: FORM_1040_FIELDS.line13bScheduleOneADeductions,
  line23OtherTaxesCents: FORM_1040_FIELDS.line23OtherTaxes,
  line38PenaltyCents: FORM_1040_FIELDS.line38EstimatedTaxPenalty,
  line1zWagesCents: FORM_1040_FIELDS.line1zTotalWages,
  line2bTaxableInterestCents: FORM_1040_FIELDS.line2bTaxableInterest,
  line3bOrdinaryDividendsCents: FORM_1040_FIELDS.line3bOrdinaryDividends,
  line7CapitalGainLossCents: FORM_1040_FIELDS.line7aCapitalGainLoss,
  line9TotalIncomeCents: FORM_1040_FIELDS.line9TotalIncome,
  line10AdjustmentsCents: FORM_1040_FIELDS.line10Adjustments,
  line11AgiCents: FORM_1040_FIELDS.line11aAgi,
  line12DeductionCents: FORM_1040_FIELDS.line12eDeduction,
  line15TaxableIncomeCents: FORM_1040_FIELDS.line15TaxableIncome,
  line16TaxCents: FORM_1040_FIELDS.line16Tax,
  line24TotalTaxCents: FORM_1040_FIELDS.line24TotalTax,
  line25dWithholdingCents: FORM_1040_FIELDS.line25dTotalWithholding,
  line33TotalPaymentsCents: FORM_1040_FIELDS.line33TotalPayments,
  line34RefundCents: FORM_1040_FIELDS.line34Overpayment,
  line37AmountOwedCents: FORM_1040_FIELDS.line37AmountOwed,
};

const FIELD_FOR_LINE_2026: Record<Filed1040LineKey, string> = {
  ...FIELD_FOR_LINE,
  line1aWagesCents: FORM_1040_2026_FIELDS.line1aWages,
  line1zWagesCents: FORM_1040_2026_FIELDS.line1zTotalWages,
  line2bTaxableInterestCents: FORM_1040_2026_FIELDS.line2bTaxableInterest,
  line3bOrdinaryDividendsCents: FORM_1040_2026_FIELDS.line3bOrdinaryDividends,
  line7CapitalGainLossCents: FORM_1040_2026_FIELDS.line7aCapitalGainLoss,
  line9TotalIncomeCents: FORM_1040_2026_FIELDS.line9TotalIncome,
  line10AdjustmentsCents: FORM_1040_2026_FIELDS.line10Adjustments,
  line11AgiCents: FORM_1040_2026_FIELDS.line11aAgi,
  line12DeductionCents: FORM_1040_2026_FIELDS.line12eDeduction,
  line12fNonItemizerCharitableCents: FORM_1040_2026_FIELDS.line12fNonItemizerCharitable,
  line13QbiDeductionCents: FORM_1040_2026_FIELDS.line13bQbiDeduction,
  line13ScheduleOneADeductionCents: FORM_1040_2026_FIELDS.line13aScheduleOneADeductions,
  line15TaxableIncomeCents: FORM_1040_2026_FIELDS.line15TaxableIncome,
  line16TaxCents: FORM_1040_2026_FIELDS.line16Tax,
  line23OtherTaxesCents: FORM_1040_2026_FIELDS.line23OtherTaxes,
  line24TotalTaxCents: FORM_1040_2026_FIELDS.line24aTotalTax,
  line25dWithholdingCents: FORM_1040_2026_FIELDS.line25dTotalWithholding,
  line33TotalPaymentsCents: FORM_1040_2026_FIELDS.line33TotalPayments,
  line34RefundCents: FORM_1040_2026_FIELDS.line34Overpayment,
  line37AmountOwedCents: FORM_1040_2026_FIELDS.line37AmountOwed,
  line38PenaltyCents: FORM_1040_2026_FIELDS.line38EstimatedTaxPenalty,
};

const IRS_WORDING: Record<string, { box: string; text: string }> = {
  "1a": { box: "1a", text: "1a Total amount from Form(s) W-2, box 1 (see instructions)" },
  "13": { box: "13", text: "13 Qualified business income deduction from Form 8995 or Form 8995-A" },
  "13a": { box: "13a", text: "13a Qualified business income deduction from Form 8995 or Form 8995-A" },
  "13b": { box: "13b", text: "13b Additional deductions from Schedule 1-A, line 38" },
  "23": { box: "23", text: "23 Other taxes, including self-employment tax, from Schedule 2, line 21" },
  "38": { box: "38", text: "38 Estimated tax penalty (see instructions)" },
  "1z": { box: "1z", text: "z Add lines 1a through 1h" },
  "2b": { box: "2b", text: "b Taxable interest" },
  "3b": { box: "3b", text: "b Ordinary dividends" },
  "7": { box: "7a", text: "7a Capital gain or (loss). Attach Schedule D if required" },
  "9": { box: "9", text: "9 Add lines 1z, 2b, 3b, 4b, 5b, 6b, 7, and 8. This is your total income" },
  "10": { box: "10", text: "10 Adjustments to income from Schedule 1, line 26" },
  "11": { box: "11a", text: "11a Subtract line 10 from line 9. This is your adjusted gross income" },
  "12": { box: "12e", text: "12e Standard deduction or itemized deductions (from Schedule A)" },
  "12f": { box: "12f", text: "12f Charitable contributions deduction for non-itemizers" },
  "15": { box: "15", text: "15 Subtract line 14 from line 11. If zero or less, enter -0-. This is your taxable income" },
  "16": { box: "16", text: "16 Tax (see instructions). Check if any from Form(s): 1 ☐ 8814 2 ☐ 4972" },
  "24": { box: "24", text: "24 Add lines 22 and 23. This is your total tax" },
  "25d": { box: "25d", text: "d Add lines 25a through 25c" },
  "33": { box: "33", text: "33 Add lines 25d, 26, and 32. These are your total payments" },
  "34": { box: "34", text: "34 If line 33 is more than line 24, subtract line 24 from line 33. This is the amount you overpaid" },
  "37": { box: "37", text: "37 Subtract line 33 from line 24. This is the amount you owe" },
};

const LABEL_WORDING: Record<string, string> = {
  "1a": "W-2 box 1 wages",
  "13": "Qualified business income deduction",
  "13a": "Qualified business income deduction",
  "13b": "Schedule 1-A deductions",
  "23": "Other taxes",
  "38": "Estimated tax penalty",
  "1z": "Total wages",
  "2b": "Taxable interest",
  "3b": "Ordinary dividends",
  "7": "Capital gain or (loss)",
  "9": "Total income",
  "10": "Adjustments to income",
  "11": "Adjusted gross income",
  "12": "Standard deduction",
  "12f": "Charitable contributions deduction for non-itemizers",
  "15": "Taxable income",
  "16": "Tax",
  "24": "Total tax",
  "25d": "Federal tax withheld",
  "33": "Total payments",
  "34": "Amount you overpaid",
  "37": "Amount you owe",
};

const dollars = (cents: number): string => {
  const magnitude = Math.abs(cents);
  const grouped = Math.floor(magnitude / 100).toLocaleString("en-US");
  const text = magnitude % 100 === 0 ? grouped : `${grouped}.${String(magnitude % 100).padStart(2, "0")}`;
  return cents < 0 ? `(${text})` : text;
};

function randomResult(rng: SeededRng) {
  const input = makeRandomReturn(rng);
  return { input, result: calculateReturn(input) };
}

function renderLine(line: string, cents: number, layout: number, label?: string): string {
  const canonicalLine = line === "7a" ? "7" : line === "11a" ? "11" : line === "12e" ? "12" : line === "24c" ? "24" : line;
  const wordingLine = label === undefined ? canonicalLine : label.startsWith("Schedule 1-A") ? "13b" : "13a";
  const wording = { text: IRS_WORDING[wordingLine]!.text.replace(wordingLine, canonicalLine), box: canonicalLine };
  const amount = dollars(cents);
  if (layout === 0) return `${wording.text} . . . . . . . . ${wording.box}   ${amount}`;
  if (layout === 1) {
    const cut = wording.text.lastIndexOf(". ");
    const head = cut < 0 ? "" : `${wording.text.slice(0, cut + 1)}\n   `;
    return `${head}${wording.text.slice(cut < 0 ? 0 : cut + 2)} . . . . ${wording.box}  ${amount}`;
  }
  if (layout === 2)
    return `Line ${line}${line.startsWith("13") ? ` ${LABEL_WORDING[wordingLine]}` : ""}: $${amount.replace(/^\((.*)\)$/, "-$1")}`;
  return `| ${wording.box} | ${LABEL_WORDING[wordingLine]} | ${amount} |`;
}

function rowByLine(rows: readonly CrossCheckRow[], line: string): CrossCheckRow {
  const row = rows.find((candidate) => candidate.line === line);
  if (!row) throw new Error(`Missing row ${line}`);
  return row;
}

describe("cross-check diff engine", () => {
  it("diff is taxharness minus filed, and statuses follow the 100 cent rounding band", () => {
    runProperty({
      name: "diff arithmetic and classification",
      runs: 60,
      baseSeed: 1040,
      generate: (rng) => {
        const { result } = randomResult(rng);
        const offsets = form1040CrossCheckLineSpecs(result.federal.taxYear).map(() => {
          const kind = rng.int(0, 4);
          if (kind === 0) return null;
          if (kind === 1) return 0;
          const sign = rng.bool() ? 1 : -1;
          return kind === 2 ? sign * rng.int(1, ROUNDING_TOLERANCE_CENTS) : sign * rng.int(ROUNDING_TOLERANCE_CENTS + 1, 5_000_000);
        });
        return { result, offsets };
      },
      check: ({ result, offsets }) => {
        const specs = form1040CrossCheckLineSpecs(result.federal.taxYear);
        const baseline = compareAgainstFiled1040(result, {});
        const filed: Filed1040Lines = {};
        specs.forEach((spec, index) => {
          const offset = offsets[index]!;
          if (offset !== null) filed[spec.key] = rowByLine(baseline.rows, spec.line).taxHarnessCents - offset;
        });
        const report = compareAgainstFiled1040(result, filed);
        report.rows.forEach((row, index) => {
          const offset = offsets[index]!;
          if (offset === null) {
            expect(row.status).toBe("missing");
            expect(row.diffCents).toBeNull();
            return;
          }
          expect(row.diffCents).toBe(offset);
          expect(row.taxHarnessCents - row.filedCents!).toBe(row.diffCents);
          const expected = offset === 0 ? "match" : Math.abs(offset) <= 100 ? "rounding" : "mismatch";
          expect(row.status).toBe(expected);
        });
        const count = (status: string) =>
          offsets.filter((offset) =>
            status === "missing"
              ? offset === null
              : offset !== null &&
                (status === "match"
                  ? offset === 0
                  : status === "rounding"
                    ? offset !== 0 && Math.abs(offset) <= 100
                    : Math.abs(offset) > 100),
          ).length;
        expect(report.summary).toEqual({
          matchedCount: count("match"),
          roundingCount: count("rounding"),
          mismatchCount: count("mismatch"),
          missingCount: count("missing"),
          maxAbsDiffCents: Math.max(0, ...offsets.map((offset) => Math.abs(offset ?? 0))),
        });
      },
    });
  });

  it("a TaxHarness-filled Form 1040 round-trips through text and cross-checks with no mismatch", () => {
    runProperty({
      name: "own 1040 cross-check",
      runs: 60,
      baseSeed: 4401,
      generate: (rng) => ({ ...randomResult(rng), layout: rng.int(0, 3) }),
      check: ({ input, result, layout }) => {
        const is2026 = result.federal.taxYear >= 2026;
        const mapped = (is2026 ? mapForm10402026Fields : mapForm1040Fields)(input, result).text;
        const fieldFor = is2026 ? FIELD_FOR_LINE_2026 : FIELD_FOR_LINE;
        const rendered: string[] = [`Form 1040 ${result.federal.taxYear} U.S. Individual Income Tax Return`];
        const expected = new Map<string, number>();
        for (const spec of form1040CrossCheckLineSpecs(result.federal.taxYear)) {
          const field = fieldFor[spec.key];
          const raw = field === undefined ? undefined : mapped[field];
          if (raw === undefined) continue;
          const cents = Math.round(Number(raw.replace(/,/g, "")) * 100);
          expected.set(spec.line, cents);
          rendered.push(
            renderLine(spec.line, cents, layout, result.federal.taxYear >= 2026 && spec.line.startsWith("13") ? spec.label : undefined),
          );
        }
        const filed = parseFiled1040LinesFromText(rendered.join("\n"));
        const report = compareAgainstFiled1040(result, filed);
        for (const [line, cents] of expected) {
          expect([line, rowByLine(report.rows, line).filedCents]).toEqual([line, cents]);
          expect([line, rowByLine(report.rows, line).taxHarnessCents]).toEqual([line, cents]);
          const row = rowByLine(report.rows, line);
          expect(row.filedCents).toBe(cents);
          expect(row.status).toBe("match");
        }
        expect(report.summary.mismatchCount).toBe(0);
        expect(report.summary.roundingCount).toBe(0);
        expect(report.taxYearMismatch).toBe(false);
      },
    });
  });

  it("flags a filed tax year that differs from the computed return", () => {
    const { result } = randomResult(new SeededRng(7));
    expect(compareAgainstFiled1040(result, { taxYear: result.federal.taxYear + 1 }).taxYearMismatch).toBe(true);
    expect(compareAgainstFiled1040(result, { taxYear: result.federal.taxYear }).taxYearMismatch).toBe(false);
    expect(compareAgainstFiled1040(result, {}).filedTaxYear).toBeNull();
  });
});

describe("sanitized cross-check report", () => {
  it("contains only numbers and fixed vocabulary, never names, SSNs, EINs or payer strings", () => {
    runProperty({
      name: "zero PII",
      runs: 40,
      baseSeed: 777,
      generate: (rng) => {
        const base = makeRandomReturn(rng);
        const secrets = [
          `Zebra Quux ${rng.digits(5)} Holdings`,
          `${rng.digits(3)}-${rng.digits(2)}-${rng.digits(4)}`,
          `${rng.digits(2)}-${rng.digits(7)}`,
        ];
        const input = {
          ...base,
          w2s: (base.w2s ?? []).map((w2) => ({ ...w2, employer: secrets[0]!, employerEin: secrets[2]!, employeeSsn: secrets[1]! })),
          form1099Ints: (base.form1099Ints ?? []).map((form) => ({ ...form, payer: secrets[0]!, payerTin: secrets[2]! })),
        };
        return {
          input,
          secrets,
          filed: { taxYear: 2025, line11AgiCents: rng.int(0, 90_000_000), line24TotalTaxCents: rng.int(0, 9_000_000) },
        };
      },
      check: ({ input, secrets, filed }) => {
        const result = calculateReturn(input);
        const report = compareAgainstFiled1040(result, filed);
        const tampered = {
          ...report,
          rows: report.rows.map((row) => ({ ...row, employer: secrets[0]!, note: secrets[1]!, line: row.line })),
          employer: secrets[0]!,
        };
        const sanitized = buildSanitizedCrossCheckReport(result, filed, tampered);
        const json = JSON.stringify(sanitized);
        for (const secret of secrets) expect(json).not.toContain(secret);
        const specs = form1040CrossCheckLineSpecs(result.federal.taxYear);
        const allowedStrings = new Set([
          result.filingStatus,
          "match",
          "rounding",
          "mismatch",
          "missing",
          ...specs.map((spec) => spec.line),
        ]);
        const strings: string[] = [];
        JSON.stringify(sanitized, (_key, value: unknown) => {
          if (typeof value === "string") strings.push(value);
          return value;
        });
        for (const value of strings) expect(allowedStrings.has(value)).toBe(true);
        expect(Object.keys(sanitized).sort()).toEqual(["filedTaxYear", "filingStatus", "rows", "summary", "taxYear"]);
        expect(sanitized.summary).toEqual(report.summary);
        expect(sanitized.rows.map((row) => row.line)).toEqual(specs.map((spec) => spec.line));
        for (const row of sanitized.rows)
          expect(Object.keys(row).sort()).toEqual(["diffCents", "filedCents", "line", "status", "taxHarnessCents"]);
      },
    });
  });
});

describe("filed 1040 text parser", () => {
  it("re-exports the same parser from src/parsers", () => {
    expect(parseViaParsers).toBe(parseFiled1040LinesFromText);
  });

  it("parses a multi-line IRS layout including a wrapped label, parenthesized loss and -0-", () => {
    const text = [
      "Form 1040  U.S. Individual Income Tax Return 2025  OMB No. 1545-0074",
      "For the year Jan. 1-Dec. 31, 2025",
      " z  Add lines 1a through 1h . . . . . . . . . . . . . . . 1z      95,000",
      "2a Tax-exempt interest . . . . . . . 2a            0   b Taxable interest . . . . . . . . 2b       1,200",
      "3a Qualified dividends . . . . . . . 3a          500   b Ordinary dividends . . . . . . . 3b       2,000",
      "7a Capital gain or (loss). Attach Schedule D if required . . . . 7a   (3,000)",
      "11a Subtract line 10 from line 9. This is your",
      "    adjusted gross income . . . . . . . . . . . . . . . . 11a      93,200.50",
      "15 Subtract line 14 from line 11. If zero or less, enter -0-. This is your taxable income . . 15     -0-",
      "37 Subtract line 33 from line 24. This is the amount you owe . . . . 37      1,234",
    ].join("\n");
    expect(parseFiled1040LinesFromText(text)).toEqual({
      taxYear: 2025,
      line1zWagesCents: 9_500_000,
      line2bTaxableInterestCents: 120_000,
      line3bOrdinaryDividendsCents: 200_000,
      line7CapitalGainLossCents: -300_000,
      line11AgiCents: 9_320_050,
      line15TaxableIncomeCents: 0,
      line37AmountOwedCents: 123_400,
    });
  });

  it("round-trips random signed amounts across IRS, wrapped, plain and table layouts", () => {
    runProperty({
      name: "parser round trip",
      runs: 200,
      baseSeed: 2040,
      generate: (rng) => ({
        layout: rng.int(0, 3),
        amounts: FILED_1040_LINE_SPECS.map((spec) => (spec.line === "7" ? rng.int(-40_000_000, 40_000_000) : rng.int(0, 90_000_000))),
      }),
      check: ({ layout, amounts }) => {
        const lines = FILED_1040_LINE_SPECS.map((spec, index) => renderLine(spec.line, amounts[index]!, layout));
        const parsed = parseFiled1040LinesFromText(["Form 1040 2025", ...lines].join("\n"));
        FILED_1040_LINE_SPECS.forEach((spec, index) => {
          expect(parsed[spec.key]).toBe(amounts[index]);
        });
        expect(parsed.taxYear).toBe(2025);
      },
    });
  });

  it("reads label-only text exports but ignores bare line numbers used as dot-leader boxes", () => {
    const text =
      "Form 1040 2024\nAdjusted gross income: 85,000.25\nTotal tax | 9,100 |\nTaxable income . . . . . . . 15\nTotal payments . . . . . 33";
    expect(parseFiled1040LinesFromText(text)).toEqual({ taxYear: 2024, line11AgiCents: 8_500_025, line24TotalTaxCents: 910_000 });
  });

  it("skips non-1040 text, instructions and malformed amounts", () => {
    expect(parseFiled1040LinesFromText("")).toEqual({});
    expect(
      parseFiled1040LinesFromText(
        "Form W-2 Wage and Tax Statement\n1 Wages, tips, other compensation 1  50,000\n2 Federal income tax withheld 2  5,000",
      ),
    ).toEqual({});
    expect(parseFiled1040LinesFromText("Instructions for Form 1040\nSee line 11 for your adjusted gross income.")).toEqual({});
    expect(parseFiled1040LinesFromText("Form 1040 2025\nFiling Status: Single\nAdjusted gross income 12,3x4\nTotal tax (50")).toEqual({
      taxYear: 2025,
    });
    expect(parseFiled1040LinesFromText("Form 1040 2025\nAdjusted gross income 99999999999999999999")).toEqual({ taxYear: 2025 });
  });
});
