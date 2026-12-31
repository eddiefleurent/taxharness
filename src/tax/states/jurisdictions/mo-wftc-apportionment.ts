import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StateModule } from "../types.js";

export function withMoPartYearApportionment(
  residentModule: StateModule<"MO">,
  worldwideIncome: (input: TaxReturnInput, federal: StateFederalContext, math: LineMath) => number,
): StateModule<"MO"> {
  const module = withRatioOfTaxApportionment(residentModule, "Form MO-1040 (Form MO-NRI)", worldwideIncome);
  return {
    code: "MO",
    calculate(input, federal, math) {
      const base = module.calculate(input, federal, math);
      if (!base.apportionment || base.state.status !== "calculated") return base;
      const postCredit = base.postApportionmentCreditCents ?? 0;
      if (postCredit <= 0) return base;
      const apportionment = base.apportionment;
      return {
        ...base,
        apportionment: {
          ...apportionment,
          calculate(entry, ratio, reciprocity) {
            const statutory = apportionment.calculate(entry, ratio, reciprocity);
            const prePostCreditFullTaxCents = sumSafeCents([base.state.totalTaxCents, postCredit]);
            const preCreditTaxCents = math.applyRationalRate(prePostCreditFullTaxCents, ratio.num, ratio.den);
            const appliedPostCreditCents = Math.min(preCreditTaxCents, postCredit);
            return {
              ...statutory,
              lines: statutory.lines.flatMap((line) =>
                line.line === "Full"
                  ? [
                      { ...line, amountCents: prePostCreditFullTaxCents },
                      {
                        line: "PreCreditTax",
                        label: "Apportioned MO income tax before post-apportionment credit",
                        amountCents: preCreditTaxCents,
                      },
                      { line: "PostCredit", label: "MO unprorated post-apportionment credit", amountCents: appliedPostCreditCents },
                    ]
                  : [line],
              ),
            };
          },
        },
      };
    },
  };
}
