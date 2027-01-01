import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { StateCode } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";
import { AmendPanel } from "../../src/ui/amend/AmendPanel.js";
import { createArchive, saveArchive } from "../../src/ui/amend/filed-archive.js";
import { PDF_EXPORT_ERRORS } from "../../src/ui/shared/api.js";

function stateReturn(wagesCents: number, state: StateCode) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 10_000_00,
        state,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 3_000_00,
      },
    ],
  });
}

async function mountDom() {
  const win = new Window({ url: "http://localhost:5173/workspace" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLFormElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLTextAreaElement",
    "FormData",
    "Element",
    "Node",
    "Event",
    "KeyboardEvent",
    "localStorage",
  ] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const node = document.createElement("div");
  document.body.appendChild(node);
  const root = createRoot(node);
  return { win, node, root };
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : input instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("AmendPanel state payment inputs and inline validation", () => {
  it("renders empty required state inputs with 0.00 placeholder, validates incomplete/invalid entries, and cues explicit $0 confirmation", async () => {
    const { win, node, root } = await mountDom();
    const original = stateReturn(85_000_00, "CA");
    const corrected = stateReturn(95_000_00, "CA");
    const result = calculateReturn(corrected);
    try {
      await act(async () => root.render(createElement(AmendPanel, { input: corrected, result })));
      const form = node.querySelector<HTMLFormElement>("form");
      const paidInput = node.querySelector<HTMLInputElement>('input[name="state_paid_CA"]');
      const overInput = node.querySelector<HTMLInputElement>('input[name="state_overpayment_CA"]');
      const checkbox = node.querySelector<HTMLInputElement>('.amend-confirm input[type="checkbox"]');
      if (!form || !paidInput || !overInput || !checkbox) throw new Error("Missing state payment form controls");

      expect(paidInput.value).toBe("");
      expect(overInput.value).toBe("");
      expect(paidInput.required).toBe(false);
      expect(overInput.required).toBe(false);
      expect(paidInput.placeholder).toBe("0.00");
      expect(overInput.placeholder).toBe("0.00");
      expect(node.querySelector('[data-testid="state-zero-confirm-ca"]')).toBeNull();
      expect(node.querySelector('[data-testid="state-payment-error-ca"]')).toBeNull();

      const originalField = form.querySelector<HTMLTextAreaElement>('textarea[name="original"]');
      const adjustedField = form.querySelector<HTMLSelectElement>('select[name="adjusted"]');
      const fedPaidField = form.querySelector<HTMLInputElement>('input[name="paid"]');
      const fedOverField = form.querySelector<HTMLInputElement>('input[name="overpayment"]');
      const reasonField = form.querySelector<HTMLSelectElement>('select[name="reason"]');
      if (!originalField || !adjustedField || !fedPaidField || !fedOverField || !reasonField) {
        throw new Error("Missing federal form controls");
      }
      await act(async () => {
        setInputValue(originalField, JSON.stringify(original));
        setInputValue(adjustedField, "no");
        setInputValue(fedPaidField, "0");
        setInputValue(fedOverField, "0");
        setInputValue(reasonField, "income");
      });

      await act(async () => checkbox.click());
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(node.querySelector('[aria-label="Amendment draft"]')).toBeNull();
      expect(node.querySelector('[data-testid="state-payment-error-ca"]')?.textContent).toContain("Enter both prior CA tax paid");
      expect(paidInput.getAttribute("aria-invalid")).toBe("true");

      await act(async () => {
        setInputValue(paidInput, "150.00");
      });
      expect(node.querySelector('[data-testid="state-payment-error-ca"]')?.textContent).toContain("Enter both prior CA tax paid");
      await act(async () => checkbox.click());
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(node.querySelector('[aria-label="Amendment draft"]')).toBeNull();

      await act(async () => {
        setInputValue(overInput, "-10");
      });
      expect(node.querySelector('[data-testid="state-payment-error-ca"]')?.textContent).toContain(
        "Enter valid non-negative dollar amounts",
      );

      await act(async () => {
        setInputValue(paidInput, "0");
        setInputValue(overInput, "0.00");
      });
      expect(node.querySelector('[data-testid="state-payment-error-ca"]')).toBeNull();
      expect(node.querySelector('[data-testid="state-zero-confirm-ca"]')?.textContent).toContain("$0.00 prior CA tax paid");

      await act(async () => checkbox.click());
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(node.querySelector('[aria-label="Amendment draft"]')).not.toBeNull();

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: "missing_state_payments", missingStates: ["CA"], message: "blocked" }), {
            status: 422,
            headers: { "Content-Type": "application/json" },
          }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const downloadBtn = node.querySelector<HTMLButtonElement>('[data-testid="download-1040x-pdf"]');
      if (!downloadBtn) throw new Error("Missing download button");
      await act(async () => {
        downloadBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}")) as {
        amendment?: { statePayments?: Record<string, { paidCents: number; overpaymentCents: number }> };
      };
      expect(body.amendment?.statePayments).toEqual({ CA: { paidCents: 0, overpaymentCents: 0 } });
      expect(node.querySelector('[data-testid="amend-export-error"]')?.textContent).toBe(PDF_EXPORT_ERRORS.missing_state_payments);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
      await win.happyDOM.close();
    }
  });

  it("submits exact verified integer-cent statePayments for random dollar inputs", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 500_000 }), fc.integer({ min: 0, max: 500_000 }), async (paidCents, overpaymentCents) => {
        const { win, node, root } = await mountDom();
        const original = stateReturn(85_000_00, "CA");
        const corrected = stateReturn(95_000_00, "CA");
        const result = calculateReturn(corrected);
        try {
          await act(async () => root.render(createElement(AmendPanel, { input: corrected, result })));
          const form = node.querySelector<HTMLFormElement>("form");
          const paidInput = node.querySelector<HTMLInputElement>('input[name="state_paid_CA"]');
          const overInput = node.querySelector<HTMLInputElement>('input[name="state_overpayment_CA"]');
          const checkbox = node.querySelector<HTMLInputElement>('.amend-confirm input[type="checkbox"]');
          if (!form || !paidInput || !overInput || !checkbox) throw new Error("Missing controls");

          const toText = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
          await act(async () => {
            setInputValue(form.querySelector<HTMLTextAreaElement>('textarea[name="original"]')!, JSON.stringify(original));
            setInputValue(form.querySelector<HTMLSelectElement>('select[name="adjusted"]')!, "no");
            setInputValue(form.querySelector<HTMLInputElement>('input[name="paid"]')!, "0");
            setInputValue(form.querySelector<HTMLInputElement>('input[name="overpayment"]')!, "0");
            setInputValue(form.querySelector<HTMLSelectElement>('select[name="reason"]')!, "income");
            setInputValue(paidInput, toText(paidCents));
            setInputValue(overInput, toText(overpaymentCents));
          });
          expect(node.querySelector('[data-testid="state-zero-confirm-ca"]')).toBeNull();
          expect(node.querySelector('[data-testid="state-payment-error-ca"]')).toBeNull();

          await act(async () => checkbox.click());
          await act(async () => {
            form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          const fetchMock = vi
            .fn()
            .mockResolvedValueOnce(
              new Response(JSON.stringify({ error: "form_1040x_template_unavailable" }), {
                status: 503,
                headers: { "Content-Type": "application/json" },
              }),
            );
          vi.stubGlobal("fetch", fetchMock);
          const downloadBtn = node.querySelector<HTMLButtonElement>('[data-testid="download-1040x-pdf"]');
          if (!downloadBtn) throw new Error("Missing download button");
          await act(async () => {
            downloadBtn.click();
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}")) as {
            amendment?: { statePayments?: Record<string, { paidCents: number; overpaymentCents: number }> };
          };
          expect(body.amendment?.statePayments).toEqual({ CA: { paidCents, overpaymentCents } });
        } finally {
          await act(async () => root.unmount());
          vi.unstubAllGlobals();
          await win.happyDOM.close();
        }
      }),
      { numRuns: 5 },
    );
  });
});

