import { describe, expect, it } from "vitest";
import { mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { FORM_2210_FIELDS, mapForm2210Fields } from "../../src/export/federal/f2210-fields.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { CapitalAcquisition, CapitalLot, TaxReturnInput, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { CapitalLotSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { assignWalletBasis } from "../../src/tax/crypto-1099da-lots.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { applyWashSaleChains } from "../../src/tax/wash-sale-chains.js";
import { applyWashSaleRollover } from "../../src/tax/wash-sale-rollover.js";
import { withholdingReviewTargets } from "../../src/ui/shared/withholding-review-targets.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

type LotDraft = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

function sale(taxYear: TaxYear, id: string, fields: Partial<LotDraft> = {}): LotDraft {
  return {
    id,
    source: "1099-b",
    broker: "Synthetic Broker",
    accountId: "B-1",
    description: `Holding ${id}`,
    symbol: `S${id}`,
    quantity: 10,
    term: "long",
    dateAcquired: `${taxYear - 3}-02-03`,
    dateSold: `${taxYear}-05-06`,
    proceedsCents: 250_000,
    costBasisCents: 200_000,
    ...fields,
  };
}

function wageReturn(taxYear: TaxYear, capitalLots: LotDraft[], extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    w2s: [
      {
        id: "w2",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 9_000_000,
        box2FedWithheldCents: 1_100_000,
        box3SsWagesCents: 9_000_000,
        socialSecurityTaxWithheldCents: 558_000,
        box5MedicareWagesCents: 9_000_000,
        box6MedicareWithheldCents: 130_500,
        state: "NC",
        box16StateWagesCents: 9_000_000,
        box17StateWithheldCents: 380_000,
      },
    ],
    capitalLots,
    ...extra,
  };
}

function compute(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return { input, result };
}

function stripWithholding(lot: LotDraft): LotDraft {
  return { ...lot, box4FedWithheldCents: undefined, state: undefined, box16StateWithholdingCents: undefined, additionalStates: undefined };
}

function line25b(input: TaxReturnInput, result: ReturnType<typeof calculateReturn>): string | undefined {
  return mapForm1040Fields(input, result).text[FORM_1040_FIELDS.line25bForm1099Withholding];
}

const netRefund = (result: ReturnType<typeof calculateReturn>) => result.federal.refundOrOwedCents;

function randomLots(rng: SeededRng, taxYear: TaxYear): LotDraft[] {
  return Array.from({ length: rng.int(1, 4) }, (_, index) => {
    const costBasisCents = rng.cents(500, 9_000);
    const shape = rng.pick(["gain", "zero", "loss", "crypto", "mtm"] as const);
    const proceedsCents = shape === "zero" ? costBasisCents : shape === "loss" ? Math.floor(costBasisCents / 2) : costBasisCents * 2;
    return sale(taxYear, `L${index}`, {
      costBasisCents,
      proceedsCents,
      ...(shape === "crypto" ? { source: "crypto" as const } : {}),
      ...(shape === "mtm" ? { isMarkToMarket: true } : {}),
      box4FedWithheldCents: rng.cents(1, 900),
      state: "NC",
      box16StateWithholdingCents: rng.cents(1, 90),
    });
  });
}

