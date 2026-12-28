import type { EngineRecords, NormalizedPage } from "../../ai/index.js";
import {
  ExtractedForm1098ESchema,
  ExtractedForm1099GSchema,
  ExtractedForm1099KSchema,
  ExtractedForm1099QSchema,
  ExtractedForm1099SaSchema,
  ExtractedFormSsa1099Schema,
  ExtractedFormW2GSchema,
  toEngine1098E,
  toEngine1099G,
  toEngine1099K,
  toEngine1099Q,
  toEngine1099Sa,
  toEngineSsa1099,
  toEngineW2G,
} from "../../ai/index.js";
import type { FilingStatus } from "../../tax/core/schemas.js";
import type { W2OwnerHints } from "../types.js";
import { mapNativeRecords, resolveIndividualOwner, type UncertainOwnerNotice, uncertainOwnerWarningMessage } from "./native-record-map.js";
import { reportedStates, withStateRows } from "./native-state-rows.js";

export function mapNativeInfoReturns(
  page: NormalizedPage,
  id: string,
  hints: W2OwnerHints | undefined,
  failures?: string[],
  warnings?: string[],
  filingStatus: FilingStatus = "mfj",
  uncertainOwners?: UncertainOwnerNotice[],
): EngineRecords[] {
  const noteUncertain = (uncertain: boolean, formKey: string, formLabel: string, index: number) => {
    if (uncertain) {
      uncertainOwners?.push({ formLabel, path: `${formKey}[${index}]`, message: uncertainOwnerWarningMessage(formLabel) });
    }
  };
  const gs = mapNativeRecords(
    page.form1099Gs,
    `${id}-1099g`,
    (row, recordId, payer, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = withStateRows(
        row,
        toEngine1099G(
          ExtractedForm1099GSchema.parse({
            id: recordId,
            payerName: payer,
            owner: resolved.owner,
            box1UnemploymentCents: row.box1UnemploymentCents ?? null,
            box2StateLocalRefundCents: row.box2StateLocalRefundCents ?? null,
            box3RefundYear: row.box3RefundTaxYear ?? null,
            box4FederalWithholdingCents: row.box4FedWithheldCents ?? null,
            box11StateWithholdingCents: reportedStates(row)[0]?.stateTaxWithheldCents ?? null,
            state: reportedStates(row)[0]?.state ?? null,
          }),
        ),
      );
      noteUncertain(resolved.uncertain, "form1099Gs", "Form 1099-G", index);
      return mapped;
    },
    failures,
  );
  const ks = mapNativeRecords(
    page.form1099Ks,
    `${id}-1099k`,
    (row, recordId, payer, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = withStateRows(
        row,
        toEngine1099K(
          ExtractedForm1099KSchema.parse({
            id: recordId,
            payerName: payer,
            owner: resolved.owner,
            box1aGrossAmountCents: row.box1aGrossAmountCents ?? null,
            box4FederalWithholdingCents: row.box4FedWithheldCents ?? null,
            box8StateWithholdingCents: reportedStates(row)[0]?.stateTaxWithheldCents ?? null,
            state: reportedStates(row)[0]?.state ?? null,
            isPersonalOrNonBusiness: row.isPersonalOrNonBusiness ?? false,
          }),
        ),
      );
      noteUncertain(resolved.uncertain, "form1099Ks", "Form 1099-K", index);
      return mapped;
    },
    failures,
  );
  const w2gs = mapNativeRecords(
    page.formW2Gs,
    `${id}-w2g`,
    (row, recordId, payer, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = withStateRows(
        row,
        toEngineW2G(
          ExtractedFormW2GSchema.parse({
            id: recordId,
            payerName: payer,
            owner: resolved.owner,
            box1GrossWinningsCents: row.box1GrossWinningsCents ?? null,
            box2DateWon: row.box2DateWon ?? null,
            box5Transaction: row.box5Transaction ?? null,
            box4FederalWithholdingCents: row.box4FedWithheldCents ?? null,
            box15StateWithholdingCents: reportedStates(row)[0]?.stateTaxWithheldCents ?? null,
            state: reportedStates(row)[0]?.state ?? null,
          }),
        ),
      );
      noteUncertain(resolved.uncertain, "formW2Gs", "Form W-2G", index);
      return mapped;
    },
    failures,
  );
  const es = mapNativeRecords(
    page.form1098Es,
    `${id}-1098e`,
    (row, recordId, lender, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = toEngine1098E(
        ExtractedForm1098ESchema.parse({
          id: recordId,
          lenderName: lender,
          owner: resolved.owner,
          box1StudentLoanInterestCents: row.box1StudentLoanInterestCents ?? null,
        }),
      );
      noteUncertain(resolved.uncertain, "form1098Es", "Form 1098-E", index);
      return mapped;
    },
    failures,
  );
  const qs = mapNativeRecords(
    page.form1099Qs,
    `${id}-1099q`,
    (row, recordId, payer, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = toEngine1099Q(
        ExtractedForm1099QSchema.parse({
          id: recordId,
          payerName: payer,
          recipientName: row.recipientName ?? undefined,
          owner: resolved.owner,
          box1GrossDistributionCents: row.box1GrossDistributionCents ?? null,
          box2EarningsCents: row.box2EarningsCents ?? null,
          box3BasisCents: row.box3BasisCents ?? null,
          accountType: row.box5AccountType ?? null,
        }),
        warnings,
      );
      noteUncertain(resolved.uncertain, "form1099Qs", "Form 1099-Q", index);
      return mapped;
    },
    failures,
  );
  const sas = mapNativeRecords(
    page.form1099SAs,
    `${id}-1099sa`,
    (row, recordId, payer, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = toEngine1099Sa(
        ExtractedForm1099SaSchema.parse({
          id: recordId,
          payerName: payer,
          recipientName: row.recipientName ?? undefined,
          owner: resolved.owner,
          box1GrossDistributionCents: row.box1GrossDistributionCents ?? null,
          box2EarningsOnExcessCents: row.box2EarningsOnExcessCents ?? null,
          distributionCode: row.box3DistributionCode ?? null,
          box4FmvOnDateOfDeathCents: row.box4FmvOnDateOfDeathCents ?? null,
          accountType: row.box5AccountType ?? null,
        }),
      );
      noteUncertain(resolved.uncertain, "form1099SAs", "Form 1099-SA", index);
      return mapped;
    },
    failures,
  );
  const ssa1099s = mapNativeRecords(
    page.ssa1099s,
    `${id}-ssa1099`,
    (row, _recordId, _payer, index) => {
      const resolved = resolveIndividualOwner(row, hints, filingStatus);
      const mapped = toEngineSsa1099(
        ExtractedFormSsa1099Schema.parse({
          recipientName: row.recipientName ?? undefined,
          recipient: resolved.owner,
          box5NetBenefitsCents: row.box5NetBenefitsCents ?? null,
          box6FederalTaxWithheldCents: row.box6VoluntaryTaxWithheldCents ?? null,
        }),
      );
      noteUncertain(resolved.uncertain, "ssa1099s", "Form SSA-1099", index);
      return mapped;
    },
    failures,
  );
  const batches: EngineRecords[] = [
    { kind: "1099_g", records: gs },
    { kind: "1099_k", records: ks },
    { kind: "w2_g", records: w2gs },
    { kind: "form_1098e", records: es },
    { kind: "1099_q", records: qs },
    { kind: "1099_sa", records: sas },
    { kind: "ssa_1099", records: ssa1099s },
  ];
  return batches.filter((batch) => batch.records.length > 0);
}
