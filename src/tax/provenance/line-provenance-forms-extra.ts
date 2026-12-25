import { sumSafeCents } from "../core/money.js";
import { form1040Line32OtherPaymentsCents, scheduleThreePaymentsCents } from "../family-filing-readiness.js";
import { form1040Line38PenaltyCents } from "../form-1040-balance.js";
import { individualBreakAmounts } from "../individual-breaks.js";
import { lastStepId, singleFactLine } from "./line-provenance-forms.js";
import { type Ctx, includedDivEntries, includedIntEntries } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function buildForm1116(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const activeBasket = (basket: typeof fed.form1116) =>
    basket && (basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0) ? basket : undefined;
  const baskets = (
    [
      { basket: activeBasket(fed.form1116), category: "Passive", key: "passive", prefix: "", noun: "passive" },
      { basket: activeBasket(fed.form1116General), category: "General", key: "general", prefix: "General ", noun: "general" },
      {
        basket: activeBasket(fed.form1116ForeignBranch),
        category: "Foreign Branch",
        key: "branch",
        prefix: "Foreign branch ",
        noun: "foreign branch",
      },
      {
        basket: activeBasket(fed.form1116Section951a),
        category: "Section 951A",
        key: "s951a",
        prefix: "Section 951A ",
        noun: "section 951A",
      },
    ] as const
  ).filter((entry): entry is typeof entry & { basket: NonNullable<typeof fed.form1116> } => entry.basket !== undefined);

  const out: LineProvenance[] = [];
  for (const { basket, category, key, prefix, noun } of baskets) {
    const form = baskets.length > 1 ? `Form 1116 (${category})` : "Form 1116";
    const scope = `f1116.${key}`;
    const sourceForBasket = (): string => {
      if (key === "general")
        return input.foreignGeneralIncomeCents !== undefined ? "input.foreignGeneralIncomeCents" : "input.foreignGeneralTaxPaidCents";
      if (key === "branch")
        return input.foreignBranchIncomeCents !== undefined ? "input.foreignBranchIncomeCents" : "input.foreignBranchTaxPaidCents";
      if (key === "s951a")
        return input.foreignSection951aIncomeCents !== undefined
          ? "input.foreignSection951aIncomeCents"
          : "input.foreignSection951aTaxPaidCents";
      if (input.foreignPassiveIncomeCents !== undefined) return "input.foreignPassiveIncomeCents";
      if (includedDivEntries(input).some(({ div }) => div.box7ForeignTaxPaidCents > 0)) return "input.form1099Divs";
      if (includedIntEntries(input).some(({ int }) => (int.box6ForeignTaxPaidCents ?? 0) > 0)) return "input.form1099Ints";
      return "input.priorForeignTaxCreditCarryforwardCents";
    };
    const src = sourceForBasket();

    const b17 = singleFactLine(
      ctx,
      scope,
      form,
      "17",
      `Net foreign source ${noun} taxable income`,
      `1116.${key}.17`,
      `${form} line 17; IRC §904`,
      `Net foreign-source ${noun} category taxable income`,
      src,
      basket.netForeignPassiveIncomeCents,
    );
    const s17 = lastStepId(b17);
    const b21 = singleFactLine(
      ctx,
      scope,
      form,
      "21",
      `${prefix}foreign tax credit limitation`,
      `1116.${key}.21`,
      `${form} line 21; IRC §904(a)`,
      `Foreign tax credit limitation for ${noun} category`,
      src,
      basket.limitationCents,
      [s17],
    );
    const s21 = lastStepId(b21);
    const b35 = singleFactLine(
      ctx,
      scope,
      form,
      "35",
      `${prefix}foreign tax credit`,
      `1116.${key}.35`,
      `${form} line 35; Schedule 3 line 1; IRC §§27, 901`,
      `Allowed ${noun} category foreign tax credit`,
      src,
      basket.allowedCreditCents,
      [s21],
    );
    out.push(b17, b21, b35);

    if (basket.carryforwardOutCents > 0) {
      const s35 = lastStepId(b35);
      out.push(
        singleFactLine(
          ctx,
          scope,
          form,
          "Carryfwd",
          `${prefix}foreign tax credit carryforward`,
          `1116.${key}.carryfwd`,
          `${form}; IRC §904(c)`,
          `Unused ${noun} category foreign tax credit carried forward`,
          src,
          basket.carryforwardOutCents,
          [s35],
        ),
      );
    }
  }
  return out;
}