describe("property: Form 1099-B and 1099-DA withholding is a payment", () => {
  it("adds every lot's box 4 to federal payments and box 16 to state payments without changing either tax", () => {
    runProperty({
      name: "lot-withholding-is-a-payment",
      runs: 100,
      baseSeed: 0x1099_b001,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        return { taxYear, lots: randomLots(rng, taxYear) };
      },
      check: ({ taxYear, lots }) => {
        const federal = total(lots.map((lot) => lot.box4FedWithheldCents ?? 0));
        const state = total(lots.map((lot) => lot.box16StateWithholdingCents ?? 0));
        const { result: with1099 } = compute(wageReturn(taxYear, lots));
        const { result: without } = compute(wageReturn(taxYear, lots.map(stripWithholding)));
        expect(with1099.federal.totalTaxCents).toBe(without.federal.totalTaxCents);
        expect(with1099.federal.agiCents).toBe(without.federal.agiCents);
        expect(with1099.federal.totalWithheldCents).toBe(1_100_000 + federal);
        expect(netRefund(with1099) - netRefund(without)).toBe(federal);
        expect(with1099.state.totalTaxCents).toBe(without.state.totalTaxCents);
        expect(with1099.state.withholdingCents).toBe(380_000 + state);
      },
    });
  });

  it("prints the lots on Form 1040 line 25b, itemizes them on the receipt, and carries them to line 25d", () => {
    runProperty({
      name: "lot-withholding-line-25b",
      runs: 40,
      baseSeed: 0x1099_b002,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        lots: [rng.int(1, 900), 0, rng.int(1, 900)].map((dollars) => dollars * 100),
        interest: rng.int(1, 90) * 100,
      }),
      check: ({ taxYear, lots, interest }) => {
        const { input, result } = compute(
          wageReturn(
            taxYear,
            lots.map((box4FedWithheldCents, index) => sale(taxYear, `P${index}`, { box4FedWithheldCents })),
            { form1099Ints: [{ id: "i", owner: "primary", payer: "Bank", box1InterestCents: 50_000, box4FedWithheldCents: interest }] },
          ),
        );
        const expected = total(lots) + interest;
        const printed =
          taxYear === 2026
            ? Object.values(mapForm10402026Fields(input, result).text).map((value) => String(value).replaceAll(",", ""))
            : [String(line25b(input, result)).replaceAll(",", "")];
        expect(printed.map((value) => value.replace(/\.00?$/, ""))).toContain(String(expected / 100));

        const receipts = buildReturnProvenance(input, result).federal;
        const receipt = (line: string) => receipts.find((row) => row.line === line);
        expect(receipt("25b")?.amountCents).toBe(expected);
        const sources = receipt("25b")?.given.map((fact) => [fact.source, fact.amountCents]) ?? [];
        expect(sources).toContainEqual(["input.capitalLots[0]", lots[0]]);
        expect(sources).toContainEqual(["input.capitalLots[2]", lots[2]]);
        expect(sources.some(([source]) => source === "input.capitalLots[1]")).toBe(false);
        expect(withholdingReviewTargets(receipts).map((target) => target.anchor)).toContain("review-group-capitalLots");

        const sheet = buildFilingTransferSheet(result).find((row) => row.form === "Form 1040" && row.line === "25d");
        expect(sheet?.amountCents).toBe(1_100_000 + expected);
      },
    });
  });

  it("follows the owner of the lot on joint and separate returns", () => {
    runProperty({
      name: "lot-withholding-owner",
      runs: 60,
      baseSeed: 0x1099_b003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(["mfj", "mfs", "single"] as const),
        primary: rng.cents(1, 500),
        spouse: rng.cents(1, 500),
        untagged: rng.cents(1, 500),
      }),
      check: ({ taxYear, status, primary, spouse, untagged }) => {
        const lots = [
          sale(taxYear, "A", { owner: "primary", box4FedWithheldCents: primary, state: "NC", box16StateWithholdingCents: primary }),
          sale(taxYear, "B", { owner: "spouse", box4FedWithheldCents: spouse, state: "NC", box16StateWithholdingCents: spouse }),
          sale(taxYear, "C", { box4FedWithheldCents: untagged, state: "NC", box16StateWithholdingCents: untagged }),
        ];
        const { input, result } = compute(wageReturn(taxYear, lots, { filingStatus: status }));
        const credited = primary + untagged + (status === "mfj" ? spouse : 0);
        expect(result.federal.totalWithheldCents).toBe(1_100_000 + credited);
        expect(result.state.withholdingCents).toBe(380_000 + credited);
        const facts = buildReturnProvenance(input, result).federal.find((row) => row.line === "25b")?.given ?? [];
        expect(facts.some((fact) => fact.source === "input.capitalLots[1]")).toBe(status === "mfj");
      },
    });
  });

  it("credits box 16 only to the state printed in box 14 and asks for a missing state", () => {
    const taxYear = 2025;
    const lot = sale(taxYear, "A", {
      state: "GA",
      box16StateWithholdingCents: 7_700,
      additionalStates: [{ state: "nc", withheldCents: 1_300 }],
    });
    expect(compute(wageReturn(taxYear, [lot])).result.state.withholdingCents).toBe(380_000 + 1_300);
    const missing = { ...lot, state: undefined, additionalStates: undefined };
    const flagged = compute(wageReturn(taxYear, [missing])).result;
    expect(flagged.state.withholdingCents).toBe(380_000);
    expect(flagged.warnings.filter((warning) => warning.code === "FORM_1099_STATE_MISSING")).toHaveLength(1);
    const separate = compute(wageReturn(taxYear, [{ ...missing, owner: "spouse" }])).result;
    expect(separate.warnings.some((warning) => warning.code === "FORM_1099_STATE_MISSING")).toBe(false);
  });

  it("asks for the withholding statement in the paper packet and lists the totals in the filing plan", () => {
    const lots = [
      sale(2025, "A", { box4FedWithheldCents: 12_300, state: "NC", box16StateWithholdingCents: 4_500 }),
      sale(2025, "B", { source: "crypto", box4FedWithheldCents: 6_700 }),
      sale(2025, "C"),
    ];
    const { input, result } = compute(wageReturn(2025, lots));
    const plan = buildFilingPlan(input, result);
    const attachments = plan.paperPacket.requiredAttachments;
    expect(attachments.filter((name) => name.startsWith("Form 1099-B "))).toHaveLength(1);
    expect(attachments.filter((name) => name.startsWith("Form 1099-DA "))).toHaveLength(1);
    const items = plan.sections.find((section) => section.id === "capital_gains")?.items ?? [];
    const withheld = items.filter((item) => /withheld/i.test(item.label)).map((item) => item.amountCents);
    expect(withheld).toEqual([12_300, 4_500, 6_700]);
    const plain = compute(wageReturn(2025, lots.map(stripWithholding)));
    expect(buildFilingPlan(plain.input, plain.result).paperPacket.requiredAttachments.join()).not.toMatch(/1099-(B|DA)/);
  });

  it("rejects negative and fractional withholding", () => {
    for (const bad of [-1, 1.5]) {
      expect(CapitalLotSchema.safeParse(sale(2025, "A", { box4FedWithheldCents: bad })).success).toBe(false);
      expect(CapitalLotSchema.safeParse(sale(2025, "A", { box16StateWithholdingCents: bad })).success).toBe(false);
    }
  });

  it("credits box 4 toward Form 2210 safe harbor and line 6 and records state receipts", () => {
    runProperty({
      name: "lot-withholding-form-2210-and-state-receipt",
      runs: 40,
      baseSeed: 0x1099_b007,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), extra: rng.int(1, 500) * 100, stateWh: rng.cents(1, 300) }),
      check: ({ taxYear, extra, stateWh }) => {
        const base = wageReturn(taxYear, [sale(taxYear, "F1")], {
          form2210: { priorYearTaxCents: 5_000_000, priorYearAgiCents: 10_000_000 },
        });
        const without = compute(base);
        const gap = Math.max(0, without.result.federal.totalTaxCents - without.result.federal.totalWithheldCents);
        const bridge = gap + extra;
        const withBox4 = compute({
          ...base,
          capitalLots: [sale(taxYear, "F1", { box4FedWithheldCents: bridge, state: "NC", box16StateWithholdingCents: stateWh })],
        });
        const f2210 = withBox4.result.federal.form2210;
        expect(f2210?.deMinimisExempt).toBe(true);
        expect(f2210?.safeHarborMet).toBe(true);
        expect(f2210?.taxAfterWithholdingCents).toBe(Math.max(0, withBox4.result.federal.totalTaxCents - (1_100_000 + bridge)));
        const f2210Fields = mapForm2210Fields(withBox4.input, withBox4.result);
        expect(f2210Fields.text[FORM_2210_FIELDS.line6Withholding]?.replaceAll(",", "")).toBe(((1_100_000 + bridge) / 100).toFixed(2));
        const stateReceipt = buildReturnProvenance(withBox4.input, withBox4.result).states.NC?.find((row) => row.line === "withholding");
        expect(stateReceipt?.amountCents).toBe(380_000 + stateWh);
        expect(stateReceipt?.given.map((fact) => [fact.source, fact.amountCents])).toContainEqual(["input.capitalLots[0]", stateWh]);
      },
    });
  });

  it("keeps whole-dollar line 25b aligned with total withholding and counts QOF deferral lots once", () => {
    const qofLot = sale(2025, "Q1", {
      proceedsCents: 1_000_000,
      costBasisCents: 400_000,
      qofDeferredGainCents: 600_000,
      qofEin: "12-3456789",
      qofInvestmentDate: "2025-06-15",
      box4FedWithheldCents: 12_340,
      state: "NC",
      box16StateWithholdingCents: 4_560,
    });
    const { input, result } = compute(
      wageReturn(2025, [qofLot], {
        roundingMode: "wholeDollar",
        form1099Ints: [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: 50_000, box4FedWithheldCents: 5_040 }],
      }),
    );
    const expected25b = Math.round((12_340 + 5_040) / 100) * 100;
    expect(result.federal.totalWithheldCents).toBe(1_100_000 + expected25b);
    expect(line25b(input, result)?.replaceAll(",", "")).toBe(String(expected25b / 100));
    expect(result.state.withholdingCents).toBe(380_000 + Math.round(4_560 / 100) * 100);
  });
});

