import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertServerBuild, readDistBuild, readServerSourceStamp } from "../../src/server/build.js";
import { runA11yFlow } from "./e2e-a11y.js";
import { runAdvancedTechFlow } from "./e2e-advanced-tech-flow.js";
import { BrowserSession } from "./e2e-browser.js";
import { runBusinessFlow } from "./e2e-business-flow.js";
import { runContrastFlow } from "./e2e-contrast.js";
import { runEfileGuideFlow } from "./e2e-efile-guide.js";
import { writeE2eFixtures } from "./e2e-fixtures.js";
import { runHubWorkpaperFlow } from "./e2e-hub-workpaper-flow.js";
import { runInternationalFlow } from "./e2e-international-flow.js";
import { runMobileViewportFlow } from "./e2e-mobile-viewport.js";
import { runMultiStateFlow } from "./e2e-multistate-flow.js";
import { runPassThroughFlow } from "./e2e-pass-through-flow.js";
import { PRIOR_PDF_NAME, runPriorYearRolloverFlow } from "./e2e-rollover-flow.js";
import { auditRolloverDialogDismissal, runSecondOpinionFlatPdfFlow, writeFlatFiledReturnPdf } from "./e2e-rollover-flows.js";
import { openWorkbenchWithSample, runSavedDraftRestoreFlow, runWorkbenchFlow } from "./e2e-sample-flow.js";
import { runScheduleAFlow } from "./e2e-schedule-a-flow.js";
import { runSlipsFlow } from "./e2e-slips-flow.js";
import { runTaxBreaksFlow } from "./e2e-tax-breaks-flow.js";
import { runUploadFlow } from "./e2e-upload-flow.js";

const url = process.env.TAXHARNESS_URL ?? "http://127.0.0.1:8787";
const session = new BrowserSession();
let artifactDir: string | undefined;

async function assertFreshBuild(baseUrl: string): Promise<void> {
  const local = readDistBuild("dist");
  const source = readServerSourceStamp(resolve(process.cwd(), "src"));
  let response: Response;
  try {
    response = await fetch(new URL("/health", baseUrl), { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`FAIL: could not reach ${baseUrl}/health within 5s (${detail}). Start the server from this worktree.`);
  }
  const health: unknown = await response.json().catch(() => null);
  assertServerBuild(local, source, health, baseUrl);
}

try {
  const fixtures = writeE2eFixtures();
  artifactDir = fixtures.dir;
  console.log(`==> 1. Opening ${url}`);
  await assertFreshBuild(url);
  session.open(url);
  runWorkbenchFlow(session, fixtures.dir);
  openWorkbenchWithSample(session, url);
  session.clickButton("4. File");
  runEfileGuideFlow(session, join(fixtures.dir, "guide.txf"));
  session.eval("localStorage.clear()");
  session.goto(url);
  session.waitFn(`!!document.querySelector('select[aria-label="Tax year"]')`);
  runUploadFlow(session, fixtures);
  runPriorYearRolloverFlow(session, fixtures.dir);
  auditRolloverDialogDismissal(session, join(fixtures.dir, PRIOR_PDF_NAME));
  runSecondOpinionFlatPdfFlow(session, url, await writeFlatFiledReturnPdf(fixtures.dir));
  console.log("==> Checking workbench flows for zero page errors");
  const errors = session.errors();
  if (errors) throw new Error(`FAIL: browser page errors detected:\n${errors}`);
  runSavedDraftRestoreFlow(session, url);
  const restoreErrors = session.errors();
  if (restoreErrors) throw new Error(`FAIL: saved-draft restoration page errors:\n${restoreErrors}`);
  runPassThroughFlow(session, url);
  const passThroughErrors = session.errors();
  if (passThroughErrors) throw new Error(`FAIL: pass-through card page errors:\n${passThroughErrors}`);
  runInternationalFlow(session, url);
  runMultiStateFlow(session, url);
  runScheduleAFlow(session, url);
  runBusinessFlow(session, url);
  runTaxBreaksFlow(session, url);
  runAdvancedTechFlow(session, url);
  runSlipsFlow(session, url);
  runHubWorkpaperFlow(session, url);
  runContrastFlow(session, url);
  runA11yFlow(session, url);
  runMobileViewportFlow(session, url);
  console.log("PASS: All TaxHarness Review & Export Workbench E2E checks passed!");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  try {
    session.close();
  } finally {
    if (artifactDir && process.env.KEEP_E2E_ARTIFACTS !== "1") {
      rmSync(artifactDir, { recursive: true, force: true });
    }
  }
}

if (process.exitCode) process.exit(process.exitCode);
