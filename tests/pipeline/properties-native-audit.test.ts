import * as fc from "fast-check";
import { expect, it, vi } from "vitest";
import { NativePageExtractionSchema, nativeReturnBudget, normalizePageToCents, resolveNativePdfModels } from "../../src/ai/index.js";
import { rereadCrossfootPages } from "../../src/pipeline/crossfoot-repair.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
import { assembleEducationHealth } from "../../src/pipeline/native-pdf/native-education-health.js";
import { mapNativeScheduleK1s, scheduleK1Details } from "../../src/pipeline/native-pdf/native-schedule-k1.js";
import { assemble1099Cs, assemble1099Ltcs } from "../../src/pipeline/special-forms-assembly.js";
import type { PageStageResult } from "../../src/pipeline/types.js";

function page(raw: Record<string, unknown>) {
  return normalizePageToCents(NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...raw })).page;
}

it("uses the household state and never infers eligibility from payment size", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 1000000 }), (amount) => {
      const annual = { enrollmentPremiumsCents: amount, slcspCents: amount, aptcCents: 0 };
      for (const [state, region] of [
        ["AK", "alaska"],
        ["HI", "hawaii"],
        ["NC", "contiguous"],
      ] as const) {
        expect(assembleEducationHealth([{ form1098Ts: [], form1095As: [{ months: [], annual }] }], "single", state).form8962?.region).toBe(
          region,
        );
      }
      expect(
        assemble1099Cs([
          {
            creditor: "Bank",
            box2AmountOfDebtDischargedCents: amount,
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: false,
            box7FairMarketValueOfPropertyCents: 0,
          },
        ]).form982,
      ).toMatchObject({ insolvency: false, title11Bankruptcy: false });
      expect(
        assemble1099Ltcs([
          {
            payer: "Plan",
            box1GrossLtcBenefitsCents: amount,
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: false,
            box3ReimbursedAmount: false,
            box4QualifiedContract: false,
            box5ChronicallyIll: false,
            box5TerminallyIll: false,
          },
        ]).acceleratedDeathBenefits,
      ).toMatchObject({ illnessStatus: "none", qualifiedLtcPaymentsCents: 0, isPerDiem: false, viaticalSettlementProviderLicensed: false });
    }),
  );
});

it("preserves sale ownership and separates entity and account identifiers", () => {
  fc.assert(
    fc.property(fc.constantFrom("primary", "spouse", "joint"), fc.integer({ min: 1, max: 9999 }), (ownerHint, n) => {
      const native = page({
        capitalLots: [
          { source: "1099-b", ownerHint, term: "short", covered: true, description: "Shares", proceeds: String(n), basis: "1" },
        ],
        scheduleK1s: [{ k1Form: "1065", ein: "00-0000000", k1Interest: String(n) }],
      });
      expect(reconcileNativeBrokerSales([{ pageIndex: 0, page: native }], 0).kept[0]?.lot.owner).toBe(ownerHint);
      const detail = scheduleK1Details(mapNativeScheduleK1s(native)).scheduleK1s[0];
      expect(detail?.ein).toBe("00-0000000");
      expect(detail?.accountLast4).toBeUndefined();
    }),
  );
});

it("reads runtime model overrides while respecting explicitly supplied environments", () => {
  try {
    for (const [key, role] of [
      ["EXTRACTOR_A", "extractorA"],
      ["EXTRACTOR_B", "extractorB"],
      ["TRIAGE", "triage"],
      ["ESCALATION", "escalation"],
    ] as const) {
      vi.stubEnv(`TAXHARNESS_${key}_MODEL`, "test/override");
      expect(resolveNativePdfModels()[role]).toBe("test/override");
      expect(resolveNativePdfModels({})[role]).not.toBe("test/override");
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([0, 1])("reports blocked crossfoot verification with budget %i", async (budget) => {
  const item = {
    filename: "test.pdf",
    pageIndex: 0,
    documentIndex: 0,
    page: "",
    isPdf: true,
    nativePdf: {
      pageCount: 1,
      pageUrl: async () => {
        throw Error("unexpected read");
      },
    },
  };
  const result: PageStageResult = {
    pageIdentity: "synthetic-0",
    audit: {
      filename: "test.pdf",
      pageIndex: 0,
      outcome: "nothing_to_import",
      triage: { formType: "tax_data", formTypeConfidence: 1, route: "extract", model: "deterministic", costUsd: 0 },
      skippedAsNoise: false,
      modelUsed: "deterministic",
      escalated: false,
      recordsExtracted: 0,
      totalCostUsd: 0,
      telemetry: [],
    },
    telemetry: [],
    disagreements: [],
    importWarnings: [],
    unsupportedForms: [],
    records: null,
    nativePage: page({ w2s: [{ box1Wages: "1", box2FedWithheld: "5" }] }),
    pagesNeedingReview: 0,
    costUsd: 0,
    extractedPage: null,
  };
  await rereadCrossfootPages(
    [item],
    new Map([[item, result]]),
    {
      decisionsConfig: { apiKey: "" },
      extractorConfig: { apiKey: "" },
      beforeModelRepair: async () => {
        throw Error("blocked");
      },
    },
    nativeReturnBudget(budget),
    2025,
  );
  expect(result.audit.needsHumanReview).toBe(true);
  expect(result.importWarnings[0]?.message).toContain(budget ? "spend check" : "budget");
});
