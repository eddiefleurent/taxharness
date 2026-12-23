import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const THRESHOLD_DOLLARS: Record<"us" | "abroad", Record<FilingStatus, [number, number]>> = {
  us: { single: [50_000, 75_000], hoh: [50_000, 75_000], mfs: [50_000, 75_000], mfj: [100_000, 150_000] },
  abroad: { single: [200_000, 300_000], hoh: [200_000, 300_000], mfs: [200_000, 300_000], mfj: [400_000, 600_000] },
};
const FBAR_CENTS = 1_000_000;
const STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfs", "mfj"];
type Owner = "primary" | "spouse" | "joint";
interface Asset {
  owner: Owner;
  kind: "financial_account" | "other_specified_asset";
  interest: "financial_interest" | "signature_authority_only";
  max: number;
  yearEnd: number;
  income: number;
  country: string;
}

const codes = (r: ReturnType<typeof calculateReturn>) => r.warnings.map((w) => w.code);

function draft(status: FilingStatus, assets: readonly Asset[], livesAbroad: boolean, extra: Partial<TaxReturnInputDraft> = {}) {
  return {
    taxYear: 2025,
    filingStatus: status,
    roundingMode: "cents",
    w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
    foreignAssets: {
      livesAbroad,
      assets: assets.map((a, i) => ({
        id: `asset-${i}`,
        owner: a.owner,
        kind: a.kind,
        interest: a.interest,
        maxValueCents: a.max,
        yearEndValueCents: a.yearEnd,
        incomeCents: a.income,
        countryCode: a.country,
      })),
    },
    ...extra,
  } satisfies TaxReturnInputDraft;
}

