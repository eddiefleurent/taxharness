import {
  ALL_SCANNER_CATEGORIES,
  type AstScanOptions,
  collectAstEdits,
  type DiscoveredConstant,
  type DiscoveredFunction,
  discoverTopLevelConstants,
  discoverTopLevelFunctions,
  parseSourceFile,
  type ScannerCategory,
} from "./ast-mutants.ts";

export {
  ALL_SCANNER_CATEGORIES,
  type AstEdit,
  type AstScanOptions,
  collectAstEdits,
  type DiscoveredConstant,
  type DiscoveredFunction,
  discoverTopLevelConstants,
  discoverTopLevelFunctions,
  parseSourceFile,
  type ScannerCategory,
} from "./ast-mutants.ts";

export interface MutationTarget {
  rel: string;
  slice: readonly string[];
  excludeFunctions?: Readonly<Record<string, string>>;
  excludeConstants?: Readonly<Record<string, string>>;
  disabledCategories?: readonly ScannerCategory[];
}

export interface GenerateMutantsOptions {
  excludeConstants?: Readonly<Record<string, string>>;
  categories?: ReadonlySet<ScannerCategory>;
  existingSf?: ReturnType<typeof parseSourceFile>;
}

export interface Mutant {
  id: string;
  rel: string;
  fn: string;
  line: number;
  operator: string;
  before: string;
  after: string;
  lineText: string;
  occurrence: number;
  text: string;
}

const NON_COMPUTATIONAL_WARNINGS = "non-computational advisory/warning formatter";
const RUNTIME_GUARD = "runtime input/invariant assertion helper";
const EMPTY_RECORD = "static zero-valued result object factory";
const ZOD_SCHEMA = "Zod input validation schema definition (no tax math)";

