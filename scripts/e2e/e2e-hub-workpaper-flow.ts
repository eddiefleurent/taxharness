import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { readCanonicalZip, writeCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";
import { HUB_HOUSEHOLD, hubCleanupScript, runHubControlsFlow } from "./e2e-hub-controls-flow.js";

const HUB = '[data-testid="hub-drawer"]';
const HUB_OPEN = '[data-testid="hub-drawer-open"]';
const MODAL = '[data-testid="workpaper-modal"]';
const MODAL_OPEN = '[data-testid="workpaper-open"]';
const REPORT = '[data-testid="workpaper-report"]';
const EMPLOYER = "Jordan Example Works";

const RowsSchema = z.array(z.object({ path: z.string(), status: z.string(), sha: z.string() }));

function writeWageDraft(session: BrowserSession): void {
  const options = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } as const;
  saveDraft(
    {
      options,
      taxInput: {
        ...options,
        w2s: [{ id: "hub-w2", owner: "primary", employer: EMPLOYER, box1WagesCents: 8_250_000, box2FedWithheldCents: 900_000 }],
      },
      confirmations: {},
      importWarnings: [],
    },
    {
      getItem: () => null,
      setItem: (key, value) => {
        session.eval(`localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`);
      },
      removeItem: (key) => {
        session.eval(`localStorage.removeItem(${JSON.stringify(key)})`);
      },
    },
    { ownerId: "device", isSample: false },
  );
}

function text(session: BrowserSession, selector: string): string {
  return session.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
}

function pressEscapeAndCheckFocus(session: BrowserSession, dialog: string, trigger: string, label: string): void {
  session.run(["press", "Escape"]);
  session.waitFn(`!document.querySelector(${JSON.stringify(dialog)})`);
  const focused = session.eval(`document.activeElement?.matches(${JSON.stringify(trigger)}) ? "trigger" : "elsewhere"`);
  if (focused !== "trigger") throw new Error(`FAIL: ${label} Escape did not return focus to its button`);
}

function assertKeyboardTrap(session: BrowserSession, dialog: string, label: string): void {
  for (let step = 0; step < 12; step++) {
    session.run(["press", "Tab"]);
    const inside = session.eval(`document.activeElement?.closest(${JSON.stringify(dialog)}) ? "inside" : "outside"`);
    if (inside !== "inside") throw new Error(`FAIL: ${label} lost keyboard focus to the page behind it after ${step + 1} Tab presses`);
  }
}

function auditDialog(session: BrowserSession, dialog: string, label: string): void {
  for (const [width, height] of [
    ["1280", "900"],
    ["320", "568"],
  ] as const) {
    session.run(["set", "viewport", width, height]);
    assertDomAudit(session, `${label} at ${width}px`);
    assertAxeWcag21Aa(session, [dialog], `${label} at ${width}px`);
  }
  session.run(["set", "viewport", "1280", "900"]);
}