export function buildForm8889(ctx: Ctx): LineProvenance[] {
  const { fed } = ctx;
  if (!fed.hsa) return [];
  const out: LineProvenance[] = [];
  const hsaDistTaxable = sumSafeCents([fed.hsa.primary.taxableDistributionCents, fed.hsa.spouse?.taxableDistributionCents ?? 0]);
  const hsaDistTax = sumSafeCents([fed.hsa.primary.distributionAdditionalTaxCents, fed.hsa.spouse?.distributionAdditionalTaxCents ?? 0]);
  const rows: readonly [string, string, number, string][] = [
    ["13", "Health savings account (HSA) deduction", fed.hsa.deductionCents, "Form 8889 line 13; Schedule 1 line 13; IRC §223"],
    ["16", "Taxable HSA distributions", hsaDistTaxable, "Form 8889 line 16; Schedule 1 line 8f; IRC §223(f)(2)"],
    ["17b", "Additional 20% tax on HSA distributions", hsaDistTax, "Form 8889 line 17b; Schedule 2 line 17c; IRC §223(f)(4)"],
    [
      "20",
      "HSA Part III testing-period recapture income",
      fed.hsa.part3TotalIncomeCents,
      "Form 8889 line 20; Schedule 1 line 8f; IRC §223(b)(8)",
    ],
    [
      "21",
      "Additional 10% tax on HSA Part III recapture",
      fed.hsa.part3AdditionalTaxCents,
      "Form 8889 line 21; Schedule 2 line 17d; IRC §223(b)(8)",
    ],
  ];
  for (const [line, label, cents, cite] of rows) {
    if (cents > 0) out.push(singleFactLine(ctx, "f8889", "Form 8889", line, label, `8889.${line}`, cite, label, "input.hsa", cents));
  }
  return out;
}

export function buildForm8582(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  if (fed.passiveLossDisallowedCents <= 0 && !fed.form8582) return [];
  const out: LineProvenance[] = [];
  const src = input.scheduleEProperties?.length ? "input.scheduleEProperties" : "input.scheduleEOrdinaryIncomeCents";
  if (fed.form8582 && fed.form8582.specialAllowanceCents > 0) {
    out.push(
      singleFactLine(
        ctx,
        "f8582",
        "Form 8582",
        "9",
        "Special allowance for active rental real estate",
        "8582.9",
        "Form 8582 line 9; IRC §469(i)",
        "Special allowance for rental real estate with active participation",
        src,
        fed.form8582.specialAllowanceCents,
      ),
    );
  }
  out.push(
    singleFactLine(
      ctx,
      "f8582",
      "Form 8582",
      "11",
      "Passive activity losses allowed (Form 8582 / Schedule E)",
      "8582.11",
      "Form 8582 line 11; IRC §469",
      "Total passive activity losses allowed for the current tax year",
      src,
      fed.passiveLossAllowedCents,
    ),
  );
  if (fed.passiveLossDisallowedCents > 0) {
    out.push(
      singleFactLine(
        ctx,
        "f8582",
        "Form 8582",
        "Carryfwd",
        "Disallowed passive activity loss carryforward",
        "8582.carryfwd",
        "Form 8582; IRC §469(b)",
        "Suspended passive activity losses carried forward to future tax years",
        src,
        fed.passiveLossDisallowedCents,
      ),
    );
  }
  return out;
}