describe("Form 8938 and FBAR thresholds", () => {
  it("requires Form 8938 above either threshold for the filing status and residence, counting half of joint assets when filing separately", () => {
    runProperty({
      name: "Form 8938 thresholds",
      runs: 80,
      baseSeed: 0x8938,
      generate: (rng) => {
        const status = rng.pick(STATUSES);
        const abroad = rng.int(0, 1) === 1;
        const assets: Asset[] = Array.from({ length: rng.int(0, 4) }, () => {
          const max = rng.int(0, 400_000) * 100 + rng.pick([0, 1, 99]);
          return {
            owner: rng.pick(["primary", "spouse", "joint"] as const),
            kind: rng.pick(["financial_account", "other_specified_asset"] as const),
            interest: "financial_interest" as const,
            max,
            yearEnd: rng.int(0, max),
            income: 0,
            country: rng.pick(["DE", "JP", "BR"]),
          };
        });
        return { status, abroad, assets };
      },
      check: ({ status, abroad, assets }) => {
        const result = calculateReturn(draft(status, assets, abroad));
        const counted = assets.filter((a) => status === "mfj" || a.owner !== "spouse");
        const value = (a: Asset, v: number) => (a.owner === "joint" && status === "mfs" ? Math.ceil(v / 2) : v);
        const yearEnd = counted.reduce((s, a) => s + value(a, a.yearEnd), 0);
        const max = counted.reduce((s, a) => s + value(a, a.max), 0);
        const [yearEndCap, anyTimeCap] = THRESHOLD_DOLLARS[abroad ? "abroad" : "us"][status];
        const required = yearEnd > yearEndCap * 100 || max > anyTimeCap * 100;
        expect(result.federal.foreignAssets?.form8938.required).toBe(required);
        expect(codes(result).includes("FOREIGN_FORM_8938_REQUIRED")).toBe(required);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("requires an FBAR when one person's foreign accounts exceed $10,000 in total, signature authority included", () => {
    runProperty({
      name: "FBAR aggregate threshold",
      runs: 80,
      baseSeed: 0xfba7,
      generate: (rng) => {
        const status = rng.pick(STATUSES);
        const assets: Asset[] = Array.from({ length: rng.int(1, 4) }, () => ({
          owner: rng.pick(["primary", "spouse", "joint"] as const),
          kind: rng.pick(["financial_account", "financial_account", "other_specified_asset"] as const),
          interest: "financial_interest" as const,
          max: rng.pick([FBAR_CENTS, FBAR_CENTS + 1, rng.int(0, 900_000), rng.int(0, 3_000_000)]),
          yearEnd: 0,
          income: 0,
          country: rng.pick(["CA", "FR", "IN"]),
        })).map((a) => (a.kind === "financial_account" && a.max % 2 === 1 ? { ...a, interest: "signature_authority_only" as const } : a));
        return { status, assets };
      },
      check: ({ status, assets }) => {
        const result = calculateReturn(draft(status, assets, false));
        const accounts = assets.filter((a) => a.kind === "financial_account");
        const total = (owner: "primary" | "spouse") =>
          accounts.filter((a) => a.owner === owner || a.owner === "joint").reduce((s, a) => s + a.max, 0);
        const primary = total("primary");
        const spouse = status === "mfj" ? total("spouse") : 0;
        const required = primary > FBAR_CENTS || spouse > FBAR_CENTS;
        const shown = status === "mfj" ? accounts : accounts.filter((a) => a.owner !== "spouse");
        const b = result.federal.foreignAssets?.scheduleB;
        expect(result.federal.foreignAssets?.fbar.primaryRequired).toBe(primary > FBAR_CENTS);
        expect(b?.line7aFbarRequired).toBe(required);
        expect(b?.line7aAccount).toBe(shown.length > 0);
        expect(b?.line7bCountryCodes).toEqual(required ? [...new Set(shown.map((a) => a.country))].sort() : []);
        expect(codes(result).includes("FOREIGN_FBAR_REQUIRED")).toBe(required);
      },
    });
  });

  it("uses the abroad thresholds when Form 2555 shows a qualifying test and nothing else is entered", () => {
    const asset: Asset = {
      owner: "primary",
      kind: "financial_account",
      interest: "financial_interest",
      max: 25_000_000,
      yearEnd: 15_000_000,
      income: 0,
      country: "SG",
    };
    const base = draft("single", [asset], false);
    const { livesAbroad: _omit, ...assetsWithoutResidence } = base.foreignAssets;
    const domestic = calculateReturn({ ...base, foreignAssets: assetsWithoutResidence });
    const abroad = calculateReturn({
      ...base,
      foreignAssets: assetsWithoutResidence,
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: 9_000_000 }],
    });
    expect(domestic.federal.foreignAssets?.form8938.required).toBe(true);
    expect(abroad.federal.foreignAssets?.form8938.livesAbroad).toBe(true);
    expect(abroad.federal.foreignAssets?.form8938.required).toBe(false);
  });

  it("flags foreign account income that exceeds the interest, dividends and gains on the return", () => {
    for (const reportedInterest of [0, 49_999, 50_000]) {
      const asset: Asset = {
        owner: "primary",
        kind: "financial_account",
        interest: "financial_interest",
        max: 500_000,
        yearEnd: 500_000,
        income: 50_000,
        country: "DE",
      };
      const result = calculateReturn(
        draft("single", [asset], false, {
          form1099Ints: reportedInterest > 0 ? [{ id: "i", payer: "P", box1InterestCents: reportedInterest }] : [],
        }),
      );
      expect(codes(result).includes("FOREIGN_ACCOUNT_INCOME_NOT_ON_RETURN")).toBe(reportedInterest < 50_000);
      expect(result.invariants).toEqual([]);
    }
  });

  it("keeps the asset identifiers and countries out of every warning message", () => {
    const asset: Asset = {
      owner: "joint",
      kind: "financial_account",
      interest: "financial_interest",
      max: 90_000_000,
      yearEnd: 80_000_000,
      income: 1,
      country: "CH",
    };
    const result = calculateReturn(
      draft("mfj", [asset], false, { foreignAssets: { assets: [], foreignTrustGrantorOrDistribution: true } }),
    );
    const withAsset = calculateReturn(draft("mfj", [asset], false));
    for (const w of [...result.warnings, ...withAsset.warnings]) {
      expect(w.message).not.toContain("asset-0");
      expect(w.message).not.toContain("CH");
    }
    expect(codes(result)).toContain("FOREIGN_TRUST_FORM_3520_REVIEW");
    expect(result.federal.foreignAssets?.scheduleB.line8ForeignTrust).toBe(true);
  });
});
