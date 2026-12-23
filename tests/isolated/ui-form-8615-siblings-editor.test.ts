import * as fc from "fast-check";
import { act, createElement, useState } from "react";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { jumpToAnchor, warningAnchor } from "../../src/ui/shared/review-targets.js";
import { type DomSession, has, mountDom, q, setValue } from "../helpers/ui-workspace-ux-e2e-helpers.js";

const CODE = "FORM_8615_SIBLING_PREFERENTIAL_REVIEW";
const LINE_7 = "otherChildrenNetUnearnedIncomeCents";
const PARTS = ["qualifiedDividendsCents", "netCapitalGainCents", "rate28GainCents", "unrecapturedSection1250GainCents"] as const;

const CHILD: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  primaryClaimable: true,
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 9_000_00 }],
  form8615: {
    childSubjectToKiddieTax: true,
    parentFilingStatus: "mfj",
    parentTaxableIncomeCents: 180_000_00,
    otherChildrenNetUnearnedIncomeCents: 4_000_00,
  },
};

const codes = (input: TaxReturnInputDraft) => {
  const result = calculateReturn(input);
  return filingReadiness(TaxReturnInputSchema.parse(input), result).reasons.map(({ code }) => code);
};

async function mountEditor(initial: TaxReturnInputDraft) {
  const commits: TaxReturnInputDraft[] = [];
  function Harness() {
    const [input, setInput] = useState(initial);
    return createElement(QuickEditInspector, {
      input,
      result: calculateReturn(input),
      onChange: (next: TaxReturnInputDraft) => {
        commits.push(next);
        setInput(next);
      },
    });
  }
  const dom = await mountDom(createElement(Harness));
  return { dom, commits, latest: () => commits.at(-1) ?? initial };
}

const field = (dom: DomSession, name: string) => q<HTMLInputElement>(dom, `#advanced-siblings-${name}`);
const siblingStatus = (dom: DomSession) => q(dom, '[data-testid="advanced-siblings-status"]').textContent ?? "";

async function enter(dom: DomSession, name: string, text: string): Promise<void> {
  await setValue(field(dom, name), text);
  await act(async () => field(dom, name).dispatchEvent(new Event("focusout", { bubbles: true })));
}

const invalid = (dom: DomSession, name: string) => field(dom, name).getAttribute("aria-invalid") === "true";

describe("Form 8615 other children's preferential income", () => {
  it("clears the filing block only after all four parts are entered, in any order", async () => {
    expect(codes(CHILD)).toContain(CODE);
    const gains = fc
      .tuple(fc.nat(150_000), fc.nat(100_000), fc.nat(100_000), fc.nat(50_000))
      .map(([dividends, at28, at25, rest]) => [dividends, at28 + at25 + rest, at28, at25] as const);
    await fc.assert(
      fc.asyncProperty(gains, fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4 }), async (amounts, order) => {
        const { dom, commits, latest } = await mountEditor(CHILD);
        for (const [step, index] of order.entries()) {
          expect(commits).toHaveLength(0);
          await enter(dom, PARTS[index] ?? "", ((amounts[index] ?? 0) / 100).toFixed(2));
          if (step < 3) expect(siblingStatus(dom)).toContain("not on the return yet");
        }
        expect(commits).toHaveLength(1);
        const [qualifiedDividendsCents, netCapitalGainCents, rate28GainCents, unrecapturedSection1250GainCents] = amounts;
        expect(latest().form8615).toEqual({
          ...CHILD.form8615,
          otherChildrenPreferentialIncome: {
            qualifiedDividendsCents,
            netCapitalGainCents,
            rate28GainCents,
            unrecapturedSection1250GainCents,
          },
        });
        expect(codes(latest())).not.toContain(CODE);
        expect(siblingStatus(dom)).toBe("");
        await act(async () => dom.root.unmount());
      }),
      { numRuns: 8 },
    );
  }, 60_000);

  it("holds amounts that do not add up, marks the field, and applies them once line 7 is corrected", async () => {
    const { dom, commits, latest } = await mountEditor(CHILD);
    for (const [name, text] of [
      ["qualifiedDividendsCents", "3000"],
      ["netCapitalGainCents", "2500"],
      ["rate28GainCents", "0"],
      ["unrecapturedSection1250GainCents", "0"],
    ] as const)
      await enter(dom, name, text);
    expect(commits).toHaveLength(0);
    expect(invalid(dom, LINE_7)).toBe(true);
    await enter(dom, LINE_7, "5500");
    expect(invalid(dom, LINE_7)).toBe(false);
    expect(TaxReturnInputSchema.safeParse(latest()).success).toBe(true);
    expect(latest().form8615).toMatchObject({
      otherChildrenNetUnearnedIncomeCents: 5_500_00,
      otherChildrenPreferentialIncome: { qualifiedDividendsCents: 3_000_00, netCapitalGainCents: 2_500_00 },
    });

    await enter(dom, "rate28GainCents", "2500.01");
    expect(invalid(dom, "netCapitalGainCents")).toBe(true);
    expect(latest().form8615?.otherChildrenPreferentialIncome?.rate28GainCents).toBe(0);
  });

  it("puts the block back when all four parts are emptied", async () => {
    const zeros = { qualifiedDividendsCents: 0, netCapitalGainCents: 0, rate28GainCents: 0, unrecapturedSection1250GainCents: 0 };
    const start = { ...CHILD, form8615: { ...CHILD.form8615, otherChildrenPreferentialIncome: zeros } };
    expect(codes(start)).not.toContain(CODE);
    const { dom, latest } = await mountEditor(start);
    for (const name of PARTS) await enter(dom, name, "");
    expect(latest().form8615).toEqual(CHILD.form8615);
    expect(codes(latest())).toContain(CODE);
  });

  it("sends the review item to these fields, and shows them only on a Form 8615 return", async () => {
    await mountEditor(CHILD);
    await act(async () => {
      expect(jumpToAnchor(warningAnchor(CODE, CHILD) ?? "")).toBe(true);
    });
    expect(document.activeElement?.closest('[data-testid="advanced-siblings"]')).not.toBeNull();
    const { form8615: _none, ...adult } = CHILD;
    const plain = await mountEditor(adult);
    expect(has(plain.dom, '[data-testid="advanced-siblings"]')).toBe(false);
  });
});
