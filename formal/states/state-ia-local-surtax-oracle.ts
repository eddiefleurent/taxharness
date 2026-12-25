import assert from "node:assert/strict";
import { TAX_YEARS, type RoundingMode, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { bigRational, ORACLE_FILING_STATUSES, oracleFilingInput } from "./state-oracle-math.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function lineAmount(lines: readonly { line: string; amountCents: number }[], id: string): number | undefined {
  return lines.find((row) => row.line === id)?.amountCents;
}

function hasWarningCode(warnings: readonly { code: string }[], code: string): boolean {
  return warnings.some((warning) => warning.code === code);
}

function expectedSurtaxCents(baseCents: number, schoolMillionths: bigint, emsMillionths: bigint, mode: RoundingMode): number {
  const positiveBase = Math.max(0, baseCents);
  const totalMillionths = schoolMillionths + emsMillionths;
  if (positiveBase <= 0 || totalMillionths <= 0n) return 0;
  return bigRational(positiveBase, totalMillionths, 1_000_000n, mode);
}

export function verifyIowaLocalSurtaxOracle(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    for (const status of ORACLE_FILING_STATUSES) {
      const filing = oracleFilingInput(status);
      for (const mode of MODES) {
        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          ...filing,
          state: "IA",
          roundingMode: mode,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Heartland Mfg",
              box1WagesCents: 8_500_049,
              box2FedWithheldCents: 0,
              state: "IA",
              box17StateWithheldCents: 400_000,
            },
          ],
        };

        const unspecified = calculateReturn(baseDraft);
        assert.equal(unspecified.invariants.length, 0, `IA unspecified invariants ${taxYear}/${status}/${mode}`);
        assert.equal(unspecified.state.localTaxCents, undefined, `IA unspecified localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(unspecified.state.lines, "19"), undefined, `IA unspecified line 19 ${taxYear}/${status}/${mode}`);
        assert.equal(
          hasWarningCode(unspecified.state.warnings, "IA_LOCAL_SURTAX_NOT_INCLUDED"),
          true,
          `IA unspecified warning ${taxYear}/${status}/${mode}`,
        );
        const taxBeforeCredits = lineAmount(unspecified.state.lines, "4") ?? 0;
        const exemptionCredit = lineAmount(unspecified.state.lines, "4a") ?? 0;
        const taxAfterExemption = Math.max(0, taxBeforeCredits - exemptionCredit);
        assert.ok(taxAfterExemption > 0, `IA expected positive tax base ${taxYear}/${status}/${mode}`);
        checks++;

        const zeroRate = calculateReturn({ ...baseDraft, iaSchoolDistrictSurtaxRate: 0 });
        assert.equal(zeroRate.invariants.length, 0, `IA zero-rate invariants ${taxYear}/${status}/${mode}`);
        assert.equal(zeroRate.state.localTaxCents, 0, `IA zero-rate localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(zeroRate.state.lines, "19"), 0, `IA zero-rate line 19 ${taxYear}/${status}/${mode}`);
        assert.equal(zeroRate.state.totalTaxCents, unspecified.state.totalTaxCents, `IA zero-rate totalTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(
          hasWarningCode(zeroRate.state.warnings, "IA_LOCAL_SURTAX_NOT_INCLUDED"),
          false,
          `IA zero-rate no warning ${taxYear}/${status}/${mode}`,
        );
        checks++;

        const zeroBase = calculateReturn({
          ...baseDraft,
          iaSchoolDistrictSurtaxRate: 0.1,
          iaEmsSurtaxRate: 0.01,
          w2s: [
            {
              id: "w-low",
              owner: "primary",
              employer: "Heartland Mfg",
              box1WagesCents: 100_000,
              box2FedWithheldCents: 0,
              state: "IA",
              box17StateWithheldCents: 0,
            },
          ],
        });
        assert.equal(zeroBase.invariants.length, 0, `IA zero-base invariants ${taxYear}/${status}/${mode}`);
        assert.equal(zeroBase.state.localTaxCents, 0, `IA zero-base localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(zeroBase.state.lines, "19"), 0, `IA zero-base line 19 ${taxYear}/${status}/${mode}`);
        assert.equal(zeroBase.state.totalTaxCents, 0, `IA zero-base totalTaxCents ${taxYear}/${status}/${mode}`);
        checks++;

        const rateCases = [
          { label: "school-only", schoolRate: 0.05, schoolM: 50_000n, emsRate: undefined, emsM: 0n, district: "1737" },
          { label: "ems-only", schoolRate: undefined, schoolM: 0n, emsRate: 0.01, emsM: 10_000n, district: undefined },
          { label: "combined", schoolRate: 0.07, schoolM: 70_000n, emsRate: 0.01, emsM: 10_000n, district: "3141" },
        ] as const;

        for (const rc of rateCases) {
          const res = calculateReturn({
            ...baseDraft,
            ...(rc.schoolRate !== undefined ? { iaSchoolDistrictSurtaxRate: rc.schoolRate } : {}),
            ...(rc.emsRate !== undefined ? { iaEmsSurtaxRate: rc.emsRate } : {}),
            ...(rc.district !== undefined ? { iaSchoolDistrictCode: rc.district } : {}),
          });
          assert.equal(res.invariants.length, 0, `IA ${rc.label} invariants ${taxYear}/${status}/${mode}`);
          const expected = expectedSurtaxCents(taxAfterExemption, rc.schoolM, rc.emsM, mode);
          assert.equal(res.state.localTaxCents, expected, `IA ${rc.label} localTaxCents ${taxYear}/${status}/${mode}`);
          assert.equal(lineAmount(res.state.lines, "19"), expected, `IA ${rc.label} line 19 ${taxYear}/${status}/${mode}`);
          assert.equal(
            res.state.totalTaxCents,
            taxAfterExemption + expected,
            `IA ${rc.label} totalTaxCents ${taxYear}/${status}/${mode}`,
          );
          assert.equal(
            hasWarningCode(res.state.warnings, "IA_LOCAL_SURTAX_NOT_INCLUDED"),
            false,
            `IA ${rc.label} no warning ${taxYear}/${status}/${mode}`,
          );
          if (rc.district !== undefined) {
            const surtaxRow = res.state.lines.find((row) => row.line === "19");
            assert.ok(surtaxRow?.label.includes(`district ${rc.district}`), `IA ${rc.label} district label ${taxYear}/${status}/${mode}`);
          }
          checks++;
        }

        const pyRes = calculateReturn({
          ...baseDraft,
          iaSchoolDistrictSurtaxRate: 0.06,
          iaEmsSurtaxRate: 0.01,
          partYearStates: [{ state: "IA", residency: "part_year", apportionmentRatio: 0.65 }],
        });
        const pyRow = pyRes.stateReturns?.find((row) => row.code === "IA");
        assert.ok(pyRow, `IA part-year row missing ${taxYear}/${status}/${mode}`);
        assert.equal(pyRes.invariants.length, 0, `IA part-year invariants ${taxYear}/${status}/${mode}`);
        const apportionedTax = lineAmount(pyRow.lines, "Tax") ?? 0;
        const expectedPySurtax = expectedSurtaxCents(apportionedTax, 60_000n, 10_000n, mode);
        assert.equal(pyRow.localTaxCents, expectedPySurtax, `IA PY localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(pyRow.lines, "19"), expectedPySurtax, `IA PY line 19 ${taxYear}/${status}/${mode}`);
        assert.equal(pyRow.totalTaxCents, apportionedTax + expectedPySurtax, `IA PY totalTaxCents ${taxYear}/${status}/${mode}`);
        checks++;

        const nrRes = calculateReturn({
          ...baseDraft,
          iaSchoolDistrictSurtaxRate: 0.06,
          partYearStates: [{ state: "IA", residency: "nonresident", apportionmentRatio: 0.5 }],
        });
        const nrRow = nrRes.stateReturns?.find((row) => row.code === "IA");
        assert.ok(nrRow, `IA nonresident row missing ${taxYear}/${status}/${mode}`);
        assert.equal(nrRow.localTaxCents, 0, `IA NR localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(nrRow.lines, "19"), undefined, `IA NR no line 19 ${taxYear}/${status}/${mode}`);
        checks++;

        const ostcFullYear = calculateReturn({
          taxYear,
          ...filing,
          state: "IA",
          roundingMode: mode,
          iaSchoolDistrictSurtaxRate: 0.1,
          iaEmsSurtaxRate: 0.01,
          w2s: [
            {
              id: "w-ia",
              owner: "primary",
              employer: "IA Co",
              box1WagesCents: 6_000_049,
              box2FedWithheldCents: 0,
              state: "IA",
              box17StateWithheldCents: 300_000,
            },
            {
              id: "w-ne",
              owner: "primary",
              employer: "NE Co",
              box1WagesCents: 4_000_051,
              box2FedWithheldCents: 0,
              state: "NE",
              box17StateWithheldCents: 200_000,
            },
          ],
          partYearStates: [
            { state: "IA", residency: "full_year" },
            { state: "NE", residency: "nonresident", stateSourceIncomeCents: 4_000_051 },
          ],
        });
        assert.equal(ostcFullYear.invariants.length, 0, `IA full-year OSTC invariants ${taxYear}/${status}/${mode}`);
        const iaOstcRow = ostcFullYear.stateReturns?.find((row) => row.code === "IA");
        assert.ok(iaOstcRow, `IA full-year OSTC row missing ${taxYear}/${status}/${mode}`);
        const ostcCents = iaOstcRow.otherStateTaxCreditCents ?? 0;
        assert.ok(ostcCents > 0, `IA full-year OSTC expected > 0 ${taxYear}/${status}/${mode}`);
        const fyBaseBeforeOstc = Math.max(
          0,
          (lineAmount(iaOstcRow.lines, "4") ?? 0) - (lineAmount(iaOstcRow.lines, "4a") ?? 0),
        );
        const fyPostOstcBase = Math.max(0, fyBaseBeforeOstc - ostcCents);
        const expectedFyPostOstcSurtax = expectedSurtaxCents(fyPostOstcBase, 100_000n, 10_000n, mode);
        assert.equal(iaOstcRow.localTaxCents, expectedFyPostOstcSurtax, `IA full-year post-OSTC localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(iaOstcRow.lines, "19"), expectedFyPostOstcSurtax, `IA full-year post-OSTC line 19 ${taxYear}/${status}/${mode}`);
        assert.equal(iaOstcRow.totalTaxCents, fyPostOstcBase + expectedFyPostOstcSurtax, `IA full-year post-OSTC totalTaxCents ${taxYear}/${status}/${mode}`);
        checks++;

        const ostcPartYear = calculateReturn({
          taxYear,
          ...filing,
          state: "IA",
          roundingMode: mode,
          iaSchoolDistrictSurtaxRate: 0.08,
          w2s: [
            {
              id: "w-ia",
              owner: "primary",
              employer: "IA Co",
              box1WagesCents: 6_000_049,
              box2FedWithheldCents: 0,
              state: "IA",
              box17StateWithheldCents: 300_000,
            },
            {
              id: "w-ne",
              owner: "primary",
              employer: "NE Co",
              box1WagesCents: 4_000_051,
              box2FedWithheldCents: 0,
              state: "NE",
              box17StateWithheldCents: 200_000,
            },
          ],
          partYearStates: [
            { state: "IA", residency: "part_year", apportionmentRatio: 0.7 },
            { state: "NE", residency: "nonresident", stateSourceIncomeCents: 4_000_051 },
          ],
        });
        assert.equal(ostcPartYear.invariants.length, 0, `IA part-year OSTC invariants ${taxYear}/${status}/${mode}`);
        const iaPyOstcRow = ostcPartYear.stateReturns?.find((row) => row.code === "IA");
        assert.ok(iaPyOstcRow, `IA part-year OSTC row missing ${taxYear}/${status}/${mode}`);
        const pyOstcCents = iaPyOstcRow.otherStateTaxCreditCents ?? 0;
        assert.ok(pyOstcCents > 0, `IA part-year OSTC expected > 0 ${taxYear}/${status}/${mode}`);
        const pyBaseBeforeOstc = lineAmount(iaPyOstcRow.lines, "Tax") ?? 0;
        const pyPostOstcBase = Math.max(0, pyBaseBeforeOstc - pyOstcCents);
        const expectedPyPostOstcSurtax = expectedSurtaxCents(pyPostOstcBase, 80_000n, 0n, mode);
        assert.equal(iaPyOstcRow.localTaxCents, expectedPyPostOstcSurtax, `IA part-year post-OSTC localTaxCents ${taxYear}/${status}/${mode}`);
        assert.equal(lineAmount(iaPyOstcRow.lines, "19"), expectedPyPostOstcSurtax, `IA part-year post-OSTC line 19 ${taxYear}/${status}/${mode}`);
        assert.equal(iaPyOstcRow.totalTaxCents, pyPostOstcBase + expectedPyPostOstcSurtax, `IA part-year post-OSTC totalTaxCents ${taxYear}/${status}/${mode}`);
        checks++;
      }
    }
  }

  return checks;
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyIowaLocalSurtaxOracle();
  console.log(`Checked ${checks} Iowa local surtax oracle cases`);
  console.log("RESULT ok");
}
