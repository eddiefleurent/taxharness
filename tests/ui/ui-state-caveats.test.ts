import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FilingStatus, StateCode, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  CALCULATED_STATES,
  hasFiledStateGolden,
  PROVISIONAL_2026_PARAMS,
  type ProvisionalParamEntry,
  stateName,
  unconfirmedProvisionalParamsFor,
} from "../../src/tax/states/client.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { stateCaveats } from "../../src/ui/shared/state-caveats.js";

function renderState(state: StateCode, taxYear: TaxYear, filingStatus: FilingStatus = "single", qualifyingSurvivingSpouse?: boolean) {
  const selector = renderToStaticMarkup(
    createElement(ReturnBar, {
      state,
      taxYear,
      filingStatus,
      ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse } : {}),
      roundingMode: "cents",
      loading: false,
      hasReturn: false,
      hasResult: false,
      exportMode: "ready",
      busy: null,
      onOptionsChange: () => undefined,
      onExport: () => undefined,
      onExport8949: () => undefined,
    }),
  );
  const selectorAfterResult = renderToStaticMarkup(
    createElement(ReturnBar, {
      state,
      taxYear,
      filingStatus,
      ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse } : {}),
      roundingMode: "cents",
      loading: false,
      hasReturn: true,
      hasResult: true,
      exportMode: "ready",
      busy: null,
      onOptionsChange: () => undefined,
      onExport: () => undefined,
      onExport8949: () => undefined,
    }),
  );
  const result = calculateReturn({
    state,
    taxYear,
    filingStatus,
    ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse } : {}),
    w2s: [],
  });
  return {
    selector,
    selectorAfterResult,
    summary: renderToStaticMarkup(
      createElement(SummaryCards, { result, ...(qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse } : {}) }),
    ),
  };
}

