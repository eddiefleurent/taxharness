export { BASIS_HEADER_SET, columnsFor, DESCRIPTION_HEADER_SET, PROCEEDS_HEADER_SET } from "./broker-dialect-columns.js";
export { normalizeHeader } from "./broker-dialect-headers.js";

import type { CapitalColumns } from "./broker-dialect-types.js";

export type { BrokerDialect, CapitalColumns, ReportingBoxLetter } from "./broker-dialect-types.js";
export {
  coveredStatus,
  coveredStatusFromNoncovered,
  detectBrokerDialect,
  isBrokerDisclaimerRow,
  isCryptoIncomeType,
  isDigitalAssetBox,
  isTotalOrSummaryRow,
  normalizeDateCell,
  normalizeOptionalPlaceholder,
  OPTIONAL_PLACEHOLDER,
  reportingBox,
} from "./broker-dialect-values.js";

export function isSplitGainsSummary(cols: CapitalColumns): boolean {
  return cols.splitGains && cols.acquired < 0 && cols.sold < 0 && cols.term < 0 && cols.box < 0;
}
