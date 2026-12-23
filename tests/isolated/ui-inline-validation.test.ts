import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OptionalAgeInput } from "../../src/ui/review/ReviewInputs.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root?: Root;
  cleanup?: () => void;
}

const mounted: Mounted[] = [];

function setupDom(): { win: Window; container: HTMLElement } {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    sessionStorage: win.sessionStorage,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const container = document.createElement("div");
  document.body.appendChild(container);
  return { win, container };
}

async function mount(el: ReactElement): Promise<Mounted & { root: Root }> {
  const { win, container } = setupDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container);
  const entry = { win, container, root };
  mounted.push(entry);
  await act(async () => root.render(el));
  return entry;
}

afterEach(async () => {
  for (const { root, cleanup, win } of mounted.splice(0)) {
    if (root) await act(async () => root.unmount());
    cleanup?.();
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

async function typeInto(m: Mounted, input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(m.win.HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("OptionalAgeInput inline validation", () => {
  it("preserves invalid drafts, shows an inline alert, and clears on valid input or external reset", async () => {
    const changes: Array<number | undefined> = [];
    const m = await mount(
      createElement(OptionalAgeInput, {
        label: "Your age at year end (optional)",
        testId: "primary-age-input",
        value: 40,
        onChange: (age) => {
          changes.push(age);
        },
      }),
    );

    const input = m.container.querySelector<HTMLInputElement>('[data-testid="primary-age-input"] input')!;
    expect(input.value).toBe("40");
    expect(input.getAttribute("aria-invalid")).toBe("false");

    await typeInto(m, input, "150");
    expect(input.value).toBe("150");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const errorId = input.getAttribute("aria-describedby");
    expect(errorId).toMatch(/\S+/);
    const errorEl = m.container.querySelector(`[id="${errorId}"]`);
    expect(errorEl?.getAttribute("role")).toBe("alert");
    expect(errorEl?.textContent).toBe("Enter a whole number from 0 to 130, or leave blank.");
    expect(changes).toEqual([]);

    await typeInto(m, input, "35.5");
    expect(input.value).toBe("35.5");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(changes).toEqual([]);

    await act(async () => {
      m.root.render(
        createElement(OptionalAgeInput, {
          label: "Your age at year end (optional)",
          testId: "primary-age-input",
          value: 66,
          onChange: (age) => {
            changes.push(age);
          },
        }),
      );
    });
    expect(input.value).toBe("66");
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(m.container.querySelector(".field-error")).toBeNull();

    await typeInto(m, input, "");
    expect(input.getAttribute("aria-invalid")).toBe("false");
    await act(async () => {
      input.dispatchEvent(new Event("focusout", { bubbles: true }));
    });
    expect(changes).toEqual([undefined]);
  });
});