describe("state estimate caveats", () => {
  it.each(["DC", "ID"] as const)(
    "shows %s registry-derived provisional 2026 notices in setup before calculation and in results only for 2026",
    (state) => {
      const expectedEntries = unconfirmedProvisionalParamsFor(state, 2026);
      expect(expectedEntries.length).toBeGreaterThan(0);
      const current = renderState(state, 2026);
      const prior = renderState(state, 2025);
      for (const entry of expectedEntries) {
        expect(current.selector).toContain(entry.message);
        expect(current.selectorAfterResult).not.toContain(entry.message);
        expect(current.summary).toContain(entry.message);
        expect(prior.selector).not.toContain(entry.message);
        expect(prior.selectorAfterResult).not.toContain(entry.message);
        expect(prior.summary).not.toContain(entry.message);
      }
      const confirmedEntries = Object.values(PROVISIONAL_2026_PARAMS).filter(
        (entry) => entry.state === state && entry.status === "confirmed",
      );
      for (const entry of confirmedEntries) {
        expect(current.selector).not.toContain(entry.message);
        expect(current.summary).not.toContain(entry.message);
      }
    },
  );

  it.each([
    ["AR", "AR_TAX_TABLES_2026_ESTIMATE"],
    ["CA", "CA_CALEITC_YCTC_2026_ESTIMATE"],
    ["MD", "MD_CDCC_AGI_CAP_2026_ESTIMATE"],
    ["MI", "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE"],
    ["NY", "NY_IT214_2026_ESTIMATE"],
    ["OR", "OR_TAX_TABLES_2026_ESTIMATE"],
  ] as const)("emits no provisional 2026 caveat for %s now that all its entries are confirmed", (state, code) => {
    expect(unconfirmedProvisionalParamsFor(state, 2026)).toEqual([]);
    const current = renderState(state, 2026);
    const { message } = PROVISIONAL_2026_PARAMS[code];
    expect(current.selector).not.toContain(message);
    expect(current.summary).not.toContain(message);
  });

  it("omits 2026 provisional caveats automatically when all entries for a state are confirmed", () => {
    const allConfirmed: Record<string, ProvisionalParamEntry> = Object.fromEntries(
      Object.entries(PROVISIONAL_2026_PARAMS).map(([code, entry]) => [
        code,
        {
          ...entry,
          status: "confirmed",
          sourceCitation: entry.sourceCitation ?? "https://example.gov/form-2026",
          publicationTitle: entry.publicationTitle ?? "Official 2026 Publication",
          verifiedDate: entry.verifiedDate ?? "2026-12-20",
        },
      ]),
    );
    for (const state of ["AR", "CA", "DC", "ID", "MD", "MI", "NY", "OR"] as const) {
      const caveats = stateCaveats(state, 2026, "single", allConfirmed);
      const registryMessages = Object.values(PROVISIONAL_2026_PARAMS)
        .filter((entry) => entry.state === state)
        .map((entry) => entry.message);
      for (const message of registryMessages) {
        expect(caveats).not.toContain(message);
      }
    }
  });

  it.each([
    ["OR", "Oregon local taxes need further verification."],
    ["PA", "Pennsylvania local taxes and overlapping-jurisdiction credit worksheets need review."],
    ["CT", "Connecticut calculations lack filed-return backing (verified against official state booklet examples only)."],
    ["IN", "Indiana county income tax is not included."],
    ["OH", "Ohio municipal and school-district income taxes are not included."],
  ] as const)("shows %s specific limitations", (state, message) => {
    const rendered = renderState(state, 2025);
    expect(rendered.selector).toContain(message);
    expect(rendered.selectorAfterResult).not.toContain(message);
    expect(rendered.summary).toContain(message);
    expect(rendered.selector).toContain("Calculated · estimates require review");
    expect(rendered.summary).toContain("Other-state tax credit worksheets and ordering may require review.");
  });

  it("emits manifest-driven verification caveats across all 42 calculated states", () => {
    expect(CALCULATED_STATES).toHaveLength(42);
    let bookletOnlyCount = 0;
    let filedGoldenCount = 0;

    for (const code of CALCULATED_STATES) {
      const rendered = renderState(code, 2025, "single");
      const name = stateName(code);
      if (hasFiledStateGolden(code)) {
        filedGoldenCount += 1;
        expect(rendered.selector).not.toContain(`${name} calculations lack filed-return backing`);
        expect(rendered.summary).not.toContain(`${name} calculations lack filed-return backing`);
      } else {
        bookletOnlyCount += 1;
        const expectedCaveat = `${name} calculations lack filed-return backing (verified against official state booklet examples only).`;
        expect(rendered.selector).toContain(expectedCaveat);
        expect(rendered.selectorAfterResult).not.toContain(expectedCaveat);
        expect(rendered.summary).toContain(expectedCaveat);
      }
    }

    expect(filedGoldenCount).toBe(1);
    expect(bookletOnlyCount).toBe(41);
  });

  it("discloses filing status verification in ReturnBar and SummaryCards", () => {
    const ncMfj = renderState("NC", 2025, "mfj");
    expect(ncMfj.selector).toContain("Married filing jointly calculations for North Carolina are backed by filed-return regression tests.");
    expect(ncMfj.summary).toContain("Married filing jointly calculations for North Carolina are backed by filed-return regression tests.");

    const caHoh = renderState("CA", 2025, "hoh");
    expect(caHoh.selector).toContain("Head of household calculations for California are verified against official state booklet examples.");
    expect(caHoh.summary).toContain("Head of household calculations for California are verified against official state booklet examples.");

    const nyMfs = renderState("NY", 2025, "mfs");
    expect(nyMfs.selector).toContain(
      "Married filing separately calculations for New York are verified against official state booklet examples.",
    );
    expect(nyMfs.summary).toContain(
      "Married filing separately calculations for New York are verified against official state booklet examples.",
    );

    const caQss = renderState("CA", 2025, "mfj", true);
    expect(caQss.selector).toContain(
      "Qualifying surviving spouse calculations for California are not yet verified against a California booklet example or filed return.",
    );
    expect(caQss.summary).toContain(
      "Qualifying surviving spouse calculations for California are not yet verified against a California booklet example or filed return.",
    );

    const ncQss = renderState("NC", 2025, "mfj", true);
    expect(ncQss.selector).toContain(
      "Qualifying surviving spouse calculations for North Carolina are not yet verified against a North Carolina booklet example or filed return.",
    );
    expect(ncQss.summary).toContain(
      "Qualifying surviving spouse calculations for North Carolina are not yet verified against a North Carolina booklet example or filed return.",
    );
    expect(ncQss.summary).not.toContain("Married filing jointly calculations for North Carolina");
  });

  it.each(["none", "TX", "WA"] as const)("does not show calculated-state caveats for %s", (state) => {
    const rendered = renderState(state, 2026);
    expect(rendered.selector).not.toContain("State calculations are estimates;");
    expect(rendered.summary).not.toContain("State estimate caveats");
  });
});