function openByKeyboard(session: BrowserSession, trigger: string, dialog: string): void {
  session.run(["scrollintoview", trigger]);
  session.eval(`document.querySelector(${JSON.stringify(trigger)})?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  session.waitFn(`!!document.querySelector(${JSON.stringify(dialog)})`);
}

function reportRows(session: BrowserSession): z.infer<typeof RowsSchema> {
  return RowsSchema.parse(
    JSON.parse(
      session.eval(
        `JSON.stringify([...document.querySelectorAll(${JSON.stringify(`${REPORT} tbody tr`)})].map((tr) => ({ path: tr.querySelector("th")?.textContent ?? "", status: tr.querySelector("td")?.textContent ?? "", sha: tr.querySelector("code")?.textContent ?? "" })))`,
      ),
    ),
  );
}

function verifyFile(session: BrowserSession, path: string, expected: string): string {
  session.upload('[data-testid="workpaper-file"]', [path]);
  session.waitFn(`(document.querySelector(${JSON.stringify(REPORT)})?.textContent ?? "").includes(${JSON.stringify(expected)})`);
  return text(session, REPORT);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function captureExportedZip(session: BrowserSession, dir: string): string {
  session.eval(`(() => {
    window.__workpaperZip = undefined;
    const original = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      URL.createObjectURL = original;
      blob.arrayBuffer().then((buffer) => {
        let binary = "";
        for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
        window.__workpaperZip = btoa(binary);
      });
      return original.call(URL, blob);
    };
    return "armed";
  })()`);
  session.eval(`document.querySelector('[data-testid="workpaper-export"]')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  try {
    session.waitFn(`typeof window.__workpaperZip === "string"`);
  } catch (error) {
    throw new Error(`FAIL: no workpaper ZIP was downloaded. The modal shows: ${text(session, MODAL)}`, { cause: error });
  }
  requireIncludes(text(session, MODAL), "Downloaded the redacted workpaper bundle", "export confirmation");
  const zipPath = join(dir, "workpaper-redacted.zip");
  writeFileSync(zipPath, Buffer.from(session.eval("window.__workpaperZip"), "base64"), { mode: 0o600 });
  return zipPath;
}

function exportAndVerify(session: BrowserSession, dir: string): void {
  const zipPath = captureExportedZip(session, dir);
  if (!existsSync(zipPath)) throw new Error("FAIL: the workpaper ZIP was not exported");
  const bytes = new Uint8Array(readFileSync(zipPath));
  if (Buffer.from(bytes).toString("latin1").includes(EMPLOYER)) throw new Error("FAIL: the redacted bundle still names the employer");
  const read = readCanonicalZip(bytes);
  if (!read.ok) throw new Error(`FAIL: the downloaded bundle is not a canonical workpaper ZIP (${read.error})`);

  const report = verifyFile(session, zipPath, "Verified");
  requireIncludes(report, "$0.00 drift on every line", "zero-cent recomputation");
  const rows = reportRows(session);
  const artifacts = read.entries.filter((entry) => entry.path !== "manifest.json");
  if (rows.length !== artifacts.length) throw new Error(`FAIL: report lists ${rows.length} files, bundle has ${artifacts.length}`);
  for (const entry of artifacts) {
    const row = rows.find((candidate) => candidate.path === entry.path);
    if (row?.status !== "Verified" || row.sha !== sha256(entry.bytes)) {
      throw new Error(`FAIL: ${entry.path} is not shown as verified with its own SHA-256: ${JSON.stringify(row)}`);
    }
  }
  console.log(`    Downloaded the redacted bundle and verified ${artifacts.length} files by SHA-256 with $0.00 drift.`);

  const receipts = artifacts.find((entry) => entry.path === "receipts.json");
  if (!receipts) throw new Error("FAIL: the bundle has no receipts.json");
  const tamperedPath = join(dir, "workpaper-tampered.zip");
  const tampered = read.entries.map((entry) =>
    entry === receipts ? { ...entry, bytes: new TextEncoder().encode(`${new TextDecoder().decode(entry.bytes)} `) } : entry,
  );
  writeFileSync(tamperedPath, writeCanonicalZip(tampered), { mode: 0o600 });
  const failed = verifyFile(session, tamperedPath, "Hash mismatch");
  requireIncludes(failed, "Failed", "tampered bundle verdict");
  requireIncludes(failed, "Recalculation was skipped", "tampered bundle recomputation");
  const flagged = reportRows(session).filter((row) => row.status !== "Verified");
  if (flagged.length !== 1 || flagged[0]?.path !== "receipts.json") {
    throw new Error(`FAIL: the tampered bundle should flag only receipts.json, got ${JSON.stringify(flagged)}`);
  }
  console.log("    A one-byte change to receipts.json failed closed and flagged exactly that file.");
}

function deleteHubReturns(session: BrowserSession): void {
  session.eval(hubCleanupScript());
  session.waitFn(`typeof window.__taxharnessHubCleanup === "string"`);
}

