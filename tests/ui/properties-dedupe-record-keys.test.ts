import { describe, expect, it } from "vitest";
import {
  dedupeExtractedRecords,
  form1099DivDedupKey,
  form1099GDedupKey,
  form1099IntDedupKey,
  form1099KDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099RDedupKey,
  formW2GDedupKey,
  w2DedupKey,
} from "../../src/pipeline/dedupe.js";
import { mergeDraftBatch, RECORD_KEYS } from "../../src/pipeline/return-merge.js";
import {
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  FormW2GSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

describe("property: dedupe keys preserve owner, state, and Box 12 order invariance", () => {
  it("preserves identical primary and spouse $7,000 Vanguard Roth conversion 1099-Rs", () => {
    const primary = Form1099RSchema.parse({
      id: "r-primary",
      owner: "primary",
      payer: "Vanguard",
      box1GrossDistributionCents: 700_000,
      box2aTaxableAmountCents: 700_000,
      box4FedWithheldCents: 0,
      box7DistributionCode: "2",
      iraSepSimple: true,
      isRothConversion: true,
    });
    const spouse = Form1099RSchema.parse({ ...primary, id: "r-spouse", owner: "spouse" });
    const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Rs: [primary, spouse] });
    expect(deduped.form1099Rs).toHaveLength(2);
    expect(deduped.duplicatesDropped).toBe(0);
    expect(RECORD_KEYS.form1099Rs(primary)).not.toBe(RECORD_KEYS.form1099Rs(spouse));
  });

  it("distinguishes 1099-R, 1099-NEC, and 1099-MISC by state and stateWithheldCents", () => {
    runProperty({
      name: "1099-dedupe-distinguishes-state-and-withholding",
      runs: 40,
      baseSeed: 0x1099_0006,
      generate: (rng) => ({
        grossCents: rng.int(500, 50_000) * 100,
        stateA: rng.pick(["CA", "NY", "NJ"] as const),
        stateB: rng.pick(["TX", "VA", "IL"] as const),
        withheldA: rng.int(100, 5_000) * 100,
        withheldB: rng.int(5_100, 10_000) * 100,
      }),
      check: (c) => {
        const rA = Form1099RSchema.parse({
          id: "r1",
          payer: "Fidelity",
          box1GrossDistributionCents: c.grossCents,
          box2aTaxableAmountCents: c.grossCents,
          box7DistributionCode: "7",
          state: c.stateA,
          stateWithheldCents: c.withheldA,
        });
        const rB = Form1099RSchema.parse({ ...rA, id: "r2", state: c.stateB });
        const rC = Form1099RSchema.parse({ ...rA, id: "r3", stateWithheldCents: c.withheldB });
        expect(form1099RDedupKey(rA)).not.toBe(form1099RDedupKey(rB));
        expect(form1099RDedupKey(rA)).not.toBe(form1099RDedupKey(rC));

        const necA = Form1099NecSchema.parse({
          id: "n1",
          payer: "Client LLC",
          box1NonemployeeCompensationCents: c.grossCents,
          state: c.stateA,
          stateWithheldCents: c.withheldA,
        });
        const necB = Form1099NecSchema.parse({ ...necA, id: "n2", state: c.stateB });
        const necC = Form1099NecSchema.parse({ ...necA, id: "n3", stateWithheldCents: c.withheldB });
        expect(form1099NecDedupKey(necA)).not.toBe(form1099NecDedupKey(necB));
        expect(form1099NecDedupKey(necA)).not.toBe(form1099NecDedupKey(necC));
        expect(RECORD_KEYS.form1099Necs(necA)).toBe(form1099NecDedupKey(necA));

        const miscA = Form1099MiscSchema.parse({
          id: "m1",
          payer: "Studio Inc",
          box3OtherIncomeCents: c.grossCents,
          state: c.stateA,
          stateWithheldCents: c.withheldA,
        });
        const miscB = Form1099MiscSchema.parse({ ...miscA, id: "m2", state: c.stateB });
        const miscC = Form1099MiscSchema.parse({ ...miscA, id: "m3", stateWithheldCents: c.withheldB });
        expect(form1099MiscDedupKey(miscA)).not.toBe(form1099MiscDedupKey(miscB));
        expect(form1099MiscDedupKey(miscA)).not.toBe(form1099MiscDedupKey(miscC));
        expect(RECORD_KEYS.form1099Miscs(miscA)).toBe(form1099MiscDedupKey(miscA));
      },
    });
  });

  it("resolves omitted SE-taxable 1099-MISC ownership against the effective Schedule C owner", () => {
    const explicitPrimary = Form1099MiscSchema.parse({
      id: "m-primary",
      owner: "primary",
      payer: "Studio Inc",
      box3OtherIncomeCents: 1_000_000,
      subjectToSeTax: true,
    });
    const omitted = Form1099MiscSchema.parse({
      id: "m-omitted",
      payer: "Studio Inc",
      box3OtherIncomeCents: 1_000_000,
      subjectToSeTax: true,
    });

    const dedupedPrimary = dedupeExtractedRecords({
      w2s: [],
      form1099Ints: [],
      form1099Divs: [],
      form1099Miscs: [explicitPrimary, omitted],
      scheduleCOwner: "primary",
    });
    expect(dedupedPrimary.form1099Miscs).toHaveLength(1);
    expect(dedupedPrimary.duplicatesDropped).toBe(1);

    const dedupedSpouse = dedupeExtractedRecords({
      w2s: [],
      form1099Ints: [],
      form1099Divs: [],
      form1099Miscs: [explicitPrimary, omitted],
      scheduleCOwner: "spouse",
    });
    expect(dedupedSpouse.form1099Miscs).toHaveLength(2);
    expect(dedupedSpouse.duplicatesDropped).toBe(0);
  });

  it("canonicalizes W-2 Box 12 entry order so permutations dedupe to one W-2", () => {
    runProperty({
      name: "w2-box12-order-invariance",
      runs: 50,
      baseSeed: 0x0b12_0006,
      generate: (rng) => ({
        wagesCents: rng.int(20_000, 200_000) * 100,
        entries: [
          { code: "D", amountCents: rng.int(100, 20_000) * 100 },
          { code: "W", amountCents: rng.int(100, 4_000) * 100 },
          { code: "DD", amountCents: rng.int(100, 15_000) * 100 },
        ],
      }),
      check: (c) => {
        const w1 = W2Schema.parse({
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: c.wagesCents,
          box2FedWithheldCents: 0,
          box12: c.entries,
          state: "CA",
        });
        const w2 = W2Schema.parse({ ...w1, id: "w2", box12: [...c.entries].reverse() });
        expect(w2DedupKey(w1)).toBe(w2DedupKey(w2));
        expect(RECORD_KEYS.w2s(w1)).toBe(RECORD_KEYS.w2s(w2));
        const deduped = dedupeExtractedRecords({ w2s: [w1, w2], form1099Ints: [], form1099Divs: [] });
        expect(deduped.w2s).toHaveLength(1);
        expect(deduped.duplicatesDropped).toBe(1);
      },
    });
  });

  it("distinguishes W-2 additionalStates, box19LocalWithheldCents, and unallocatedLocalWithheldCents while preserving order invariance", () => {
    runProperty({
      name: "w2-state-local-dedup-key",
      runs: 50,
      baseSeed: 0x5732_0001,
      generate: (rng) => ({
        wages: rng.int(40_000, 250_000) * 100,
        fedWithheld: rng.int(5_000, 40_000) * 100,
        nyWithheld: rng.int(1_000, 10_000) * 100,
        njWithheld: rng.int(500, 5_000) * 100,
        paWithheld: rng.int(300, 4_000) * 100,
        localWithheld: rng.int(100, 3_000) * 100,
        unallocatedLocal: rng.int(100, 3_000) * 100,
      }),
      check: (c) => {
        const base = W2Schema.parse({
          id: "w-base",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: c.wages,
          box2FedWithheldCents: c.fedWithheld,
          state: "NY",
          box16StateWagesCents: c.wages,
          box17StateWithheldCents: c.nyWithheld,
        });
        const withExtra = W2Schema.parse({
          ...base,
          id: "w-extra",
          additionalStates: [
            { state: "NJ", withheldCents: c.njWithheld, incomeCents: 2_000_000 },
            { state: "PA", withheldCents: c.paWithheld },
          ],
        });
        const reorderedExtra = W2Schema.parse({
          ...base,
          id: "w-extra-reordered",
          additionalStates: [
            { state: " pa ", withheldCents: c.paWithheld },
            { state: "nj", withheldCents: c.njWithheld, incomeCents: 2_000_000 },
          ],
        });
        const withBox19Local = W2Schema.parse({ ...base, id: "w-local", box19LocalWithheldCents: c.localWithheld });
        const withUnallocated = W2Schema.parse({ ...base, id: "w-unalloc", unallocatedLocalWithheldCents: c.unallocatedLocal });

        expect(w2DedupKey(base)).not.toBe(w2DedupKey(withExtra));
        expect(w2DedupKey(base)).not.toBe(w2DedupKey(withBox19Local));
        expect(w2DedupKey(base)).not.toBe(w2DedupKey(withUnallocated));
        expect(w2DedupKey(withBox19Local)).not.toBe(w2DedupKey(withUnallocated));
        expect(w2DedupKey(withExtra)).toBe(w2DedupKey(reorderedExtra));
        expect(RECORD_KEYS.w2s(withExtra)).toBe(w2DedupKey(withExtra));
        expect(RECORD_KEYS.w2s(withExtra)).toBe(RECORD_KEYS.w2s(reorderedExtra));

        const collapsed = dedupeExtractedRecords({ w2s: [withExtra, reorderedExtra], form1099Ints: [], form1099Divs: [] });
        expect(collapsed.w2s).toHaveLength(1);
        expect(collapsed.duplicatesDropped).toBe(1);
      },
    });
  });

  it("distinguishes additionalStates and ignores entry order/casing across all 8 information-return forms", () => {
    runProperty({
      name: "info-returns-additional-states-dedup-keys",
      runs: 40,
      baseSeed: 0x1099_00a5,
      generate: (rng) => ({
        amount: rng.int(1_000, 50_000) * 100,
        njWithheld: rng.int(100, 3_000) * 100,
        paWithheld: rng.int(100, 3_000) * 100,
        njIncome: rng.int(500, 20_000) * 100,
      }),
      check: (c) => {
        const rowsA = [
          { state: "NJ", withheldCents: c.njWithheld, incomeCents: c.njIncome },
          { state: "PA", withheldCents: c.paWithheld },
        ];
        const rowsB = [
          { state: " pa ", withheldCents: c.paWithheld },
          { state: "nj", withheldCents: c.njWithheld, incomeCents: c.njIncome },
        ];
        const rowsDiff = [{ state: "NJ", withheldCents: c.njWithheld + 100, incomeCents: c.njIncome }];

        const cases = [
          {
            key: form1099IntDedupKey,
            recordKey: RECORD_KEYS.form1099Ints,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099IntSchema.parse({
                id,
                payer: "Bank",
                box1InterestCents: c.amount,
                state: "NY",
                box17StateWithholdingCents: 500,
                additionalStates,
              }),
          },
          {
            key: form1099DivDedupKey,
            recordKey: RECORD_KEYS.form1099Divs,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099DivSchema.parse({
                id,
                payer: "Broker",
                box1aOrdinaryDividendsCents: c.amount,
                state: "NY",
                box16StateWithholdingCents: 500,
                additionalStates,
              }),
          },
          {
            key: form1099RDedupKey,
            recordKey: RECORD_KEYS.form1099Rs,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099RSchema.parse({
                id,
                payer: "Plan",
                box1GrossDistributionCents: c.amount,
                box7DistributionCode: "7",
                state: "NY",
                stateWithheldCents: 500,
                additionalStates,
              }),
          },
          {
            key: form1099NecDedupKey,
            recordKey: RECORD_KEYS.form1099Necs,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099NecSchema.parse({
                id,
                payer: "Client",
                box1NonemployeeCompensationCents: c.amount,
                state: "NY",
                stateWithheldCents: 500,
                additionalStates,
              }),
          },
          {
            key: form1099MiscDedupKey,
            recordKey: RECORD_KEYS.form1099Miscs,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099MiscSchema.parse({
                id,
                payer: "Studio",
                box3OtherIncomeCents: c.amount,
                state: "NY",
                stateWithheldCents: 500,
                additionalStates,
              }),
          },
          {
            key: form1099GDedupKey,
            recordKey: RECORD_KEYS.form1099Gs,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099GSchema.parse({
                id,
                payerName: "State Agency",
                box1UnemploymentCents: c.amount,
                state: "NY",
                box11StateWithholdingCents: 500,
                additionalStates,
              }),
          },
          {
            key: form1099KDedupKey,
            recordKey: RECORD_KEYS.form1099Ks,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              Form1099KSchema.parse({
                id,
                payerName: "Marketplace",
                box1aGrossAmountCents: c.amount,
                state: "NY",
                box8StateWithholdingCents: 500,
                additionalStates,
              }),
          },
          {
            key: formW2GDedupKey,
            recordKey: RECORD_KEYS.formW2Gs,
            mk: (id: string, additionalStates?: typeof rowsA) =>
              FormW2GSchema.parse({
                id,
                payerName: "Casino",
                box1GrossWinningsCents: c.amount,
                state: "NY",
                box15StateWithholdingCents: 500,
                additionalStates,
              }),
          },
        ] as const;

        for (const item of cases) {
          const base = item.mk("a");
          const withA = item.mk("b", rowsA);
          const withB = item.mk("c", rowsB);
          const withDiff = item.mk("d", rowsDiff);
          expect(item.key(base as never)).not.toBe(item.key(withA as never));
          expect(item.key(withA as never)).not.toBe(item.key(withDiff as never));
          expect(item.key(withA as never)).toBe(item.key(withB as never));
          expect(item.recordKey(withA)).toBe(item.key(withA as never));
          expect(item.recordKey(withA)).toBe(item.recordKey(withB));
        }
      },
    });
  });

  it("distinguishes every tax-affecting Form 1099-R field in form1099RDedupKey and preserves both records through dedupeExtractedRecords", () => {
    runProperty({
      name: "form1099r-all-tax-affecting-fields-distinct",
      runs: 30,
      baseSeed: 0x1099_5329,
      generate: (rng) => ({
        grossCents: rng.int(1_000, 80_000) * 100,
        yearsOfService: rng.int(1, 35),
        healthPremiumsCents: rng.int(100, 3_000) * 100,
        homebuyerCents: rng.int(100, 10_000) * 100,
        childCount: rng.int(1, 4),
        priorDisasterCents: rng.int(100, 20_000) * 100,
        vestedBalanceCents: rng.int(5_000, 100_000) * 100,
        ltcPremiumsCents: rng.int(100, 2_500) * 100,
        exceptionCode: rng.pick(["01", "02", "06", "09", "11", "19", "20", "21", "22", "23", "24"] as const),
        disasterId: `DR-${rng.int(4000, 4999)}`,
      }),
      check: (c) => {
        const base = Form1099RSchema.parse({
          id: "r-base",
          payer: "Fidelity",
          owner: "primary",
          box1GrossDistributionCents: c.grossCents,
          box2aTaxableAmountCents: c.grossCents,
          box4FedWithheldCents: 0,
          box7DistributionCode: "1",
        });

        const mutations: Record<string, unknown>[] = [
          { earlyDistributionException: true },
          { earlyDistributionExceptionCode: c.exceptionCode },
          { isPublicSafetyEmployee: true },
          { isPublicSafetyEmployee: false },
          { publicSafetyYearsOfService: c.yearsOfService },
          { retiredPublicSafetyOfficer: true },
          { publicSafetyHealthInsurancePremiumsCents: c.healthPremiumsCents },
          { priorHomebuyerExclusionUsedCents: c.homebuyerCents },
          { birthOrAdoptionChildCount: c.childCount },
          { qualifiedDisasterRecoveryDistribution: true },
          { disasterId: c.disasterId },
          { priorDisasterExclusionUsedCents: c.priorDisasterCents },
          { electOutOfThreeYearDisasterSpread: true },
          { vestedPlanBalanceCents: c.vestedBalanceCents },
          { longTermCarePremiumsPaidCents: c.ltcPremiumsCents },
          { recipientUnderAge59Half: true },
          { recipientUnderAge59Half: false },
          { disabilityBeforeMinimumRetirementAge: true },
          { disabilityBeforeMinimumRetirementAge: false },
        ];

        for (const [idx, patch] of mutations.entries()) {
          const variant = Form1099RSchema.parse({ ...base, id: `r-var-${idx}`, ...patch });
          expect(form1099RDedupKey(base)).not.toBe(form1099RDedupKey(variant));
          expect(RECORD_KEYS.form1099Rs(base)).toBe(form1099RDedupKey(base));
          expect(RECORD_KEYS.form1099Rs(variant)).toBe(form1099RDedupKey(variant));
          const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Rs: [base, variant] });
          expect(deduped.form1099Rs).toHaveLength(2);
          expect(deduped.duplicatesDropped).toBe(0);
        }

        const federalOnly = Form1099RSchema.parse({
          ...base,
          id: "r-fed-only",
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: c.disasterId,
        });
        const stateCopy = Form1099RSchema.parse({ ...federalOnly, id: "r-state-copy", state: "CA", stateWithheldCents: 25_000 });
        const sameDoc = new WeakMap<object, string>([
          [federalOnly, "doc-1"],
          [stateCopy, "doc-1"],
        ]);
        const superseded = dedupeExtractedRecords(
          { w2s: [], form1099Ints: [], form1099Divs: [], form1099Rs: [federalOnly, stateCopy] },
          undefined,
          undefined,
          undefined,
          sameDoc,
        );
        expect(superseded.form1099Rs).toHaveLength(1);
        expect(superseded.form1099Rs[0]?.state).toBe("CA");
        expect(superseded.duplicatesDropped).toBe(1);
      },
    });
  });

  it("distinguishes W-2 overtime, RRTA, and Box 1 dependent-care fields while collapsing undefined with zero", () => {
    const mergeW2s = (taxYear: 2025 | 2026, a: ReturnType<typeof W2Schema.parse>, b: ReturnType<typeof W2Schema.parse>) =>
      mergeDraftBatch(
        { taxInput: { taxYear, w2s: [a] }, audit: [], importWarnings: [], totalCostUsd: 0 },
        { taxInput: { taxYear, w2s: [b] } },
      );
    runProperty({
      name: "w2-overtime-rrta-depcare-dedup-keys",
      runs: 30,
      baseSeed: 0x0002_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        wagesCents: rng.int(40_000, 180_000) * 100,
        fedWithheldCents: rng.int(4_000, 30_000) * 100,
        overtimeCents: rng.int(100, 12_000) * 100,
        rrtaCompCents: rng.int(1_000, 50_000) * 100,
        rrtaTaxCents: rng.int(100, 5_000) * 100,
        rrtaAddMedCents: rng.int(100, 3_000) * 100,
        depCareBox1Cents: rng.int(100, 5_000) * 100,
      }),
      check: (c) => {
        const base = W2Schema.parse({
          id: "w-base",
          owner: "primary",
          employer: "Railroad & Co",
          box1WagesCents: c.wagesCents,
          box2FedWithheldCents: c.fedWithheldCents,
          state: "AL",
          box16StateWagesCents: c.wagesCents,
          box17StateWithheldCents: 200_000,
        });
        const zeroVariant = W2Schema.parse({
          ...base,
          id: "w-zero",
          qualifiedOvertimeCents: 0,
          rrtaCompensationCents: 0,
          rrtaTier1TaxCents: 0,
          rrtaAdditionalMedicareWithheldCents: 0,
          dependentCareBenefitsIncludedInBox1Cents: 0,
        });
        expect(w2DedupKey(base)).toBe(w2DedupKey(zeroVariant));
        expect(RECORD_KEYS.w2s(base)).toBe(RECORD_KEYS.w2s(zeroVariant));
        expect(dedupeExtractedRecords({ w2s: [base, zeroVariant], form1099Ints: [], form1099Divs: [] }).w2s).toHaveLength(1);
        expect(mergeW2s(c.taxYear, base, zeroVariant).taxInput.w2s).toHaveLength(1);

        const patches = [
          { qualifiedOvertimeCents: c.overtimeCents },
          { rrtaCompensationCents: c.rrtaCompCents },
          { rrtaTier1TaxCents: c.rrtaTaxCents },
          { rrtaAdditionalMedicareWithheldCents: c.rrtaAddMedCents },
          { dependentCareBenefitsIncludedInBox1Cents: c.depCareBox1Cents },
        ] as const;
        for (const [idx, patch] of patches.entries()) {
          const variant = W2Schema.parse({ ...base, id: `w-var-${idx}`, ...patch });
          expect(w2DedupKey(base)).not.toBe(w2DedupKey(variant));
          expect(RECORD_KEYS.w2s(base)).toBe(w2DedupKey(base));
          expect(RECORD_KEYS.w2s(variant)).toBe(w2DedupKey(variant));
          expect(dedupeExtractedRecords({ w2s: [base, variant], form1099Ints: [], form1099Divs: [] }).w2s).toHaveLength(2);
          expect(mergeW2s(c.taxYear, base, variant).taxInput.w2s).toHaveLength(2);
        }
      },
    });
  });

  it("distinguishes 1099-INT bondIssuerState and 1099-DIV state-exemption fields while preserving casing and undefined-vs-zero semantics", () => {
    runProperty({
      name: "1099-int-div-state-exemption-dedup-keys",
      runs: 30,
      baseSeed: 0x1099_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        exemptCents: rng.int(500, 25_000) * 100,
        ordDivCents: rng.int(1_000, 40_000) * 100,
        inStateCents: rng.int(100, 10_000) * 100,
        territoryCents: rng.int(100, 10_000) * 100,
        muniPct: rng.int(1, 100),
        treasuryPct: rng.int(1, 100),
        issuerA: rng.pick(["CA", "NY", "NJ"] as const),
        issuerB: rng.pick(["TX", "IL", "MN"] as const),
      }),
      check: (c) => {
        const intBase = Form1099IntSchema.parse({
          id: "i-base",
          payer: "Muni Bank",
          box1InterestCents: 0,
          box8TaxExemptInterestCents: c.exemptCents,
          bondIssuerState: c.issuerA,
        });
        const intOther = Form1099IntSchema.parse({ ...intBase, id: "i-other", bondIssuerState: c.issuerB });
        const intOmitted = Form1099IntSchema.parse({ ...intBase, id: "i-none", bondIssuerState: undefined });
        const intLowerPadded = { ...intBase, id: "i-case", bondIssuerState: ` ${c.issuerA.toLowerCase()} ` };
        expect(form1099IntDedupKey(intBase)).not.toBe(form1099IntDedupKey(intOther));
        expect(form1099IntDedupKey(intBase)).not.toBe(form1099IntDedupKey(intOmitted));
        expect(form1099IntDedupKey(intBase)).toBe(form1099IntDedupKey(intLowerPadded));
        expect(dedupeExtractedRecords({ w2s: [], form1099Ints: [intBase, intLowerPadded], form1099Divs: [] }).form1099Ints).toHaveLength(1);
        expect(dedupeExtractedRecords({ w2s: [], form1099Ints: [intBase, intOther], form1099Divs: [] }).form1099Ints).toHaveLength(2);
        const mergedInt = mergeDraftBatch(
          { taxInput: { taxYear: c.taxYear, form1099Ints: [intBase] }, audit: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: { taxYear: c.taxYear, form1099Ints: [intOther] } },
        );
        expect(mergedInt.taxInput.form1099Ints).toHaveLength(2);

        const divBase = Form1099DivSchema.parse({
          id: "d-base",
          payer: "Vanguard",
          box1aOrdinaryDividendsCents: c.ordDivCents,
          exemptInterestDividendsCents: c.exemptCents,
          usTreasuryDividendCents: c.ordDivCents,
        });
        const divPatches = [
          { inStateExemptInterestDividendsCents: 0 },
          { inStateExemptInterestDividendsCents: c.inStateCents },
          { usTerritoryExemptInterestDividendsCents: 0 },
          { usTerritoryExemptInterestDividendsCents: c.territoryCents },
          { inStateMuniAssetPercent: 0 },
          { inStateMuniAssetPercent: c.muniPct },
          { usTreasuryFundAssetPercent: 0 },
          { usTreasuryFundAssetPercent: c.treasuryPct },
        ] as const;
        for (const [idx, patch] of divPatches.entries()) {
          const variant = Form1099DivSchema.parse({ ...divBase, id: `d-var-${idx}`, ...patch });
          expect(form1099DivDedupKey(divBase)).not.toBe(form1099DivDedupKey(variant));
          expect(RECORD_KEYS.form1099Divs(divBase)).toBe(form1099DivDedupKey(divBase));
          expect(RECORD_KEYS.form1099Divs(variant)).toBe(form1099DivDedupKey(variant));
          expect(dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [divBase, variant] }).form1099Divs).toHaveLength(2);
          const mergedDiv = mergeDraftBatch(
            { taxInput: { taxYear: c.taxYear, form1099Divs: [divBase] }, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: { taxYear: c.taxYear, form1099Divs: [variant] } },
          );
          expect(mergedDiv.taxInput.form1099Divs).toHaveLength(2);
        }
      },
    });
  });
});