describe("AmendPanel payment history follows the changed-state export gate", () => {
  it("previews and exports blank CA payments only when the CA return is unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 40_000, max: 200_000 }), async (caChanged, wagesDollars) => {
        const { win, node, root } = await mountDom();
        const original = stateReturn(wagesDollars * 100, "CA");
        const corrected = stateReturn((wagesDollars + (caChanged ? 10_000 : 0)) * 100, "CA");
        try {
          await act(async () => root.render(createElement(AmendPanel, { input: corrected, result: calculateReturn(corrected) })));
          const form = node.querySelector<HTMLFormElement>("form");
          const checkbox = node.querySelector<HTMLInputElement>('.amend-confirm input[type="checkbox"]');
          if (!form || !checkbox) throw new Error("Missing controls");
          await act(async () => {
            setInputValue(form.querySelector<HTMLTextAreaElement>('textarea[name="original"]')!, JSON.stringify(original));
            setInputValue(form.querySelector<HTMLSelectElement>('select[name="adjusted"]')!, "no");
            setInputValue(form.querySelector<HTMLInputElement>('input[name="paid"]')!, "0");
            setInputValue(form.querySelector<HTMLInputElement>('input[name="overpayment"]')!, "0");
            setInputValue(form.querySelector<HTMLSelectElement>('select[name="reason"]')!, "other");
          });
          await act(async () => checkbox.click());
          expect(form.checkValidity()).toBe(true);
          await act(async () => {
            form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          const downloadBtn = node.querySelector<HTMLButtonElement>('[data-testid="download-1040x-pdf"]');
          if (caChanged) {
            expect(downloadBtn).toBeNull();
            expect(node.querySelector('[data-testid="state-payment-error-ca"]')).not.toBeNull();
            return;
          }
          expect(node.querySelector('[data-testid="state-payment-error-ca"]')).toBeNull();
          if (!downloadBtn) throw new Error("Unchanged state blocked the preview");
          const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 503 }));
          vi.stubGlobal("fetch", fetchMock);
          await act(async () => {
            downloadBtn.click();
            await new Promise((resolve) => setTimeout(resolve, 40));
          });
          const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
          expect(body.amendment.statePayments).toBeUndefined();
        } finally {
          await act(async () => root.unmount());
          vi.unstubAllGlobals();
          await win.happyDOM.close();
        }
      }),
      {
        numRuns: 6,
        examples: [
          [false, 85_000],
          [true, 85_000],
        ],
      },
    );
  });
});

