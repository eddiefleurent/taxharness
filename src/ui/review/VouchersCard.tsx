import { useContext, useEffect, useState } from "react";
import { computeSafeHarbor } from "../../parsers/carryforward.js";
import { formatUsd, mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type FilingReadiness, form1040BalanceLines, individualBreakAmounts } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { DownloadIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";
import { type PdfExportOptions, requestPdfExport, triggerBlobDownload } from "../shared/api.js";
import { isAbortError, useRequestGuard } from "../shared/async-guard.js";
import { ExportScope } from "../shared/export-scope.js";

type VoucherForm = NonNullable<PdfExportOptions["form"]>;

function estimatedTaxSummary(result: TaxCalculationResult) {
  const f = result.federal;
  const refundableCents = sumSafeCents([
    f.additionalChildTaxCreditCents,
    f.earnedIncomeCreditCents,
    f.educationRefundableCreditCents,
    f.netPremiumTaxCreditCents,
    individualBreakAmounts(f.individualBreaks).adoptionRefundableCreditCents,
  ]);
  const netTaxCents = Math.max(0, sumSafeCents([f.totalTaxCents, -refundableCents]));
  const requiredAnnualCents = Math.min(
    mulRateHalfUp(netTaxCents, 90, 100),
    computeSafeHarbor(netTaxCents, f.agiCents, result.filingStatus).requiredAnnualPaymentCents,
  );
  const rawTotalEstimatedTaxCents = Math.max(0, sumSafeCents([requiredAnnualCents, -f.totalWithheldCents]));
  const totalEstimatedTaxCents =
    f.roundingMode === "wholeDollar" ? roundToWholeDollarsCents(rawTotalEstimatedTaxCents) : rawTotalEstimatedTaxCents;
  const line14bCents = Math.max(0, sumSafeCents([netTaxCents, -f.totalWithheldCents]));
  return { thresholdMet: totalEstimatedTaxCents > 0 && line14bCents >= 100_000, totalEstimatedTaxCents, estimatedTaxYear: f.taxYear + 1 };
}

interface VouchersCardProps {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  readiness?: FilingReadiness | null;
  onServerReadiness?: (readiness: FilingReadiness, submittedInput?: TaxReturnInputDraft, epoch?: number) => void;
  serverReadinessEpoch?: number;
}

export function VouchersCard({ input, result, readiness, onServerReadiness, serverReadinessEpoch }: VouchersCardProps) {
  const [busyForm, setBusyForm] = useState<VoucherForm | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const scope = useContext(ExportScope);
  const guard = useRequestGuard();
  const balanceDueCents = form1040BalanceLines(result.federal).owedCents;
  const quarterly = estimatedTaxSummary(result);
  const blocked = readiness?.status === "draft";
  const primaryBlocker = blocked ? (readiness.reasons[0]?.message ?? "Resolve blocking items in 2. Review before exporting.") : null;

  useEffect(() => {
    void input;
    guard.cancel();
    setBusyForm(null);
    setMessage(null);
  }, [input, guard]);

  async function download(form: VoucherForm) {
    if (blocked || busyForm || guard.inFlight()) return;
    const { gen, signal } = guard.start();
    setBusyForm(form);
    setMessage(null);
    try {
      const exported = await requestPdfExport(input, false, signal, { form, scope });
      if (!guard.isCurrent(gen)) return;
      if (!exported.ok) {
        if (exported.readiness) onServerReadiness?.(exported.readiness, input, serverReadinessEpoch);
        setMessage({ text: exported.error, error: true });
        return;
      }
      triggerBlobDownload(exported.blob, exported.filename);
      setMessage({ text: `Downloaded ${exported.filename}`, error: false });
    } catch (error) {
      if (isAbortError(error) || !guard.isCurrent(gen)) return;
      setMessage({ text: error instanceof Error ? error.message : "Voucher download failed.", error: true });
    } finally {
      guard.finish(gen);
      setBusyForm((current) => (current === form ? null : current));
    }
  }

  const buttons: Array<{ form: VoucherForm; label: string; testId: string }> = [
    ...(balanceDueCents > 0
      ? [{ form: "1040v" as const, label: `Download Form 1040-V — pay ${formatUsd(balanceDueCents)}`, testId: "voucher-1040v-download" }]
      : []),
    { form: "4868", label: "Download Form 4868 extension voucher", testId: "voucher-4868-download" },
    ...(quarterly.thresholdMet
      ? [
          {
            form: "1040es" as const,
            label: `Download Form 1040-ES — ${formatUsd(quarterly.totalEstimatedTaxCents)} for ${quarterly.estimatedTaxYear}`,
            testId: "voucher-1040es-download",
          },
        ]
      : []),
  ];

  return (
    <section className="card" aria-labelledby="vouchers-title" data-testid="vouchers-card">
      <p className="section-kicker">Payment, extension &amp; quarterly vouchers</p>
      <h3 id="vouchers-title">Pay or extend by mail</h3>
      <p className="efile-note">
        Official IRS vouchers with your amounts filled in. Sign them, enclose any check, and mail each one separately as its instructions
        direct — or pay electronically instead and keep the voucher for your records.
      </p>
      <div className="efile-download">
        {buttons.map((button) => (
          <Button
            key={button.form}
            variant="secondary"
            data-testid={button.testId}
            disabled={busyForm !== null || blocked}
            title={primaryBlocker ?? undefined}
            onClick={() => void download(button.form)}
          >
            <DownloadIcon />
            {busyForm === button.form ? "Preparing…" : button.label}
          </Button>
        ))}
        {blocked && primaryBlocker ? (
          <span className="efile-note" data-testid="voucher-blocked-reason" role="status">
            {primaryBlocker}
          </span>
        ) : null}
      </div>
      {message ? (
        <p
          className={`efile-message${message.error ? " is-error" : ""}`}
          data-testid="voucher-message"
          role={message.error ? "alert" : "status"}
        >
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
