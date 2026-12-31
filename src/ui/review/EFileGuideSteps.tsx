import type { buildFilingPlan } from "../../export/filing-plan/filing-plan.js";
import { formatUsd } from "../../tax/core/money.js";
import { form1040LineLabels } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { HUB_EXPORT_ERRORS } from "../shared/export-scope.js";
import type { GuideStep } from "../shared/return-guide.js";

export type GuidePath = "freetaxusa" | "cashapp" | "desktop";

export const TXF_EXPORT_ERRORS: Record<string, string> = {
  ...HUB_EXPORT_ERRORS,
  export_reconciliation_failed:
    "TXF export was blocked because totals did not reconcile to the exact cent. Review your inputs and try again.",
  export_validation_failed: "TXF export failed validation. Review your inputs and try again.",
};

export function Figure({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="efile-figure">
      <span>{label}</span>
      <strong>{formatUsd(cents)}</strong>
    </div>
  );
}

function Step({ step, active }: { step: GuideStep; active: boolean }) {
  return (
    <li data-step={active ? step.key : undefined}>
      <strong>{step.title}.</strong> {step.body}
    </li>
  );
}

interface StepsProps {
  result: TaxCalculationResult;
  extra: readonly GuideStep[];
  states: readonly GuideStep[];
  active: boolean;
}

export function FreeTaxUsaSteps({ result, extra, states, active }: StepsProps) {
  const f = result.federal;
  const capitalGainLine = form1040LineLabels(f.taxYear).capitalGain;
  return (
    <ol className="efile-steps">
      <li>
        <strong>Check eligibility and fees.</strong> Confirm your year, forms and states are supported before starting.
      </li>
      <li>
        <strong>Wages.</strong> Enter each W-2 Box 1 as wages and Box 2 as federal withholding. TaxHarness total: {formatUsd(f.wagesCents)}.
      </li>
      <li>
        <strong>Interest and dividends.</strong> Enter 1099-INT Box 1, 2, 3, and 8. Enter 1099-DIV Box 1a, 1b, 2a, 2b, 2d, 3, and 7.
        TaxHarness totals leave out 1099-DIV Box 3. Taxable interest: {formatUsd(f.taxableInterestCents)}. Ordinary dividends:{" "}
        {formatUsd(f.ordinaryDividendsCents)}.
      </li>
      <li>
        <strong>Capital gains.</strong> Enter each sale from the transfer sheet above. Check which import formats the provider accepts and
        review every imported sale.
      </li>
      {extra.map((step) => (
        <Step key={step.key} step={step} active={active} />
      ))}
      <li>
        <strong>Check Form 1040 line {capitalGainLine}.</strong> TaxHarness shows {formatUsd(f.scheduleD.allowableCapitalGainLossCents)}.
        Match AGI {formatUsd(f.agiCents)} and taxable income {formatUsd(f.taxableIncomeCents)}.
      </li>
      {states.map((step) => (
        <Step key={step.key} step={step} active={active} />
      ))}
      <li>
        <strong>Review and e-file.</strong> Confirm the refund or amount owed, then check the final price before submitting.
      </li>
    </ol>
  );
}

export function CashAppSteps({ result, extra, states, active }: StepsProps) {
  const f = result.federal;
  const capitalGainLine = form1040LineLabels(f.taxYear).capitalGain;
  return (
    <ol className="efile-steps">
      <li>
        <strong>Open Cash App Taxes.</strong> Choose federal{states.length > 0 ? " and state" : ""}, then start a new return for the tax
        year.
      </li>
      <li>
        <strong>W-2.</strong> Add each employer. Wages {formatUsd(f.wagesCents)}, federal withholding from Box 2, state wages and Box 17
        withholding.
      </li>
      <li>
        <strong>1099-INT and 1099-DIV.</strong> Use the interest and dividend totals above. Keep 1099-INT Box 3 Treasury interest and Box 8
        tax-exempt interest separate. Enter 1099-INT Box 2 and 1099-DIV Box 2b, 2d, and 3 as printed. TaxHarness totals leave out 1099-DIV
        Box 3.
      </li>
      <li>
        <strong>Stocks and crypto.</strong> Add each sale from the transfer sheet. Check the provider’s instructions for reporting sales.
        Short-term net {formatUsd(f.scheduleD.netShortTermGainLossCents)}, long-term net {formatUsd(f.scheduleD.netLongTermGainLossCents)}.
      </li>
      {extra.map((step) => (
        <Step key={step.key} step={step} active={active} />
      ))}
      {states.map((step) => (
        <Step key={step.key} step={step} active={active} />
      ))}
      {states.length > 0 && (
        <li>
          <strong>State filing support.</strong>{" "}
          {states.length > 1
            ? "Confirm support for every state and residency period before starting. If any are missing, choose another provider."
            : "Confirm state coverage and fees before submitting."}
        </li>
      )}
      <li>
        <strong>Review and e-file.</strong> Match Form 1040 line {capitalGainLine} at {formatUsd(f.scheduleD.allowableCapitalGainLossCents)}{" "}
        and the refund or amount owed before you submit.
      </li>
    </ol>
  );
}

export function formatFormList(labels: readonly string[]): string {
  const [first, second] = labels;
  if (first === undefined) return "";
  if (second === undefined) return first;
  if (labels.length === 2) return `${first} and ${second}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1) ?? ""}`;
}

export function buildPaths(plan: ReturnType<typeof buildFilingPlan>): ReadonlyArray<{ id: GuidePath; label: string; price: string }> {
  const free = plan.options.find((option) => option.id === "freetaxusa");
  const cash = plan.options.find((option) => option.id === "cashapp");
  const txf = plan.options.find((option) => option.id === "txf");
  return [
    { id: "freetaxusa", label: "FreeTaxUSA", price: free ? (free.eligible ? free.estimatedCostUsd : "Not eligible") : "$0 federal" },
    {
      id: "cashapp",
      label: "Cash App Taxes",
      price: cash ? (cash.eligible ? cash.estimatedCostUsd : "Not eligible") : "$0 federal / $0 state",
    },
    {
      id: "desktop",
      label: "TurboTax Desktop / H&R Block / CPA",
      price: txf ? (txf.eligible ? "$0 TXF export" : "No TXF records") : ".txf import",
    },
  ];
}
