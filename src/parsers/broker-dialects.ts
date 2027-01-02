export { BASIS_HEADER_SET, columnsFor, DESCRIPTION_HEADER_SET, PROCEEDS_HEADER_SET } from "./broker-dialect-columns.js";
export { DA_FORM_HEADERS, DTI_HEADERS, normalizeHeader } from "./broker-dialect-headers.js";

import type { CapitalColumns } from "./broker-dialect-types.js";

export type { BrokerDialect, CapitalColumns, ReportingBoxLetter } from "./broker-dialect-types.js";
export {
  brokerReportedStatus,
  brokerReportedStatusFromNonBroker,
  coveredStatus,
  coveredStatusFromNoncovered,
  detectBrokerDialect,
  hasDateCell,
  isBrokerDisclaimerRow,
  isCapitalSummaryLabel,
  isCryptoIncomeType,
  isDigitalAssetBox,
  isSummaryLabel,
  isTotalOrSummaryRow,
  normalizeDateCell,
  normalizeOptionalPlaceholder,
  OPTIONAL_PLACEHOLDER,
  reportingBox,
} from "./broker-dialect-values.js";

export function isSplitGainsSummary(cols: CapitalColumns): boolean {
  return cols.splitGains && cols.acquired < 0 && cols.sold < 0 && cols.term < 0 && cols.box < 0;
}
