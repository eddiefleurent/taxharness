import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

function orDraft(wagesCents: number, filingStatus: FilingStatus, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    roundingMode: "wholeDollar",
    state: "OR",
    ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: filingStatus === "hoh" ? [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }] : [],
    },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: "OR",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: dollars(Math.floor((wagesCents / 100) * 0.4)),
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: dollars(Math.floor((wagesCents / 100) * 0.12)),
      },
    ],
    ...extra,
  };
}

function nyDraft(
  overrides: Partial<TaxReturnInputDraft> = {},
  localWithholding: { nycCents?: number; yonkersCents?: number } = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: "NY",
        box1WagesCents: dollars(120_000),
        box2FedWithheldCents: dollars(20_000),
        box16StateWagesCents: dollars(120_000),
        box17StateWithheldCents: dollars(6_000),
        box19NycWithheldCents: localWithholding.nycCents ?? 0,
        box19YonkersWithheldCents: localWithholding.yonkersCents ?? 0,
      },
    ],
    ...overrides,
  };
}

function roundWholeDollar(num: bigint, den: bigint): number {
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function independentOrLocalCents(
  filingStatus: FilingStatus,
  taxableIncomeCents: number,
  metroShsResident: boolean,
  multnomahPfaResident: boolean,
): number {
  const lower = filingStatus === "mfj" || filingStatus === "hoh" ? dollars(200_000) : dollars(125_000);
  const upper = filingStatus === "mfj" || filingStatus === "hoh" ? dollars(400_000) : dollars(250_000);
  const overLower = Math.max(0, taxableIncomeCents - lower);
  const overUpper = Math.max(0, taxableIncomeCents - upper);
  const band = Math.min(overLower, upper - lower);
  const metro = metroShsResident ? roundWholeDollar(BigInt(overLower), 100n) : 0;
  const pfa = multnomahPfaResident ? roundWholeDollar(BigInt(band) * 15n, 1_000n) + roundWholeDollar(BigInt(overUpper) * 30n, 1_000n) : 0;
  return metro + pfa;
}

describe("Oregon local residency completeness properties", () => {
  it("keeps OR_LOCAL_TAX_NOT_INCLUDED blocking when only one OR residency flag is set and clears it once both are set", () => {
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    runProperty({
      name: "or-local-residency-completeness",
      baseSeed: 20250911,
      runs: 60,
      generate: (rng) => ({
        status: rng.pick(statuses),
        wagesCents: dollars(rng.int(260_000, 650_000)),
        metro: rng.bool(),
        pfa: rng.bool(),
      }),
      check: ({ status, wagesCents, metro, pfa }) => {
        const partialVariants: Array<TaxReturnInputDraft["orLocalResidency"]> = [
          undefined,
          {},
          { metroShsResident: metro },
          { multnomahPfaResident: pfa },
        ];
        for (const partial of partialVariants) {
          const input = orDraft(wagesCents, status, partial === undefined ? {} : { orLocalResidency: partial });
          const result = calculateReturn(input);
          const gate = filingReadiness(input, result);
          expect(result.invariants).toEqual([]);
          expect(result.warnings.map((w) => w.code)).toContain("OR_LOCAL_TAX_NOT_INCLUDED");
          expect(gate.status).toBe("draft");
          expect(gate.reasons.map((r) => r.code)).toContain("OR_LOCAL_TAX_NOT_INCLUDED");
          expect(result.state.localTaxCents).toBeUndefined();
        }

        const completeInput = orDraft(wagesCents, status, { orLocalResidency: { metroShsResident: metro, multnomahPfaResident: pfa } });
        const completeResult = calculateReturn(completeInput);
        const completeGate = filingReadiness(completeInput, completeResult);
        expect(completeResult.invariants).toEqual([]);
        expect(completeResult.warnings.map((w) => w.code)).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
        expect(completeGate.reasons.map((r) => r.code)).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
        expect(completeGate.status).toBe("ready");
        expect(completeResult.state.localTaxCents).toBe(
          independentOrLocalCents(status, completeResult.state.taxableIncomeCents, metro, pfa),
        );
      },
    });
  });

  it("points the separate-return advisory at an amount the draft actually shows for every combination of answers", () => {
    const answers = [undefined, false, true] as const;
    const fullYear: Partial<TaxReturnInputDraft> = {};
    const partYear: Partial<TaxReturnInputDraft> = {
      partYearStates: [
        { state: "OR", residency: "part_year", apportionmentRatio: 0.7 },
        { state: "WA", residency: "part_year", apportionmentRatio: 0.3 },
      ],
    };
    runProperty({
      name: "or-local-advisory-location",
      baseSeed: 20250913,
      runs: 30,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        wagesCents: dollars(rng.int(400_000, 900_000)),
        residency: rng.pick([fullYear, partYear]),
      }),
      check: ({ status, wagesCents, residency }) => {
        for (const metro of answers) {
          for (const pfa of answers) {
            const input = orDraft(wagesCents, status, {
              ...residency,
              orLocalResidency: {
                ...(metro !== undefined && { metroShsResident: metro }),
                ...(pfa !== undefined && { multnomahPfaResident: pfa }),
              },
            });
            const result = calculateReturn(input);
            const label = `${status}/${metro}/${pfa}`;
            const advisories = result.warnings.filter((w) => w.code === "OR_LOCAL_TAX_SEPARATE_RETURN");
            const complete = metro !== undefined && pfa !== undefined;
            expect(result.invariants, label).toEqual([]);
            expect(advisories, label).toHaveLength(metro || pfa ? 1 : 0);
            expect(
              filingReadiness(input, result).reasons.some((r) => r.code === "OR_LOCAL_TAX_NOT_INCLUDED"),
              label,
            ).toBe(!complete);
            const oregon = result.stateReturns?.find((row) => row.code === "OR") ?? result.state;
            const shownCents = oregon.lines
              .filter((row) => row.line === "or-metro-shs" || row.line === "or-multnomah-pfa")
              .reduce((total, row) => total + row.amountCents, 0);
            if (complete) expect(oregon.localTaxCents, label).toBe(shownCents);
            else expect(oregon.localTaxCents ?? 0, label).toBe(0);
            const message = advisories[0]?.message;
            if (message === undefined) continue;
            expect(message.includes("localTaxCents"), label).toBe(complete);
            for (const [line, answer, otherAnswer, otherField] of [
              ["or-metro-shs", metro, pfa, "multnomahPfaResident"],
              ["or-multnomah-pfa", pfa, metro, "metroShsResident"],
            ] as const) {
              const isOnlyAmount = answer === true && otherAnswer === undefined;
              expect(message.includes(line), label).toBe(isOnlyAmount);
              expect(message.includes(otherField), label).toBe(isOnlyAmount);
              if (isOnlyAmount) expect(oregon.lines.find((row) => row.line === line)?.amountCents, label).toBeGreaterThan(0);
            }
          }
        }
      },
    });
  });
});

