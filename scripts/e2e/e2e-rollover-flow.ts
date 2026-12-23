import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";
import { auditRolloverDialog } from "./e2e-rollover-flows.js";
import { PRIOR_YEAR_PACKET } from "./rollover-fixture.js";

export const PRIOR_PDF_NAME = "2024 Form 1040.pdf";
const DIALOG_TITLE = "Start 2025 from your filed 2024 return";

export function runPriorYearRolloverFlow(session: BrowserSession, dir: string): void {
  console.log("==> 9. Starting 2025 from a filed 2024 return PDF");
  const pdfPath = join(dir, PRIOR_PDF_NAME);
  writeFileSync(pdfPath, "%PDF-1.4\n%synthetic filed return\n%%EOF\n");
  session.eval(`(() => {
    const original = window.fetch.bind(window);
    window.__taxharnessExtractCalls = 0;
    window.fetch = (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes("/api/filed-packet/extract")) {
        window.__taxharnessExtractCalls += 1;
        return Promise.resolve(new Response(${JSON.stringify(JSON.stringify({ draft: PRIOR_YEAR_PACKET }))}, { status: 200, headers: { "content-type": "application/json" } }));
      }
      return original(input, init);
    };
    return "stubbed";
  })()`);
  session.clickButton("1. Documents");
  session.upload(".dropzone input[type=file][multiple]", [pdfPath]);
  session.waitText(DIALOG_TITLE);
  session.waitFn(`!!document.querySelector('[role="dialog"] [data-testid="filed-pdf-extraction"]')`);
  auditRolloverDialog(session, "consent step", 1);
  session.click('[data-testid="filed-pdf-consent"]');
  session.clickButton("Extract with my OpenRouter key");
  session.waitFn("document.querySelectorAll('[data-testid=\"filed-evidence-row\"]').length === 1");
  session.click('[data-testid="filed-evidence"] input[type="checkbox"]');
  session.clickButton("Confirm extracted lines");
  session.waitText("Short-term capital loss carryover");
  auditRolloverDialog(session, "carryover review", 2);
  requireIncludes(session.bodyText(), "From your filed 2024 return, not reviewed yet", "unreviewed provenance badge");
  session.click('[data-testid="prior-year-rollover-reviewed"]');
  session.waitText("Reviewed by you");
  session.clickButton("Add to my 2025 return");
  session.waitFn(`!document.body.innerText.includes(${JSON.stringify(DIALOG_TITLE)})`);
  session.waitText("Added reviewed carryovers from your filed 2024 return.");
  const calls = session.eval("String(window.__taxharnessExtractCalls)");
  if (calls !== "1") throw new Error(`FAIL: expected one extraction request after consent, saw ${calls}`);
  if (session.bodyText().includes(PRIOR_PDF_NAME)) throw new Error("FAIL: the filed return PDF was queued as a tax document");
  console.log("    Reviewed carryovers from the filed 2024 return were added without queuing the PDF.");
}
