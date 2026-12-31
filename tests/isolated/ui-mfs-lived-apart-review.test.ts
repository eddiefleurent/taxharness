import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { DeductionsEditor } from "../../src/ui/review/DeductionsEditor.js";
import { jumpToAnchor, warningAnchor } from "../../src/ui/shared/review-targets.js";

const CODE = "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK";

const BLOCKED: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfs",
  spouseItemizes: false,
  w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
  ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
};

const isBlocking = (input: TaxReturnInputDraft) =>
  filingReadiness(input, calculateReturn(input)).reasons.some((reason) => reason.code === CODE);

afterEach(() => vi.unstubAllGlobals());

describe("MFS lived-apart review target", () => {
  it("lands the Review link on a control that records either answer and clears the blocker", async () => {
    const window = new Window({ url: "https://taxharness.example/" });
    const keys = ["document", "navigator", "location", "HTMLElement", "HTMLInputElement", "Element", "Node", "Text", "Event"] as const;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("window", window);
    for (const key of keys) vi.stubGlobal(key, Reflect.get(window, key));
    const { createRoot } = await import("react-dom/client");

    for (const [answer, expected] of [
      ["yes", true],
      ["no", false],
    ] as const) {
      let current = BLOCKED;
      function Harness() {
        const [input, setInput] = useState(BLOCKED);
        current = input;
        return createElement(DeductionsEditor, { input, onChange: setInput });
      }
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => root.render(createElement(Harness)));

      expect(isBlocking(current)).toBe(true);
      const anchor = warningAnchor(CODE, current)!;
      await act(async () => {
        expect(jumpToAnchor(anchor)).toBe(true);
      });
      const radio = document.getElementById(anchor)!.querySelector<HTMLInputElement>(`input[value="${answer}"]`)!;
      await act(async () => radio.click());

      expect(current.mfsLivedApartAllYear).toBe(expected);
      expect(current.scheduleEMfsLivedApartAllYear).toBe(expected);
      expect(isBlocking(current)).toBe(false);
      await act(async () => root.unmount());
      container.remove();
    }
    await window.happyDOM.close();
  });
});
