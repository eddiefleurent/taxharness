import { describe, expect, it } from "vitest";
import { mapSchedule8812Fields, SCHEDULE_8812_FIELDS } from "../../src/export/federal/f1040s8-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type FederalDependent, FILING_STATUSES, TAX_YEARS, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };

const CTC_PER_CHILD_CENTS: Record<TaxYear, number> = { 2022: d(2_000), 2023: d(2_000), 2024: d(2_000), 2025: d(2_200), 2026: d(2_200) };

const MAX_ACTC_PER_CHILD_CENTS: Record<TaxYear, number> = {
  2022: d(1_500),
  2023: d(1_600),
  2024: d(1_700),
  2025: d(1_700),
  2026: d(1_700),
};

describe("Schedule 8812 lines 2a-2d exclusions, line 22 uncollected FICA & RRTA, and RRTA provenance", () => {
  it("computes lines 2a-2d and MAGI phaseout deterministically from structured territory exclusions", () => {
    runProperty({
      name: "Schedule 8812 territory exclusions independent oracle",
      runs: 150,
      baseSeed: 0x8812_002a,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(d(150_000), d(420_000)),
        prCents: rng.int(0, d(60_000)),
        f2555Cents: rng.int(0, d(40_000)),
        f4563Cents: rng.int(0, d(20_000)),
        children: rng.int(1, 3),
      }),
      check: ({ taxYear, filingStatus, wagesCents, prCents, f2555Cents, f4563Cents, children }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            dependents: Array<FederalDependent>(children).fill(child),
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: true,
            puertoRicoExcludedIncomeCents: prCents,
            form2555ExclusionCents: f2555Cents,
            form4563ExclusionCents: f4563Cents,
          },
        });
        expect(res.invariants).toEqual([]);
        expect(res.federal.dependentCredits.finding).toBeUndefined();
        const lines = res.federal.dependentCredits.schedule8812?.lines;
        if (!lines) throw new Error("Expected Schedule 8812 lines");
        const expected2d = prCents + f2555Cents + f4563Cents;
        const expectedMagi = res.federal.agiCents + expected2d;
        const threshold = filingStatus === "mfj" ? d(400_000) : d(200_000);
        const excess = Math.max(0, expectedMagi - threshold);
        const steps = excess === 0 ? 0n : (BigInt(excess) + 99_999n) / 100_000n;
        const expectedReduction = Number(steps * 5_000n);
        const expectedBefore = children * CTC_PER_CHILD_CENTS[taxYear];
        const expectedAfter = Math.max(0, expectedBefore - expectedReduction);

        expect(lines["2a"]).toBe(prCents);
        expect(lines["2b"]).toBe(f2555Cents);
        expect(lines["2c"]).toBe(f4563Cents);
        expect(lines["2d"]).toBe(expected2d);
        expect(lines[3]).toBe(expectedMagi);
        expect(lines[11]).toBe(expectedReduction);
        expect(res.federal.childTaxCreditAndOdcCents).toBeLessThanOrEqual(expectedAfter);
      },
    });
  });

  it("still flags unsupported specialSituations when no structured exclusion inputs are provided", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(40_000), box2FedWithheldCents: 0 }],
      federalDependentCredits: { dependents: [child], primaryTin: "work_ssn", specialSituations: true },
    });
    expect(res.federal.dependentCredits.finding?.kind).toBe("unsupported");
    expect(res.federal.dependentCredits.finding?.code).toBe("special_situations");
  });

  it("bars refundable ACTC under IRC 24(d)(1) whenever Form 2555 exclusion is positive while preserving Part I CTC", () => {
    runProperty({
      name: "Schedule 8812 Form 2555 ACTC bar independent oracle",
      runs: 100,
      baseSeed: 0x8812_2555,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.int(d(10_000), d(35_000)),
        f2555Cents: rng.int(d(1_000), d(80_000)),
        children: rng.int(1, 3),
      }),
      check: ({ taxYear, wagesCents, f2555Cents, children }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            dependents: Array<FederalDependent>(children).fill(child),
            primaryTin: "work_ssn",
            specialSituations: true,
            form2555ExclusionCents: f2555Cents,
          },
        });
        expect(res.invariants).toEqual([]);
        expect(res.federal.dependentCredits.finding).toBeUndefined();
        const lines = res.federal.dependentCredits.schedule8812?.lines;
        if (!lines) throw new Error("Expected Schedule 8812 lines");
        expect(lines["2b"]).toBe(f2555Cents);
        expect(lines[3]).toBe(res.federal.agiCents + f2555Cents);
        expect(res.federal.additionalChildTaxCreditCents).toBe(0);
        expect(lines["16a"]).toBeUndefined();
        expect(lines[27]).toBeUndefined();
      },
    });
  });

  it("computes Schedule 8812 line 21 with RRTA Tier 1 tax and line 22 with W-2 Box 12 A/B/M/N uncollected FICA", () => {
    runProperty({
      name: "Schedule 8812 line 21 RRTA & line 22 uncollected FICA independent oracle",
      runs: 150,
      baseSeed: 0x8812_0022,
      generate: (rng) => {
        const wagesCents = rng.int(d(1_000), d(8_000));
        return {
          taxYear: rng.pick(TAX_YEARS),
          wagesCents,
          ssWithheldCents: rng.int(0, d(500)),
          medicareWithheldCents: rng.int(0, Math.floor((wagesCents * 145) / 10_000)),
          codeACents: rng.int(0, d(200)),
          codeBCents: rng.int(0, d(150)),
          codeMCents: rng.int(0, d(200)),
          codeNCents: rng.int(0, d(150)),
          rrtaTier1Cents: rng.int(0, d(400)),
        };
      },
      check: ({
        taxYear,
        wagesCents,
        ssWithheldCents,
        medicareWithheldCents,
        codeACents,
        codeBCents,
        codeMCents,
        codeNCents,
        rrtaTier1Cents,
      }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [
            {
              id: "w2-rrta",
              owner: "primary",
              employer: "Rail Co",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              socialSecurityTaxWithheldCents: ssWithheldCents,
              box5MedicareWagesCents: wagesCents,
              box6MedicareWithheldCents: medicareWithheldCents,
              rrtaCompensationCents: wagesCents,
              rrtaTier1TaxCents: rrtaTier1Cents,
              box12: [
                { code: "A", amountCents: codeACents },
                { code: "B", amountCents: codeBCents },
                { code: "M", amountCents: codeMCents },
                { code: "N", amountCents: codeNCents },
              ],
            },
          ],
          federalDependentCredits: { dependents: [child, child, child], primaryTin: "work_ssn", specialSituations: false },
        });
        expect(res.invariants).toEqual([]);
        const lines = res.federal.dependentCredits.schedule8812?.lines;
        if (!lines) throw new Error("Expected Schedule 8812 lines");
        const expectedLine21 = ssWithheldCents + medicareWithheldCents + rrtaTier1Cents;
        const expectedLine22 = codeACents + codeBCents + codeMCents + codeNCents;
        const expectedLine23 = expectedLine21 + expectedLine22;
        const earnedAboveFloor = Math.max(0, wagesCents - d(2_500));
        const expectedLine20 = Number((BigInt(earnedAboveFloor) * 15n * 2n + 100n) / 200n);
        const expectedLine17 = Math.min(3 * CTC_PER_CHILD_CENTS[taxYear], 3 * MAX_ACTC_PER_CHILD_CENTS[taxYear]);
        const expectedLine27 = Math.min(expectedLine17, Math.max(expectedLine20, expectedLine23));

        expect(lines[21]).toBe(expectedLine21);
        expect(lines[22]).toBe(expectedLine22);
        expect(lines[23]).toBe(expectedLine23);
        expect(lines[27]).toBe(expectedLine27);
        expect(res.federal.additionalChildTaxCreditCents).toBe(expectedLine27);
      },
    });
  });

  it("records W-2 RRTA compensation facts in Form 1040 line 1z provenance", () => {
    const withRrtaInput = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      state: "none" as const,
      w2s: [
        {
          id: "w2-rail",
          owner: "primary" as const,
          employer: "Railroad",
          box1WagesCents: d(65_000),
          box2FedWithheldCents: d(5_000),
          rrtaCompensationCents: d(65_000),
          rrtaTier1TaxCents: d(4_030),
        },
      ],
    };
    const withRrtaParsed = TaxReturnInputSchema.parse(withRrtaInput);
    const withRrtaRes = calculateReturn(withRrtaParsed);
    const provWithRrta = buildReturnProvenance(withRrtaParsed, withRrtaRes);
    const line1zWith = provWithRrta.federal.find((p) => p.line === "1z");
    if (!line1zWith) throw new Error("Expected Form 1040 line 1z provenance");
    expect(line1zWith.given.some((g) => g.id.includes("rrta") && g.amountCents === d(65_000))).toBe(true);
    expect(line1zWith.assumed.some((a) => a.id.endsWith("no-rrta"))).toBe(false);

    const withoutRrtaParsed = TaxReturnInputSchema.parse({
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      state: "none" as const,
      w2s: [{ id: "w2-std", owner: "primary" as const, employer: "Co", box1WagesCents: d(50_000), box2FedWithheldCents: d(4_000) }],
    });
    const provWithout = buildReturnProvenance(withoutRrtaParsed, calculateReturn(withoutRrtaParsed));
    const line1zWithout = provWithout.federal.find((p) => p.line === "1z");
    if (!line1zWithout) throw new Error("Expected Form 1040 line 1z provenance");
    expect(line1zWithout.assumed.some((a) => a.id.endsWith("no-rrta"))).toBe(true);
  });

  it("gates Schedule 8812 combat pay on explicit election, preserves Part I CTC when omitted, and aligns PDF output for TY2025-TY2026", () => {
    runProperty({
      name: "Schedule 8812 combat pay election independent oracle",
      runs: 150,
      baseSeed: 0x8812_c0ab,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.int(d(2_000), d(45_000)),
        combatPayCents: rng.int(d(1_000), d(30_000)),
        children: rng.int(1, 2),
        election: rng.pick([true, false, undefined] as const),
      }),
      check: ({ taxYear, filingStatus, wagesCents, combatPayCents, children, election }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode: "cents",
          state: "none",
          w2s: [
            {
              id: "w2-mil",
              owner: "primary",
              employer: "DFAS",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box12: [{ code: "Q", amountCents: combatPayCents }],
            },
          ],
          ...(election === undefined ? {} : { includeCombatPayInEarnedIncome: election }),
          federalDependentCredits: {
            dependents: Array<FederalDependent>(children).fill(child),
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: false,
          },
        });
        expect(res.invariants).toEqual([]);
        const creditBeforeLimit = children * CTC_PER_CHILD_CENTS[taxYear];
        const expectedNonrefundable = Math.min(creditBeforeLimit, res.federal.incomeTaxCents);
        const unusedCredit = creditBeforeLimit - expectedNonrefundable;
        const lines = res.federal.dependentCredits.schedule8812?.lines;
        if (!lines) throw new Error("Expected Schedule 8812 lines");
        const pdf = mapSchedule8812Fields(res.federal);

        expect(res.federal.childTaxCreditAndOdcCents).toBe(expectedNonrefundable);
        expect(lines[14]).toBe(expectedNonrefundable);
        expect(pdf.text[SCHEDULE_8812_FIELDS[14]]).toBe(formatIrsDollarString(expectedNonrefundable, "cents"));

        if (unusedCredit === 0) {
          expect(res.federal.dependentCredits.finding).toBeUndefined();
          expect(res.federal.additionalChildTaxCreditCents).toBe(0);
          expect(lines["18a"]).toBeUndefined();
          expect(lines["18b"]).toBeUndefined();
          expect(lines[27]).toBeUndefined();
          expect(pdf.text[SCHEDULE_8812_FIELDS["18a"]]).toBeUndefined();
          expect(pdf.text[SCHEDULE_8812_FIELDS["18b"]]).toBeUndefined();
          expect(pdf.text[SCHEDULE_8812_FIELDS[27]]).toBeUndefined();
          return;
        }

        if (election === undefined) {
          expect(res.federal.dependentCredits.finding?.kind).toBe("unsupported");
          expect(res.federal.dependentCredits.finding?.code).toBe("special_situations");
          expect(res.federal.additionalChildTaxCreditCents).toBe(0);
          expect(lines["18a"]).toBeUndefined();
          expect(lines["18b"]).toBeUndefined();
          expect(lines[27]).toBeUndefined();
          expect(pdf.text[SCHEDULE_8812_FIELDS["18a"]]).toBeUndefined();
          expect(pdf.text[SCHEDULE_8812_FIELDS["18b"]]).toBeUndefined();
          expect(pdf.text[SCHEDULE_8812_FIELDS[27]]).toBeUndefined();
          return;
        }

        const expectedCombatLine = election ? combatPayCents : 0;
        const expectedEarnedIncome = wagesCents + expectedCombatLine;
        const aboveFloor = Math.max(0, expectedEarnedIncome - d(2_500));
        const earnedIncomeLimit = Number((BigInt(aboveFloor) * 15n * 2n + 100n) / 200n);
        const refundableCap = Math.min(unusedCredit, children * MAX_ACTC_PER_CHILD_CENTS[taxYear]);
        const expectedActc = Math.min(refundableCap, earnedIncomeLimit);

        expect(res.federal.dependentCredits.finding).toBeUndefined();
        expect(lines["18a"]).toBe(expectedEarnedIncome);
        expect(lines["18b"]).toBe(expectedCombatLine);
        expect(lines[27]).toBe(expectedActc);
        expect(res.federal.additionalChildTaxCreditCents).toBe(expectedActc);
        expect(pdf.text[SCHEDULE_8812_FIELDS["18a"]]).toBe(formatIrsDollarString(expectedEarnedIncome, "cents"));
        expect(pdf.text[SCHEDULE_8812_FIELDS["18b"]]).toBe(formatIrsDollarString(expectedCombatLine, "cents"));
        expect(pdf.text[SCHEDULE_8812_FIELDS[27]]).toBe(formatIrsDollarString(expectedActc, "cents"));
      },
    });
  });
});
