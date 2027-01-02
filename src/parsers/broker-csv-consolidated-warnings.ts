import { parseMoneyCents } from "./amount.js";
import { OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";

const MAX_COL_LABEL_LEN = 80;
const MAX_UNMAPPED_LIST_COLS = 10;
const MAX_CONSOLIDATED_WARNINGS = 200;

const NON_AMOUNT_METADATA_HEADERS = new Set(
  "1099div 1099int 1099b form formtype recordtype taxyear year payer payername payername1 payername2 payeraddress payercity payerstate payerzip payerzipcode payerpostalcode payercountry payerphone payertin payerein payerfedid payerfederalid payerstateid payerstateno payerstatenumber payerstateid1 payerstateid2 payerstateno1 payerstateno2 recipient recipientname recipientname1 recipientname2 recipientaddress recipientcity recipientstate recipientzip recipientzipcode recipientpostalcode recipienttin recipientssn recipientid recipientaccount recipientaccountnumber account accountid accountno accountnumber acctid acctno acctnumber tin ein ssn fedid federalid stateid stateidno stateidnumber stateidentificationno stateidentificationnumber stateid1 stateid2 stateidno1 stateidno2 state2 statecode2 box14state2 box15state2 box15stateid 15stateid box16stateid 16stateid cusip cusipno cusipnumber symbol ticker corrected void fatca fatcafilingrequirement foreigncountry foreigncountryorpossession foreigncountryoruspossession zip zipcode postalcode phone telephone".split(
    " ",
  ),
);

function unmappedNonZeroCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return null;
  try {
    const parsed = parseMoneyCents(trimmed, true);
    return parsed !== null && parsed !== 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function truncateColLabel(raw: string): string {
  return raw.length > MAX_COL_LABEL_LEN ? `${raw.slice(0, MAX_COL_LABEL_LEN - 3)}...` : raw;
}

export function cappedGainWarning(label: string, box2a: number, box2b: number, box2d: number): string | undefined {
  if (box2b <= box2a && box2d <= box2a - box2b) return undefined;
  return `${label}: 1099-DIV Box 2b and Box 2d amounts exceed Box 2a total capital gain distributions; the excess is not counted, verify Box 2a against your official 1099-DIV`;
}

export interface ConsolidatedWarningTracker {
  resetSection: () => void;
  push: (message: string) => void;
  warnUnmappedColumns: (
    row: readonly string[],
    activeHeaders: readonly string[],
    activeRawHeaders: readonly string[],
    mappedIndices: ReadonlySet<number>,
    formTag: "DIV" | "INT",
    label: string,
    hasMappedAmount: boolean,
    startCol?: number,
  ) => void;
  finalize: (lotWarnings?: readonly string[]) => string[];
}

export function createConsolidatedWarningTracker(): ConsolidatedWarningTracker {
  const sectionWarnings: string[] = [];
  let suppressedWarnings = 0;
  let warnedCols = new Set<string>();
  let warnedSkipped = new Set<string>();

  const push = (message: string): void => {
    if (sectionWarnings.length < MAX_CONSOLIDATED_WARNINGS) sectionWarnings.push(message);
    else suppressedWarnings++;
  };

  const resetSection = (): void => {
    warnedCols = new Set<string>();
    warnedSkipped = new Set<string>();
  };

  const warnUnmappedColumns = (
    row: readonly string[],
    activeHeaders: readonly string[],
    activeRawHeaders: readonly string[],
    mappedIndices: ReadonlySet<number>,
    formTag: "DIV" | "INT",
    label: string,
    hasMappedAmount: boolean,
    startCol = 1,
  ): void => {
    const unmappedCols: string[] = [];
    const unmappedIndices: number[] = [];
    let unmappedCount = 0;
    for (let col = startCol; col < row.length; col++) {
      const rawCell = row[col];
      if (!rawCell) continue;
      if (mappedIndices.has(col)) continue;
      const normalized = activeHeaders[col] ?? "";
      if (normalized && NON_AMOUNT_METADATA_HEADERS.has(normalized)) continue;
      if (unmappedNonZeroCents(rawCell) === null) continue;
      const colName = truncateColLabel((activeRawHeaders[col] ?? "").trim() || normalized || `column ${col + 1}`);
      unmappedCount++;
      if (unmappedCols.length < MAX_UNMAPPED_LIST_COLS) unmappedCols.push(colName);
      unmappedIndices.push(col);
      const key = `${formTag}:${col}`;
      if (warnedCols.has(key)) continue;
      warnedCols.add(key);
      push(`${label}: unsupported 1099-${formTag} column "${colName}" has non-zero amount and requires review`);
    }
    if (!hasMappedAmount && unmappedCount > 0) {
      const skippedKey = `${formTag}:${unmappedIndices.join(",")}`;
      if (warnedSkipped.has(skippedKey)) return;
      warnedSkipped.add(skippedKey);
      const extra = unmappedCount > MAX_UNMAPPED_LIST_COLS ? `, ... (+${unmappedCount - MAX_UNMAPPED_LIST_COLS} more)` : "";
      push(
        `${label}: skipped 1099-${formTag} row with no mapped non-zero boxes; unmapped columns (${unmappedCols.join(", ")}${extra}) require review`,
      );
    }
  };

  const finalize = (lotWarnings?: readonly string[]): string[] => {
    const warnings = lotWarnings ? [...sectionWarnings, ...lotWarnings] : [...sectionWarnings];
    const totalSuppressed = suppressedWarnings + Math.max(0, warnings.length - MAX_CONSOLIDATED_WARNINGS);
    if (totalSuppressed > 0) {
      const kept = Math.min(warnings.length, MAX_CONSOLIDATED_WARNINGS - 1);
      const dropped = suppressedWarnings + (warnings.length - kept);
      warnings.length = kept;
      warnings.push(`... ${dropped} additional warning(s) suppressed`);
    }
    return warnings;
  };

  return { resetSection, push, warnUnmappedColumns, finalize };
}
