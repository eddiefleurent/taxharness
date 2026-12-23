import { readFileSync } from "node:fs";
import { z } from "zod";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";

const TABS: Array<[id: string, panelText: string]> = [
  ["freetaxusa", "Check eligibility and fees"],
  ["cashapp", "Open Cash App Taxes"],
  ["desktop", "Download the .txf."],
];

const INSTALL_MOCKS = `(() => {
  window.__mock = { txf: null };
  window.__anchorDownloads = [];
  window.__realFetch = window.__realFetch || window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (window.__mock.txf && url.includes("/api/export/txf")) {
      return Promise.resolve(new Response(JSON.stringify(window.__mock.txf.body), { status: window.__mock.txf.status, headers: { "Content-Type": "application/json" } }));
    }
    return window.__realFetch(input, init);
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) window.__anchorDownloads.push(this.download);
    return click.call(this);
  };
  return "installed";
})()`;

const DOWNLOAD_BUTTON = '[data-testid="txf-download"]';

function setTxfMock(session: BrowserSession, patch: string): void {
  session.eval(`(() => {
    window.__mock.txf = ${patch};
    return "set";
  })()`);
}

export function runEfileGuideFlow(session: BrowserSession, txfPath: string): void {
  console.log("==> G1. Clicking each E-file guide tab");
  session.waitFn('!!document.querySelector("#efile-tab-freetaxusa")');
  for (const [id, panelText] of TABS) {
    session.click(`#efile-tab-${id}`);
    session.waitFn(`document.querySelector("#efile-tab-${id}").getAttribute("aria-selected") === "true"`);
    requireIncludes(session.eval(`document.querySelector("#efile-panel-${id}").innerText`), panelText, `${id} panel`);
  }

  const taxYear = session.eval("document.querySelector('select[aria-label=\"Tax year\"]').value");
  const filename = `taxharness-${taxYear}.txf`;
  const initiallyDisabled = session.eval(`document.querySelector('${DOWNLOAD_BUTTON}')?.disabled === true`);
  if (initiallyDisabled !== "true") throw new Error("FAIL: TXF download button should be disabled on draft return");
  session.select('select[aria-label="Filing status"]', "mfj");
  session.eval('document.querySelector("details.control-advanced").open = true');
  session.select('select[aria-label="Calculation mode"]', "wholeDollar");
  session.clickButton("2. Review");
  session.waitFn("!!document.querySelector('[data-testid=\"review-section-dependents\"]')");
  session.clickButton("Confirm no federal dependents");
  session.clickButton("4. File");
  session.click("#efile-tab-desktop");
  session.waitFn(`document.querySelector('${DOWNLOAD_BUTTON}')?.disabled === false`);
  session.eval(INSTALL_MOCKS);

  console.log("==> G2. Server error shows the error color");
  setTxfMock(session, '{ status: 500, body: { error: "txf_unavailable" } }');
  session.click(DOWNLOAD_BUTTON);
  session.waitFn(`document.querySelector('[data-testid="txf-message"].is-error') !== null`);
  const colors = session.eval(`(() => {
    const message = document.querySelector('[data-testid="txf-message"]');
    const probe = document.createElement("span");
    probe.style.color = "var(--destructive)";
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return JSON.stringify({ actual: getComputedStyle(message).color, expected, role: message.getAttribute("role"), text: message.textContent });
  })()`);
  const { actual, expected, role, text } = z
    .object({ actual: z.string(), expected: z.string(), role: z.string().nullable(), text: z.string().nullable() })
    .parse(JSON.parse(colors));
  if (actual !== expected) throw new Error(`FAIL: error color ${actual} is not --destructive (${expected})`);
  if (role !== "alert") throw new Error(`FAIL: error message role is ${role}`);
  requireIncludes(text ?? "", "txf_unavailable", "TXF error text");
  if (session.eval("window.__anchorDownloads.length") !== "0") throw new Error("FAIL: failed TXF export started a download");

  console.log("==> G3. Local download saves the .txf");
  setTxfMock(session, "null");
  session.download(DOWNLOAD_BUTTON, txfPath);
  session.waitText(`Downloaded ${filename}`);
  const names = z.array(z.string()).parse(JSON.parse(session.eval("JSON.stringify(window.__anchorDownloads)")));
  if (names.length === 0 || names.at(-1) !== filename)
    throw new Error(`FAIL: download name is ${JSON.stringify(names)}, expected ${filename}`);
  const body = readFileSync(txfPath, "utf8");
  requireIncludes(body, "V042", "TXF version header");
  console.log(`    ${filename} downloaded with a V042 header.`);
}