const federalOf = (lots: readonly CapitalLot[]) => total(lots.map((lot) => lot.box4FedWithheldCents ?? 0));
const stateOf = (lots: readonly CapitalLot[]) =>
  total(lots.flatMap((lot) => [lot.box16StateWithholdingCents ?? 0, ...(lot.additionalStates ?? []).map((row) => row.withheldCents)]));

describe("property: splitting a lot neither repeats nor loses its withholding", () => {
  it("credits a loss that a wash sale splits across replacement purchases once", () => {
    let splits = 0;
    runProperty({
      name: "lot-withholding-wash-chain",
      runs: 60,
      baseSeed: 0x1099_b004,
      generate: (rng) => ({
        first: rng.int(1, 40),
        second: rng.int(1, 40),
        loss: rng.cents(100, 4_000),
        federal: rng.cents(1, 900),
        state: rng.cents(1, 90),
        other: rng.cents(1, 90),
      }),
      check: ({ first, second, loss, federal, state, other }) => {
        const shared = { symbol: "ACME", description: "ACME Corp" };
        const withheld = {
          box4FedWithheldCents: federal,
          state: "NC",
          box16StateWithholdingCents: state,
          additionalStates: [{ state: "GA", withheldCents: other }],
        };
        const lots = [
          sale(2025, "loss", {
            ...shared,
            ...withheld,
            quantity: first,
            term: "short",
            dateAcquired: "2025-01-06",
            dateSold: "2025-06-10",
            proceedsCents: 1_000_000,
            costBasisCents: 1_000_000 + loss,
          }),
          sale(2025, "gain", {
            ...shared,
            ...withheld,
            accountId: "B-2",
            quantity: first + second,
            term: "short",
            dateAcquired: "2025-06-20",
            dateSold: "2025-11-03",
          }),
        ];
        const purchases: CapitalAcquisition[] = [
          {
            id: "buy",
            broker: "Other",
            accountId: "O-1",
            ...shared,
            quantity: second,
            dateAcquired: "2025-06-25",
            costBasisCents: 100_000,
          },
        ];
        const parsed = lots.map((lot) => CapitalLotSchema.parse(lot));
        const chained = applyWashSaleChains(parsed, purchases).lots;
        if (chained.length > parsed.length) splits++;
        expect(federalOf(chained)).toBe(2 * federal);
        expect(stateOf(chained)).toBe(2 * (state + other));
        const { result } = compute(wageReturn(2025, lots, { capitalAcquisitions: purchases }));
        expect(result.federal.totalWithheldCents).toBe(1_100_000 + 2 * federal);
        expect(result.state.withholdingCents).toBe(380_000 + 2 * state);
      },
    });
    expect(splits).toBeGreaterThan(0);
  });

  it("credits a replacement sale that absorbs part of a prior-year deferred loss once", () => {
    let splits = 0;
    runProperty({
      name: "lot-withholding-wash-rollover",
      runs: 40,
      baseSeed: 0x1099_b005,
      generate: (rng) => {
        const matched = rng.int(1, 30);
        return { shares: matched + rng.int(1, 30), matched, federal: rng.cents(1, 900), state: rng.cents(1, 90) };
      },
      check: ({ shares, matched, federal, state }) => {
        const lossSale = sale(2024, "prior", {
          symbol: "XYZ",
          description: "XYZ Corp",
          quantity: matched,
          term: "short",
          dateAcquired: "2024-03-04",
          dateSold: "2024-12-16",
          proceedsCents: 100_000,
          costBasisCents: 180_000,
        });
        const purchase: CapitalAcquisition = {
          id: "buy",
          broker: "Other Broker",
          accountId: "B-2",
          symbol: "XYZ",
          description: "XYZ Corp",
          quantity: matched,
          dateAcquired: "2024-12-20",
          costBasisCents: 100_000,
        };
        const deferred = compute(wageReturn(2024, [lossSale], { capitalAcquisitions: [purchase] })).result.federal.scheduleD.washSaleChains
          ?.deferred;
        expect(deferred).toHaveLength(1);
        const replacement = CapitalLotSchema.parse(
          sale(2025, "replacement", {
            broker: "Other Broker",
            accountId: "B-2",
            symbol: "XYZ",
            description: "XYZ Corp",
            quantity: shares,
            term: "short",
            dateAcquired: "2024-12-20",
            dateSold: "2025-04-07",
            box4FedWithheldCents: federal,
            state: "NC",
            box16StateWithholdingCents: state,
          }),
        );
        const rolled = applyWashSaleRollover([replacement], deferred ?? []).lots;
        if (rolled.length > 1) splits++;
        expect(federalOf(rolled)).toBe(federal);
        expect(stateOf(rolled)).toBe(state);
      },
    });
    expect(splits).toBeGreaterThan(0);
  });

  it("credits a crypto disposal matched to several wallet purchases once", () => {
    runProperty({
      name: "lot-withholding-wallet-basis",
      runs: 40,
      baseSeed: 0x1099_b006,
      generate: (rng) => ({
        units: Array.from({ length: rng.int(2, 4) }, () => rng.int(1, 9)),
        federal: rng.cents(1, 900),
        state: rng.cents(1, 90),
      }),
      check: ({ units, federal, state }) => {
        const disposal = CapitalLotSchema.parse({
          ...sale(2025, "coin", {
            source: "crypto",
            broker: "Exchange",
            accountId: "main",
            symbol: "BTC",
            quantity: total(units),
            term: "short",
            covered: false,
            reportedOn1099B: true,
            costBasisCents: 0,
            box4FedWithheldCents: federal,
            state: "NC",
            box16StateWithholdingCents: state,
          }),
          dateAcquired: undefined,
        });
        const purchases = units.map((quantity, index) => ({
          id: `buy-${index}`,
          broker: "Exchange",
          accountId: "main",
          symbol: "BTC",
          description: "BTC",
          quantity,
          dateAcquired: `2025-01-1${index}`,
          costBasisCents: 10_000,
        }));
        const { lots } = assignWalletBasis([disposal], purchases);
        expect(lots).toHaveLength(units.length);
        expect(federalOf(lots)).toBe(federal);
        expect(stateOf(lots)).toBe(state);
      },
    });
  });
});
