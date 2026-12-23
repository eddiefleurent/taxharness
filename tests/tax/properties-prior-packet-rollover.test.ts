import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeCarryforwardIntoTaxInput, parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { TaxYearSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { FiledPacketDraftSchema, priorSummaryFromFiledPacket, rollForwardFromFiledPacket } from "../../src/tax/index.js";

const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const draft = (taxYear: number, carryovers: Record<string, unknown>, confirmed = true) =>
  FiledPacketDraftSchema.parse({ taxYear, confirmed, lines: [], warnings: [], carryovers });

function carryforwardYearsLeft(originYear: number, target: number, years: number): boolean {
  const allowed: number[] = [];
  for (let year = originYear + 1; year <= originYear + years; year++) allowed.push(year);
  return allowed.includes(target);
}

describe("rollForwardFromFiledPacket", () => {
  it("keeps only vintages still inside their statutory carryforward windows (IRC 904(c), 170(d), 170(b)(1)(E))", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2022, max: 2026 }),
        fc.array(fc.record({ originYear: fc.integer({ min: 1995, max: 2026 }), amountCents: fc.integer({ min: 1, max: 1e9 }) }), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.constantFrom("cash", "nonCash", "conservation"),
        (target, raw, kind) => {
          const vintages = raw.filter((v) => v.originYear <= target - 1);
          if (!vintages.length) return;
          const packet = draft(target - 1, {
            foreignTaxCreditVintages: vintages.map((v) => ({ basket: "general", ...v })),
            charitableVintages: vintages.map((v) => ({ kind, ...v })),
          });
          const { nextInput, carryoverLedger, warnings } = rollForwardFromFiledPacket(packet, target);
          const ftcExpected = vintages.filter((v) => carryforwardYearsLeft(v.originYear, target, 10));
          const charityExpected = vintages.filter((v) => carryforwardYearsLeft(v.originYear, target, kind === "conservation" ? 15 : 5));
          expect(nextInput.foreignTaxCreditVintages ?? []).toEqual(
            ftcExpected.map((v) => ({ taxYear: v.originYear, amountCents: v.amountCents, basket: "general" })),
          );
          const rows = (k: string) =>
            carryoverLedger.entries.filter((row) => row.kind === k).map((row) => [row.originYear, row.amountCents]);
          expect(rows("ftcGeneral")).toEqual(ftcExpected.map((v) => [v.originYear, v.amountCents]));
          const charityKind = kind === "cash" ? "charityCash" : kind === "nonCash" ? "charityNonCash" : "charityConservation";
          expect(rows(charityKind)).toEqual(charityExpected.map((v) => [v.originYear, v.amountCents]));
          expect(carryoverLedger.reviewed).toBe(false);
          expect(carryoverLedger.entries.every((row) => row.provenance === "user_attested")).toBe(true);
          if (ftcExpected.length < vintages.length) expect(warnings.join(" ")).toContain("ten years");
        },
      ),
    );
  });

  it("works out the Form 2210 prior-year safe harbor only from confirmed tax, AGI and status", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1e10 }),
        fc.integer({ min: -1e9, max: 1e9 }),
        fc.constantFrom(...FILING_STATUSES),
        fc.integer({ min: 2023, max: 2026 }),
        (tax, agi, status, target) => {
          const packet = draft(target - 1, {
            safeHarbor: { priorYearTaxCents: tax, priorYearAgiCents: agi, priorYearFilingStatus: status },
          });
          const { safeHarbor, nextInput } = rollForwardFromFiledPacket(packet, target, {
            taxYear: TaxYearSchema.parse(target),
            filingStatus: status,
          });
          const threshold = status === "mfs" ? 7_500_000 : 15_000_000;
          const percent = agi > threshold ? 110n : 100n;
          const required = (BigInt(tax) * percent * 2n + 100n) / 200n;
          expect(safeHarbor).toEqual({
            priorYearTaxCents: tax,
            priorYearAgiCents: agi,
            highIncomeThresholdCents: threshold,
            percentOfPriorYearTax: Number(percent),
            requiredAnnualPaymentCents: Number(required),
          });
          expect(nextInput.form2210).toEqual({ priorYearTaxCents: tax, priorYearAgiCents: agi, priorYearFilingStatus: status });
          const noTax = rollForwardFromFiledPacket(draft(target - 1, { safeHarbor: { priorYearAgiCents: agi } }), target);
          expect(noTax.safeHarbor).toBeUndefined();
          expect(noTax.nextInput.form2210).toBeUndefined();
          const noAgi = rollForwardFromFiledPacket(draft(target - 1, { safeHarbor: { priorYearTaxCents: tax } }), target);
          expect(noAgi.nextInput.form2210).toBeUndefined();
        },
      ),
    );
  });

  const fieldPairs = [
    ["shortTermLossCarryforwardCents", "priorShortTermLossCarryforwardCents"],
    ["longTermLossCarryforwardCents", "priorLongTermLossCarryforwardCents"],
    ["qbiLossCarryforwardCents", "priorQbiLossCarryforwardCents"],
    ["qbiSstbLossCarryforwardCents", "priorQbiSstbLossCarryforwardCents"],
    ["amtCreditCarryforwardCents", "priorYearAmtCreditCents"],
    ["passiveLossCarryforwardCents", "priorYearNonActivePassiveLossCents"],
  ] as const;

  it("never invents omitted carryovers, never clobbers entered values, and is idempotent", () => {
    fc.assert(
      fc.property(
        fc.subarray([...fieldPairs]),
        fc.integer({ min: 1, max: 1e9 }),
        fc.integer({ min: 1, max: 1e9 }),
        fc.boolean(),
        (present, amount, entered, overwrite) => {
          const carryovers = Object.fromEntries(present.map(([key]) => [key, amount]));
          const packet = draft(2024, carryovers);
          const existing = { taxYear: 2025 as const, filingStatus: "single" as const, priorShortTermLossCarryforwardCents: entered };
          const first = rollForwardFromFiledPacket(packet, 2025, existing, { overwrite });
          for (const [from, to] of fieldPairs) {
            const supplied = present.some(([key]) => key === from);
            const before = to === "priorShortTermLossCarryforwardCents" ? entered : undefined;
            const expected = supplied && (before === undefined || overwrite) ? amount : before;
            expect(first.nextInput[to]).toBe(expected);
          }
          const clobberWarned = first.warnings.some((w) => w.startsWith("Kept your entered short-term"));
          expect(clobberWarned).toBe(!overwrite && present.some(([key]) => key === "shortTermLossCarryforwardCents") && entered !== amount);
          const again = rollForwardFromFiledPacket(packet, 2025, first.nextInput, { overwrite });
          expect(again.nextInput).toEqual(first.nextInput);
          expect(again.carryoverLedger).toEqual(first.carryoverLedger);
          const result = calculateReturn(first.nextInput);
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("refuses unconfirmed drafts and mismatched years, and keeps an existing ledger unless asked", () => {
    expect(() => rollForwardFromFiledPacket(draft(2024, {}, false), 2025)).toThrow(/Confirm/);
    expect(() => rollForwardFromFiledPacket(draft(2023, {}), 2025)).toThrow(/year before/);
    expect(() => rollForwardFromFiledPacket(draft(2024, {}), 2025, { taxYear: 2026 })).toThrow(/tax year/);
    const seeded = rollForwardFromFiledPacket(draft(2024, { shortTermLossCarryforwardCents: 5 }), 2025);
    const kept = rollForwardFromFiledPacket(draft(2024, { longTermLossCarryforwardCents: 7 }), 2025, seeded.nextInput);
    expect(kept.nextInput.carryoverLedger).toEqual(seeded.carryoverLedger);
    expect(kept.warnings).toContain("Kept the carryover ledger already in this workspace.");
  });

  it("keeps the deferred wash lots, NOL split and spouse basis only where they apply", () => {
    const lot = {
      acquisitionId: "buy",
      lossLotId: "loss",
      securityKey: "XYZ",
      microShares: 2_000_000,
      basisAdjustmentCents: 4321,
      tackedAcquiredDate: "2024-01-05",
      replacementAcquiredDate: "2024-06-01",
    };
    const packet = draft(2024, {
      deferredWashSaleLots: [lot],
      nolPre2018CarryforwardCents: 100,
      nolPost2017CarryforwardCents: 250,
      spouseIraBasisCents: 900,
    });
    const joint = rollForwardFromFiledPacket(packet, 2025, { taxYear: 2025, filingStatus: "mfj" });
    expect(joint.nextInput.nolCarryforward).toEqual({ pre2018CarryforwardCents: 100, post2017CarryforwardCents: 250 });
    expect(joint.nextInput.spouseForm8606).toEqual({ priorBasisCents: 900 });
    const { basisAdjustmentCents, ...wash } = lot;
    expect(joint.carryoverLedger.entries.filter((row) => row.kind === "wash")).toEqual([
      { kind: "wash", amountCents: basisAdjustmentCents, provenance: "user_attested", originYear: 2024, wash },
    ]);
    expect(joint.carryoverLedger.entries.find((row) => row.kind === "nol")?.amountCents).toBe(350);
    const single = rollForwardFromFiledPacket(packet, 2025, { taxYear: 2025, filingStatus: "single" });
    expect(single.nextInput.spouseForm8606).toBeUndefined();
    expect(priorSummaryFromFiledPacket(packet)).toMatchObject({
      source: "native_pdf",
      priorTaxYear: 2024,
      deferredWashSaleBasisCents: 4321,
    });
  });

  it("shares the hydration path with JSON carryforward imports without changing their non-clobber rule", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e8 }), fc.integer({ min: 0, max: 1e8 }), fc.boolean(), (incoming, current, overwrite) => {
        const parsed = parsePriorYearCarryforward({ schemaVersion: 1, shortTermLossCarryforwardCents: incoming }).carryforward;
        const merged = mergeCarryforwardIntoTaxInput({ priorShortTermLossCarryforwardCents: current }, parsed, {
          overwriteNonZero: overwrite,
        });
        const expected = (incoming > 0 || overwrite) && (current === 0 || overwrite) ? incoming : current;
        expect(merged.priorShortTermLossCarryforwardCents).toBe(expected);
      }),
    );
  });
});
