import { describe, expect, it } from "vitest";
import {
  type CapitalLot,
  type EquityCompFact,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type W2,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyEquityCompFixes, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.js";
import { runProperty } from "../helpers/property-harness.js";

const UNCONFIRMED = "EQUITY_COMP_W2_INCOME_UNCONFIRMED";

function iso(day: number): string {
  return new Date(Date.UTC(2025, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

function lot(id: string, fields: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id,
    source: "1099-b",
    broker: "Morgan Stanley",
    accountId: "MS-1",
    description: "ACME",
    symbol: "ACME",
    quantity: 100,
    term: "short",
    covered: true,
    dateAcquired: "2025-03-15",
    dateSold: "2025-08-01",
    proceedsCents: 1_600_000,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

function rsu(lotId: string, fields: Partial<EquityCompFact> = {}): EquityCompFact {
  return {
    id: `f-${lotId}`,
    lotId,
    plan: "rsu",
    acquiredDate: "2025-03-15",
    quantity: 100,
    actualCostCents: 0,
    acquisitionFmvCents: 1_500_000,
    ...fields,
  };
}

function w2(owner: "primary" | "spouse", fields: Partial<W2> = {}): W2 {
  return { id: `w2-${owner}`, owner, employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 0, ...fields } as W2;
}

function unconfirmed(draft: TaxReturnInputDraft): string[] {
  return calculateReturn(draft)
    .warnings.filter((w) => w.code === UNCONFIRMED)
    .map((w) => w.message.slice(0, 4));
}

describe("Equity-comp reconciler guards", () => {
  it("never rewrites a lot that carries wash-sale basis, from the lot itself or a nearby W-coded loss, whether its basis is high or low", () => {
    runProperty({
      name: "equity-wash-guard",
      runs: 300,
      baseSeed: 0xe9_3101,
      generate: (rng) => ({
        washBasis: rng.int(1, 400_000),
        broker: rng.int(0, 900_000),
        gap: rng.int(-45, 45),
        sameSecurity: rng.bool(),
        viaField: rng.bool(),
        low: rng.bool(),
      }),
      check: ({ washBasis, broker, gap, sameSecurity, viaField, low }) => {
        const vest = 120;
        const replacement = viaField
          ? lot("rsu", { dateAcquired: iso(vest), costBasisCents: broker, washBasisAdjustmentCents: washBasis })
          : lot("rsu", { dateAcquired: iso(vest), costBasisCents: (low ? 0 : 1_500_000) + washBasis });
        const loss = lot("loss", {
          symbol: sameSecurity ? "ACME" : "OTHR",
          dateAcquired: iso(vest + gap - 20),
          dateSold: iso(vest + gap),
          proceedsCents: 100_000,
          costBasisCents: 100_000 + washBasis,
          washSaleDisallowedCents: washBasis,
          adjustmentCode: "W",
        });
        const input = { capitalLots: [replacement, loss], equityCompFacts: [rsu("rsu", { acquiredDate: iso(vest) })], w2s: [] };
        const [entry] = reconcileEquityComp(input).lots;
        const guarded = viaField || (sameSecurity && Math.abs(gap) <= 30);
        expect(entry!.status).toBe(guarded ? "skipped" : "fix");
        if (guarded) {
          expect(entry!.reason).toBe("wash_sale_reported");
          expect(applyEquityCompFixes(input)).toBe(input);
        }
      },
    });
  });

  it("asks to confirm wages only for income earned this year, for every plan, and only from the filer's own W-2s", () => {
    const draft = (vestYear: number, fields: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
      taxYear: 2025,
      w2s: [w2("primary")],
      capitalLots: [lot("rsu", { dateAcquired: `${vestYear}-03-15` })],
      equityCompFacts: [rsu("rsu", { acquiredDate: `${vestYear}-03-15` })],
      ...fields,
    });
    expect(unconfirmed(draft(2025))).toEqual(["RSU "]);
    expect(unconfirmed(draft(2023))).toEqual([]);
    const spouseMemo = [w2("primary"), w2("spouse", { box14Items: [{ code: "RSU", amountCents: 1_500_000 }] })];
    expect(unconfirmed(draft(2025, { filingStatus: "mfs", w2s: spouseMemo }))).toEqual(["RSU "]);
    expect(unconfirmed(draft(2025, { filingStatus: "mfj", w2s: spouseMemo }))).toEqual([]);
    const espp = draft(2025, {
      capitalLots: [lot("espp", { dateAcquired: "2023-01-31", dateSold: "2025-06-01", proceedsCents: 200_000, costBasisCents: 85_000 })],
      equityCompFacts: [
        {
          id: "f-espp",
          lotId: "espp",
          plan: "espp",
          grantDate: "2022-08-01",
          acquiredDate: "2023-01-31",
          quantity: 100,
          actualCostCents: 85_000,
          acquisitionFmvCents: 110_000,
          grantFmvCents: 100_000,
          grantDateOptionPriceCents: 85_000,
        },
      ],
    });
    expect(unconfirmed(espp)).toEqual(["ESPP"]);
  });

  it("skips a partial sale whose lot has no share count instead of giving it the whole grant's basis", () => {
    const input = { capitalLots: [lot("rsu", { quantity: undefined })], equityCompFacts: [rsu("rsu")], w2s: [] };
    expect(reconcileEquityComp(input).lots[0]).toMatchObject({ status: "skipped", reason: "missing_quantity" });
    const noFactCount = { ...input, equityCompFacts: [rsu("rsu", { quantity: undefined })] };
    expect(reconcileEquityComp(noFactCount).lots[0]).toMatchObject({ status: "fix", ordinaryIncomeCents: 1_500_000 });
  });

  it("reads NSO option memos as NSO evidence but not deferred-compensation memos", () => {
    const nso = (code: string): TaxReturnInputDraft => ({
      taxYear: 2025,
      w2s: [w2("primary", { box14Items: [{ code, amountCents: 1_500_000 }] })],
      capitalLots: [lot("nso", { costBasisCents: 0 })],
      equityCompFacts: [{ ...rsu("nso"), plan: "nso", actualCostCents: 0 }],
    });
    for (const code of ["NQSO", "NSO", "NQ STK OPT", "NQ OPTIONS", "Non-qualified stock options"]) {
      expect(unconfirmed(TaxReturnInputSchema.parse(nso(code)))).toEqual([]);
    }
    for (const code of ["NQDC", "NQ DEF COMP", "NONQUAL PLAN"]) expect(unconfirmed(nso(code))).toEqual(["NSO "]);
  });

  it("does not count the same NSO exercise twice when the W-2 shows it in Box 12 code V and a Box 14 memo", () => {
    const draft = (v: number, memo: number): TaxReturnInputDraft => ({
      taxYear: 2025,
      w2s: [w2("primary", { box12: [{ code: "V", amountCents: v }], box14Items: [{ code: "NSO", amountCents: memo }] })],
      capitalLots: [lot("nso", { costBasisCents: 0 })],
      equityCompFacts: [{ ...rsu("nso"), plan: "nso", actualCostCents: 0 }],
    });
    expect(unconfirmed(draft(800_000, 800_000))).toEqual(["NSO "]);
    expect(unconfirmed(draft(1_500_000, 800_000))).toEqual([]);
    expect(unconfirmed(draft(800_000, 1_500_000))).toEqual([]);
  });

  it("enforces the 30-day IRC 83(i)(4)(A) election window, updates deferral recognition, and respects MFS spouse isolation", () => {
    runProperty({
      name: "section-83i-election-window",
      runs: 40,
      baseSeed: 0x8310_2026,
      generate: (rng) => ({ offsetDays: rng.int(-10, 60) }),
      check: ({ offsetDays }) => {
        const inputDraft: TaxReturnInputDraft = {
          taxYear: 2025,
          w2s: [w2("primary")],
          capitalLots: [lot("s83i", { dateAcquired: "2021-04-01", dateSold: "2025-11-01", costBasisCents: 100_000 })],
          equityCompFacts: [
            {
              id: "f-83i",
              lotId: "s83i",
              plan: "83i",
              acquiredDate: "2021-04-01",
              actualCostCents: 100_000,
              acquisitionFmvCents: 700_000,
              section83iElectionDate: new Date(Date.UTC(2021, 3, 1 + offsetDays)).toISOString().slice(0, 10),
              section83iInclusionDate: "2025-11-01",
            },
          ],
        };
        const parsed = TaxReturnInputSchema.parse(inputDraft);
        const rec = reconcileEquityComp(parsed);
        const res = calculateReturn(inputDraft);
        const timely = offsetDays >= 0 && offsetDays <= 30;
        expect(res.invariants).toEqual([]);
        expect(rec.lots[0]?.incomeThisYear).toBe(timely);
        expect(rec.w2ShortfallCents["83i"]).toBe(timely ? 600_000 : 0);
        expect(res.warnings.some((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED")).toBe(!timely);
        expect(res.warnings.some((w) => w.code === "EQUITY_COMP_W2_INCOME_UNCONFIRMED")).toBe(timely);
      },
    });
    const invalidDate = calculateReturn({
      taxYear: 2025,
      w2s: [w2("primary")],
      capitalLots: [lot("s83i-bad", { dateAcquired: "2021-04-01", dateSold: "2025-09-01", costBasisCents: 100_000 })],
      equityCompFacts: [
        {
          id: "f-83i-bad",
          lotId: "s83i-bad",
          plan: "83i",
          acquiredDate: "2021-04-01",
          actualCostCents: 100_000,
          acquisitionFmvCents: 700_000,
          section83iElectionDate: "not-a-date",
          section83iInclusionDate: "2025-09-01",
        },
      ],
    });
    expect(invalidDate.warnings.some((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED")).toBe(true);

    const mfsSpouseLate = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      w2s: [w2("primary")],
      capitalLots: [lot("s83i-sp", { owner: "spouse", dateAcquired: "2021-04-01", dateSold: "2025-09-01", costBasisCents: 100_000 })],
      equityCompFacts: [
        {
          id: "f-83i-sp",
          lotId: "s83i-sp",
          plan: "83i",
          acquiredDate: "2021-04-01",
          actualCostCents: 100_000,
          acquisitionFmvCents: 700_000,
          section83iElectionDate: "2021-05-15",
          section83iInclusionDate: "2025-09-01",
        },
      ],
    });
    expect(mfsSpouseLate.warnings.some((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED")).toBe(false);
  });

  it("property: an unreadable fact acquisition date falls back to the lot date and fails closed when neither is readable", () => {
    runProperty({
      name: "section-83i-acquired-date-fallback",
      runs: 40,
      baseSeed: 0x8311_2026,
      generate: (rng) => ({ offsetDays: rng.int(-10, 60), factDate: rng.pick([undefined, "", "not-a-date"]), lotDateReadable: rng.bool() }),
      check: ({ offsetDays, factDate, lotDateReadable }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          w2s: [w2("primary")],
          capitalLots: [
            lot("s83i-fb", { dateAcquired: lotDateReadable ? "2021-04-01" : "VARIOUS", dateSold: "2025-11-01", costBasisCents: 100_000 }),
          ],
          equityCompFacts: [
            {
              id: "f-83i-fb",
              lotId: "s83i-fb",
              plan: "83i",
              acquiredDate: factDate,
              actualCostCents: 100_000,
              acquisitionFmvCents: 700_000,
              section83iElectionDate: new Date(Date.UTC(2021, 3, 1 + offsetDays)).toISOString().slice(0, 10),
              section83iInclusionDate: "2025-11-01",
            },
          ],
        };
        const timely = lotDateReadable && offsetDays >= 0 && offsetDays <= 30;
        const rec = reconcileEquityComp(TaxReturnInputSchema.parse(draft));
        const res = calculateReturn(draft);
        expect(res.warnings.some((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED")).toBe(!timely);
        if (lotDateReadable) expect(rec.lots[0]?.incomeThisYear).toBe(timely);
      },
    });
  });

  it("property: with no readable acquisition date, an 83(i) lot keeps the timing warning but never re-flags wages recorded in another year", () => {
    runProperty({
      name: "section-83i-unverifiable-window-inclusion-year",
      runs: 60,
      baseSeed: 0x8312_2026,
      generate: (rng) => ({
        inclusionYear: rng.pick([undefined, 2022, 2023, 2024, 2025]),
        factDate: rng.pick([undefined, "", "VARIOUS"]),
        electionDate: rng.pick(["2023-03-20", "not-a-date"]),
      }),
      check: ({ inclusionYear, factDate, electionDate }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          w2s: [w2("primary")],
          capitalLots: [lot("s83i-various", { dateAcquired: "VARIOUS", dateSold: "2025-11-01", costBasisCents: 100_000 })],
          equityCompFacts: [
            {
              id: "f-83i-various",
              lotId: "s83i-various",
              plan: "83i",
              acquiredDate: factDate,
              actualCostCents: 100_000,
              acquisitionFmvCents: 700_000,
              section83iElectionDate: electionDate,
              section83iInclusionDate: inclusionYear === undefined ? undefined : `${inclusionYear}-06-15`,
            },
          ],
        };
        const owedThisYear = inclusionYear === undefined || inclusionYear === 2025;
        const res = calculateReturn(draft);
        expect(reconcileEquityComp(TaxReturnInputSchema.parse(draft)).w2ShortfallCents["83i"]).toBe(owedThisYear ? 600_000 : 0);
        expect(res.warnings.some((w) => w.code === UNCONFIRMED)).toBe(owedThisYear);
        expect(res.warnings.some((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED")).toBe(true);
      },
    });
  });
});