export const MUTATION_TARGETS: readonly MutationTarget[] = [
  {
    rel: "src/tax/core/schemas-info-returns.ts",
    slice: ["extraForms.form8959"],
    excludeConstants: {
      W2Schema: ZOD_SCHEMA,
      Form1099IntSchema: ZOD_SCHEMA,
      Form1099DivSchema: ZOD_SCHEMA,
      Form1099GSchema: ZOD_SCHEMA,
      Form1099KSchema: ZOD_SCHEMA,
      FormW2GSchema: ZOD_SCHEMA,
      Form1098ESchema: ZOD_SCHEMA,
      Form1098Schema: ZOD_SCHEMA,
      INFO_RETURN_INPUT_FIELDS: ZOD_SCHEMA,
      Form1099MiscSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/tapers.ts",
    slice: ["tapers", "worksheets.scheduleA"],
    excludeFunctions: {
      assertSafeInteger: RUNTIME_GUARD,
      assertBounds: RUNTIME_GUARD,
      toSafeCents: RUNTIME_GUARD,
    },
  },
  { rel: "src/tax/core/salt-limit.ts", slice: ["worksheets.scheduleA"] },
  {
    rel: "src/tax/core/printed-tariff.ts",
    slice: ["printedTariffs"],
    excludeFunctions: {
      assertSafeInteger: RUNTIME_GUARD,
      toSafeCents: RUNTIME_GUARD,
      validateBandConfig: RUNTIME_GUARD,
      validateBrackets: RUNTIME_GUARD,
      validateCeilingMonotonicity: RUNTIME_GUARD,
    },
  },
  { rel: "src/tax/form-8995a.ts", slice: ["qbi", "extraForms.qbiMulti"] },
  { rel: "src/tax/qbi-shared-deductions.ts", slice: ["extraForms.qbiMulti"] },
  { rel: "src/tax/core/social-security.ts", slice: ["extraForms.socialSecurity"] },
  { rel: "src/tax/brackets.ts", slice: ["qdcg", "scheduleDWorksheet"] },
  {
    rel: "src/tax/core/self-employment.ts",
    slice: ["worksheets.se"],
    excludeFunctions: {
      w2Box3MissingSeWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/core/eic.ts",
    slice: ["extraForms.eic"],
    excludeConstants: {
      EarnedIncomeCreditInputSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/form-8863.ts",
    slice: ["extraForms.form8863"],
    excludeFunctions: {
      form8863Warnings: NON_COMPUTATIONAL_WARNINGS,
    },
    excludeConstants: {
      Form8863StudentSchema: ZOD_SCHEMA,
      Form8863InputSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/form-8889.ts",
    slice: ["worksheets.hsa"],
    excludeFunctions: {
      form1099SaWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/form-6251.ts",
    slice: ["extraForms.form6251"],
    excludeFunctions: {
      exposeForm6251: "UI/result visibility projection helper (no tax math)",
    },
  },
  { rel: "src/tax/form-8582.ts", slice: ["worksheets.form8582", "extraForms.form8582Activities"] },
  {
    rel: "src/tax/federal-household-credits.ts",
    slice: ["extraForms.creditWaterfall"],
    excludeFunctions: {
      coloradoCreditBase: "Colorado state-specific credit helper outside federal creditWaterfall Z3 scope",
      schedule3aAdvisory: NON_COMPUTATIONAL_WARNINGS,
    },
    excludeConstants: {
      SCHEDULE_3A_FIRST_TAX_YEAR: "used exclusively by excluded schedule3aAdvisory warning formatter",
    },
  },
  { rel: "src/tax/form-982.ts", slice: ["extraForms.form982"] },
  {
    rel: "src/tax/form-5329.ts",
    slice: ["extraForms.form5329"],
    excludeFunctions: {
      emptyPartOne: EMPTY_RECORD,
    },
  },
  {
    rel: "src/tax/form-5329-ira-excess.ts",
    slice: ["extraForms.form5329"],
    excludeFunctions: {
      emptyPartThree: EMPTY_RECORD,
      emptyPartFour: EMPTY_RECORD,
    },
  },
  { rel: "src/tax/form-5329-part1.ts", slice: ["extraForms.form5329Part1", "extraForms.form5329"] },
  {
    rel: "src/tax/form-5329-part9.ts",
    slice: ["extraForms.form5329"],
    excludeFunctions: {
      emptyPartNine: EMPTY_RECORD,
    },
  },
  {
    rel: "src/tax/form-1040x.ts",
    slice: ["extraForms.form1040x"],
    excludeFunctions: {
      indexStateLines: "state-line diffing metadata helper outside federal Form 1040-X Z3 scope",
      diffStateLines: "state-line diffing metadata helper outside federal Form 1040-X Z3 scope",
      stateChanges: "state-line diffing metadata helper outside federal Form 1040-X Z3 scope",
      computeTaxMethod: "non-computational tax-method display label formatter",
      amendmentInputs: "Zod schema input parser/validator wrapper",
    },
    excludeConstants: {
      cash: ZOD_SCHEMA,
      StatePaymentSchema: ZOD_SCHEMA,
      AmendmentSchema: ZOD_SCHEMA,
    },
  },
  { rel: "src/tax/form-6781.ts", slice: ["extraForms.form6781"] },
  { rel: "src/tax/section-1244.ts", slice: ["extraForms.section1244"] },
  {
    rel: "src/tax/wash-sale-rollover.ts",
    slice: ["extraForms.washSaleRollover"],
    excludeFunctions: {
      washSaleRolloverWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/prior-packet-rollover.ts",
    slice: ["extraForms.priorPacketRollover"],
    excludeFunctions: {
      citedRow: "evidence citation metadata projection helper",
      rollForwardFromFiledPacket: "Zod draft schema validator and packet rollover wrapper",
    },
  },
  { rel: "src/tax/form-7203.ts", slice: ["extraForms.form7203"] },
  { rel: "src/tax/form-6198.ts", slice: ["extraForms.form6198"] },
  { rel: "src/tax/form-8801.ts", slice: ["extraForms.form8801"] },
  {
    rel: "src/tax/schedule-k1.ts",
    slice: ["extraForms.scheduleK1"],
    excludeFunctions: {
      routingForK1Index: "Form 4562 K-1 expansion index lookup outside scheduleK1 Z3 scope",
      detailForK1Index: "Form 4562 K-1 expansion index lookup outside scheduleK1 Z3 scope",
      k1Form4562Inputs: "Form 4562 depreciation integration outside scheduleK1 Z3 scope",
      applyForm4562ToK1s: "Form 4562 depreciation integration outside scheduleK1 Z3 scope",
    },
  },
  { rel: "src/tax/k1-self-employment.ts", slice: ["extraForms.scheduleK1", "extraForms.k1SelfEmployment"] },
  { rel: "src/tax/k1-qbi.ts", slice: ["extraForms.scheduleK1", "extraForms.k1Qbi"] },
  { rel: "src/tax/pass-through-gains.ts", slice: ["extraForms.passThroughGains"] },
  {
    rel: "src/tax/foreign-assets.ts",
    slice: ["extraForms.foreignAssets"],
    excludeFunctions: {
      foreignAssetWarnings: NON_COMPUTATIONAL_WARNINGS,
      internationalOutcome: "orchestrator wrapper composing form2555, foreignAssetReporting, and warnings",
    },
  },
  {
    rel: "src/tax/form-2555.ts",
    slice: ["extraForms.form2555"],
    excludeFunctions: {
      form2555Warnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  { rel: "src/tax/section-904j.ts", slice: ["extraForms.section904j"] },
  {
    rel: "src/tax/schedule-k1-routing.ts",
    slice: ["extraForms.scheduleK1"],
    excludeFunctions: {
      unmergedCharityWarnings: NON_COMPUTATIONAL_WARNINGS,
      scheduleK1Waterfall: "UI/display waterfall summary builder (no tax math)",
      withScheduleK1Waterfall: "UI/display waterfall summary wrapper (no tax math)",
    },
  },
  { rel: "src/tax/pre-nol-deductions.ts", slice: ["extraForms.nolCarryforward"] },
  { rel: "src/tax/nol-carryforward.ts", slice: ["extraForms.nolCarryforward"] },
  { rel: "src/tax/form-8615-worksheet.ts", slice: ["extraForms.form8615Worksheet"] },
  {
    rel: "src/tax/obbb-deductions.ts",
    slice: ["extraForms.obbb"],
    excludeFunctions: {
      form1040DeductionLines: "static Form 1040 line label formatter",
    },
  },
  {
    rel: "src/tax/schedule-a.ts",
    slice: ["worksheets.scheduleA"],
    excludeFunctions: {
      hasEnteredScheduleAEntries: "UI/form entry presence predicate (no tax math)",
      scheduleAWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/additional-medicare.ts",
    slice: ["extraForms.form8959"],
  },
  {
    rel: "src/tax/federal-other-taxes.ts",
    slice: ["extraForms.form8960"],
  },
  {
    rel: "src/tax/individual-credits.ts",
    slice: ["extraForms.form8880", "extraForms.form8839"],
  },
  {
    rel: "src/tax/core/form-8962.ts",
    slice: ["extraForms.form8962"],
    excludeConstants: {
      Form8962MonthSchema: ZOD_SCHEMA,
      Form8962InputSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/capital-adjustments.ts",
    slice: ["extraForms.form8949"],
  },
  {
    rel: "src/tax/schedule-d.ts",
    slice: ["carry"],
  },
  {
    rel: "src/tax/core/line-math.ts",
    slice: ["tapers", "worksheets.scheduleA"],
  },
  {
    rel: "src/tax/core/money.ts",
    slice: ["tapers", "worksheets.scheduleA", "extraForms.qbiMulti"],
    excludeConstants: {
      USD_FORMATTER: "Intl.NumberFormat display currency formatter (no tax math)",
    },
  },
  {
    rel: "src/tax/core/params.ts",
    slice: ["worksheets.hsa", "worksheets.dependent", "worksheets.se", "extraForms.form1116Baskets", "extraForms.socialSecurity"],
  },
  {
    rel: "src/tax/core/individual-adjustments.ts",
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/core/form-2441.ts",
    slice: ["extraForms.form2441"],
  },
  {
    rel: "src/tax/dependent-credits-special.ts",
    slice: ["worksheets.dependent"],
  },
  {
    rel: "src/tax/form-4952.ts",
    slice: ["extraForms.form8960"],
  },
  {
    rel: "src/tax/form-8396.ts",
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/schedule-r.ts",
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/form-8863-merge.ts",
    slice: ["extraForms.form8863Merge"],
  },
  {
    rel: "src/tax/disability-retirement.ts",
    slice: ["extraForms.disabilityRetirement"],
  },
  {
    rel: "src/tax/form-8949-allocation.ts",
    slice: ["extraForms.form8949Allocation"],
  },
  {
    rel: "src/tax/form-8949-boxes.ts",
    slice: ["extraForms.form8949Allocation"],
  },
  {
    rel: "src/tax/non-joint-spouse-guards.ts",
    slice: ["extraForms.nonJointSpouse"],
  },
  {
    rel: "src/tax/form-1116-vintages.ts",
    slice: ["extraForms.form1116Baskets"],
  },
  {
    rel: "src/tax/form-461.ts",
    slice: ["extraForms.form461"],
  },
  { rel: "src/tax/form-8824-section121.ts", slice: [] },
  { rel: "src/tax/trader-mtm.ts", slice: [] },
  { rel: "src/tax/core/eic-params.ts", slice: ["extraForms.eic"] },
  {
    rel: "src/tax/schedule-8812-worksheet-b.ts",
    slice: ["extraForms.schedule8812WorksheetB"],
  },
  {
    rel: "src/tax/se-benefits-businesses.ts",
    slice: ["extraForms.seBenefitsBusinesses"],
    excludeFunctions: {
      seBusinessWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/foreign-tax-credit.ts",
    slice: ["extraForms.form1116", "extraForms.form1116Baskets"],
  },
  {
    rel: "src/tax/form-4562.ts",
    slice: [],
  },
  {
    rel: "src/tax/ira-deduction.ts",
    slice: ["extraForms.magiAddBacks"],
    excludeFunctions: {
      formatIraExcessWarningMessage: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/core/elective-deferrals.ts",
    slice: [],
  },
  {
    rel: "src/tax/special-adjustments.ts",
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/form-collection-expansion.ts",
    slice: ["extraForms.formCollectionExpansion"],
  },
  {
    rel: "src/tax/federal-state-allocations.ts",
    slice: ["extraForms.federalStateAllocations"],
  },
  {
    rel: "src/tax/core/charitable-gifts.ts",
    slice: ["extraForms.charitableGifts"],
  },
  {
    rel: "src/tax/health-exclusions.ts",
    slice: ["extraForms.healthExclusions"],
  },
  {
    rel: "src/tax/qcd.ts",
    slice: ["extraForms.qcd"],
  },
  {
    rel: "src/tax/state-tax-refund.ts",
    slice: ["extraForms.stateTaxRefund"],
  },
  {
    rel: "src/tax/statutory-exclusions.ts",
    slice: ["extraForms.statutoryExclusions"],
  },
  { rel: "src/tax/dependent-credits.ts", slice: ["worksheets.dependent", "extraForms.dependentCredits"] },
  { rel: "src/tax/form-1099q.ts", slice: ["extraForms.form1099q"], excludeFunctions: { formatCapCents: NON_COMPUTATIONAL_WARNINGS } },
  { rel: "src/tax/form-4137-8919.ts", slice: ["extraForms.form4137_8919"] },
  { rel: "src/tax/form-8815.ts", slice: ["extraForms.form8815"] },
  { rel: "src/tax/form-8958.ts", slice: ["extraForms.form8958"] },
  { rel: "src/tax/irc-1341.ts", slice: ["extraForms.irc1341"] },
  { rel: "src/tax/schedule-h.ts", slice: ["extraForms.scheduleH"] },
  { rel: "src/tax/capital-loss-special.ts", slice: ["extraForms.capitalLossSpecial"] },
  { rel: "src/tax/form-6252.ts", slice: ["extraForms.form6252"] },
  { rel: "src/tax/form-8824.ts", slice: ["extraForms.form8824"] },
  { rel: "src/tax/involuntary-conversion.ts", slice: ["extraForms.involuntaryConversion"] },
  { rel: "src/tax/section-1045.ts", slice: ["extraForms.section1045"] },
  { rel: "src/tax/section-83i.ts", slice: ["extraForms.section83i"] },
  { rel: "src/tax/carryover-credits.ts", slice: ["extraForms.carryoverCredits"] },
  { rel: "src/tax/core/schedule-h-form-2210-params.ts", slice: ["extraForms.scheduleH", "extraForms.householdEstimateParams"] },
  { rel: "src/tax/form-1116-baskets.ts", slice: ["extraForms.form1116Baskets", "extraForms.form1116Resolution"] },
  { rel: "src/tax/form-1116-extended.ts", slice: ["extraForms.form1116Baskets", "extraForms.form1116Resolution"] },
  { rel: "src/tax/form-1116-warnings.ts", slice: ["extraForms.form1116Baskets", "extraForms.form1116Resolution"] },
  { rel: "src/tax/form-5695.ts", slice: ["extraForms.form5695Credits"] },
];

export function resolveTargetCategories(
  target: Pick<MutationTarget, "disabledCategories">,
  baseCategories?: ReadonlySet<ScannerCategory>,
): ReadonlySet<ScannerCategory> | undefined {
  if (baseCategories === undefined && (!target.disabledCategories || target.disabledCategories.length === 0)) {
    return undefined;
  }
  const active = new Set<ScannerCategory>(baseCategories ?? ALL_SCANNER_CATEGORIES);
  for (const disabled of target.disabledCategories ?? []) {
    active.delete(disabled);
  }
  return active;
}

export function selectTargetFunctions(
  rel: string,
  source: string,
  excludeFunctions?: Readonly<Record<string, string>>,
  existingSf?: ReturnType<typeof parseSourceFile>,
): { discovered: DiscoveredFunction[]; selected: DiscoveredFunction[]; excluded: DiscoveredFunction[] } {
  const sf = existingSf ?? parseSourceFile(rel, source);
  const discovered = discoverTopLevelFunctions(rel, source, sf);
  const discoveredNames = new Set(discovered.map((fn) => fn.name));
  if (excludeFunctions) {
    for (const [name, reason] of Object.entries(excludeFunctions)) {
      if (!discoveredNames.has(name)) {
        throw new Error(`stale excludeFunctions entry in ${rel}: ${name} is not a top-level function`);
      }
      if (reason.trim().length === 0) {
        throw new Error(`missing justification for excludeFunctions entry ${rel}:${name}`);
      }
    }
  }
  const excludedSet = new Set(Object.keys(excludeFunctions ?? {}));
  const selected = discovered.filter((fn) => !excludedSet.has(fn.name));
  const excluded = discovered.filter((fn) => excludedSet.has(fn.name));
  return { discovered, selected, excluded };
}

export function selectTargetConstants(
  rel: string,
  source: string,
  excludeConstants?: Readonly<Record<string, string>>,
  existingSf?: ReturnType<typeof parseSourceFile>,
): { discovered: DiscoveredConstant[]; selected: DiscoveredConstant[]; excluded: DiscoveredConstant[] } {
  const sf = existingSf ?? parseSourceFile(rel, source);
  const discovered = discoverTopLevelConstants(rel, source, sf);
  const discoveredNames = new Set(discovered.map((c) => c.name));
  if (excludeConstants) {
    for (const [name, reason] of Object.entries(excludeConstants)) {
      if (!discoveredNames.has(name)) {
        throw new Error(`stale excludeConstants entry in ${rel}: ${name} is not a top-level constant`);
      }
      if (reason.trim().length === 0) {
        throw new Error(`missing justification for excludeConstants entry ${rel}:${name}`);
      }
    }
  }
  const excludedSet = new Set(Object.keys(excludeConstants ?? {}));
  const selected = discovered.filter((c) => !excludedSet.has(c.name));
  const excluded = discovered.filter((c) => excludedSet.has(c.name));
  return { discovered, selected, excluded };
}

export function generateMutants(
  rel: string,
  source: string,
  excludeFunctions?: Readonly<Record<string, string>>,
  options?: GenerateMutantsOptions,
): Mutant[] {
  const sf = options?.existingSf ?? parseSourceFile(rel, source);
  const scanOptions: AstScanOptions | undefined = options?.categories ? { categories: options.categories } : undefined;
  const enableDefaultParams = options?.categories === undefined || options.categories.has("default-params");
  const enableModuleConstants = options?.categories === undefined || options.categories.has("module-constants");
  const { selected } = selectTargetFunctions(rel, source, excludeFunctions, sf);
  const mutants: Mutant[] = [];
  const lines = source.split("\n");

  const appendEdits = (scopeName: string, edits: ReturnType<typeof collectAstEdits>): void => {
    edits.sort((a, b) => a.at - b.at || a.operator.localeCompare(b.operator));
    for (const edit of edits) {
      const line = source.slice(0, edit.at).split("\n").length;
      const text = source.slice(0, edit.at) + edit.after + source.slice(edit.at + edit.before.length);
      mutants.push({
        id: `${rel}:${line}:${edit.operator}:${edit.before}->${edit.after}`,
        rel,
        fn: scopeName,
        line,
        operator: edit.operator,
        before: edit.before,
        after: edit.after,
        lineText: (lines[line - 1] ?? "").trim(),
        occurrence: 1,
        text,
      });
    }
  };

  for (const fn of selected) {
    const edits = collectAstEdits(sf, source, fn.body, scanOptions);
    if (enableDefaultParams) {
      for (const param of fn.parameters) {
        if (param.initializer) {
          edits.push(...collectAstEdits(sf, source, param.initializer, scanOptions));
        }
      }
    }
    appendEdits(fn.name, edits);
  }

  if (enableModuleConstants) {
    const { selected: selectedConstants } = selectTargetConstants(rel, source, options?.excludeConstants, sf);
    for (const constant of selectedConstants) {
      const edits = collectAstEdits(sf, source, constant.initializer, scanOptions);
      appendEdits(constant.name, edits);
    }
  }
  const seenId = new Map<string, number>();
  const seenKey = new Map<string, number>();
  for (const mutant of mutants) {
    const idCount = (seenId.get(mutant.id) ?? 0) + 1;
    seenId.set(mutant.id, idCount);
    if (idCount > 1) mutant.id = `${mutant.id}#${idCount}`;
    const baseKey = `${mutant.rel}|${mutant.fn}|${mutant.lineText}|${mutant.before}->${mutant.after}`;
    const keyCount = (seenKey.get(baseKey) ?? 0) + 1;
    seenKey.set(baseKey, keyCount);
    mutant.occurrence = keyCount;
  }
  return mutants;
}

export function equivalenceKey(mutant: Mutant): string {
  return `${mutant.rel}|${mutant.fn}|${mutant.lineText}|${mutant.before}->${mutant.after}#${mutant.occurrence}`;
}

export function assertUniqueEquivalenceKeys(mutants: readonly Mutant[]): void {
  const seen = new Map<string, Mutant>();
  const collisions: string[] = [];
  for (const mutant of mutants) {
    const key = equivalenceKey(mutant);
    const prior = seen.get(key);
    if (prior) {
      collisions.push(`${key} (lines ${prior.line} and ${mutant.line})`);
    } else {
      seen.set(key, mutant);
    }
  }
  if (collisions.length > 0) {
    throw new Error(`DUPLICATE equivalenceKey(s):\n${collisions.join("\n")}`);
  }
}
