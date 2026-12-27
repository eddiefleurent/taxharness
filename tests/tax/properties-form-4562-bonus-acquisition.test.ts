import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const WARNING_CODE = "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED";

const STATEMENT_CODE = "FORM_4562_BONUS_40_PERCENT_ELECTION_STATEMENT";
const INCONSISTENT_CODE = "FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT";

type AssetDraft = NonNullable<NonNullable<TaxReturnInputDraft["form4562"]>["assets"]>[number];

const ORACLE_PRE_2025_RATE: Record<2022 | 2023 | 2024, number> = { 2022: 100, 2023: 80, 2024: 60 };

function cleanBase(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({
    taxYear,
    state: "TX",
    scheduleCNetProfitCents: d(250_000),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state: "TX",
        box1WagesCents: d(400_000),
        box2FedWithheldCents: d(250_000),
        box3SsWagesCents: d(147_000),
        box16StateWagesCents: d(400_000),
        box17StateWithheldCents: 0,
      },
    ],
    ...overrides,
  });
}

function oracleRoundWholeDollar(num: bigint, den: bigint): number {
  const scaledDen = den * 100n;
  return Number((num * 2n + scaledDen) / (2n * scaledDen)) * 100;
}

describe("Form 4562 IRC §168(k) bonus acquisition-date rule (IRS Notice 2026-11) & 40% election", () => {
  it("property: 2025 asset placed in service 2025-03-15 with pre-cutoff acquisitionDate receives 40% TCJA phase-down and stays ready", () => {
    runProperty({
      name: "form-4562-2025-pre-cutoff-acquisition-40pct",
      runs: 40,
      baseSeed: 0x168a_2025,
      generate: (rng) => ({
        costCents: d(rng.int(50, 3_000) * 100),
        businessUsePercent: rng.pick([60, 75, 80, 100] as const),
        acquisitionDate: rng.pick(["2024-06-15", "2024-12-01", "2025-01-01", "2025-01-19"] as const),
      }),
      check: ({ costCents, businessUsePercent, acquisitionDate }) => {
        const input = cleanBase(2025, {
          form4562: {
            assets: [
              {
                description: "Equipment under prior binding contract",
                activity: "scheduleC",
                costBasisCents: costCents,
                businessUsePercent,
                placedInServiceDate: "2025-03-15",
                acquisitionDate,
                recoveryPeriodYears: 5,
                bonusEligible: true,
              },
            ],
          },
        });
        const res = calculateReturn(input);
        const asset = res.federal.form4562?.assets[0];
        const expectedDepBasis = oracleRoundWholeDollar(BigInt(costCents) * BigInt(businessUsePercent), 100n);
        const expectedBonus = oracleRoundWholeDollar(BigInt(expectedDepBasis) * 40n, 100n);
        const expectedMacrs = oracleRoundWholeDollar(BigInt(expectedDepBasis - expectedBonus) * 20n, 100n);
        expect(res.invariants).toEqual([]);
        expect(asset?.bonusRatePercent).toBe(40);
        expect(asset?.bonusDepreciationCents).toBe(expectedBonus);
        expect(asset?.macrsDepreciationCents).toBe(expectedMacrs);
        expect(res.warnings.some((w) => w.code === WARNING_CODE)).toBe(false);
        expect(filingReadiness(input, res).status).toBe("ready");
      },
    });
  });

  it("property: 2025 asset placed in service 2025-03-15 acquired after 2025-01-19 receives 100% OBBBA bonus, or 40% with transitional election", () => {
    runProperty({
      name: "form-4562-2025-post-cutoff-acquisition-100-or-40-election",
      runs: 50,
      baseSeed: 0x168b_2025,
      generate: (rng) => ({
        costCents: d(rng.int(50, 3_000) * 100),
        acquisitionDate: rng.pick(["2025-01-20", "2025-02-10", "2025-03-15"] as const),
        bonusElection: rng.pick([undefined, "none", "40_percent"] as const),
      }),
      check: ({ costCents, acquisitionDate, bonusElection }) => {
        const input = cleanBase(2025, {
          form4562: {
            assets: [
              {
                description: "Post-cutoff equipment",
                activity: "scheduleC",
                costBasisCents: costCents,
                placedInServiceDate: "2025-03-15",
                acquisitionDate,
                ...(bonusElection !== undefined && { bonusElection }),
                recoveryPeriodYears: 5,
                bonusEligible: true,
              },
            ],
          },
        });
        const res = calculateReturn(input);
        const asset = res.federal.form4562?.assets[0];
        const expectedRate = bonusElection === "40_percent" ? 40 : 100;
        const expectedBonus = oracleRoundWholeDollar(BigInt(costCents) * BigInt(expectedRate), 100n);
        const expectedMacrs = oracleRoundWholeDollar(BigInt(costCents - expectedBonus) * 20n, 100n);
        expect(res.invariants).toEqual([]);
        expect(asset?.bonusRatePercent).toBe(expectedRate);
        expect(asset?.bonusDepreciationCents).toBe(expectedBonus);
        expect(asset?.macrsDepreciationCents).toBe(expectedMacrs);
        expect(res.warnings.some((w) => w.code === WARNING_CODE)).toBe(false);
        expect(filingReadiness(input, res).status).toBe("ready");
      },
    });
  });

  it("property: 2025+ asset placed in service after 2025-01-19 claiming bonus without acquisitionDate emits blocking warning and never invariants", () => {
    runProperty({
      name: "form-4562-missing-acquisition-date-blocks-readiness",
      runs: 40,
      baseSeed: 0x168c_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        costCents: rng.cents(5_000, 250_000, false),
        placedInServiceDate: rng.pick(["01-20", "03-15", "09-30"] as const),
      }),
      check: ({ taxYear, costCents, placedInServiceDate }) => {
        const input = cleanBase(taxYear, {
          form4562: {
            assets: [
              {
                description: "Unconfirmed acquisition asset",
                activity: "scheduleC",
                costBasisCents: costCents,
                placedInServiceDate: `${taxYear}-${placedInServiceDate}`,
                recoveryPeriodYears: 5,
                bonusEligible: true,
              },
            ],
          },
        });
        const res = calculateReturn(input);
        const readiness = filingReadiness(input, res);
        const gate = evaluateExportGate(input, res);
        expect(res.invariants).toEqual([]);
        expect(res.warnings.some((w) => w.code === WARNING_CODE)).toBe(true);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain(WARNING_CODE);
        expect(gate.ok).toBe(false);
        expect(gate.readiness.reasons.map((r) => r.code)).toContain(WARNING_CODE);
      },
    });
  });

  it("property: 2026 asset placed in service 2026-03-15 gets 20% TCJA phase-down if acquired <= 2025-01-19 and 100% if acquired > 2025-01-19", () => {
    runProperty({
      name: "form-4562-2026-acquisition-cutoff-20pct-vs-100pct",
      runs: 50,
      baseSeed: 0x168d_2026,
      generate: (rng) => ({
        costCents: d(rng.int(100, 3_000) * 100),
        preCutoff: rng.bool(),
        bonusElection: rng.pick([undefined, "none", "40_percent"] as const),
      }),
      check: ({ costCents, preCutoff, bonusElection }) => {
        const acquisitionDate = preCutoff ? "2025-01-19" : "2025-01-20";
        const input = cleanBase(2026, {
          form4562: {
            assets: [
              {
                description: "2026 Equipment",
                activity: "scheduleC",
                costBasisCents: costCents,
                placedInServiceDate: "2026-03-15",
                acquisitionDate,
                ...(bonusElection !== undefined && { bonusElection }),
                recoveryPeriodYears: 5,
                bonusEligible: true,
              },
            ],
          },
        });
        const res = calculateReturn(input);
        const asset = res.federal.form4562?.assets[0];
        const expectedRate = preCutoff ? 20 : 100;
        const expectedBonus = oracleRoundWholeDollar(BigInt(costCents) * BigInt(expectedRate), 100n);
        const expectedMacrs = oracleRoundWholeDollar(BigInt(costCents - expectedBonus) * 20n, 100n);
        expect(res.invariants).toEqual([]);
        expect(asset?.bonusRatePercent).toBe(expectedRate);
        expect(asset?.bonusDepreciationCents).toBe(expectedBonus);
        expect(asset?.macrsDepreciationCents).toBe(expectedMacrs);
        expect(res.warnings.some((w) => w.code === WARNING_CODE)).toBe(false);
        expect(filingReadiness(input, res).status).toBe("ready");
      },
    });
  });

  it("does not emit missing-acquisitionDate warning for pre-2025 years, 2025-01-19 placed-in-service, or 100% Section 179 assets", () => {
    for (const taxYear of [2022, 2023, 2024] as const) {
      const input = cleanBase(taxYear, {
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: d(50_000),
              placedInServiceDate: `${taxYear}-06-01`,
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
          ],
        },
      });
      const res = calculateReturn(input);
      expect(res.invariants).toEqual([]);
      expect(res.federal.form4562?.assets[0]?.bonusRatePercent).toBe(ORACLE_PRE_2025_RATE[taxYear]);
      expect(res.warnings.some((w) => w.code === WARNING_CODE)).toBe(false);
    }

    const preCutoffPlaced = cleanBase(2025, {
      form4562: {
        assets: [
          {
            activity: "scheduleC",
            costBasisCents: d(50_000),
            placedInServiceDate: "2025-01-19",
            recoveryPeriodYears: 5,
            bonusEligible: true,
          },
        ],
      },
    });
    const preCutoffRes = calculateReturn(preCutoffPlaced);
    expect(preCutoffRes.invariants).toEqual([]);
    expect(preCutoffRes.federal.form4562?.assets[0]?.bonusRatePercent).toBe(40);
    expect(preCutoffRes.warnings.some((w) => w.code === WARNING_CODE)).toBe(false);
    expect(filingReadiness(preCutoffPlaced, preCutoffRes).status).toBe("ready");

    const full179 = cleanBase(2025, {
      form4562: {
        assets: [
          {
            activity: "scheduleC",
            costBasisCents: d(50_000),
            placedInServiceDate: "2025-03-15",
            recoveryPeriodYears: 5,
            section179ElectedCents: d(50_000),
            bonusEligible: true,
          },
        ],
      },
    });
    const full179Res = calculateReturn(full179);
    expect(full179Res.invariants).toEqual([]);
    expect(full179Res.federal.form4562?.bonusDepreciationCents).toBe(0);
    expect(full179Res.warnings.some((w) => w.code === WARNING_CODE)).toBe(false);
    expect(filingReadiness(full179, full179Res).status).toBe("ready");
  });

  const evaluateAssets = (taxYear: TaxYear, assets: AssetDraft[], overrides: Partial<TaxReturnInputDraft> = {}) => {
    const input = cleanBase(taxYear, { ...overrides, form4562: { assets } });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    return {
      assets: result.federal.form4562?.assets ?? [],
      codes: result.warnings.map((w) => w.code),
      status: filingReadiness(input, result).status,
    };
  };

  const machine = (overrides: Partial<AssetDraft> = {}): AssetDraft => ({
    activity: "scheduleC",
    costBasisCents: d(60_000),
    placedInServiceDate: "2025-03-15",
    acquisitionDate: "2025-02-01",
    recoveryPeriodYears: 5,
    bonusEligible: true,
    ...overrides,
  });

  it("does not demand an acquisitionDate when the 40% election fixes the 2025 rate either way or bonus is not claimed", () => {
    const rates = (["2024-12-01", "2025-02-01", undefined] as const).map((acquisitionDate) => {
      const elected = evaluateAssets(2025, [machine({ acquisitionDate, bonusElection: "40_percent" })]);
      expect(elected.codes).not.toContain(WARNING_CODE);
      expect(elected.status).toBe("ready");
      return elected.assets[0]?.bonusRatePercent;
    });
    expect(rates).toEqual([40, 40, 40]);

    const optedOut = evaluateAssets(2025, [machine({ acquisitionDate: undefined, bonusEligible: false })]);
    expect(optedOut.assets[0]?.bonusDepreciationCents).toBe(0);
    expect(optedOut.codes).not.toContain(WARNING_CODE);
    expect(optedOut.status).toBe("ready");
  });

  it("blocks an acquisitionDate later than the placed-in-service date and rejects impossible calendar dates", () => {
    const contradictory: [TaxYear, Partial<AssetDraft>][] = [
      [2024, { placedInServiceDate: "2024-03-15", acquisitionDate: "2024-03-16" }],
      [2025, { placedInServiceDate: "2025-01-10", acquisitionDate: "2025-02-01" }],
      [2025, { acquisitionDate: "2025-03-16" }],
      [2025, { acquisitionDate: "2025-03-16", bonusElection: "40_percent" }],
      [2025, { placedInServiceDate: undefined, placedInServiceYear: 2025, acquisitionDate: "2026-01-01" }],
      [2026, { placedInServiceDate: "2026-03-15", acquisitionDate: "2026-03-16" }],
    ];
    for (const [taxYear, overrides] of contradictory) {
      const outcome = evaluateAssets(taxYear, [machine(overrides)]);
      expect(outcome.codes, JSON.stringify(overrides)).toContain(WARNING_CODE);
      expect(outcome.status).toBe("draft");
    }
    const sameDay = evaluateAssets(2025, [machine({ acquisitionDate: "2025-03-15" })]);
    expect(sameDay.codes).not.toContain(WARNING_CODE);
    expect(sameDay.status).toBe("ready");
    for (const acquisitionDate of ["2025-01-45", "2025-02-30", "2025-13-01"]) {
      expect(() => evaluateAssets(2025, [machine({ acquisitionDate })])).toThrow();
    }
  });

  it("requires the 2025 40% election to cover all of one taxpayer's post-cutoff bonus property", () => {
    const electing = machine({ bonusElection: "40_percent" });
    const consistent: AssetDraft[][] = [
      [electing, electing],
      [electing, machine({ acquisitionDate: "2024-12-01" })],
      [electing, machine({ bonusEligible: false })],
      [electing, machine({ section179ElectedCents: d(60_000) })],
    ];
    for (const assets of consistent) {
      const outcome = evaluateAssets(2025, assets);
      expect(outcome.codes).toContain(STATEMENT_CODE);
      expect(outcome.codes).not.toContain(INCONSISTENT_CODE);
      expect(outcome.status).toBe("ready");
    }
    for (const other of [machine(), machine({ bonusElection: "none" })]) {
      const mixed = evaluateAssets(2025, [electing, other]);
      expect(mixed.codes).toContain(INCONSISTENT_CODE);
      expect(mixed.status).toBe("draft");
    }
    const spouses = evaluateAssets(2025, [machine({ owner: "primary", bonusElection: "40_percent" }), machine({ owner: "spouse" })], {
      filingStatus: "mfj",
    });
    expect(spouses.assets.map((a) => a.bonusRatePercent)).toEqual([40, 100]);
    expect(spouses.codes).not.toContain(INCONSISTENT_CODE);
  });

  it("ignores the 2025-only 40% election in other years", () => {
    for (const [taxYear, rate] of [
      [2024, 60],
      [2026, 100],
    ] as const) {
      const placedInServiceDate = `${taxYear}-03-15`;
      const outcome = evaluateAssets(taxYear, [
        machine({ placedInServiceDate, acquisitionDate: placedInServiceDate, bonusElection: "40_percent" }),
      ]);
      expect(outcome.assets[0]?.bonusRatePercent).toBe(rate);
      expect(outcome.codes).not.toContain(STATEMENT_CODE);
    }
  });

  it("applies the 2025 first-year section 280F caps by whether bonus is claimed, not by the bonus rate", () => {
    const auto = (overrides: Partial<AssetDraft>) =>
      evaluateAssets(2025, [machine({ vehicleCategory: "passenger_auto", ...overrides })]).assets[0]?.totalDepreciationCents;
    expect(auto({})).toBe(d(20_200));
    expect(auto({ acquisitionDate: "2024-12-01" })).toBe(d(20_200));
    expect(auto({ bonusElection: "40_percent" })).toBe(d(20_200));
    expect(auto({ costBasisCents: d(100_000), bonusEligible: false })).toBe(d(12_200));

    const lowUse = evaluateAssets(2025, [
      machine({ vehicleCategory: "passenger_auto", businessUsePercent: 50, acquisitionDate: undefined }),
    ]);
    expect(lowUse.assets[0]?.bonusDepreciationCents).toBe(0);
    expect(lowUse.codes).not.toContain(WARNING_CODE);
  });
});