export function buildForm4684And5695(ctx: Ctx): LineProvenance[] {
  const { fed } = ctx;
  const out: LineProvenance[] = [];
  if (fed.form4684) {
    const f4684 = fed.form4684;
    const form4797Line14Cents = sumSafeCents([f4684.sectionBLine31NetShortTermCents, f4684.sectionBLine38aNetLongTermBusinessCents]);
    const rows: readonly [string, string, number, string, string][] = [
      [
        "18 (Sch A L15)",
        "Personal casualty and theft loss",
        f4684.scheduleALine15CasualtyLossCents,
        "4684.18",
        "Form 4684 Section A line 18; Schedule A line 15; IRC §165(h)",
      ],
      [
        "15 (Sch A L16)",
        "Net qualified disaster loss",
        f4684.netQualifiedDisasterLossCents,
        "4684.15",
        "Form 4684 Section A line 15; Schedule A line 16; IRC §165(h)",
      ],
      [
        "Sec B (Sch A L16)",
        "Income-producing property theft or casualty loss",
        f4684.sectionBScheduleALine16LossCents,
        "4684.secb.scha",
        "Form 4684 Section B; Schedule A line 16; IRC §165(c)(2)",
      ],
      [
        "Sec B (Form 4797 L14)",
        "Business casualty or theft gain/(loss)",
        form4797Line14Cents,
        "4684.secb.4797",
        "Form 4684 Section B; Form 4797 line 14; IRC §165(c)(1)",
      ],
    ];
    for (const [line, label, cents, ruleId, cite] of rows) {
      if (cents !== 0) out.push(singleFactLine(ctx, "f4684", "Form 4684", line, label, ruleId, cite, label, "input.form4684", cents));
    }
  }
  const f5695 = fed.individualBreaks?.form5695;
  if (f5695) {
    const p1 = f5695.partI;
    const add5695 = (line: string, label: string, cents: number, cite: string) => {
      if (cents > 0) out.push(singleFactLine(ctx, "f5695", "Form 5695", line, label, `5695.${line}`, cite, label, "input.form5695", cents));
    };
    if (fed.taxYear >= 2026) {
      add5695(
        "1",
        "Prior-year residential clean energy credit carryforward",
        p1.priorYearCarryforwardCents,
        "Form 5695 Part I line 1; IRC §25D",
      );
      add5695("3", "Residential clean energy credit (Part I)", p1.creditCents, "Form 5695 Part I line 3; Schedule 3 line 5a; IRC §25D");
      add5695("4", "Residential clean energy credit carryforward", p1.carryforwardToNextYearCents, "Form 5695 Part I line 4; IRC §25D(c)");
    } else {
      add5695("13", "Total residential clean energy credit available", p1.totalAvailableCents, "Form 5695 Part I line 13; IRC §25D");
      add5695("15", "Residential clean energy credit (Part I)", p1.creditCents, "Form 5695 Part I line 15; Schedule 3 line 5a; IRC §25D");
      add5695(
        "16",
        "Residential clean energy credit carryforward",
        p1.carryforwardToNextYearCents,
        "Form 5695 Part I line 16; IRC §25D(c)",
      );
      add5695(
        "32",
        "Energy efficient home improvement credit (Part II)",
        f5695.partII.creditCents,
        "Form 5695 Part II line 32; Schedule 3 line 5b; IRC §25C",
      );
    }
  }
  return out;
}

