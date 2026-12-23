import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, PDFTextField } from "pdf-lib";
import { type Browser, chromium } from "playwright-core";
import { call, isRecord, parseJsonRpc, readArray, readRecord, rpc } from "../dev/test-mcp-live-shared.js";
import { adjusted, corrected, original } from "./rollover-fixture.js";

const template = "assets/forms/2025/f1040x.pdf";
const tool = "taxharness_amend_return";
function sha(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
function runMcp(outputDir: string) {
  const amendment = { original, previouslyAdjusted: true, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true };
  const input = [
    rpc("initialize", 1, { protocolVersion: "2025-11-25" }),
    rpc("notifications/initialized"),
    call(tool, { input: corrected, amendment }, 2),
    call("taxharness_tool_call", { name: tool, arguments: { input: corrected, amendment: { ...amendment, adjusted }, outputDir } }, 3),
  ].join("\n");
  const results = execFileSync("bun", ["--no-env-file", "src/mcp/server.ts"], {
    env: { PATH: process.env.PATH, HOME: outputDir },
    input: `${input}\n`,
    encoding: "utf8",
    timeout: 30000,
  })
    .trim()
    .split("\n")
    .map(parseJsonRpc);
  assert.ok(results.find((r) => r.id === 1)?.result);
  assert.equal(results.find((r) => r.id === 2)?.result?.isError, true);
  const success = results.find((r) => r.id === 3)?.result;
  assert.ok(success && !success.isError);
  const payload = readRecord(success, "structuredContent");
  assert.equal(payload?.draft, "f1040x-draft.pdf");
  assert.match(String(payload.notice), /Draft only.+Nothing filed/);
  const report = readRecord(payload, "report");
  const line1 = readArray(report, "rows").find((row) => isRecord(row) && row.line === "1");
  assert.deepEqual(line1, { line: "1", originalCents: 110000, changeCents: 5000, correctedCents: 115000 });
  assert.ok(typeof report?.explanation === "string" && report.explanation.length > 0);
  return { tool, line1, notice: payload.notice, missingAdjustment: "rejected", explanation: report.explanation };
}

async function readback(path: string, explanation: string) {
  const pdf = await PDFDocument.load(readFileSync(path));
  assert.equal(pdf.getPageCount(), 2);
  const fields = pdf.getForm().getFields();
  function value(id: string) {
    const field = fields.find((f) => f.getName().endsWith(`.${id}[0]`));
    assert.ok(field instanceof PDFTextField);
    return field.getText();
  }
  assert.equal(value("f1_01"), "2025");
  const line1 = ["f1_18", "f1_19", "f1_20"].map(value);
  assert.deepEqual(line1, ["1,100", "50", "1,150"]);
  assert.equal(value("f2_35")?.split(/\s+/).join(" "), explanation.split(/\s+/).join(" "));
  return { pages: pdf.getPageCount(), line1, partII: "matched" };
}

async function preview(browser: Browser, dir: string, width: number, height: number) {
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block", offline: true });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().route("**/*", (route) => {
    errors.push("Unexpected request");
    return route.abort();
  });
  await page.setContent('<main class="shell"><div id="root"></div></main>');
  await page.addStyleTag({ content: readFileSync(join(dir, "rollover-preview.css"), "utf8") });
  await page.addScriptTag({ type: "module", content: readFileSync(join(dir, "rollover-preview.js"), "utf8") });
  const panel = page.locator(".amend-panel");
  await panel.locator("[name=original]").fill(JSON.stringify(original));
  await panel.locator("[name=adjusted]").selectOption("yes");
  await panel.locator("[name=paid]").fill("0");
  await panel.locator("[name=overpayment]").fill("0");
  await panel.locator("[name=reason]").selectOption("income");
  const confirm = panel.getByRole("checkbox");
  const submit = panel.getByRole("button", { name: "Calculate draft amendment" });
  const draft = panel.getByRole("region", { name: "Amendment draft" });
  await confirm.check();
  await submit.click();
  await panel.locator("[name=latest]:invalid").waitFor();
  assert.equal(await draft.count(), 0);
  await panel.locator("[name=latest]").fill(JSON.stringify(adjusted));
  await confirm.check();
  await submit.click();
  await draft.waitFor();
  const line1 = await draft
    .getByRole("row", { name: /1 Adjusted gross income/ })
    .locator("td")
    .allTextContents();
  assert.deepEqual(line1, ["$1,100.00", "$50.00", "$1,150.00"]);
  assert.match(await draft.innerText(), /Federal draft · 2025[\s\S]+No submission/);
  const screenshot = `draft-${width}.png`;
  await draft.screenshot({ path: join(dir, screenshot) });
  await panel.locator("[name=paid]").fill("1");
  assert.equal(await draft.count(), 0);
  assert.equal(await confirm.isChecked(), false);
  assert.equal(await submit.isDisabled(), true);
  assert.deepEqual(errors, []);
  await page.close();
  return {
    width,
    height,
    screenshot,
    line1,
    missingAdjustment: "rejected",
    edit: "preview cleared and reconfirmation required",
    requests: 0,
  };
}

if (process.argv.length !== 3 || process.argv[2] !== "rollover") throw new Error("Usage: bun scripts/e2e/evidence.ts rollover");
assert.ok(existsSync(template), "Missing pinned 2025 f1040x.pdf. Run make fetch-forms before offline replay.");
const templateSha256 = sha(template);
assert.equal(
  templateSha256,
  readFileSync("scripts/dev/forms-2025.sha256", "utf8")
    .split("\n")
    .find((row) => row.endsWith("  f1040x.pdf"))
    ?.split(" ")[0],
);
const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-rollover-")));
console.log(dir);
const mcp = runMcp(dir);
const pdf = await readback(join(dir, "f1040x-draft.pdf"), mcp.explanation);
execFileSync("bun", ["--no-env-file", "build", "scripts/e2e/rollover-preview.ts", "--target=browser", "--outdir", dir, "--production"]);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
try {
  const previews = [await preview(browser, dir, 1440, 900), await preview(browser, dir, 390, 844)];
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const report = {
    scenario: "rollover",
    head: git("rev-parse", "HEAD"),
    tree: git("rev-parse", "HEAD^{tree}"),
    bun: execFileSync("bun", ["--version"], { encoding: "utf8" }).trim(),
    lockSha256: sha("bun.lock"),
    fixtureSha256: sha("scripts/e2e/rollover-fixture.ts"),
    dirty: Boolean(git("status", "--porcelain")),
    browser: browser.version(),
    templateSha256,
    mcp,
    pdf,
    previews,
  };
  writeFileSync(join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`PASS: ${join(dir, "report.json")}`);
} finally {
  await browser.close();
}
