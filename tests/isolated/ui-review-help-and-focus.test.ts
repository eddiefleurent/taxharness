import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CountInput, MoneyInput, OptionalAgeInput, StateCodeInput, TextInput } from "../../src/ui/review/ReviewInputs.js";
import { FieldHelpProvider } from "../../src/ui/shared/FieldHelp.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];

async function mount(element: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "sessionStorage",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "KeyboardEvent",
    "MouseEvent",
    "CustomEvent",
    "File",
    "FormData",
    "URL",
    "Blob",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const entry = { win, container, root };
  mounted.push(entry);
  await act(async () => root.render(element));
  return entry;
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function typeInto(m: Mounted, input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = input instanceof m.win.HTMLTextAreaElement ? m.win.HTMLTextAreaElement.prototype : m.win.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ReviewInputs aria-describedby links for errors and open help popovers", () => {
  it("links .field-error and open help popovers via aria-describedby across all five inputs", async () => {
    const m = await mount(
      createElement(
        FieldHelpProvider,
        null,
        createElement(MoneyInput, { label: "Wages", value: 1000, help: "Wages help text.", onChange: () => undefined }),
        createElement(CountInput, { label: "Children", value: 1, max: 10, help: "Children help text.", onChange: () => undefined }),
        createElement(TextInput, { label: "Employer", value: "Acme", help: "Employer help text.", onChange: () => undefined }),
        createElement(StateCodeInput, { label: "Box 15 state", value: "NC", help: "State help text.", onChange: () => undefined }),
        createElement(OptionalAgeInput, { label: "Taxpayer age", value: 35, help: "Age help text.", onChange: () => undefined }),
      ),
    );

    const fields = Array.from(m.container.querySelectorAll<HTMLElement>("label.review-field"));
    expect(fields).toHaveLength(5);
    const badValues = ["abc", "999", "   ", "ZZ", "200"];

    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]!;
      const input = field.querySelector<HTMLInputElement>("input")!;
      const trigger = field.querySelector<HTMLButtonElement>("button.field-help-trigger")!;
      const labelText = field.querySelector<HTMLElement>(".review-label")!;

      expect((field as HTMLLabelElement).control).toBe(input);
      expect(input.getAttribute("aria-labelledby")).toBe(labelText.id);

      await typeInto(m, input, badValues[i]!);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const errorEl = field.querySelector<HTMLElement>(".field-error")!;
      expect(errorEl.getAttribute("role")).toBe("alert");
      expect(input.getAttribute("aria-describedby")).toBe(errorEl.id);

      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(trigger.getAttribute("aria-controls")).toBeNull();

      await act(async () => {
        trigger.click();
      });
      const popover = field.querySelector<HTMLElement>(".field-help-popover")!;
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      expect(trigger.getAttribute("aria-controls")).toBe(popover.id);
      expect(input.getAttribute("aria-describedby")).toBe(`${errorEl.id} ${popover.id}`);
    }
  });
});