describe("AmendPanel union of original and corrected states for dropped-state payment history", () => {
  it("renders payment inputs and actionable prompt for dropped states, then settles exact refund or repayment", async () => {
    const halfUpDollars = (cents: number): number => Number((BigInt(cents) + 50n) / 100n) * 100;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<StateCode>("CA", "NC", "IL", "NJ"),
        fc.boolean(),
        fc.integer({ min: 60_000, max: 140_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        async (dropped, addOther, wagesDollars, paidCents, overpaymentCents) => {
          const { win, node, root } = await mountDom();
          const original = stateReturn(wagesDollars * 100, dropped);
          const originalTax = calculateReturn(original).state.totalTaxCents;
          expect(originalTax).toBeGreaterThan(0);
          const replacement: StateCode = dropped === "NY" ? "NC" : "NY";
          const corrected = addOther
            ? stateReturn(wagesDollars * 100, replacement)
            : AuditInputSchema.parse({
                taxYear: 2025,
                filingStatus: "single",
                roundingMode: "wholeDollar",
                state: "none",
                form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
                federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
                w2s: [
                  {
                    id: "w1",
                    owner: "primary",
                    employer: "Acme Corp",
                    box1WagesCents: wagesDollars * 100,
                    box2FedWithheldCents: 10_000_00,
                  },
                ],
              });
          const slug = dropped.toLowerCase();
          try {
            await act(async () => root.render(createElement(AmendPanel, { input: corrected, result: calculateReturn(corrected) })));
            const form = node.querySelector<HTMLFormElement>("form");
            const checkbox = node.querySelector<HTMLInputElement>('.amend-confirm input[type="checkbox"]');
            const originalField = form?.querySelector<HTMLTextAreaElement>('textarea[name="original"]');
            if (!form || !checkbox || !originalField) throw new Error("Missing form controls");

            await act(async () => {
              setInputValue(originalField, JSON.stringify(original));
              setInputValue(form.querySelector<HTMLSelectElement>('select[name="adjusted"]')!, "no");
              setInputValue(form.querySelector<HTMLInputElement>('input[name="paid"]')!, "0");
              setInputValue(form.querySelector<HTMLInputElement>('input[name="overpayment"]')!, "0");
              setInputValue(form.querySelector<HTMLSelectElement>('select[name="reason"]')!, "other");
            });

            const paidInput = node.querySelector<HTMLInputElement>(`input[name="state_paid_${dropped}"]`);
            const overInput = node.querySelector<HTMLInputElement>(`input[name="state_overpayment_${dropped}"]`);
            expect(paidInput).not.toBeNull();
            expect(overInput).not.toBeNull();
            if (addOther) {
              expect(node.querySelector(`input[name="state_paid_${replacement}"]`)).not.toBeNull();
            }

            await act(async () => checkbox.click());
            await act(async () => {
              form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
              await new Promise((resolve) => setTimeout(resolve, 40));
            });

            expect(node.querySelector('[aria-label="Amendment draft"]')).toBeNull();
            const missingAlert = node.querySelector('[data-testid="amend-missing-state-payments"]');
            expect(missingAlert?.textContent).toContain(dropped);
            expect(missingAlert?.textContent).not.toContain("Only matching 2025 returns are supported");
            expect(node.querySelector(`[data-testid="state-payment-error-${slug}"]`)?.textContent).toContain(
              `Enter both prior ${dropped} tax paid`,
            );
            expect(paidInput?.getAttribute("aria-invalid")).toBe("true");
            if (addOther) {
              expect(node.querySelector(`[data-testid="state-payment-error-${replacement.toLowerCase()}"]`)).toBeNull();
            }

            const toText = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
            await act(async () => {
              setInputValue(paidInput!, toText(paidCents));
              setInputValue(overInput!, toText(overpaymentCents));
            });
            expect(node.querySelector('[data-testid="amend-missing-state-payments"]')).toBeNull();
            await act(async () => checkbox.click());
            await act(async () => {
              form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
              await new Promise((resolve) => setTimeout(resolve, 40));
            });

            const draftReport = node.querySelector('[aria-label="Amendment draft"]');
            expect(draftReport).not.toBeNull();
            const reportText = draftReport?.textContent ?? "";
            const net = halfUpDollars(paidCents) - halfUpDollars(overpaymentCents);
            const expectedOwed = Math.max(0, -net);
            const expectedRefund = Math.max(0, net);
            const fmt = (cents: number) =>
              `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            expect(reportText).toContain(`Additional amount due: ${fmt(expectedOwed)}`);
            expect(reportText).toContain(`Additional refund: ${fmt(expectedRefund)}`);
            expect(reportText).toContain(`State ${dropped} was removed from the amended return.`);
            expect(reportText).not.toContain(`Missing amendment.statePayments.${dropped}`);

            const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 503 }));
            vi.stubGlobal("fetch", fetchMock);
            const downloadBtn = node.querySelector<HTMLButtonElement>('[data-testid="download-1040x-pdf"]');
            if (!downloadBtn) throw new Error("Missing download button");
            await act(async () => {
              downloadBtn.click();
              await new Promise((resolve) => setTimeout(resolve, 40));
            });
            const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? "{}")) as {
              amendment?: { statePayments?: Record<string, { paidCents: number; overpaymentCents: number }> };
            };
            expect(body.amendment?.statePayments).toEqual({ [dropped]: { paidCents, overpaymentCents } });
          } finally {
            await act(async () => root.unmount());
            vi.unstubAllGlobals();
            await win.happyDOM.close();
          }
        },
      ),
      {
        numRuns: 6,
        examples: [
          ["CA", false, 95_000, 0, 0],
          ["CA", true, 95_000, 125_00, 300_00],
        ],
      },
    );
  });

  it("tracks dropped states from archives, latest adjusted JSON, and partYearStates while omitting pure no-tax states", async () => {
    const { win, node, root } = await mountDom();
    const caInput = stateReturn(90_000_00, "CA");
    const njInput = stateReturn(90_000_00, "NJ");
    const txInput = stateReturn(90_000_00, "TX");
    const multiOrig = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "part_year", daysInState: 180, totalDaysInYear: 365 },
        { state: "NY", residency: "part_year", daysInState: 185, totalDaysInYear: 365 },
      ],
      form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 90_000_00,
          box2FedWithheldCents: 10_000_00,
          state: "CA",
          box16StateWagesCents: 45_000_00,
          box17StateWithheldCents: 1_500_00,
        },
      ],
    });
    const correctedNone = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 90_000_00, box2FedWithheldCents: 10_000_00 }],
    });
    try {
      const archive = await createArchive(caInput, calculateReturn(caInput));
      saveArchive(localStorage, "device", archive);
      await act(async () => root.render(createElement(AmendPanel, { input: correctedNone, result: calculateReturn(correctedNone) })));

      const originalField = node.querySelector<HTMLTextAreaElement>('textarea[name="original"]');
      const adjustedField = node.querySelector<HTMLSelectElement>('select[name="adjusted"]');
      if (!originalField || !adjustedField) throw new Error("Missing baseline controls");

      await act(async () => setInputValue(originalField, JSON.stringify(txInput)));
      expect(node.querySelector('[data-testid="amend-state-payments"]')).toBeNull();

      await act(async () => setInputValue(originalField, JSON.stringify(multiOrig)));
      expect(node.querySelector('input[name="state_paid_CA"]')).not.toBeNull();
      expect(node.querySelector('input[name="state_paid_NY"]')).not.toBeNull();

      await act(async () => {
        setInputValue(originalField, JSON.stringify(njInput));
        setInputValue(adjustedField, "yes");
      });
      const latestField = node.querySelector<HTMLTextAreaElement>('textarea[name="latest"]');
      if (!latestField) throw new Error("Missing latest textarea");
      await act(async () => setInputValue(latestField, JSON.stringify(caInput)));
      expect(node.querySelector('input[name="state_paid_CA"]')).not.toBeNull();
      expect(node.querySelector('input[name="state_paid_NJ"]')).toBeNull();

      await act(async () => setInputValue(adjustedField, "no"));
      const archiveSelect = node.querySelector<HTMLSelectElement>(".filed-picker select");
      if (!archiveSelect) throw new Error("Missing archive select");
      await act(async () => {
        archiveSelect.dispatchEvent(new Event("focus", { bubbles: true }));
      });
      await act(async () => {
        setInputValue(archiveSelect, archive.body.id);
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      expect(node.querySelector('input[name="state_paid_CA"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
      await win.happyDOM.close();
    }
  });
});
