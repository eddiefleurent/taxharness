import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateFederalIncomeSources } from "../../src/tax/federal-income-sources.ts";

export function run(c) {
  const filingStatus = c.single ? "single" : "mfj";
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus, roundingMode: "cents", ...c.input });
  const s = calculateFederalIncomeSources(input, taxParamsFor(2025, filingStatus), makeLineMath("cents"), undefined, c.override);
  return {
    warnings: Array.isArray(s.form4562Warnings),
    wages: [s.primaryW2WagesCents, s.spouseW2WagesCents, s.wagesBeforeTipsCents],
    profits: [s.primarySeProfitCents, s.spouseSeProfitCents, s.primaryFarmProfitCents, s.spouseFarmProfitCents],
    activity: s.hasScheduleCActivity,
    net: s.seNetEarningsCents,
    ira: s.taxableIraAndPensionCents,
    cap: s.oilGasBreaks?.taxableIncome65PercentCapCents ?? null,
    gain: s.combinedCapitalGainLossCents,
    long: s.netLongTermGainLossCents,
    home: s.homeSaleRecognizedLongTermCents,
    rate: s.scheduleD.rate28GainCents ?? null,
    ordinary: s.form4797OrdinaryLossCents,
  };
}
