import { Window } from "happy-dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkipLink } from "../../src/ui/components/SkipLink.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { WorkspaceHeader } from "../../src/ui/workbench/WorkspaceChrome.js";

const noop = () => undefined;

afterEach(() => {
  vi.unstubAllGlobals();
});

function parseFragment(markup: string) {
  const win = new Window();
  win.document.body.innerHTML = markup;
  return win.document;
}

describe("SkipLink primitive and landmark accessibility", () => {
  it("renders a skip link targeting #main-content", () => {
    const doc = parseFragment(renderToStaticMarkup(createElement(SkipLink)));
    const link = doc.querySelector("a.skip-link");
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).toBe("#main-content");
    expect(link?.textContent).toBe("Skip to main content");
  });

  it("renders workspace header, main, and footer as sibling landmarks with one h1 in main", () => {
    const win = new Window({ url: "http://localhost/" });
    const prevWindow = globalThis.window;
    const prevLocalStorage = globalThis.localStorage;
    Object.assign(globalThis, { window: win, localStorage: win.localStorage });
    let markup = "";
    try {
      markup = renderToStaticMarkup(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: noop }));
    } finally {
      Object.assign(globalThis, { window: prevWindow, localStorage: prevLocalStorage });
    }
    const doc = parseFragment(markup);

    const shell = doc.querySelector("div.shell.workspace");
    expect(shell).not.toBeNull();
    expect(shell?.firstElementChild?.matches('a.skip-link[href="#main-content"]')).toBe(true);

    const header = shell?.querySelector(":scope > header.topbar");
    const main = shell?.querySelector(":scope > main#main-content.workspace-main");
    const footer = shell?.querySelector(":scope > footer.workspace-footer");
    expect(header).not.toBeNull();
    expect(main).not.toBeNull();
    expect(footer).not.toBeNull();
    expect(main?.getAttribute("tabindex")).toBe("-1");

    expect(main?.querySelector("header")).toBeNull();
    expect(main?.querySelector("footer")).toBeNull();

    const headingsInMain = main?.querySelectorAll("h1") ?? [];
    expect(headingsInMain).toHaveLength(1);
    expect(doc.querySelectorAll("h1")).toHaveLength(1);
    expect(header?.querySelector("button.brand-home h1")).toBeNull();
    expect(header?.querySelector("button.brand-home .brand-name")?.textContent).toBe("TaxHarness");
  });

  it("renders WorkspaceHeader without any heading inside the brand-home button", () => {
    const doc = parseFragment(
      renderToStaticMarkup(
        createElement(WorkspaceHeader, {
          state: "NC",
          stateCalculated: true,
          hasReturn: false,
          onHome: noop,
          onLoadSample: noop,
          onClear: noop,
        }),
      ),
    );
    const button = doc.querySelector("button.brand-home");
    expect(button).not.toBeNull();
    expect(button?.querySelector("h1, h2, h3, h4, h5, h6")).toBeNull();
    expect(button?.querySelector("span.brand-name")?.textContent).toBe("TaxHarness");
  });
});
