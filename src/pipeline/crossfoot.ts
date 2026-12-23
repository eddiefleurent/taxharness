import type { NormalizedPage } from "../ai/index.js";
import { sumSafeCents } from "../tax/core/money.js";

export { crossfootSales } from "../ai/index.js";

export function crossfootBoxes(page: Partial<NormalizedPage>) {
  const findings: { path: string; message: string; code?: "empty_read" }[] = [];
  for (const key of ["capitalLots", "form1099BSummaries"] as const) {
    for (const [index, row] of (page[key] ?? []).entries()) {
      const identifiable =
        row.gainLossCents !== undefined ||
        ("description" in row && !!row.description) ||
        ("quantity" in row && !!row.quantity) ||
        ("dateSold" in row && !!row.dateSold) ||
        ("dateAcquired" in row && !!row.dateAcquired);
      if (!row.voided && identifiable && row.proceedsCents === undefined && row.basisCents === undefined && row.washSaleCents === undefined)
        findings.push({
          code: "empty_read",
          path: `${key}[${index}]`,
          message: "A broker sale was identified without usable sale amounts. Verify proceeds and basis.",
        });
    }
  }
  const check = (path: string, amount: number | undefined, gross: number | undefined, description: string, anchor: string) => {
    if (amount === undefined || (gross === undefined ? amount <= 0 : amount <= gross)) return;
    findings.push({
      path,
      message:
        gross === undefined
          ? `${description} was reported, but the amount for ${anchor} is missing. Verify the printed boxes.`
          : `${description} exceeds ${anchor}. Verify the printed boxes.`,
    });
  };
  const gross = (...amounts: (number | undefined)[]) =>
    amounts.some((value) => value !== undefined) ? sumSafeCents(amounts.map((value) => value ?? 0)) : undefined;
  for (const [index, row] of (page.w2s ?? []).entries())
    if (!row.voided) check(`w2s[${index}]`, row.box2FedWithheldCents, row.box1WagesCents, "W-2 federal withholding", "wages");
  for (const [index, row] of (page.form1099Rs ?? []).entries()) {
    if (row.voided) continue;
    const path = `form1099Rs[${index}]`;
    check(path, row.box2aTaxableAmountCents, row.box1GrossDistributionCents, "1099-R taxable amount", "the gross distribution");
    check(path, row.box4FedWithheldCents, row.box1GrossDistributionCents, "1099-R federal withholding", "the gross distribution");
  }
  for (const [index, row] of (page.form1099Divs ?? []).entries()) {
    if (row.voided) continue;
    const path = `form1099Divs[${index}]`;
    check(path, row.box1bQualifiedDividendsCents, row.box1aOrdinaryDividendsCents, "1099-DIV qualified dividends", "ordinary dividends");
    check(
      path,
      row.box2dCollectiblesGainCents,
      row.box2aCapitalGainDistributionsCents,
      "1099-DIV collectibles (28%) gain",
      "capital gain distributions",
    );
    if (
      (row.box2bUnrecap1250GainCents ?? 0) > 0 &&
      (row.box2dCollectiblesGainCents ?? 0) > 0 &&
      row.box2aCapitalGainDistributionsCents !== undefined &&
      (row.box2dCollectiblesGainCents ?? 0) <= row.box2aCapitalGainDistributionsCents
    ) {
      check(
        path,
        sumSafeCents([row.box2bUnrecap1250GainCents ?? 0, row.box2dCollectiblesGainCents ?? 0]),
        row.box2aCapitalGainDistributionsCents,
        "1099-DIV unrecaptured section 1250 and collectibles gains",
        "capital gain distributions",
      );
    }
    check(
      path,
      row.box4FedWithheldCents,
      gross(
        row.box1aOrdinaryDividendsCents,
        row.box2aCapitalGainDistributionsCents,
        row.box3NondividendDistributionsCents,
        row.box12ExemptInterestDividendsCents,
      ),
      "1099-DIV federal withholding",
      "distributions",
    );
  }
  for (const [index, row] of (page.form1099Ints ?? []).entries()) {
    if (row.voided) continue;
    check(
      `form1099Ints[${index}]`,
      row.box4FedWithheldCents,
      gross(row.box1InterestCents, row.box3UsTreasuryInterestCents, row.box8TaxExemptInterestCents),
      "1099-INT federal withholding",
      "interest",
    );
  }
  return findings;
}
