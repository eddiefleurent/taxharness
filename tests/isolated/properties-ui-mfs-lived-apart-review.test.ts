import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { DeductionsEditor } from "../../src/ui/review/DeductionsEditor.js";
import { setMfsLivedApartChoice } from "../../src/ui/review/deduction-edits.js";
import { BLOCKER_FIELD_ANCHORS, MFS_LIVED_APART_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";
import { jumpToAnchor, warningAnchor } from "../../src/ui/shared/review-targets.js";

const CODE = "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK";

interface Scenario {
  grossSocialSecurityCents: number;
  wagesCents: number;
  rentalLossCents: number;
}

function scenarioToInput({ grossSocialSecurityCents, wagesCents, rentalLossCents }: Scenario): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfs",
    roundingMode: "wholeDollar",
    state: "none",
    spouseItemizes: false,
    federalDependentCredits: { dependents: [] },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 0,
      meetsAgeAndResidencyRules: false,
      allRequiredSsnsValidForEmployment: true,
      canBeClaimedAsDependent: false,
      isQualifyingChildOfAnother: false,
    },
    form2210: { letIrsCalculatePenalty: true },
    w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ssa1099s: [{ box5NetBenefitsCents: grossSocialSecurityCents, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
    ...(rentalLossCents > 0
      ? {
          scheduleEProperties: [
            { id: "rental-1", rentsReceivedCents: 1_000_000, repairsCents: 1_000_000 + rentalLossCents, activeRentalParticipation: true },
          ],
        }
      : {}),
  };
}

function blocksExport(input: TaxReturnInputDraft): boolean {
  return filingReadiness(input, calculateReturn(input)).reasons.some((reason) => reason.code === CODE);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MFS lived-apart review target properties", () => {
  it("property: routes to the deductions control and syncs both lived-apart flags on Yes and No", async () => {
    const window = new Window({ url: "https://taxharness.example/" });
    const keys = ["document", "navigator", "location", "HTMLElement", "HTMLInputElement", "Element", "Node", "Text", "Event"] as const;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("window", window);
    for (const key of keys) vi.stubGlobal(key, Reflect.get(window, key));
    const { createRoot } = await import("react-dom/client");
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 20_000 }),
          fc.integer({ min: 25_000, max: 45_000 }),
          fc.option(fc.integer({ min: 1_000, max: 20_000 }), { nil: undefined }),
          fc.constantFrom(true, false),
          async (grossDollars, wageDollars, lossDollars, livedApart) => {
            const initial = scenarioToInput({
              grossSocialSecurityCents: grossDollars * 100,
              wagesCents: wageDollars * 100,
              rentalLossCents: (lossDollars ?? 0) * 100,
            });
            let current = initial;
            function Harness() {
              const [input, setInput] = useState(initial);
              current = input;
              return createElement(DeductionsEditor, { input, onChange: setInput });
            }
            const container = document.createElement("div");
            document.body.appendChild(container);
            const root = createRoot(container);
            try {
              await act(async () => root.render(createElement(Harness)));
              const anchor = warningAnchor(CODE, current);
              expect(anchor).toBe(MFS_LIVED_APART_ANCHOR);
              expect(BLOCKER_FIELD_ANCHORS[CODE]).toBe(MFS_LIVED_APART_ANCHOR);
              await act(async () => {
                expect(jumpToAnchor(anchor!)).toBe(true);
              });
              const group = document.getElementById(anchor!);
              expect(group?.getAttribute("data-testid")).toBe("deductions-mfs-lived-apart");
              const radio = group?.querySelector<HTMLInputElement>(`input[value="${livedApart ? "yes" : "no"}"]`) ?? null;
              expect(radio).not.toBeNull();
              await act(async () => radio?.click());
              expect(current.mfsLivedApartAllYear).toBe(livedApart);
              expect(current.scheduleEMfsLivedApartAllYear).toBe(livedApart);
            } finally {
              await act(async () => root.unmount());
              container.remove();
            }
          },
        ),
        { numRuns: 8 },
      );
    } finally {
      await window.happyDOM.close();
    }
  });

  it("property: setMfsLivedApartChoice syncs both flags for true, false, and clearing from mixed prior values", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<boolean | undefined>(true, false, undefined),
        fc.constantFrom<boolean | undefined>(true, false, undefined),
        fc.constantFrom<boolean | undefined>(true, false, undefined),
        fc.constantFrom("single", "mfj", "mfs"),
        fc.integer({ min: 1, max: 10_000 }),
        (choice, priorMfs, priorScheduleE, filingStatus, wageDollars) => {
          const base: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus,
            roundingMode: "cents",
            state: "none",
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wageDollars * 100, box2FedWithheldCents: 0 }],
            ...(priorMfs !== undefined ? { mfsLivedApartAllYear: priorMfs } : {}),
            ...(priorScheduleE !== undefined ? { scheduleEMfsLivedApartAllYear: priorScheduleE } : {}),
          };
          const next = setMfsLivedApartChoice(base, choice);
          expect(base.mfsLivedApartAllYear).toBe(priorMfs);
          expect(base.scheduleEMfsLivedApartAllYear).toBe(priorScheduleE);
          if (choice === undefined) {
            expect("mfsLivedApartAllYear" in next).toBe(false);
            expect("scheduleEMfsLivedApartAllYear" in next).toBe(false);
          } else {
            expect(next.mfsLivedApartAllYear).toBe(choice);
            expect(next.scheduleEMfsLivedApartAllYear).toBe(choice);
          }
          expect(next.w2s).toEqual(base.w2s);
        },
      ),
      { numRuns: 75 },
    );
  });

  it("property: unanswered blocks, Yes and No clear, and Yes unlocks the MFS Schedule E rental loss allowance", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20_000 }),
        fc.integer({ min: 25_000, max: 45_000 }),
        fc.option(fc.integer({ min: 1_000, max: 20_000 }), { nil: undefined }),
        fc.constantFrom<boolean | undefined>(true, false, undefined),
        (grossDollars, wageDollars, lossDollars, choice) => {
          const base = scenarioToInput({
            grossSocialSecurityCents: grossDollars * 100,
            wagesCents: wageDollars * 100,
            rentalLossCents: (lossDollars ?? 0) * 100,
          });
          expect(blocksExport(base)).toBe(true);
          const next = setMfsLivedApartChoice(base, choice);
          expect(blocksExport(next)).toBe(choice === undefined);
          if (choice === undefined) return;
          const result = calculateReturn(next);
          const readiness = filingReadiness(next, result);
          expect(readiness.reasons.some((reason) => reason.code === CODE)).toBe(false);
          expect(readiness.status).toBe("ready");
          if (lossDollars === undefined) return;
          const apartResult = calculateReturn(setMfsLivedApartChoice(base, true));
          const togetherResult = calculateReturn(setMfsLivedApartChoice(base, false));
          expect(apartResult.federal.form8582?.specialAllowanceCents ?? 0).toBeGreaterThan(0);
          expect(togetherResult.federal.form8582?.specialAllowanceCents ?? 0).toBe(0);
          expect(apartResult.federal.passiveLossAllowedCents).toBeGreaterThan(0);
          expect(togetherResult.federal.passiveLossAllowedCents).toBe(0);
          expect(apartResult.federal.taxableIncomeCents).toBeLessThan(togetherResult.federal.taxableIncomeCents);
        },
      ),
      { numRuns: 40 },
    );
  });
});
