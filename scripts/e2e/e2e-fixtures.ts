import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatUsd } from "../../src/export/transfer-sheet.js";
import { parseCapitalCsv, parseTxf } from "../../src/parsers/index.js";
import { calculateReturn } from "../../src/tax/engine.js";

export const CSV_NAME = "crypto-1099b-lots.csv";
export const TXF_NAME = "example-credit-union.txf";
const UNKNOWN_LOT = "Unknown basis lot";
const RSU_LOT = "RSU vesting shares";
export const PAYER = "Example Credit Union";
const BROKER = "crypto-1099b-lots";

export const AGI_IMPORTED = "$11,200.00";
export const TAXABLE_INTEREST = "$1,200.00";

export interface E2eFixtures {
  dir: string;
  csvPath: string;
  txfPath: string;
}

export function writeE2eFixtures(): E2eFixtures {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-e2e-"));
  try {
    return writeE2eFixturesIn(dir);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function writeE2eFixturesIn(dir: string): E2eFixtures {
  const csvPath = join(dir, CSV_NAME);
  const txfPath = join(dir, TXF_NAME);
  writeFileSync(
    csvPath,
    [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box,Term",
      `"${UNKNOWN_LOT}","01/15/2025","06/15/2025","8000.00","UNKNOWN","B","Short Term"`,
      `"${RSU_LOT}","02/01/2025","08/01/2025","12000.00","10000.00","B","Short Term"`,
      "",
    ].join("\n"),
  );
  writeFileSync(txfPath, ["V042", `A${PAYER}`, "D12/31/2025", "^", "TD", "N287", "C1", "L1", `P${PAYER}`, "$1200.00", "^", ""].join("\n"));
  assertFixtureMath(csvPath, txfPath);
  return { dir, csvPath, txfPath };
}

function assertFixtureMath(csvPath: string, txfPath: string): void {
  const csv = parseCapitalCsv(readFileSync(csvPath, "utf8"), BROKER, CSV_NAME);
  const txf = parseTxf(readFileSync(txfPath, "utf8"));
  const unknown = csv.capitalLots[0];
  const rsu = csv.capitalLots[1];
  if (!unknown || !rsu || csv.capitalLots.length !== 2) {
    throw new Error("FAIL: synthetic CSV did not parse two capital lots");
  }
  if (unknown.costBasisCents !== 0 || unknown.proceedsCents !== 800_000 || unknown.source !== "1099-b") {
    throw new Error("FAIL: unknown-basis lot did not parse as a zero-basis 1099-B row");
  }
  if (rsu.costBasisCents !== 1_000_000 || rsu.proceedsCents !== 1_200_000 || rsu.adjustmentCents !== undefined) {
    throw new Error("FAIL: RSU lot did not parse with its printed basis and no adjustment");
  }
  if (!csv.warnings.some((message) => message.includes("missing cost basis"))) {
    throw new Error("FAIL: synthetic CSV did not warn about the missing cost basis");
  }
  const interest = txf.form1099Ints[0];
  if (interest?.box1InterestCents !== 120_000 || txf.form1099Ints.length !== 1) {
    throw new Error("FAIL: synthetic TXF did not parse $1,200.00 of Box 1 interest");
  }
  const imported = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    form1099Ints: txf.form1099Ints,
    capitalLots: csv.capitalLots,
  });
  const importedAgi = formatUsd(imported.federal.agiCents);
  if (importedAgi !== AGI_IMPORTED) {
    throw new Error(`FAIL: engine AGI ${importedAgi} differs from the e2e fixture ${AGI_IMPORTED}`);
  }
  if (formatUsd(imported.federal.taxableInterestCents) !== TAXABLE_INTEREST) {
    throw new Error("FAIL: engine taxable interest differs from the TXF fixture");
  }
}
