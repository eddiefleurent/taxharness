import { buildFilingPlan, type FilingPlan } from "../../export/filing-plan/filing-plan.js";
import { stateFilingPortalsFor } from "../../export/state-filing-portals.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Badge } from "../components/primitives.js";

export function FilingPlanCards({
  input,
  result,
  plan: providedPlan,
}: {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  plan?: FilingPlan;
}) {
  const plan = providedPlan ?? buildFilingPlan(input, result);
  const statePortals = stateFilingPortalsFor(plan.statePortals.map((portal) => portal.code));
  const paper = plan.paperPacket;
  const address = paper.irsMailingAddress;

  return (
    <section className="review-subsection" aria-labelledby="filing-plan-title" data-testid="filing-plan">
      <div className="review-group-head">
        <div>
          <p className="section-kicker">Filing plan</p>
          <h3 id="filing-plan-title">Provider eligibility, official portals &amp; paper packet</h3>
        </div>
        <Badge tone={plan.readyToFile ? "success" : "warning"} data-testid="filing-plan-status">
          {plan.readyToFile
            ? "Ready to file"
            : `${plan.blockingReasons.length} blocking ${plan.blockingReasons.length === 1 ? "reason" : "reasons"}`}
        </Badge>
      </div>

      <div className="card review-row" data-testid="filing-plan-options">
        <h4>Compare provider eligibility &amp; cost</h4>
        {plan.options.map((option) => (
          <div key={option.id} data-testid={`filing-option-${option.id}`}>
            <div className="review-row-head">
              <strong>{option.name}</strong>
              <div className="review-row-meta">
                {option.recommended && <Badge tone="success">Recommended</Badge>}
                <Badge tone={option.eligible ? "accent" : "danger"}>{option.eligible ? "Eligible" : "Not eligible"}</Badge>
              </div>
            </div>
            <p className="efile-note">
              <strong>Cost:</strong> {option.estimatedCostUsd}
              {option.eligible ? "" : " (not eligible for this return)"}
            </p>
            {option.disqualifiers.length > 0 && (
              <p className="efile-note">
                <strong>Not eligible:</strong> {option.disqualifiers.join(" ")}
              </p>
            )}
          </div>
        ))}
      </div>

      {statePortals.length > 0 && (
        <div className="card review-row" data-testid="state-filing-portals">
          <h4>Official state e-file &amp; payment portals</h4>
          {statePortals.map((portal) => (
            <div key={portal.code} data-testid={`state-portal-${portal.code}`}>
              <strong>
                {portal.stateName} ({portal.code}) — {portal.agencyName}
              </strong>
              <div className="filing-links">
                <a
                  href={portal.efileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`${portal.code} e-file portal (${portal.stateName} official site)`}
                >
                  {portal.code} e-file portal
                </a>
                <a
                  href={portal.paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Pay ${portal.code} tax (${portal.stateName} official payment portal)`}
                >
                  Pay {portal.code} tax
                </a>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card review-row" data-testid="paper-filing-packet">
        <h4>Paper filing, IRS Direct Pay &amp; required attachments</h4>
        <div className="filing-links">
          <a href={paper.directPayUrl} target="_blank" rel="noopener noreferrer">
            Pay with IRS Direct Pay
          </a>
        </div>
        <p className="efile-note" data-testid="irs-mailing-address">
          <strong>IRS mailing address:</strong> {address.address || "Set your state of residence to look up the Form 1040 mailing address."}
        </p>
        {address.mailWithPaymentEnclosed && (
          <p className="efile-note">
            <strong>With payment enclosed (Form 1040-V):</strong> {address.mailWithPaymentEnclosed}
          </p>
        )}
        <p className="efile-note">{address.note}</p>
        <h4>Required attachments</h4>
        {paper.requiredAttachments.length > 0 ? (
          <ul className="efile-steps" data-testid="required-attachments">
            {paper.requiredAttachments.map((attachment) => (
              <li key={attachment}>{attachment}</li>
            ))}
          </ul>
        ) : (
          <p className="efile-note">No extra attachments identified for this return.</p>
        )}
        <p className="efile-note">
          {paper.supported
            ? "Official IRS paper packet PDFs are supported for this tax year."
            : "Official paper packet PDFs are not bundled for this tax year."}
        </p>
        <h4>Hand-fill PII reminder</h4>
        <p className="efile-note">
          Never type these into your browser or share them with TaxHarness. Print your packet and hand-fill these fields privately:
        </p>
        <ul className="efile-steps" data-testid="hand-fill-pii">
          {paper.handFillPiiFields.map((field) => (
            <li key={field}>{field}</li>
          ))}
        </ul>
      </div>

      <div className="card review-row" data-testid="official-filing-channels">
        <h4>Official filing channels</h4>
        {plan.officialChannels.map((channel) => (
          <p key={channel.id} className="efile-note">
            <strong>{channel.name}:</strong> {channel.guidance}
          </p>
        ))}
      </div>
    </section>
  );
}
