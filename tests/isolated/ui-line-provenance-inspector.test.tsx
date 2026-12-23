import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance } from "../../src/tax/engine.js";
import { LineProvenanceInspector } from "../../src/ui/review/LineProvenanceInspector.js";
import { formatCents } from "../../src/ui/shared/format-cents.js";

const SSN = "123-45-6789";
const EIN = "98-7654321";
const mounted: { root: Root; win: Window }[] = [];

async function mount(input: TaxReturnInput): Promise<HTMLElement> {
  const win = new Window({ url: "http://localhost:5173/" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "Event", "MouseEvent"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, win });
  const result = calculateReturn(structuredClone(input));
  await act(async () => root.render(createElement(LineProvenanceInspector, { input, result })));
  return container;
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function line(container: HTMLElement, id: string): HTMLDetailsElement {
  const found = container.querySelector<HTMLDetailsElement>(`[data-testid="provenance-${id}"]`);
  if (!found) throw new Error(`Missing provenance line ${id}`);
  return found;
}

async function open(details: HTMLDetailsElement): Promise<void> {
  const summary = details.querySelector("summary");
  if (!summary) throw new Error("Missing summary");
  await act(async () => summary.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
}

const rows = (details: HTMLElement, section: string) =>
  [...details.querySelectorAll(`[data-section="${section}"] > li`)].map((li) => li.textContent ?? "");

const w2 = {
  id: `${SSN}-w2`,
  owner: "primary",
  employer: `Acme ${EIN} ${SSN}`,
  box1WagesCents: 42_000_000,
  box2FedWithheldCents: 0,
  box5MedicareWagesCents: 42_000_000,
  box6MedicareWithheldCents: 807_000,
} as const;

const federalOnly = () => TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2] });

describe("line provenance inspector", () => {
  it("reveals Given facts and cited steps for Form 8959 line 25c ($1,980)", async () => {
    const container = await mount(federalOnly());
    const details = line(container, "federal-Form 1040-25c");
    expect(details.open).toBe(false);
    await open(details);
    expect(details.open).toBe(true);
    expect(details.querySelector("summary")?.textContent).toContain("$1,980.00");

    const given = rows(details, "given");
    expect(given).toHaveLength(2);
    expect(given[0]).toContain("box 5 Medicare wages");
    expect(given[0]).toContain("$420,000.00");
    expect(given[1]).toContain("box 6 Medicare tax withheld");
    expect(given[1]).toContain("$8,070.00");

    const steps = rows(details, "steps");
    expect(steps).toHaveLength(5);
    expect(steps[0]).toContain("Form 8959 Part V line 19");
    expect(steps[0]).toContain("$8,070.00");
    expect(steps[3]).toContain("$1,980.00");
    expect(steps[4]).toContain("25c");
    expect(details.textContent).toContain("No defaults assumed.");
  });

  it("renders every traced federal line with its engine amount", async () => {
    const input = federalOnly();
    const prov = buildReturnProvenance(input, calculateReturn(structuredClone(input)));
    const container = await mount(input);
    for (const l of prov.federal) {
      const d = line(container, `federal-${l.form}-${l.line}`);
      expect(d.querySelector("summary")?.textContent).toContain(formatCents(l.amountCents));
    }
  });

  it("shows explicit Assuming defaults when optional documents are absent", async () => {
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none" });
    const prov = buildReturnProvenance(input, calculateReturn(structuredClone(input)));
    const withAssumptions = prov.federal.find((l: LineProvenance) => l.assumed.length > 0);
    if (!withAssumptions) throw new Error("expected at least one line with assumptions");
    const container = await mount(input);
    const details = line(container, `federal-${withAssumptions.form}-${withAssumptions.line}`);
    await open(details);
    const assumed = rows(details, "assumed");
    expect(assumed).toHaveLength(withAssumptions.assumed.length);
    for (const [i, a] of withAssumptions.assumed.entries()) expect(assumed[i]).toContain(a.statement);
    expect(details.textContent).toContain("No document facts feed this line.");
  });

  it("renders a state return group with cited steps", async () => {
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", w2s: [w2] });
    const prov = buildReturnProvenance(input, calculateReturn(structuredClone(input)));
    const [code, stateLines] = Object.entries(prov.states)[0] ?? [];
    if (!code || !stateLines?.length) throw new Error("expected a state provenance group");
    const container = await mount(input);
    expect(container.querySelector(`[data-testid="provenance-group-${code}"]`)).not.toBeNull();
    const last = stateLines[stateLines.length - 1]!;
    const details = line(container, `${code}-${last.form}-${last.line}`);
    await open(details);
    const steps = rows(details, "steps");
    expect(steps).toHaveLength(last.steps.length);
    for (const [i, s] of last.steps.entries()) {
      expect(steps[i]).toContain(s.citation);
      expect(steps[i]).toContain(formatCents(s.amountCents));
    }
  });

  it("renders taxable dependent care benefits on line 1z via line 1e (Form 2441)", async () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ ...w2, box1WagesCents: 8_000_000, box10DependentCareBenefitsCents: 600_000 }],
      dependentCareQualifyingPersons: 2,
      dependentCareExpensesCents: 200_000,
    });
    const result = calculateReturn(structuredClone(input));
    expect(result.federal.wagesCents).toBe(8_400_000);
    const container = await mount(input);
    const details = line(container, "federal-Form 1040-1z");
    expect(details.querySelector("summary")?.textContent).toContain("$84,000.00");
    await open(details);
    const given = rows(details, "given");
    expect(given.some((r) => r.includes("box 10 dependent care benefits") && r.includes("$6,000.00"))).toBe(true);
    expect(given.some((r) => r.includes("Qualifying dependent care expenses") && r.includes("$2,000.00"))).toBe(true);
    const steps = rows(details, "steps");
    expect(steps.some((r) => r.includes("line 1e") && r.includes("Form 2441 Part III") && r.includes("$4,000.00"))).toBe(true);
    expect(steps.at(-1)).toContain("$84,000.00");
    expect(details.textContent).not.toContain(SSN);
  });

  it("never renders raw SSN/EIN from the source documents", async () => {
    const container = await mount(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", w2s: [w2] }));
    const text = container.textContent ?? "";
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain(SSN);
    expect(text).not.toContain(EIN);
    expect(text).not.toContain("Acme");
  });
});
