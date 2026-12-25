import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/engine.js";
import { calculateRetirementDistributions } from "../../src/tax/form-8606.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

function iraOwner(rng: SeededRng, owner?: "primary" | "spouse") {
  const id = owner ?? "legacy";
  return {
    form: {
      nondeductibleBasisCents: rng.cents(500, 7000),
      priorBasisCents: rng.cents(0, 5000),
      yearEndTraditionalIraValueCents: rng.cents(0, 15000),
    },
    rows: [
      {
        id: `${id}-conversion`,
        payer: "IRA custodian",
        ...(owner && { owner }),
        box1GrossDistributionCents: rng.cents(2000, 12000),
        iraSepSimple: true,
        isRothConversion: true,
      },
      {
        id: `${id}-distribution`,
        payer: "IRA custodian",
        ...(owner && { owner }),
        box1GrossDistributionCents: rng.cents(50, 5000),
        iraSepSimple: true,
        box7DistributionCode: rng.pick(["1", "7", "S"]),
      },
    ] as const,
  };
}

describe("Joint Form 8606 owner separation", () => {
  it("matches two standalone owner calculations and isolates changes in either Dec 31 balance", () => {
    runProperty({
      name: "MFJ Form 8606 matches independently filed owners across tax years and rounding modes",
      runs: 120,
      baseSeed: 0x8606_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        primary: iraOwner(rng, rng.bool() ? "primary" : undefined),
        spouse: iraOwner(rng, "spouse"),
        balanceIncrease: rng.cents(20000, 200000),
      }),
      check: ({ taxYear, roundingMode, primary, spouse, balanceIncrease }) => {
        const base = { taxYear, roundingMode, state: "none" } as const;
        const primaryOnly = calculateReturn({ ...base, filingStatus: "single", form8606: primary.form, form1099Rs: [...primary.rows] });
        const spouseOnly = calculateReturn({
          ...base,
          filingStatus: "single",
          form8606: spouse.form,
          form1099Rs: spouse.rows.map((row) => ({ ...row, owner: "primary" })),
        });
        const jointInput: TaxReturnInputDraft = {
          ...base,
          filingStatus: "mfj",
          form8606: primary.form,
          spouseForm8606: spouse.form,
          form1099Rs: [spouse.rows[0], primary.rows[0], spouse.rows[1], primary.rows[1]],
        };
        const joint = calculateReturn(jointInput);
        expect(joint.federal.form8606).toEqual(primaryOnly.federal.form8606);
        expect(joint.federal.spouseForm8606).toEqual(spouseOnly.federal.form8606);
        expect(joint.federal.taxableIraAndPensionCents).toBe(
          sumSafeCents([primaryOnly.federal.taxableIraAndPensionCents, spouseOnly.federal.taxableIraAndPensionCents]),
        );
        const gross = sumSafeCents(
          [primaryOnly, spouseOnly].flatMap(({ federal }) => [
            federal.form8606!.traditionalIraDistributionsCents,
            federal.form8606!.rothConversionCents,
          ]),
        );
        const printed = mapForm1040Fields(TaxReturnInputSchema.parse(jointInput), joint).text;
        expect(printed[FORM_1040_FIELDS.line4aIraDistributions]).toBe(formatIrsDollarString(gross, roundingMode));
        expect(joint.invariants).toEqual([]);

        for (const [changed, unaffected, form] of [
          ["form8606", "spouseForm8606", primary.form],
          ["spouseForm8606", "form8606", spouse.form],
        ] as const) {
          const updated = calculateReturn({
            ...jointInput,
            [changed]: { ...form, yearEndTraditionalIraValueCents: sumSafeCents([form.yearEndTraditionalIraValueCents, balanceIncrease]) },
          });
          expect(updated.federal[unaffected]).toEqual(joint.federal[unaffected]);
          expect(updated.federal[changed]?.taxableConversionCents).toBeGreaterThan(joint.federal[changed]!.taxableConversionCents);
          expect(updated.federal[changed]?.remainingBasisCarryforwardCents).toBeGreaterThan(
            joint.federal[changed]!.remainingBasisCarryforwardCents,
          );
          expect(updated.invariants).toEqual([]);
        }
      },
    });
  });

  it("calculates an implicit spouse form from spouse 1099-Rs with zero basis", () => {
    runProperty({
      name: "A spouse conversion 1099-R triggers an independent Form 8606 without manual inputs",
      runs: 60,
      baseSeed: 0x8606_0002,
      generate: (rng) => ({ spouse: iraOwner(rng, "spouse"), roundingMode: rng.pick(ROUNDING_MODES) }),
      check: ({ spouse, roundingMode }) => {
        const [conversion, distribution] = spouse.rows;
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          roundingMode,
          form1099Rs: [
            { ...conversion, box2aTaxableAmountCents: 0 },
            { ...distribution, box2aTaxableAmountCents: 0 },
          ],
        });
        const line = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (value: number) => value;
        const conversionCents = line(conversion.box1GrossDistributionCents);
        const distributionCents = line(distribution.box1GrossDistributionCents);
        expect(result.federal.form8606).toBeUndefined();
        expect(result.federal.spouseForm8606).toMatchObject({
          taxableConversionCents: conversionCents,
          taxableTraditionalIraDistributionsCents: distributionCents,
          remainingBasisCarryforwardCents: 0,
        });
        expect(result.federal.taxableIraAndPensionCents).toBe(sumSafeCents([conversionCents, distributionCents]));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("excludes spouse Form 8606 and spouse 1099-Rs from all non-joint returns and emits advisories", () => {
    runProperty({
      name: "Non-joint spouse retirement forms are advisory only",
      runs: 60,
      baseSeed: 0x8606_0003,
      generate: (rng) => ({
        filingStatus: rng.pick<FilingStatus>(["single", "mfs", "hoh"]),
        roundingMode: rng.pick(ROUNDING_MODES),
        primary: iraOwner(rng),
        spouse: { ...iraOwner(rng, "spouse").form, rothConversionCents: rng.cents(2000, 12000) },
        spouseRows: iraOwner(rng, "spouse").rows.map((row) => ({
          ...row,
          box7DistributionCode: rng.pick(["1", "S"]),
          box4FedWithheldCents: rng.cents(50, 250),
        })),
      }),
      check: ({ filingStatus, roundingMode, primary, spouse, spouseRows }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus,
          roundingMode,
          state: "none",
          form8606: primary.form,
          form1099Rs: [...primary.rows],
        };
        const withoutSpouse = calculateReturn(base);
        const withSpouse = calculateReturn({ ...base, spouseForm8606: spouse });
        expect(withSpouse.federal).toEqual(withoutSpouse.federal);
        const advisory = "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN";
        expect(withSpouse.warnings.filter(({ code }) => code === advisory)).toHaveLength(1);
        expect(withSpouse.warnings.filter(({ code }) => code !== advisory)).toEqual(withoutSpouse.warnings);
        expect(withSpouse.invariants).toEqual([]);

        const withSpouseRows = { ...base, form1099Rs: [...primary.rows, ...spouseRows] };
        const result = calculateReturn(withSpouseRows);
        const spouseRecordsAdvisory = "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN";
        expect(result.federal).toEqual(withoutSpouse.federal);
        expect(result.warnings.filter(({ code }) => code === spouseRecordsAdvisory)).toHaveLength(1);
        expect(result.invariants).toEqual([]);
        const retirement = (draft: TaxReturnInputDraft) => {
          const parsed = TaxReturnInputSchema.parse(draft);
          return calculateRetirementDistributions(parsed.form1099Rs, parsed.form8606, makeLineMath(roundingMode));
        };
        const { warnings: _baseWarnings, ...baseTotals } = retirement(base);
        const { warnings: _spouseWarnings, ...totals } = retirement(withSpouseRows);
        expect(totals).toEqual(baseTotals);
      },
    });
  });

  it("includes a manual spouse conversion and keeps both pro-rata advisories distinct", () => {
    const form = { priorBasisCents: 600_000, rothConversionCents: 600_000, yearEndTraditionalIraValueCents: 600_000 };
    const result = calculateReturn({ taxYear: 2025, filingStatus: "mfj", state: "none", form8606: form, spouseForm8606: form });
    expect(result.federal.taxableIraAndPensionCents).toBe(600_000);
    expect(result.warnings.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["FORM_8606_PRO_RATA_TAXABLE_CONVERSION", "SPOUSE_FORM_8606_PRO_RATA_TAXABLE_CONVERSION"]),
    );
    expect(result.invariants).toEqual([]);
  });

  it("property: excludes Form 1099-R 60-day indirect rolloverCents from Form 8606 line 7, taxable income, and early penalty", () => {
    runProperty({
      name: "form1099r-rollover-excluded-from-8606",
      runs: 60,
      baseSeed: 0x8606_0004,
      generate: (rng) => {
        const gross = rng.cents(1_000, 20_000);
        const rollover = rng.bool(0.5) ? gross : rng.cents(100, Math.floor(gross / 100));
        return {
          gross,
          rollover,
          priorBasis: rng.cents(0, 5_000),
          yearEnd: rng.cents(0, 15_000),
          code: rng.pick(["1", "7"] as const),
          with8606: rng.bool(),
        };
      },
      check: ({ gross, rollover, priorBasis, yearEnd, code, with8606 }) => {
        const nonRollover = Math.max(0, gross - rollover);
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          ...(with8606 ? { form8606: { priorBasisCents: priorBasis, yearEndTraditionalIraValueCents: yearEnd } } : {}),
          form1099Rs: [
            {
              id: "r-roll",
              payer: "IRA Custodian",
              box1GrossDistributionCents: gross,
              rolloverCents: rollover,
              iraSepSimple: true,
              box7DistributionCode: code,
            },
          ],
        };
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const printed = mapForm1040Fields(TaxReturnInputSchema.parse(draft), res).text;
        expect(printed[FORM_1040_FIELDS.line4aIraDistributions]).toBe(formatIrsDollarString(gross, "cents"));
        if (with8606) {
          expect(res.federal.form8606?.traditionalIraDistributionsCents).toBe(nonRollover);
          const totalIra = yearEnd + nonRollover;
          const expectedNontaxable =
            totalIra > 0 && priorBasis > 0
              ? Math.min(
                  nonRollover,
                  priorBasis,
                  Math.floor((nonRollover * Math.min(priorBasis, totalIra) * 2 + totalIra) / (2 * totalIra)),
                )
              : 0;
          const expectedTaxable = nonRollover - expectedNontaxable;
          expect(res.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
          expect(res.federal.earlyDistributionPenaltyCents).toBe(code === "1" ? Math.round(expectedTaxable * 0.1) : 0);
        } else {
          expect(res.federal.taxableIraAndPensionCents).toBe(nonRollover);
          expect(res.federal.earlyDistributionPenaltyCents).toBe(code === "1" ? Math.round(nonRollover * 0.1) : 0);
        }
      },
    });
  });

  it("property: allocates Form 8606 taxable distributions in Form 5329 Part I using non-rollover gross across multiple 1099-Rs", () => {
    const halfUp = (num: bigint, den: bigint): number => Number((num * 2n + den) / (2n * den));
    const ownerOracle = (basis: number, yearEnd: number, items: readonly { gross: number; rollover: number; code: "1" | "S" }[]) => {
      const nets = items.map((item) => Math.max(0, item.gross - item.rollover));
      const totalDist = nets.reduce((acc, v) => acc + v, 0);
      const totalIra = yearEnd + totalDist;
      const nontaxable =
        totalIra > 0 && basis > 0
          ? Math.min(totalDist, basis, halfUp(BigInt(totalDist) * BigInt(Math.min(basis, totalIra)), BigInt(totalIra)))
          : 0;
      const taxableTotal = totalDist - nontaxable;
      const formTaxables = nets.map((net) =>
        net > 0 && totalDist > 0 ? halfUp(BigInt(taxableTotal) * BigInt(net), BigInt(totalDist)) : 0,
      );
      let base10 = 0;
      let base25 = 0;
      for (let i = 0; i < items.length; i += 1) {
        if (items[i]!.code === "S") base25 += formTaxables[i]!;
        else base10 += formTaxables[i]!;
      }
      return { totalDist, taxableTotal, formTaxables, base10, base25, penalty: halfUp(BigInt(base10), 10n) + halfUp(BigInt(base25), 4n) };
    };

    runProperty({
      name: "form5329-part1-multi-1099r-non-rollover-gross",
      runs: 80,
      baseSeed: 0x8606_5329,
      generate: (rng) => {
        const makeOwner = () => {
          const fullGross = rng.cents(1_000, 15_000);
          const partialGross = rng.cents(2_000, 20_000);
          const partialRollover = rng.cents(100, Math.floor(partialGross / 100) - 1);
          const plainGross = rng.cents(500, 12_000);
          return {
            priorBasis: rng.cents(500, 8_000),
            nondeductibleBasis: rng.cents(0, 6_000),
            yearEnd: rng.cents(0, 25_000),
            fullGross,
            fullRollover: rng.bool(0.5) ? fullGross : fullGross + rng.cents(1, 500),
            fullCode: rng.pick(["1", "S"] as const),
            partialGross,
            partialRollover,
            partialCode: rng.pick(["1", "S"] as const),
            plainGross,
            plainCode: rng.pick(["1", "S"] as const),
          };
        };
        return { primary: makeOwner(), spouse: makeOwner() };
      },
      check: ({ primary, spouse }) => {
        const primaryItems = [
          { gross: primary.fullGross, rollover: primary.fullRollover, code: primary.fullCode },
          { gross: primary.partialGross, rollover: primary.partialRollover, code: primary.partialCode },
          { gross: primary.plainGross, rollover: 0, code: primary.plainCode },
        ] as const;
        const spouseItems = [
          { gross: spouse.fullGross, rollover: spouse.fullRollover, code: spouse.fullCode },
          { gross: spouse.partialGross, rollover: spouse.partialRollover, code: spouse.partialCode },
        ] as const;
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "none",
          form8606: {
            priorBasisCents: primary.priorBasis,
            nondeductibleBasisCents: primary.nondeductibleBasis,
            yearEndTraditionalIraValueCents: primary.yearEnd,
          },
          spouseForm8606: {
            priorBasisCents: spouse.priorBasis,
            nondeductibleBasisCents: spouse.nondeductibleBasis,
            yearEndTraditionalIraValueCents: spouse.yearEnd,
          },
          form1099Rs: [
            {
              id: "p-full",
              owner: "primary",
              payer: "IRA A",
              box1GrossDistributionCents: primary.fullGross,
              rolloverCents: primary.fullRollover,
              iraSepSimple: true,
              box7DistributionCode: primary.fullCode,
            },
            {
              id: "p-partial",
              owner: "primary",
              payer: "IRA B",
              box1GrossDistributionCents: primary.partialGross,
              rolloverCents: primary.partialRollover,
              iraSepSimple: true,
              box7DistributionCode: primary.partialCode,
            },
            {
              id: "p-plain",
              owner: "primary",
              payer: "IRA C",
              box1GrossDistributionCents: primary.plainGross,
              iraSepSimple: true,
              box7DistributionCode: primary.plainCode,
            },
            {
              id: "s-full",
              owner: "spouse",
              payer: "Spouse IRA A",
              box1GrossDistributionCents: spouse.fullGross,
              rolloverCents: spouse.fullRollover,
              iraSepSimple: true,
              box7DistributionCode: spouse.fullCode,
            },
            {
              id: "s-partial",
              owner: "spouse",
              payer: "Spouse IRA B",
              box1GrossDistributionCents: spouse.partialGross,
              rolloverCents: spouse.partialRollover,
              iraSepSimple: true,
              box7DistributionCode: spouse.partialCode,
            },
          ],
        });
        expect(res.invariants).toEqual([]);
        const pExp = ownerOracle(primary.priorBasis + primary.nondeductibleBasis, primary.yearEnd, primaryItems);
        const sExp = ownerOracle(spouse.priorBasis + spouse.nondeductibleBasis, spouse.yearEnd, spouseItems);
        expect(res.federal.form8606?.taxableTraditionalIraDistributionsCents).toBe(pExp.taxableTotal);
        expect(res.federal.spouseForm8606?.taxableTraditionalIraDistributionsCents).toBe(sExp.taxableTotal);
        if (pExp.taxableTotal > 0) {
          expect(res.federal.form5329?.primary.partOne.byFormId["p-full"]).toMatchObject({
            earlyTaxableCents: 0,
            subjectToTaxCents: 0,
            penaltyCents: 0,
          });
          expect(res.federal.form5329?.primary.partOne.tenPercentBaseCents).toBe(pExp.base10);
          expect(res.federal.form5329?.primary.partOne.twentyFivePercentBaseCents).toBe(pExp.base25);
          expect(res.federal.form5329?.primary.partOne.line4AdditionalTaxCents).toBe(pExp.penalty);
        } else {
          expect(res.federal.form5329?.primary.partOne.line4AdditionalTaxCents ?? 0).toBe(0);
        }
        if (sExp.taxableTotal > 0) {
          expect(res.federal.form5329?.spouse?.partOne.byFormId["s-full"]).toMatchObject({
            earlyTaxableCents: 0,
            subjectToTaxCents: 0,
            penaltyCents: 0,
          });
          expect(res.federal.form5329?.spouse?.partOne.tenPercentBaseCents).toBe(sExp.base10);
          expect(res.federal.form5329?.spouse?.partOne.twentyFivePercentBaseCents).toBe(sExp.base25);
          expect(res.federal.form5329?.spouse?.partOne.line4AdditionalTaxCents).toBe(sExp.penalty);
        } else {
          expect(res.federal.form5329?.spouse).toBeUndefined();
        }
        expect(res.federal.earlyDistributionPenaltyCents).toBe(pExp.penalty + sExp.penalty);
      },
    });

    const capRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      form8606: { priorBasisCents: 200_000, yearEndTraditionalIraValueCents: 0 },
      form1099Rs: [
        {
          id: "hb-roll",
          payer: "IRA A",
          box1GrossDistributionCents: 1_000_000,
          rolloverCents: 1_000_000,
          iraSepSimple: true,
          box7DistributionCode: "1",
          earlyDistributionExceptionCode: "09",
        },
        {
          id: "hb-real",
          payer: "IRA B",
          box1GrossDistributionCents: 1_000_000,
          iraSepSimple: true,
          box7DistributionCode: "1",
          earlyDistributionExceptionCode: "09",
        },
        {
          id: "dis-roll",
          payer: "IRA C",
          box1GrossDistributionCents: 2_200_000,
          rolloverCents: 2_200_000,
          iraSepSimple: true,
          box7DistributionCode: "1",
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "d1",
          electOutOfThreeYearDisasterSpread: true,
        },
        {
          id: "dis-real",
          payer: "IRA D",
          box1GrossDistributionCents: 2_000_000,
          iraSepSimple: true,
          box7DistributionCode: "1",
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "d1",
          electOutOfThreeYearDisasterSpread: true,
        },
      ],
    });
    expect(capRes.invariants).toEqual([]);
    expect(capRes.federal.form5329?.primary.partOne.byFormId["hb-roll"]?.excludedCents).toBe(0);
    expect(capRes.federal.form5329?.primary.partOne.byFormId["dis-roll"]).toBeUndefined();
    expect(capRes.federal.earlyDistributionPenaltyCents).toBe(0);
  });

  it("warns when Form 8606 overrides a lower 1099-R box 2a or when an unsplit 1099-R risks double-counting a Roth conversion", () => {
    const overriddenBox2a = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form8606: { priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 },
      form1099Rs: [
        {
          id: "r1",
          payer: "Custodian",
          box1GrossDistributionCents: 645_400,
          box2aTaxableAmountCents: 0,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
      ],
    });
    expect(overriddenBox2a.invariants).toEqual([]);
    expect(overriddenBox2a.warnings.some((w) => w.code === "FORM_8606_OVERRIDES_1099R_BOX2A")).toBe(true);

    const unsplitPartial = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      spouseForm8606: {
        priorBasisCents: 200_000,
        yearEndTraditionalIraValueCents: 0,
        traditionalIraDistributionsCents: 100_000,
        rothConversionCents: 700_000,
      },
      form1099Rs: [
        {
          id: "r-unsplit",
          owner: "spouse",
          payer: "Custodian",
          box1GrossDistributionCents: 800_000,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
      ],
    });
    expect(unsplitPartial.invariants).toEqual([]);
    expect(unsplitPartial.warnings.some((w) => w.code === "FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT")).toBe(true);

    const splitPartial = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      spouseForm8606: {
        priorBasisCents: 200_000,
        yearEndTraditionalIraValueCents: 0,
        traditionalIraDistributionsCents: 100_000,
        rothConversionCents: 700_000,
      },
      form1099Rs: [
        {
          id: "r-dist",
          owner: "spouse",
          payer: "Custodian",
          box1GrossDistributionCents: 100_000,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
        {
          id: "r-conv",
          owner: "spouse",
          payer: "Custodian",
          box1GrossDistributionCents: 700_000,
          iraSepSimple: true,
          isRothConversion: true,
          box7DistributionCode: "7",
        },
      ],
    });
    expect(splitPartial.invariants).toEqual([]);
    expect(splitPartial.federal.spouseForm8606?.totalIraValueCents).toBe(800_000);
    expect(splitPartial.warnings.some((w) => w.code === "FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT")).toBe(false);
  });
});
