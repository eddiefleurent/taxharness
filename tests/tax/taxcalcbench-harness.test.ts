import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gradeHousehold, score, topDiscrepancies } from "../../scripts/eval/taxcalcbench/compare.js";
import { applyCorrections, indexCorrections, parseCsv } from "../../scripts/eval/taxcalcbench/corrections.js";
import { mapHousehold, mergeExtractedInput } from "../../scripts/eval/taxcalcbench/mapper.js";
import { scoringFields } from "../../scripts/eval/taxcalcbench/scoring-fields.js";
import { extractXmlDollars } from "../../scripts/eval/taxcalcbench/xml-extract.js";
import { calculateReturn } from "../../src/tax/engine.js";

const ledger = readFileSync(new URL("../../scripts/eval/taxcalcbench/key-corrections.csv", import.meta.url), "utf8");

function questionnaire(returnData: Record<string, unknown> = {}) {
  return {
    input: {
      return_data: {
        irs1040: { filing_status: { label: "Filing status", value: "single" }, tp_date_of_birth: { value: "1985-12-31" } },
        ...returnData,
      },
    },
  };
}

describe("TaxCalcBench correction ledger", () => {
  it("handles commas, escaped quotes, newlines and trailing empty cells", () => {
    expect(parseCsv('a,b,c\r\n"x, y","said ""No""\r\nnext",\r\nz,,')).toEqual([
      ["a", "b", "c"],
      ["x, y", 'said "No"\r\nnext', ""],
      ["z", "", ""],
    ]);
    expect(() => parseCsv('a,"unclosed')).toThrow("Invalid CSV");
    expect(() => parseCsv('a,"closed" followed by junk')).toThrow("Invalid CSV");
  });

  it("loads all 46 vendor corrections in the eight categories and preserves the published key", () => {
    const index = indexCorrections(ledger);
    const rows = [...index.values()].flatMap((group) => [...group.values()]);
    expect(rows).toHaveLength(46);
    expect([...new Set(rows.map((row) => row.category))].sort()).toEqual([
      "ca-009-mortgage-interest",
      "ny-tuition-credit",
      "stated-no-beside-amount",
      "stated-no-beside-amount,attorney-fees-double-count",
      "stated-no-beside-amount,sep-cap,attorney-fees-double-count",
      "va-19a-19b",
      "va-age-blind-vs-eitc",
      "va-age-deduction",
    ]);
    const household = "ty25-va-005";
    const primary = "/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/VAWithholdingPrim";
    const spouse = "/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/VAWithholdingSecd";
    const published = new Map([
      [primary, 62],
      [spouse, 74],
      ["/ReturnState/ReturnDataState/Form760CG/Income/Exempts", 3460],
      ["/ReturnState/ReturnDataState/Form760CG/Income/DeductsSubTot", 20960],
      ["/ReturnState/ReturnDataState/Form760CG/Income/VATaxableIncm", -20479],
      ["/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/CredLowIncmIndivs", 0],
      ["/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/TotPymtsAndCreds", 153],
      ["/ReturnState/ReturnDataState/Form760CG/TaxDueOrRefund/AmountDue/AmtYouOwe", 47],
    ]);
    expect(applyCorrections(household, published, index)).toEqual(
      new Map([
        [primary, 134],
        [spouse, 2],
        ["/ReturnState/ReturnDataState/Form760CG/Income/Exempts", 1860],
        ["/ReturnState/ReturnDataState/Form760CG/Income/DeductsSubTot", 19360],
        ["/ReturnState/ReturnDataState/Form760CG/Income/VATaxableIncm", -18879],
        ["/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/CredLowIncmIndivs", 3],
        ["/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/TotPymtsAndCreds", 156],
        ["/ReturnState/ReturnDataState/Form760CG/TaxDueOrRefund/AmountDue/AmtYouOwe", 44],
      ]),
    );
    expect(published.get(primary)).toBe(62);
    expect(() =>
      applyCorrections(
        household,
        new Map([
          [primary, 63],
          [spouse, 74],
        ]),
        index,
      ),
    ).toThrow("Published value mismatch");
    expect(() => applyCorrections(household, new Map([[primary, 62]]), index)).toThrow("XML has no value");
    const withoutCredit = new Map(published);
    withoutCredit.delete("/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/CredLowIncmIndivs");
    expect(
      applyCorrections(household, withoutCredit, index).get("/ReturnState/ReturnDataState/Form760CG/PaymentsCredits/CredLowIncmIndivs"),
    ).toBe(3);
  });
});

