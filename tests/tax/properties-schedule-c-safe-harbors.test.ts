import { describe, expect, it } from "vitest";
import { TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function baseReturn(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear, filingStatus: "single", state: "none", roundingMode: "cents", w2s: [], ...overrides };
}

describe("Schedule C safe harbors and Augusta rule properties (2022-2026)", () => {
  it("property: structured business travel reduces Schedule C net profit and SE tax only when away from tax home and primarily business", () => {
    runProperty({
      name: "schedule-c-business-travel-oracle",
      runs: 40,
      baseSeed: 0x162a_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        grossReceiptsCents: rng.cents(50_000, 150_000, false),
        flatTravelCents: rng.cents(0, 2_000, true),
        airfareCents: rng.cents(200, 3_000, true),
        lodgingCents: rng.cents(300, 4_000, true),
        groundTransportCents: rng.cents(50, 800, true),
        otherTravelCents: rng.cents(0, 500, true),
        awayFromTaxHome: rng.bool(0.75),
        primarilyBusiness: rng.bool(0.75),
      }),
      check: (g) => {
        const baseline = calculateReturn(
          baseReturn(g.taxYear, { scheduleCBusinesses: [{ grossReceiptsCents: g.grossReceiptsCents, travelCents: g.flatTravelCents }] }),
        );
        const withTravel = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleCBusinesses: [
              {
                grossReceiptsCents: g.grossReceiptsCents,
                travelCents: g.flatTravelCents,
                businessTravel: {
                  airfareCents: g.airfareCents,
                  lodgingCents: g.lodgingCents,
                  groundTransportCents: g.groundTransportCents,
                  otherTravelCents: g.otherTravelCents,
                  awayFromTaxHome: g.awayFromTaxHome,
                  primarilyBusiness: g.primarilyBusiness,
                },
              },
            ],
          }),
        );
        const expectedStructured =
          g.awayFromTaxHome && g.primarilyBusiness ? g.airfareCents + g.lodgingCents + g.groundTransportCents + g.otherTravelCents : 0;
        expect(withTravel.invariants).toEqual([]);
        expect(withTravel.federal.scheduleCBreaks?.totalBusinessTravelDeductionCents).toBe(expectedStructured);
        expect(baseline.federal.scheduleCNetProfitCents - withTravel.federal.scheduleCNetProfitCents).toBe(expectedStructured);
        if (expectedStructured > 0) {
          expect(withTravel.federal.seTaxCents).toBeLessThanOrEqual(baseline.federal.seTaxCents);
        } else {
          expect(withTravel.warnings.some((w) => w.code === "SCHEDULE_C_TRAVEL_DISALLOWED")).toBe(true);
        }
      },
    });
  });

  it("property: de minimis safe harbor enforces $2,500 without AFS and $5,000 with AFS and emits election statement warning", () => {
    runProperty({
      name: "schedule-c-de-minimis-oracle",
      runs: 40,
      baseSeed: 0x263a_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        hasAfs: rng.bool(),
        lowUnitCents: rng.cents(100, 2_500, true),
        midUnitCents: rng.cents(2_501, 5_000, true),
        highUnitCents: rng.cents(5_001, 8_000, true),
        qty: rng.int(1, 3),
      }),
      check: (g) => {
        const items = [
          { description: "Monitor", unitCostCents: g.lowUnitCents, quantity: g.qty },
          { description: "Workstation", unitCostCents: g.midUnitCents, quantity: 1 },
          { description: "Server", unitCostCents: g.highUnitCents, quantity: 1 },
        ];
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleCBusinesses: [
              {
                grossReceiptsCents: d(120_000),
                deMinimisSafeHarbor: { hasApplicableFinancialStatement: g.hasAfs, electSafeHarbor: true, items },
              },
            ],
          }),
        );
        const cap = g.hasAfs ? 500_000 : 250_000;
        const oracleDeductible =
          (g.lowUnitCents <= cap ? g.lowUnitCents * g.qty : 0) +
          (g.midUnitCents <= cap ? g.midUnitCents : 0) +
          (g.highUnitCents <= cap ? g.highUnitCents : 0);
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCBreaks?.totalDeMinimisDeductionCents).toBe(oracleDeductible);
        expect(res.federal.scheduleCNetProfitCents).toBe(d(120_000) - oracleDeductible);
        expect(res.warnings.some((w) => w.code === "SCHEDULE_C_DE_MINIMIS_ELECTION_STATEMENT")).toBe(true);
        expect(res.warnings.some((w) => w.code === "SCHEDULE_C_DE_MINIMIS_OVER_THRESHOLD")).toBe(true);
      },
    });
  });

  it("property: phone and internet allocation and work clothes deduct exact integer cents and preserve flat utilities", () => {
    runProperty({
      name: "schedule-c-phone-internet-clothes-oracle",
      runs: 40,
      baseSeed: 0x162b_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        flatUtilitiesCents: rng.cents(0, 1_500, true),
        phoneAnnualCents: rng.cents(300, 2_400, true),
        phonePct: rng.int(0, 100),
        internetAnnualCents: rng.cents(400, 2_000, true),
        internetPct: rng.int(0, 100),
        clothesCostCents: rng.cents(100, 1_000, true),
        clothesUpkeepCents: rng.cents(0, 400, true),
        requiredForWork: rng.bool(0.7),
        notEveryday: rng.bool(0.7),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleCBusinesses: [
              {
                grossReceiptsCents: d(100_000),
                utilitiesCents: g.flatUtilitiesCents,
                phoneInternet: {
                  phoneAnnualCents: g.phoneAnnualCents,
                  phoneBusinessUsePercent: g.phonePct,
                  internetAnnualCents: g.internetAnnualCents,
                  internetBusinessUsePercent: g.internetPct,
                },
                workClothes: {
                  costCents: g.clothesCostCents,
                  upkeepCents: g.clothesUpkeepCents,
                  requiredForWork: g.requiredForWork,
                  notSuitableForEverydayWear: g.notEveryday,
                },
              },
            ],
          }),
        );
        const oraclePhone = Number((BigInt(g.phoneAnnualCents) * BigInt(g.phonePct) * 2n + 100n) / 200n);
        const oracleInternet = Number((BigInt(g.internetAnnualCents) * BigInt(g.internetPct) * 2n + 100n) / 200n);
        const oracleClothes = g.requiredForWork && g.notEveryday ? g.clothesCostCents + g.clothesUpkeepCents : 0;
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCBreaks?.totalPhoneInternetDeductionCents).toBe(oraclePhone + oracleInternet);
        expect(res.federal.scheduleCBreaks?.totalWorkClothesDeductionCents).toBe(oracleClothes);
        expect(res.federal.scheduleCNetProfitCents).toBe(d(100_000) - g.flatUtilitiesCents - oraclePhone - oracleInternet - oracleClothes);
        if (oracleClothes === 0) {
          expect(res.warnings.some((w) => w.code === "SCHEDULE_C_WORK_CLOTHES_EVERYDAY_WEAR")).toBe(true);
        }
      },
    });
  });

  it("property: Augusta rule self-rental is never deducted on Schedule C while the Schedule E Masters exclusion still applies under 15 days", () => {
    runProperty({
      name: "schedule-c-augusta-rule-oracle",
      runs: 35,
      baseSeed: 0x280a_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        daysRented: rng.int(1, 20),
        dailyRentCents: rng.cents(500, 2_500, false),
        residenceUtilitiesCents: rng.cents(500, 3_000, false),
      }),
      check: (g) => {
        const rentPaid = g.daysRented * g.dailyRentCents;
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleCBusinesses: [
              {
                grossReceiptsCents: d(150_000),
                augustaRule: {
                  daysRented: g.daysRented,
                  dailyFairMarketRentCents: g.dailyRentCents,
                  linkedScheduleEPropertyIndex: 0,
                  fairMarketRateDocumented: true,
                  bonaFideBusinessMeetings: true,
                },
              },
            ],
            scheduleEProperties: [
              {
                address: "Primary Residence",
                propertyType: "1",
                fairRentalDays: g.daysRented,
                personalUseDays: 365 - g.daysRented,
                rentsReceivedCents: rentPaid,
                utilitiesCents: g.residenceUtilitiesCents,
              },
            ],
          }),
        );
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCBreaks?.totalAugustaRuleDeductionCents).toBe(0);
        expect(res.federal.scheduleCNetProfitCents).toBe(d(150_000));
        expect(res.warnings.some((w) => w.code === "AUGUSTA_RULE_SCHEDULE_C_SELF_RENTAL")).toBe(true);
        if (g.daysRented < 15) {
          expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(0);
        }
      },
    });
  });

  it("property: Augusta rule documentation flags only raise a warning and never change the reported Schedule E exclusion", () => {
    runProperty({
      name: "schedule-c-augusta-rule-documentation-flags",
      runs: 30,
      baseSeed: 0x280b_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        daysRented: rng.int(1, 18),
        dailyRentCents: rng.cents(500, 2_000, false),
        fairMarketRateDocumented: rng.bool(),
        bonaFideBusinessMeetings: rng.bool(),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleCBusinesses: [
              {
                grossReceiptsCents: d(150_000),
                augustaRule: {
                  daysRented: g.daysRented,
                  dailyFairMarketRentCents: g.dailyRentCents,
                  fairMarketRateDocumented: g.fairMarketRateDocumented,
                  bonaFideBusinessMeetings: g.bonaFideBusinessMeetings,
                },
              },
            ],
          }),
        );
        const documented = g.fairMarketRateDocumented && g.bonaFideBusinessMeetings;
        const augusta = res.federal.scheduleCBreaks?.businesses[0]?.safeHarbors?.augustaRule;
        expect(res.invariants).toEqual([]);
        expect(augusta?.linkedScheduleEMastersExcluded).toBe(g.daysRented <= 14);
        expect(res.warnings.some((w) => w.code === "AUGUSTA_RULE_DOCUMENTATION_MISSING")).toBe(!documented);
      },
    });
  });

  it("property: a linked Augusta entry reports the same exclusion that Schedule E applies to the rent", () => {
    runProperty({
      name: "schedule-c-augusta-linked-schedule-e-agreement",
      runs: 40,
      baseSeed: 0x280c_2026,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), entryDays: rng.int(1, 20), rentalDays: rng.int(1, 20), documented: rng.bool() }),
      check: (g) => {
        const rentsCents = d(9_000);
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleEProperties: [{ rentsReceivedCents: rentsCents, fairRentalDays: g.rentalDays, personalUseDays: 200 }],
            scheduleCBusinesses: [
              {
                grossReceiptsCents: d(150_000),
                augustaRule: {
                  daysRented: g.entryDays,
                  dailyFairMarketRentCents: d(1_000),
                  fairMarketRateDocumented: g.documented,
                  linkedScheduleEPropertyIndex: 0,
                },
              },
            ],
          }),
        );
        const excluded = g.rentalDays < 15;
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCBreaks?.businesses[0]?.safeHarbors?.augustaRule?.linkedScheduleEMastersExcluded).toBe(excluded);
        expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(excluded ? 0 : rentsCents);
      },
    });
  });
});
