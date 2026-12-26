import { copyFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";
import { AGI_IMPORTED, CSV_NAME, type E2eFixtures, PAYER, TAXABLE_INTEREST, TXF_NAME } from "./e2e-fixtures.js";

export function runUploadFlow(session: BrowserSession, fixtures: E2eFixtures): void {
  console.log("==> 7. Uploading synthetic 1099-B CSV and 1099-INT TXF");
  session.select('select[aria-label="Tax year"]', "2025");
  session.eval('document.querySelector("details.control-advanced").open = true');
  session.select('select[aria-label="Calculation mode"]', "wholeDollar");
  session.upload(".dropzone input[type=file][multiple]", [fixtures.csvPath, fixtures.txfPath]);
  session.waitText(CSV_NAME);
  session.waitText(TXF_NAME);
  session.clickButton("Parse 2 files locally");
  session.waitText(AGI_IMPORTED);
  requireAgi(session, AGI_IMPORTED);
  session.click('[data-testid="review-queue-toggle"]');
  session.waitText("missing cost basis");
  requireIncludes(session.bodyText(), `${CSV_NAME} · CSV record 2: missing cost basis`, "missing-basis import warning");
  session.clickButton("3. Results & Checks");
  session.waitFn('document.querySelector(".quick-check") !== null');
  session.waitFn(
    '(() => { const d = document.querySelector("[data-testid=document-processing-log]"); if (d && !d.open) d.querySelector("summary")?.click(); return !!d?.open && d.innerText.includes("No pages processed"); })()',
  );
  requireIncludes(session.bodyText(), "No page went to a model.", "local structured import");
  session.clickButton("4. File");
  session.waitText(TAXABLE_INTEREST);
  requireIncludes(session.bodyText(), TAXABLE_INTEREST, "imported taxable interest");
  session.clickButton("1. Documents");

  console.log("    Reimporting with a renamed copy of the TXF.");
  const copy = join(fixtures.dir, "example-credit-union-copy.txf");
  copyFileSync(fixtures.txfPath, copy);
  session.upload(".dropzone input[type=file][multiple]", [copy]);
  session.click("#ingest-mode-append");
  session.clickButton("Parse 1 file locally");
  session.waitFn(
    'document.querySelector(".dropzone")?.getAttribute("aria-busy") !== "true" && !document.querySelector(".file-queue .file-row")',
  );
  requireAgi(session, AGI_IMPORTED);

  console.log("==> 8. Confirming dependents and checking the imported transfer sheet");
  session.clickButton("2. Review");
  session.waitFn("!!document.querySelector('[data-testid=\"json-inspector-text\"]')");
  requireIncludes(session.run(["get", "text", '[data-testid="json-inspector-text"]']), PAYER, "TXF payer in JSON inspector");
  session.clickButton("Confirm no federal dependents");
  session.clickButton("4. File");
  session.waitText(TAXABLE_INTEREST);
  const sheet = session.eval(
    '[...document.querySelectorAll(".table-wrap tr")].map((row) => row.innerText.replace(/\\s+/g, " ").trim()).join("\\n")',
  );
  requireIncludes(sheet, `2b Taxable interest (Schedule B) ${TAXABLE_INTEREST}`, "taxable interest row");
  requireIncludes(sheet, `11a Adjusted Gross Income (AGI) ${AGI_IMPORTED}`, "AGI row");
  console.log(`    Imported AGI ${AGI_IMPORTED} and taxable interest ${TAXABLE_INTEREST} verified on the transfer sheet.`);
}

function requireAgi(session: BrowserSession, expected: string): void {
  const actual = session.eval('document.querySelector(".grid .value").textContent.trim()');
  if (actual !== expected) throw new Error(`FAIL: Federal AGI card is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}
