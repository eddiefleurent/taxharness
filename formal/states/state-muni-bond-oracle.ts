import assert from "node:assert/strict";
import { type RoundingMode, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES } from "../../src/tax/states/client.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { bigLine } from "./state-oracle-math.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const ALL_MUNI_EXEMPT = new Set<FilingStateCode>(["DC", "IN", "ND"]);
const ALL_MUNI_TAXABLE = new Set<FilingStateCode>(["IA", "IL", "OK", "WI"]);
const RECIPROCAL_STATES = new Set<FilingStateCode>(["UT"]);

function expectedWarningCode(state: FilingStateCode): string {
  if (state === "PA") return "PA_MUNI_BOND_STATE_REVIEW";
  if (state === "NJ") return "NJ_MUNI_BOND_STATE_REVIEW";
  return "STATE_MUNI_BOND_STATE_REVIEW";
}

function hasWarning(result: ReturnType<typeof calculateReturn>, code: string): boolean {
  return result.state.warnings.some((warning) => warning.code === code);
}

function baseDraftFor(state: FilingStateCode, mode: RoundingMode, taxYear: 2024 | 2025 = 2025): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: mode,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Muni Audit Co",
        box1WagesCents: state === "WI" ? 15_000_000 : 6_500_000,
        box2FedWithheldCents: 0,
        state,
        box17StateWithheldCents: 300_000,
      },
    ],
  };
}

export function verifyMunicipalBondConformityOracle(): number {
  let checks = 0;

  for (const state of CALCULATED_STATES) {
    const outOfStateIssuer = state === "CA" ? "NY" : "CA";
    const warnCode = expectedWarningCode(state);

    for (const mode of MODES) {
      const base = calculateReturn(baseDraftFor(state, mode));
      assert.equal(base.invariants.length, 0, `muni base invariants ${state}/${mode}`);

      const inStateInt = 200_049;
      const outOfStateInt = 300_051;
      const territoryInt = 150_000;
      const divTotal = 400_051;
      const divInState = 100_000;

      const labeled = calculateReturn({
        ...baseDraftFor(state, mode),
        form1099Ints: [
          {
            id: "i-in",
            payer: "InState Muni",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: inStateInt,
            state,
            bondIssuerState: state,
          },
          {
            id: "i-out",
            payer: "OutState Muni",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: outOfStateInt,
            state: outOfStateIssuer,
            bondIssuerState: outOfStateIssuer,
          },
          {
            id: "i-pr",
            payer: "PR Muni",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: territoryInt,
            state: "PR",
            bondIssuerState: "PR",
          },
        ],
        form1099Divs: [
          {
            id: "d-mix",
            payer: "Muni Fund",
            box1aOrdinaryDividendsCents: 0,
            box1bQualifiedDividendsCents: 0,
            box2aCapitalGainDistCents: 0,
            exemptInterestDividendsCents: divTotal,
            inStateExemptInterestDividendsCents: divInState,
          },
        ],
      });
      assert.equal(labeled.invariants.length, 0, `muni labeled invariants ${state}/${mode}`);
      assert.equal(hasWarning(labeled, warnCode), false, `muni labeled no warning ${state}/${mode}`);

      let expectedAddition = 0;
      if (ALL_MUNI_EXEMPT.has(state)) {
        expectedAddition = 0;
      } else if (ALL_MUNI_TAXABLE.has(state)) {
        const taxableInt = bigLine(inStateInt + outOfStateInt, mode);
        const taxableDiv = bigLine(divTotal, mode);
        expectedAddition = bigLine(taxableInt + taxableDiv, mode);
      } else {
        const taxableInt = bigLine(outOfStateInt, mode);
        const taxableDiv = bigLine(divTotal - divInState, mode);
        expectedAddition = bigLine(taxableInt + taxableDiv, mode);
      }

      const actualDelta = labeled.state.taxableIncomeCents - base.state.taxableIncomeCents;
      assert.equal(
        actualDelta,
        expectedAddition,
        `muni taxable delta ${state}/${mode}: actual=${actualDelta} expected=${expectedAddition}`,
      );
      checks++;

      const unlabeledInt = 250_000;
      const unlabeled = calculateReturn({
        ...baseDraftFor(state, mode),
        form1099Ints: [
          {
            id: "i-unlabeled",
            payer: "Unlabeled Muni",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: unlabeledInt,
          },
        ],
      });
      assert.equal(unlabeled.invariants.length, 0, `muni unlabeled invariants ${state}/${mode}`);
      const expectedUnlabeledDelta = ALL_MUNI_EXEMPT.has(state) ? 0 : bigLine(unlabeledInt, mode);
      assert.equal(
        unlabeled.state.taxableIncomeCents - base.state.taxableIncomeCents,
        expectedUnlabeledDelta,
        `muni unlabeled delta ${state}/${mode}`,
      );
      const expectWarning = !ALL_MUNI_EXEMPT.has(state) && !ALL_MUNI_TAXABLE.has(state);
      assert.equal(
        hasWarning(unlabeled, warnCode),
        expectWarning,
        `muni unlabeled warning ${state}/${mode}`,
      );
      checks++;

      if (RECIPROCAL_STATES.has(state)) {
        for (const yr of [2024, 2025] as const) {
          const utBase = calculateReturn(baseDraftFor("UT", mode, yr));
          const utRecip = calculateReturn({
            ...baseDraftFor("UT", mode, yr),
            form1099Ints: [
              { id: "i-tx", payer: "TX Muni", box1InterestCents: 0, box8TaxExemptInterestCents: 180_000, bondIssuerState: "TX" },
              { id: "i-nh", payer: "NH Muni", box1InterestCents: 0, box8TaxExemptInterestCents: 220_000, bondIssuerState: "NH" },
            ],
          });
          const expectedUtDelta = yr <= 2024 ? bigLine(220_000, mode) : 0;
          assert.equal(
            utRecip.state.taxableIncomeCents - utBase.state.taxableIncomeCents,
            expectedUtDelta,
            `UT reciprocal NH muni rule ${yr}/${mode}`,
          );
          assert.equal(hasWarning(utRecip, "STATE_MUNI_BOND_STATE_REVIEW"), false, `UT reciprocal no warning ${yr}/${mode}`);
          checks++;
        }
      }
    }
  }

  return checks;
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyMunicipalBondConformityOracle();
  console.log(`Checked ${checks} municipal bond conformity oracle cases`);
  console.log("RESULT ok");
}