export function buildSupplementalFederalLines(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const out: LineProvenance[] = [];
  const breaks = individualBreakAmounts(fed.individualBreaks);
  const add1040 = (line: string, label: string, cents: number, source: string, cite: string, allowZero = false) => {
    if (cents !== 0 || allowZero)
      out.push(singleFactLine(ctx, "f1040", "Form 1040", line, label, `1040.${line}`, cite, label, source, cents));
  };
  add1040(
    "4b / 5b",
    "Taxable IRA distributions, pensions, and Roth conversions",
    fed.taxableIraAndPensionCents,
    "input.form1099Rs",
    "Form 1040 lines 4b/5b; IRC §408",
  );
  add1040("6a", "Social security benefits (gross)", fed.socialSecurityGrossCents ?? 0, "input.ssa1099s", "Form 1040 line 6a; IRC §86");
  add1040("6b", "Taxable social security benefits", fed.socialSecurityTaxableCents ?? 0, "input.ssa1099s", "Form 1040 line 6b; IRC §86");
  if (fed.earnedIncomeCredit)
    add1040("27a", "Earned income credit", fed.earnedIncomeCreditCents, "input.earnedIncomeCredit", "Form 1040 line 27a; IRC §32", true);
  if (fed.dependentCredits.schedule8812?.lines[27] !== undefined)
    add1040(
      "28",
      "Additional child tax credit",
      fed.additionalChildTaxCreditCents,
      "input.federalDependentCredits",
      "Form 1040 line 28; Schedule 8812; IRC §24(d)",
    );
  if (fed.form8863)
    add1040(
      "29",
      "Refundable American opportunity credit",
      fed.educationRefundableCreditCents,
      "input.form8863",
      "Form 1040 line 29; Form 8863; IRC §25A",
    );
  add1040(
    "31",
    "Schedule 3 payments",
    scheduleThreePaymentsCents(fed),
    fed.netPremiumTaxCreditCents !== 0 ? "input.form8962" : "input.w2s",
    "Form 1040 line 31; Schedule 3 line 15",
  );
  add1040(
    "32",
    "Other payments and refundable credits",
    form1040Line32OtherPaymentsCents(fed),
    fed.netPremiumTaxCreditCents !== 0 ? "input.form8962" : "input.w2s",
    "Form 1040 line 32",
  );
  const penalty = form1040Line38PenaltyCents(fed);
  if (penalty > 0)
    add1040(
      "38",
      "Estimated tax penalty (Form 2210, line 19)",
      penalty,
      input.form2210 ? "input.form2210" : "input.fedEstimatedPaymentsCents",
      "Form 1040 line 38; Form 2210; IRC §6654",
    );
  if (fed.form2210) {
    const src2210 = input.form2210 ? "input.form2210" : "input.fedEstimatedPaymentsCents";
    out.push(
      singleFactLine(
        ctx,
        "f2210",
        "Form 2210",
        "9",
        "Required annual payment",
        "2210.9",
        "Form 2210 line 9; IRC §6654",
        "Required annual payment",
        src2210,
        fed.form2210.requiredAnnualPaymentCents,
      ),
    );
    if (fed.form2210.shortfallCents > 0) {
      out.push(
        singleFactLine(
          ctx,
          "f2210",
          "Form 2210",
          "Shortfall",
          "Estimated tax safe-harbor shortfall",
          "2210.shortfall",
          "Form 2210; IRC §6654",
          "Safe-harbor payment shortfall",
          src2210,
          fed.form2210.shortfallCents,
        ),
      );
    }
    if ((fed.form2210.estimatedPenaltyCents ?? 0) > 0) {
      out.push(
        singleFactLine(
          ctx,
          "f2210",
          "Form 2210",
          "19",
          "Estimated tax penalty",
          "2210.19",
          "Form 2210 line 19; IRC §6654",
          "Estimated tax underpayment penalty",
          src2210,
          fed.form2210.estimatedPenaltyCents ?? 0,
        ),
      );
    }
  }
  if (breaks.saversCreditCents !== 0) {
    out.push(
      singleFactLine(
        ctx,
        "f8880",
        "Form 8880",
        "12",
        "Retirement savings contributions credit",
        "8880.12",
        "Form 8880 line 12; Schedule 3 line 4; IRC §25B",
        "Saver's credit",
        "input.saversCredit",
        breaks.saversCreditCents,
      ),
    );
  }
  return out;
}
