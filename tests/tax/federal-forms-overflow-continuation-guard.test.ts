import { describe, expect, it } from "vitest";
import { mapScheduleCFields, scheduleCTriggered } from "../../src/export/federal/f1040sc-fields.js";
import { mapForm4137Fields } from "../../src/export/federal/f4137-fields.js";
import { mapForm4562Fields } from "../../src/export/federal/f4562-fields.js";
import { mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { mapForm8919Fields } from "../../src/export/federal/f8919-fields.js";
import { mapForm8995Fields } from "../../src/export/federal/f8995-fields.js";
import type { SupportingIrsFormKey } from "../../src/export/federal/supporting-forms.js";
import type { SupportingFormFields } from "../../src/export/federal/supporting-kit.js";
import { ExportReconciliationError, type FormFieldValues, reconcileOfficialPdfFields } from "../../src/export/index.js";
import { type RoundingMode, type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";

type Mapper = (input: TaxReturnInput, result: TaxCalculationResult) => SupportingFormFields;

interface OverflowCase {
  key: SupportingIrsFormKey;
  map: Mapper;
  overrides: Partial<TaxReturnInputDraft>;
  statements: number;
}

const realAsset = (month: number) => ({
  description: `Rental ${month}`,
  activity: "scheduleE" as const,
  costBasisCents: 100_000_37,
  recoveryPeriodYears: 27.5 as const,
  placedInServiceDate: `2025-${String(month).padStart(2, "0")}-15`,
});

const CASES: readonly OverflowCase[] = [
  {
    key: "f8582",
    map: mapForm8582Fields,
    statements: 1,
    overrides: {
      passiveActivities: Array.from({ length: 7 }, (_, idx) => ({
        id: `p${idx + 1}`,
        name: `Property ${idx + 1}`,
        currentIncomeOrLossCents: -3_000_49,
        priorSuspendedLossCents: 0,
        activeRentalParticipation: true,
      })),
    },
  },
  {
    key: "f4137",
    map: mapForm4137Fields,
    statements: 1,
    overrides: {
      form4137: {
        employers: Array.from({ length: 7 }, (_, idx) => ({
          employerName: `Cafe ${idx + 1}`,
          owner: "primary" as const,
          cashTipsReceivedCents: 1_000_51,
          tipsReportedToEmployerCents: 100_49,
        })),
      },
    },
  },
  {
    key: "f8919",
    map: mapForm8919Fields,
    statements: 1,
    overrides: {
      form8919: {
        employers: Array.from({ length: 7 }, (_, idx) => ({
          employerName: `Firm ${idx + 1}`,
          owner: "primary" as const,
          reasonCode: "G" as const,
          totalWagesCents: 1_000_51,
        })),
      },
    },
  },
  {
    key: "f8995",
    map: mapForm8995Fields,
    statements: 1,
    overrides: {
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 8_000_00 }],
      qbiTrades: Array.from({ length: 7 }, (_, idx) => ({
        id: `t${idx + 1}`,
        name: `Trade ${idx + 1}`,
        qbiCents: 4_000_51,
        w2WagesCents: 0,
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      })),
    },
  },
  {
    key: "f4562",
    map: mapForm4562Fields,
    statements: 2,
    overrides: {
      scheduleCNetProfitCents: 200_000_00,
      form4562: {
        assets: [
          ...[1, 2, 3].map((n) => ({
            description: `Asset ${n}`,
            activity: "scheduleC" as const,
            costBasisCents: 10_000_51,
            recoveryPeriodYears: 5 as const,
            placedInServiceYear: 2025,
            section179ElectedCents: 5_000_51,
          })),
          realAsset(2),
          realAsset(5),
          realAsset(9),
        ],
      },
    },
  },
];

function build(overrides: Partial<TaxReturnInputDraft>, roundingMode: RoundingMode) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 160_000_00, box2FedWithheldCents: 30_000_00 }],
    ...overrides,
  });
  return { input, result: calculateReturn(input) };
}

function withoutContinuations(values: FormFieldValues, keep: number): FormFieldValues {
  return { ...values, continuations: (values.continuations ?? []).slice(0, keep) };
}

describe("overflow summary rows must be backed by a continuation statement", () => {
  for (const mode of ["cents", "wholeDollar"] as const) {
    for (const testCase of CASES) {
      it(`${testCase.key} (${mode}) rejects every dropped continuation statement`, () => {
        const { input, result } = build(testCase.overrides, mode);
        const mapped = testCase.map(input, result);
        const forms = (key: SupportingIrsFormKey, copy: FormFieldValues) =>
          scheduleCTriggered(input, result) ? { [key]: [copy], f1040sc: [mapScheduleCFields(input, result)] } : { [key]: [copy] };
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.continuations?.length).toBe(testCase.statements);
        reconcileOfficialPdfFields(input, result, { supportingForms: forms(testCase.key, mapped) });
        for (let keep = 0; keep < testCase.statements; keep++) {
          const dropped = withoutContinuations(mapped, keep);
          expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: forms(testCase.key, dropped) })).toThrow(
            ExportReconciliationError,
          );
        }
        const lastDropped = { ...mapped, continuations: (mapped.continuations ?? []).slice(1) };
        if (testCase.statements > 1) {
          expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: forms(testCase.key, lastDropped) })).toThrow(
            ExportReconciliationError,
          );
        }
      });
    }
  }
});
