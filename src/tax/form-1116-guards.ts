import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { totalForeignPassiveIncomeCents } from "./credits.js";
import { basketVintages } from "./form-1116-vintages.js";

const FORM_1116_SECTION = { section: "review-section-advanced-forms-form1116" } as const;

export function foreignTaxCapViolations(input: TaxReturnInput): EngineWarning[] {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const violations: EngineWarning[] = [];

  const passivePrior =
    basketVintages(input, "passive", input.priorForeignTaxCreditCarryforwardCents)?.priorCents ??
    input.priorForeignTaxCreditCarryforwardCents;
  const generalPrior =
    basketVintages(input, "general", input.priorForeignGeneralTaxCreditCarryforwardCents)?.priorCents ??
    input.priorForeignGeneralTaxCreditCarryforwardCents;
  const branchPrior =
    basketVintages(input, "foreign_branch", input.priorForeignBranchTaxCreditCarryforwardCents)?.priorCents ??
    input.priorForeignBranchTaxCreditCarryforwardCents;

  const hasNonPassiveActivity =
    input.foreignGeneralIncomeCents !== undefined ||
    input.foreignGeneralTaxPaidCents > 0 ||
    generalPrior > 0 ||
    input.foreignBranchIncomeCents !== undefined ||
    input.foreignBranchTaxPaidCents > 0 ||
    branchPrior > 0 ||
    input.foreignSection951aIncomeCents !== undefined ||
    input.foreignSection951aTaxPaidCents > 0;

  if (totalForeignPassiveIncomeCents(input) === undefined) {
    if (passivePrior > 0) {
      violations.push({
        code: "FTC_FORM_1116_REQUIRED",
        message: `A prior-year foreign tax credit carryforward (${formatUsd(passivePrior)}) disqualifies the direct-credit election. Provide foreign passive income to compute Form 1116; the carryforward is not claimed without it.`,
        target: FORM_1116_SECTION,
      });
    } else {
      const includedOwner = (owner?: string) => params.includesSpouseWages || owner !== "spouse";
      const paidCents = sumSafeCents([
        ...input.form1099Divs.filter((f) => includedOwner(f.owner)).map((f) => f.box7ForeignTaxPaidCents),
        ...input.form1099Ints.filter((f) => includedOwner(f.owner)).map((f) => f.box6ForeignTaxPaidCents ?? 0),
      ]);
      const capCents = params.federal.directForeignTaxCreditCapCents;
      const divIndex = input.form1099Divs.findIndex((f) => includedOwner(f.owner) && f.box7ForeignTaxPaidCents > 0);
      const intIndex = input.form1099Ints.findIndex((f) => includedOwner(f.owner) && (f.box6ForeignTaxPaidCents ?? 0) > 0);
      const passiveTarget =
        divIndex >= 0
          ? ({ group: "form1099Divs", index: divIndex, field: "box7ForeignTaxPaidCents" } as const)
          : intIndex >= 0
            ? ({ group: "form1099Ints", index: intIndex, field: "box6ForeignTaxPaidCents" } as const)
            : FORM_1116_SECTION;
      if (paidCents > capCents) {
        violations.push({
          code: "FTC_FORM_1116_REQUIRED",
          message: `Foreign tax paid (${formatUsd(paidCents)}) exceeds the direct-credit cap (${formatUsd(capCents)}) without complete passive foreign-source income inputs. Provide foreign passive income for every slip with foreign tax (or total passive income) to compute Form 1116; the credit is capped at ${formatUsd(capCents)}.`,
          target: passiveTarget,
        });
      } else if (paidCents > 0 && hasNonPassiveActivity) {
        violations.push({
          code: "FTC_FORM_1116_REQUIRED",
          message: `Passive foreign tax paid (${formatUsd(paidCents)}) requires passive foreign-source income on Form 1116 because another Form 1116 category is active. Provide foreign passive income for every slip with foreign tax (or total passive income) to compute Form 1116.`,
          target: passiveTarget,
        });
      }
    }
  }

  const generalTaxTotal = sumSafeCents([input.foreignGeneralTaxPaidCents, generalPrior]);
  if (input.foreignGeneralIncomeCents === undefined && generalTaxTotal > 0) {
    violations.push({
      code: "FTC_FORM_1116_REQUIRED",
      message: `General-category foreign tax (${formatUsd(generalTaxTotal)}) requires general-category foreign-source income. Provide general-category foreign-source income to compute Form 1116.`,
      target: FORM_1116_SECTION,
    });
  }

  const branchTaxTotal = sumSafeCents([input.foreignBranchTaxPaidCents, branchPrior]);
  if (input.foreignBranchIncomeCents === undefined && branchTaxTotal > 0) {
    violations.push({
      code: "FTC_FORM_1116_REQUIRED",
      message: `Foreign-branch category foreign tax (${formatUsd(branchTaxTotal)}) requires foreign-branch foreign-source income. Provide foreign-branch foreign-source income to compute Form 1116.`,
      target: FORM_1116_SECTION,
    });
  }

  if (input.foreignSection951aIncomeCents === undefined && input.foreignSection951aTaxPaidCents > 0) {
    violations.push({
      code: "FTC_FORM_1116_REQUIRED",
      message: `Section 951A category foreign tax (${formatUsd(input.foreignSection951aTaxPaidCents)}) requires section 951A foreign-source income. Provide section 951A foreign-source income to compute Form 1116.`,
      target: FORM_1116_SECTION,
    });
  }

  return violations;
}