function reloadKeepsHubReturn(session: BrowserSession): void {
  const open = text(session, HUB_OPEN);
  requireIncludes(open, "Returns Hub: Wages 2025", "open Hub return before reload");
  session.eval(`window.__beforeReload = true; setTimeout(() => window.location.reload(), 0); "reloading"`);
  session.waitFn(
    `window.__beforeReload === undefined && document.querySelector(${JSON.stringify(HUB_OPEN)})?.textContent === ${JSON.stringify(open)} && document.querySelector('[data-testid="hub-sync-status"]')?.dataset.status === "saved"`,
  );
  console.log("    Reloaded the page and the same Hub return reopened with auto-save on.");
}

export function runHubWorkpaperFlow(session: BrowserSession, baseUrl: string): void {
  console.log(
    "==> 11c. Returns Hub and audit workpapers: save, roll forward, compare, status, amend, rename, delete, export, verify, tamper, axe-core and keyboard",
  );
  const dir = mkdtempSync(join(tmpdir(), "taxharness-e2e-hub-"));
  session.eval("localStorage.clear()");
  try {
    writeWageDraft(session);
    session.goto(new URL("/", baseUrl).href);
    session.waitFn(`!!document.querySelector('[aria-label="Return summary"]') && !!document.querySelector(${JSON.stringify(HUB_OPEN)})`);

    openByKeyboard(session, HUB_OPEN, HUB);
    session.waitFn(`!!document.querySelector('[data-testid="hub-save-current"]')`);
    session.fill(`${HUB} .hub-save input:not([placeholder])`, HUB_HOUSEHOLD);
    session.fill(`${HUB} .hub-save input[placeholder]`, "Wages 2025");
    session.click('[data-testid="hub-save-current"]');
    session.waitFn(`(document.querySelector(${JSON.stringify(HUB)})?.textContent ?? "").includes("Save changes to Wages 2025")`);
    session.clickButton("Roll forward to 2026");
    session.waitFn(`!!document.querySelector('[data-testid="hub-roll-preview"]')`);
    requireIncludes(text(session, '[data-testid="hub-roll-preview"]'), "Carryovers into 2026", "roll-forward preview");
    const years = session.eval(`[...document.querySelectorAll('${HUB} .hub-return-title span')].map((s) => s.textContent).join("|")`);
    requireIncludes(years, "2026 · 2026", "rolled-forward child return");
    requireIncludes(years, "2025 · Wages 2025", "saved parent return");
    runHubControlsFlow(session, () => openByKeyboard(session, HUB_OPEN, HUB));
    assertKeyboardTrap(session, HUB, "Returns Hub drawer");
    auditDialog(session, HUB, "Returns Hub drawer");
    pressEscapeAndCheckFocus(session, HUB, HUB_OPEN, "Returns Hub drawer");
    console.log("    Saved the return to a new household and rolled it forward into 2026.");
    reloadKeepsHubReturn(session);

    session.clickButton("1. Documents");
    openByKeyboard(session, MODAL_OPEN, MODAL);
    requireIncludes(text(session, MODAL), "Bundle contents for Wages 2025", "workpaper modal active return");
    exportAndVerify(session, dir);
    assertKeyboardTrap(session, MODAL, "Audit workpaper modal");
    auditDialog(session, MODAL, "Audit workpaper modal");
    pressEscapeAndCheckFocus(session, MODAL, MODAL_OPEN, "Audit workpaper modal");
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: hub and workpaper page errors:\n${errors}`);
  } finally {
    try {
      deleteHubReturns(session);
    } catch (error) {
      console.error(`    Could not remove the E2E Hub returns: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      session.run(["set", "viewport", "1280", "900"]);
      session.goto(new URL("/health", baseUrl).href);
      session.eval("localStorage.clear(); sessionStorage.clear()");
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log("    Hub drawer and workpaper modal kept keyboard focus, restored it on Escape and passed the DOM and axe-core audits.");
}
