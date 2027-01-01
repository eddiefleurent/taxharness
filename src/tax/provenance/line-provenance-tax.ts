import { federalTaxTableMidpointCents } from "../brackets.js";
import { form1040LineLabels } from "../core/index.js";
import { type Ctx, finish, priorLine, trace } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function line16(ctx: Ctx): LineProvenance {
  const { input, fed, final } = ctx;
  const t = trace("16", "Tax");
  const taxable = t.step(
    "taxable-income",
    "1040.15.taxable",
    "Form 1040 line 15",
    "Taxable income from line 15",
    [final.get("15") ?? ""],
    fed.taxableIncomeCents,
  );
  if (fed.form8615?.applies) {
    t.step("income-tax", "1040.16.form8615", "Form 8615 line 18", "Tax as computed under Form 8615", [taxable], fed.incomeTaxCents);
    return finish(ctx, t);
  }
  const worksheet = fed.taxEvaluatedPreferentialWorksheet ?? fed.preferentialTaxCents > 0;
  const midpoint = worksheet ? undefined : federalTaxTableMidpointCents(fed.taxableIncomeCents, input.roundingMode);
  const ordinaryBase =
    midpoint === undefined
      ? taxable
      : t.step(
          "table-midpoint",
          "1040.16.table-midpoint",
          "Form 1040 Tax Table",
          "Use the tax-table income band midpoint as the bracket calculation base",
          [taxable],
          midpoint,
        );
  const ord = t.step(
    "ordinary",
    "1040.16.ordinary",
    "IRC §1; Tax Table / Tax Computation Worksheet",
    worksheet
      ? "Ordinary tax component after the preferential worksheet comparison"
      : midpoint === undefined
        ? "Apply the ordinary brackets directly to taxable income"
        : "Apply the ordinary brackets to the tax-table midpoint",
    [ordinaryBase],
    fed.ordinaryTaxCents,
  );
  const pref = worksheet
    ? t.step(
        "preferential",
        "1040.16.preferential",
        "IRC §1(h); Qualified Dividends and Capital Gain Tax Worksheet",
        fed.preferentialTaxCents > 0
          ? "Tax on qualified dividends and net capital gain at preferential rates"
          : "Qualified dividends and net capital gain taxed at 0% under the Qualified Dividends and Capital Gain Tax Worksheet",
        [taxable],
        fed.preferentialTaxCents,
      )
    : t.component(
        "preferential",
        {
          ruleId: "1040.16.preferential",
          citation: "IRC §1(h); Qualified Dividends and Capital Gain Tax Worksheet",
          statement: "Tax on qualified dividends and net capital gain at preferential rates",
          zeroStatement: "No preferential-rate income -> $0",
          zeroReason: "No qualified dividends or net capital gain taxed at preferential rates",
        },
        [taxable],
        fed.preferentialTaxCents,
      );
  t.total("income-tax", "1040.16.total", "Form 1040 line 16", "Tax is ordinary plus preferential-rate tax", [
    { id: ord, amountCents: fed.ordinaryTaxCents },
    { id: pref, amountCents: fed.preferentialTaxCents },
  ]);
  return finish(ctx, t);
}

export function line24(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const totalTaxLine = form1040LineLabels(fed.taxYear).totalTax;
  const t = trace(totalTaxLine, "Total tax");
  const before =
    fed.totalTaxCents -
    (fed.seTaxCents +
      fed.niitCents +
      fed.additionalMedicareTaxCents +
      fed.earlyDistributionPenaltyCents +
      (fed.form5329?.totalPartThreeTaxCents ?? 0) +
      (fed.form5329?.totalPartFourTaxCents ?? 0) +
      (fed.form5329?.totalPartNineTaxCents ?? 0) +
      fed.otherTaxesCents +
      (fed.hsa?.additionalTaxesCents ?? 0));
  const credits = t.step(
    "tax-after-credits",
    "1040.22.after-credits",
    "Form 1040 lines 17-22; Schedules 2 and 3",
    "Tax after nonrefundable credits (line 16 plus AMT, less credits including Schedule R via Schedule 3 line 6d)",
    fed.amtCents > 0
      ? [priorLine(final, "16"), priorLine(final, `Schedule 2::${form1040LineLabels(fed.taxYear).schedule2Amt}`)]
      : [priorLine(final, "16")],
    before,
  );
  t.total("total-tax", "1040.24.total", `Form 1040 line ${totalTaxLine}`, "Total tax is tax after credits plus other taxes", [
    { id: credits, amountCents: before },
    { id: priorLine(final, "23"), amountCents: fed.totalTaxCents - before },
  ]);
  return finish(ctx, t);
}
