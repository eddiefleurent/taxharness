import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";

export function summarizeInvestmentIncome(input: TaxReturnInput, line: LineMath["line"]) {
  const usTreasuryInterestCents = sumSafeCents(input.form1099Ints.map((f) => f.box3UsTreasuryInterestCents));
  const taxableInterestCents = line(
    sumSafeCents([sumSafeCents(input.form1099Ints.map((f) => f.box1InterestCents)), usTreasuryInterestCents]),
  );
  const taxExemptInterestCents = line(
    sumSafeCents([
      sumSafeCents(input.form1099Ints.map((f) => f.box8TaxExemptInterestCents)),
      sumSafeCents(input.form1099Divs.map((f) => f.exemptInterestDividendsCents)),
    ]),
  );
  const ordinaryDividendsCents = line(sumSafeCents(input.form1099Divs.map((f) => f.box1aOrdinaryDividendsCents)));
  const qualifiedDividendsCents = line(
    sumSafeCents(input.form1099Divs.map((f) => Math.min(f.box1bQualifiedDividendsCents, f.box1aOrdinaryDividendsCents))),
  );
  const capitalGainDistributionsCents = line(sumSafeCents(input.form1099Divs.map((f) => f.box2aCapitalGainDistCents)));
  const clampedBox2b = (f: TaxReturnInput["form1099Divs"][number]) =>
    Math.min(f.box2bUnrecap1250GainCents ?? 0, f.box2aCapitalGainDistCents);
  const unrecaptured1250DistributionsCents = line(sumSafeCents(input.form1099Divs.map(clampedBox2b)));
  const collectibles28DistributionsCents = line(
    sumSafeCents(
      input.form1099Divs.map((f) =>
        Math.min(f.box2dCollectiblesGainCents ?? 0, sumSafeCents([f.box2aCapitalGainDistCents, -clampedBox2b(f)])),
      ),
    ),
  );
  const section199aDividendsCents = line(sumSafeCents(input.form1099Divs.map((f) => f.section199aDividendsCents)));
  const foreignTaxCreditCents = line(
    sumSafeCents([
      ...input.form1099Divs.map((f) => f.box7ForeignTaxPaidCents),
      ...input.form1099Ints.map((f) => f.box6ForeignTaxPaidCents ?? 0),
    ]),
  );
  const usTreasuryDividendCents = sumSafeCents(input.form1099Divs.map((f) => f.usTreasuryDividendCents));
  return {
    usTreasuryInterestCents,
    taxableInterestCents,
    taxExemptInterestCents,
    ordinaryDividendsCents,
    qualifiedDividendsCents,
    capitalGainDistributionsCents,
    unrecaptured1250DistributionsCents,
    collectibles28DistributionsCents,
    section199aDividendsCents,
    foreignTaxCreditCents,
    usTreasuryDividendCents,
  };
}