describe("New York local residency blocker properties", () => {
  it("clears NY_LOCAL_WITHHOLDING_UNSUPPORTED for Yonkers full-year and NYC/Yonkers part-year flags", () => {
    runProperty({
      name: "ny-local-residency-unblocks",
      baseSeed: 20250912,
      runs: 40,
      generate: (rng) => ({ months: rng.int(1, 12), withholdingCents: dollars(rng.int(500, 4_000)) }),
      check: ({ months, withholdingCents }) => {
        const yonkersFullBlocked = nyDraft({}, { yonkersCents: withholdingCents });
        expect(filingReadiness(yonkersFullBlocked, calculateReturn(yonkersFullBlocked)).reasons.map((r) => r.code)).toContain(
          "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
        );

        const yonkersFullResolved = nyDraft({ nyLocalResidency: { yonkersFullYearResident: true } }, { yonkersCents: withholdingCents });
        const yonkersFullResult = calculateReturn(yonkersFullResolved);
        expect(yonkersFullResult.invariants).toEqual([]);
        expect(filingReadiness(yonkersFullResolved, yonkersFullResult).reasons.map((r) => r.code)).not.toContain(
          "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
        );

        const partYearBase = {
          partYearStates: [
            { state: "NY" as const, residency: "part_year" as const, apportionmentRatio: 0.5 },
            { state: "NJ" as const, residency: "part_year" as const, apportionmentRatio: 0.5, residentMonths: 6 },
          ],
        };

        const nycPartBlocked = nyDraft(partYearBase, { nycCents: withholdingCents });
        expect(filingReadiness(nycPartBlocked, calculateReturn(nycPartBlocked)).reasons.map((r) => r.code)).toContain(
          "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
        );

        const nycPartResolved = nyDraft(
          { ...partYearBase, nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: months } },
          { nycCents: withholdingCents },
        );
        const nycPartResult = calculateReturn(nycPartResolved);
        expect(nycPartResult.invariants).toEqual([]);
        expect(filingReadiness(nycPartResolved, nycPartResult).reasons.map((r) => r.code)).not.toContain(
          "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
        );

        const yonkersPartBlocked = nyDraft(partYearBase, { yonkersCents: withholdingCents });
        expect(filingReadiness(yonkersPartBlocked, calculateReturn(yonkersPartBlocked)).reasons.map((r) => r.code)).toContain(
          "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
        );

        const yonkersPartResolved = nyDraft(
          { ...partYearBase, nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: months } },
          { yonkersCents: withholdingCents },
        );
        const yonkersPartResult = calculateReturn(yonkersPartResolved);
        expect(yonkersPartResult.invariants).toEqual([]);
        expect(filingReadiness(yonkersPartResolved, yonkersPartResult).reasons.map((r) => r.code)).not.toContain(
          "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
        );
      },
    });
  });

  it("blocks when both full-year NYC and Yonkers residency are enabled and clears once one is removed", () => {
    const duplicate = nyDraft({ nyLocalResidency: { nycFullYearResident: true, yonkersFullYearResident: true } });
    const dupResult = calculateReturn(duplicate);
    expect(filingReadiness(duplicate, dupResult).reasons.map((r) => r.code)).toContain("NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY");

    const singleCity = nyDraft({ nyLocalResidency: { nycFullYearResident: true } });
    const singleResult = calculateReturn(singleCity);
    expect(filingReadiness(singleCity, singleResult).reasons.map((r) => r.code)).not.toContain("NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY");
  });

  it("blocks exactly the full-year returns that pair a full-year city with any residency in the other city", () => {
    const kinds = ["none", "full", "part"] as const;
    runProperty({
      name: "ny-cross-city-conflict",
      baseSeed: 20250914,
      runs: 30,
      generate: (rng) => ({
        nyc: rng.pick(kinds),
        yonkers: rng.pick(kinds),
        nycMonths: rng.int(1, 11),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
      }),
      check: ({ nyc, yonkers, nycMonths, filingStatus }) => {
        const nyLocalResidency = {
          nycFullYearResident: nyc === "full",
          yonkersFullYearResident: yonkers === "full",
          nycPartYearResident: nyc === "part",
          yonkersPartYearResident: yonkers === "part",
          ...(nyc === "part" && { nycMonthsResident: nycMonths }),
          ...(yonkers === "part" && { yonkersMonthsResident: 12 - nycMonths }),
        };
        const conflicts = ["full/full", "full/part", "part/full"].includes(`${nyc}/${yonkers}`);
        const input = nyDraft({ filingStatus, nyLocalResidency });
        const result = calculateReturn(input);
        const gate = filingReadiness(input, result);
        expect(result.invariants).toEqual([]);
        expect(gate.reasons.some((r) => r.code === "NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY")).toBe(conflicts);
        if (conflicts) expect(gate.status).toBe("draft");

        const partYearState = nyDraft({
          filingStatus,
          nyLocalResidency,
          partYearStates: [
            { state: "NY", residency: "part_year", apportionmentRatio: 0.5 },
            { state: "NJ", residency: "part_year", apportionmentRatio: 0.5, residentMonths: 6 },
          ],
        });
        expect(calculateReturn(partYearState).warnings.map((w) => w.code)).not.toContain("NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY");
      },
    });
  });
});