describe("TaxCalcBench TY2025 input mapper", () => {
  it("merges extracted records and mortgage interest without replacing questionnaire facts", () => {
    const base = mapHousehold(questionnaire({ scha_gft: { cash60: { value: 100 } } }), "ny").input;
    const extracted = mapHousehold(questionnaire(), "us", {
      documents: { w2s: [{ id: "w", employer: "Synthetic", owner: "spouse", box1WagesCents: 100000, box2FedWithheldCents: 1000 }] },
    }).input;
    const merged = mergeExtractedInput(base, {
      ...extracted,
      scheduleA: {
        stateAndLocalTaxesCents: 2000,
        mortgageInterestCents: 3000,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    });
    expect(merged).toMatchObject({
      filingStatus: "single",
      state: "NY",
      w2s: [{ owner: "spouse", box1WagesCents: 100000 }],
      scheduleA: { charitableCashCents: 10000, mortgageInterestCents: 3000, stateAndLocalTaxesCents: 2000 },
    });
    expect(base.w2s).toHaveLength(0);
  });
  it("uses source-dollar amounts, honors No by default and reports unmapped fields", () => {
    const fixture = questionnaire({
      irs1040_schedule1: {
        paid_student_loan_interest: { value: "No" },
        student_interest: { value: 98.12 },
        qualified_educator: { value: true },
        tp_educator_exp_amount: { value: 250 },
      },
      ira_contributions_credits_screen: { value: false },
      ira: { IRAcontributionTP: { value: 2_000 } },
      hsa_credits_screen: { value: false },
      hsa: { hsaContribCurYrTP: { value: 2_500 }, hsaLastMonthRuleStatusTP: { value: "FAMILY" }, hsaStatusChangeDurYrTP: { value: false } },
      unknown_expense: { value: 50 },
    });
    const mapped = mapHousehold(fixture, "ny");
    expect(mapped.input).toMatchObject({
      state: "NY",
      filingStatus: "single",
      primaryAge: 40,
      educatorExpenses: { primaryExpensesCents: 25_000 },
    });
    expect(mapped.input.studentLoanInterest).toBeUndefined();
    expect(mapped.input.iraDeduction).toBeUndefined();
    expect(mapped.input.hsa).toBeUndefined();
    expect(mapped.warnings.filter((item) => item.includes("followed No"))).toHaveLength(3);
    expect(mapped.warnings.join("\n")).toContain("unknown_expense");
    const alternate = mapHousehold(fixture, "ny", { followStatedNo: false });
    expect(alternate.input.studentLoanInterest?.interestPaidCents).toBe(9_812);
    expect(alternate.input.iraDeduction?.primary?.traditionalContributionCents).toBe(200_000);
    expect(alternate.input.hsa?.directContributionsCents).toBe(250_000);
  });
});

describe("TaxCalcBench XML grading", () => {
  it("extracts federal element values and state attributes without resolving declarations", () => {
    const federal = "/Return/ReturnData/IRS1040/TotalIncomeAmt";
    const ny = "/ReturnState/ReturnDataState/processBO/composition/forms/IT201/NYSAGI_AMT/@claimed";
    expect(
      extractXmlDollars(
        '<?xml version="1.0"?><!--canary--><Return><ReturnData><IRS1040><TotalIncomeAmt> -25.00 </TotalIncomeAmt></IRS1040></ReturnData></Return>',
        [federal, ny],
      ),
    ).toEqual(new Map([[federal, -25]]));
    expect(
      extractXmlDollars(
        "<ReturnState><ReturnDataState><processBO><composition><forms><IT201><NYSAGI_AMT claimed='&#49;23'/></IT201></forms></composition></processBO></ReturnDataState></ReturnState>",
        [federal, ny],
      ),
    ).toEqual(new Map([[ny, 123]]));
    expect(() => extractXmlDollars("<!DOCTYPE Test><Test/>", [])).toThrow("unsupported XML");
    expect(() => extractXmlDollars("<Test><A>1</A><A>2</A></Test>", ["/Test/A"])).toThrow("Ambiguous");
    expect(() => extractXmlDollars("<Test><A>1.25</A></Test>", ["/Test/A"])).toThrow("integer-dollar");
  });

  it("runs the deterministic engine and grades both keys on an independent federal fixture", () => {
    const household = "ty25-us-001";
    const { input } = mapHousehold(questionnaire(), "us", {
      documents: {
        w2s: [{ id: "w2-1", employer: "Synthetic employer", owner: "primary", box1WagesCents: 1_000_000, box2FedWithheldCents: 30_000 }],
      },
    });
    const fields = [
      ["WagesAmt", 10_000],
      ["TotalIncomeAmt", 10_001],
      ["AdjustedGrossIncomeAmt", 10_000],
      ["TotalItemizedOrStandardDedAmt", 15_750],
      ["WithholdingTaxAmt", 300],
      ["TotalPaymentsAmt", 300],
      ["OverpaidAmt", 300],
      ["RefundAmt", 300],
    ] as const;
    const xml = `<Return><ReturnData><IRS1040>${fields.map(([tag, value]) => `<${tag}>${value}</${tag}>`).join("")}</IRS1040></ReturnData></Return>`;
    const correctionPath = "/Return/ReturnData/IRS1040/TotalIncomeAmt";
    const corrections = indexCorrections(
      `household,xpath,published,corrected,category\n${household},${correctionPath},10001,10000,synthetic`,
    );
    const cells = gradeHousehold(household, "us", xml, input, calculateReturn(input), corrections);
    expect(score(cells, "published")).toEqual({ exact: 18, withinOne: 19, total: 19, unavailable: 0 });
    expect(score(cells, "corrected")).toEqual({ exact: 19, withinOne: 19, total: 19, unavailable: 0 });
    expect(topDiscrepancies(cells, "published")).toEqual([
      { label: "Form 1040 line 9", count: 1, high: 0, low: 1, meanAbsoluteDollars: 1 },
    ]);
    expect(topDiscrepancies(cells, "corrected")).toEqual([]);
  });

  it("separates Virginia primary and spouse withholding and leaves no Virginia cell unavailable", () => {
    const { input } = mapHousehold(questionnaire({ irs1040: { filing_status: { value: "married_jointly" } } }), "va", {
      documents: {
        w2s: [
          {
            id: "1",
            employer: "A",
            owner: "primary",
            state: "VA",
            box1WagesCents: 2_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 13_400,
          },
          {
            id: "2",
            employer: "B",
            owner: "spouse",
            state: "VA",
            box1WagesCents: 1_400_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 200,
          },
        ],
      },
    });
    const xml =
      "<ReturnState><ReturnDataState><Form760CG><Income><Exempts>3460</Exempts><DeductsSubTot>20960</DeductsSubTot><VATaxableIncm>-20479</VATaxableIncm></Income><PaymentsCredits><VAWithholdingPrim>62</VAWithholdingPrim><VAWithholdingSecd>74</VAWithholdingSecd><CredLowIncmIndivs>0</CredLowIncmIndivs><TotPymtsAndCreds>153</TotPymtsAndCreds></PaymentsCredits><TaxDueOrRefund><AmountDue><AmtYouOwe>47</AmtYouOwe></AmountDue></TaxDueOrRefund></Form760CG></ReturnDataState></ReturnState>";
    const cells = gradeHousehold("ty25-va-005", "va", xml, input, calculateReturn(input), indexCorrections(ledger));
    expect(cells).toContainEqual({ label: "VA Form 760 line 19a", actual: 134, published: 62, corrected: 134 });
    expect(cells).toContainEqual({ label: "VA Form 760 line 19b", actual: 2, published: 74, corrected: 2 });
    expect(score(cells, "corrected").unavailable).toBe(0);
    expect(cells).toHaveLength(scoringFields("va").length);
  });
});
