export interface MutationTarget {
  rel: string;
  functions: readonly string[];
  slice: readonly string[];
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

export const MUTATION_TARGETS: readonly MutationTarget[] = [
  { rel: "src/tax/core/schemas-info-returns.ts", functions: ["medicareWagesForW2"], slice: ["extraForms.form8959"] },
  {
    rel: "src/tax/core/tapers.ts",
    functions: ["taperRoundingFor", "roundNonNegativeRationalBigInt", "linearPhaseoutCents", "steppedPhaseoutCents", "ratioPhaseoutCents"],
    slice: ["tapers", "worksheets.scheduleA"],
  },
  { rel: "src/tax/core/salt-limit.ts", functions: ["saltMagiCents", "saltLimitForMagiCents"], slice: ["worksheets.scheduleA"] },
  {
    rel: "src/tax/core/printed-tariff.ts",
    functions: ["evaluateProgressiveTaxCents", "taxTableBandMidpointCents", "computePrintedTariffTaxCents"],
    slice: ["printedTariffs"],
  },
  {
    rel: "src/tax/form-8995a.ts",
    functions: ["sstbApplicablePercent", "tradeComponentCents", "calculateMultiTradeQbi", "calculateQbiDeduction"],
    slice: ["qbi", "extraForms.qbiMulti"],
  },
  {
    rel: "src/tax/qbi-shared-deductions.ts",
    functions: ["allocateCentsByBigIntWeights", "allocatePool", "sharedSePools", "allocateSharedSeDeductions"],
    slice: ["extraForms.qbiMulti"],
  },
  { rel: "src/tax/core/social-security.ts", functions: ["calculateSocialSecurityBenefits"], slice: ["extraForms.socialSecurity"] },
  { rel: "src/tax/brackets.ts", functions: ["calculateQdcgTax", "calculateScheduleDTaxWorksheet"], slice: ["qdcg", "scheduleDWorksheet"] },
  {
    rel: "src/tax/core/self-employment.ts",
    functions: ["calculateOwnerSelfEmploymentTax", "calculateSelfEmploymentTax"],
    slice: ["worksheets.se"],
  },
  {
    rel: "src/tax/core/eic.ts",
    functions: ["disqualificationFor", "bandLowerCents", "calculateTableEic", "calculateEarnedIncomeCredit"],
    slice: ["extraForms.eic"],
  },
  { rel: "src/tax/core/form-8863.ts", functions: ["tentativeAotcForStudent", "phaseOut", "calculateForm8863"], slice: ["extraForms.form8863"] },
  {
    rel: "src/tax/core/form-8889.ts",
    functions: ["effectiveHsaMonths", "calculateAccount", "calculateHsaDeduction"],
    slice: ["worksheets.hsa"],
  },
  {
    rel: "src/tax/form-6251.ts",
    functions: ["privateActivityBondInterestCentsFor", "calculateTentativeForm6251", "applyForm8801Credit"],
    slice: ["extraForms.form6251"],
  },
  {
    rel: "src/tax/form-8582.ts",
    functions: ["form8582AddsBackHalfSeTax", "form8582ExclusionAddBackCents", "limitPassiveActivities", "limitPassiveRentalLoss"],
    slice: ["worksheets.form8582", "extraForms.form8582Activities"],
  },
  {
    rel: "src/tax/federal-household-credits.ts",
    functions: ["calculateFederalHouseholdCredits"],
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/form-982.ts",
    functions: ["calculateForm982"],
    slice: ["extraForms.form982"],
  },
  {
    rel: "src/tax/form-5329.ts",
    functions: ["calculateForm5329"],
    slice: ["extraForms.form5329"],
  },
  {
    rel: "src/tax/form-5329-ira-excess.ts",
    functions: ["iraExcessTax"],
    slice: ["extraForms.form5329"],
  },
  {
    rel: "src/tax/form-5329-part1.ts",
    functions: ["evaluateOwnerPartOne"],
    slice: ["extraForms.form5329Part1", "extraForms.form5329"],
  },
  {
    rel: "src/tax/form-5329-part9.ts",
    functions: ["evaluateOwnerPartNine"],
    slice: ["extraForms.form5329"],
  },
  {
    rel: "src/tax/form-1040x.ts",
    functions: ["balances", "calculateAmendment"],
    slice: ["extraForms.form1040x"],
  },
  {
    rel: "src/tax/form-6781.ts",
    functions: ["calculateForm6781"],
    slice: ["extraForms.form6781"],
  },
  {
    rel: "src/tax/section-1244.ts",
    functions: ["calculateSection1244"],
    slice: ["extraForms.section1244"],
  },
  {
    rel: "src/tax/wash-sale-rollover.ts",
    functions: ["brokerAdjusted", "candidate", "take"],
    slice: ["extraForms.washSaleRollover"],
  },
  {
    rel: "src/tax/prior-packet-rollover.ts",
    functions: ["within", "liveCarryovers", "ledgerRows", "safeHarborFor", "spouseAllowed"],
    slice: ["extraForms.priorPacketRollover"],
  },
  {
    rel: "src/tax/form-7203.ts",
    functions: [
      "roundHalfUp",
      "proRataShares",
      "nontaxableRepayment",
      "allocateLosses",
      "repaymentCharacter",
      "calculateForm7203",
      "calculatePartnershipBasis",
    ],
    slice: ["extraForms.form7203"],
  },
  {
    rel: "src/tax/form-6198.ts",
    functions: ["lossItems", "recaptureFor", "calculateForm6198"],
    slice: ["extraForms.form6198"],
  },
  {
    rel: "src/tax/form-8801.ts",
    functions: ["deferralPreferencesCents", "exclusionItemInputs", "calculateForm8801", "form8801Fields", "yearOf", "isoDispositionWarnings"],
    slice: ["extraForms.form8801"],
  },
  {
    rel: "src/tax/schedule-k1.ts",
    functions: [
      "loss",
      "gain",
      "k1CurrentLosses",
      "k1ActivityIncome",
      "basisIncreases",
      "mergedLosses",
      "mergeSCorp",
      "mergePartnership",
      "basisTier",
      "atRiskAllowed",
      "k1TierRows",
    ],
    slice: ["extraForms.scheduleK1"],
  },
  {
    rel: "src/tax/k1-self-employment.ts",
    functions: [
      "gpSplitKnown",
      "limitedPartnerSe",
      "generalPartnerSe",
      "k1ScheduleSeCents",
      "k1SelfEmploymentWarnings",
      "ownerTotal",
      "k1SeEarnings",
      "profitsWithK1Se",
      "k1HalfSeShareCents",
      "k1SeSources",
    ],
    slice: ["extraForms.scheduleK1", "extraForms.k1SelfEmployment"],
  },
  {
    rel: "src/tax/k1-qbi.ts",
    functions: [
      "k1QbiItem",
      "passiveAdjustment",
      "k1QbiTrades",
      "k1PtpIncomeCents",
      "scheduleCTrade",
      "qbiInputWithK1Trades",
      "k1QbiWarnings",
    ],
    slice: ["extraForms.scheduleK1", "extraForms.k1Qbi"],
  },
  {
    rel: "src/tax/pass-through-gains.ts",
    functions: ["passThroughBasisGains", "section1231Netting", "passiveSection1231GainCents", "limitPassiveLossWithSection1231"],
    slice: ["extraForms.passThroughGains"],
  },
  {
    rel: "src/tax/foreign-assets.ts",
    functions: ["form8938Thresholds", "form8938Share", "fbarAggregate", "foreignAssetReporting"],
    slice: ["extraForms.foreignAssets"],
  },
  {
    rel: "src/tax/form-2555.ts",
    functions: ["yearDays", "prorate", "form2555PersonResult", "foreignEarnedIncomeTax"],
    slice: ["extraForms.form2555"],
  },
  {
    rel: "src/tax/section-904j.ts",
    functions: ["directCredit", "section904jComparison", "section904jDirectWarnings", "section904jForm1116Warnings"],
    slice: ["extraForms.section904j"],
  },
  {
    rel: "src/tax/schedule-k1-routing.ts",
    functions: ["allowedOf", "grossOf", "gain", "splitPriorAtRisk", "routeK1", "legacyK1", "fenceWarnings", "synthetic", "deductionInputs", "expandScheduleK1s"],
    slice: ["extraForms.scheduleK1"],
  },
  {
    rel: "src/tax/pre-nol-deductions.ts",
    functions: ["evaluateNolForAdjustedIncome"],
    slice: ["extraForms.nolCarryforward"],
  },
  {
    rel: "src/tax/nol-carryforward.ts",
    functions: ["calculateNolCarryforward"],
    slice: ["extraForms.nolCarryforward"],
  },
  {
    rel: "src/tax/form-8615-worksheet.ts",
    functions: ["clampCents", "prorateCents", "line5WorksheetPreferential"],
    slice: ["extraForms.form8615Worksheet"],
  },
  {
    rel: "src/tax/obbb-deductions.ts",
    functions: ["applyStepPhaseout", "calculateObbbDeductions"],
    slice: ["extraForms.obbb"],
  },
  {
    rel: "src/tax/schedule-a.ts",
    functions: ["limitItemizedDeductions", "calculateScheduleA"],
    slice: ["worksheets.scheduleA"],
  },
  {
    rel: "src/tax/additional-medicare.ts",
    functions: ["calculateAdditionalMedicare"],
    slice: ["extraForms.form8959"],
  },
  {
    rel: "src/tax/federal-other-taxes.ts",
    functions: ["calculateNetInvestmentIncomeTax"],
    slice: ["extraForms.form8960"],
  },
  {
    rel: "src/tax/individual-credits.ts",
    functions: ["calculateSaversCredit", "calculateAdoptionCredit"],
    slice: ["extraForms.form8880", "extraForms.form8839"],
  },
  {
    rel: "src/tax/core/form-8962.ts",
    functions: ["contributionForIncome", "periodPtcCents", "calculateForm8962"],
    slice: ["extraForms.form8962"],
  },
  {
    rel: "src/tax/core/capital-adjustments.ts",
    functions: [
      "calculateEsppDisqualifyingAdjustment",
      "basisIncreaseCents",
      "basisChangeCents",
      "esppBasisAdjustmentCents",
      "effectiveWashSaleCents",
      "form8949AdjustmentCents",
      "form8949AdjustmentCode",
    ],
    slice: ["extraForms.form8949"],
  },
  {
    rel: "src/tax/schedule-d.ts",
    functions: ["applyCapitalLossCarryforward"],
    slice: ["carry"],
  },
  {
    rel: "src/tax/core/line-math.ts",
    functions: ["makeLineMath"],
    slice: ["tapers", "worksheets.scheduleA"],
  },
  {
    rel: "src/tax/core/money.ts",
    functions: [
      "sumSafeCents",
      "safeCentsFromBigInt",
      "roundRationalHalfUpToCents",
      "roundRationalToWholeDollarsCents",
      "roundToWholeDollarsCents",
      "allocateProportionally",
      "allocateProportionallyExact",
    ],
    slice: ["tapers", "worksheets.scheduleA", "extraForms.qbiMulti"],
  },
  {
    rel: "src/tax/core/params.ts",
    functions: ["taxParamsFor"],
    slice: ["worksheets.hsa", "worksheets.dependent", "extraForms.form1116Baskets", "extraForms.socialSecurity"],
  },
  {
    rel: "src/tax/core/individual-adjustments.ts",
    functions: ["calculateEducatorExpenses", "calculateStudentLoanInterest"],
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/core/form-2441.ts",
    functions: ["computeForm2441RatePercent", "countFallbackQualifyingPersons", "evaluateForm2441Benefits", "limitForm2441Credit"],
    slice: ["extraForms.form2441"],
  },
  {
    rel: "src/tax/dependent-credits-special.ts",
    functions: ["schedule8812Exclusions", "schedule8812UncollectedFicaAndRrtaCents"],
    slice: ["worksheets.dependent"],
  },
  {
    rel: "src/tax/form-4952.ts",
    functions: ["calculateForm4952", "investmentCapitalGains"],
    slice: ["extraForms.form8960"],
  },
  {
    rel: "src/tax/form-8396.ts",
    functions: ["calculateForm8396CurrentYear", "finalizeForm8396Credit"],
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/schedule-r.ts",
    functions: ["calculateScheduleR"],
    slice: ["extraForms.creditWaterfall"],
  },
  {
    rel: "src/tax/form-8863-merge.ts",
    functions: ["mergeForm8863"],
    slice: ["extraForms.form8863Merge"],
  },
  {
    rel: "src/tax/disability-retirement.ts",
    functions: ["disabilityPensionEarnedIncomeCents", "disabilityPensionReview"],
    slice: ["extraForms.disabilityRetirement"],
  },
  {
    rel: "src/tax/form-8949-allocation.ts",
    functions: ["allocateForm8949Lots", "partitionForm8949"],
    slice: ["extraForms.form8949Allocation"],
  },
  {
    rel: "src/tax/form-8949-boxes.ts",
    functions: ["form8949Box", "isBrokerReportedLot"],
    slice: ["extraForms.form8949Allocation"],
  },
  {
    rel: "src/tax/non-joint-spouse-guards.ts",
    functions: ["nonJointSpouseWarnings"],
    slice: ["extraForms.nonJointSpouse"],
  },
  {
    rel: "src/tax/form-1116-vintages.ts",
    functions: ["basketVintages", "settle"],
    slice: ["extraForms.form1116Baskets"],
  },
  {
    rel: "src/tax/form-461.ts",
    functions: ["calculateForm461", "mergeExcessBusinessLossIntoNolCarryforward"],
    slice: ["extraForms.form461"],
  },
  {
    rel: "src/tax/schedule-8812-worksheet-b.ts",
    functions: ["hasForm5695PartIInput", "hasSchedule8812WorksheetBCredits", "coordinateSchedule8812WorksheetB"],
    slice: ["extraForms.schedule8812WorksheetB"],
  },
];

const BINARY_SWAPS: Readonly<Record<string, string>> = {
  "<": "<=",
  "<=": "<",
  ">": ">=",
  ">=": ">",
  "===": "!==",
  "!==": "===",
  "&&": "||",
  "||": "&&",
  "+": "-",
  "-": "+",
};

const ROUNDING_SWAPS: Readonly<Record<string, string>> = {
  floor: "ceil",
  ceil: "floor",
  halfUp: "wholeDollar",
  wholeDollar: "halfUp",
};

export function maskLiterals(source: string): string {
  const out = source.split("");
  let i = 0;
  while (i < source.length) {
    const quote = source[i];
    if (quote === '"' || quote === "'" || quote === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== quote) j += source[j] === "\\" ? 2 : 1;
      for (let k = i + 1; k < Math.min(j, source.length); k++) if (out[k] !== "\n") out[k] = " ";
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join("");
}

function matchClose(masked: string, open: number): number {
  const opener = masked[open];
  const closer = opener === "(" ? ")" : "}";
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === opener) depth++;
    else if (masked[i] === closer && --depth === 0) return i;
  }
  throw new Error(`unbalanced ${opener} at ${open}`);
}

export function functionBody(masked: string, name: string): [number, number] {
  const found = new RegExp(`function ${name}\\(`).exec(masked);
  if (!found) throw new Error(`mutation target function ${name} not found`);
  const paramsClose = matchClose(masked, found.index + found[0].length - 1);
  const bodyOpen = bodyBrace(masked, paramsClose);
  return [bodyOpen, matchClose(masked, bodyOpen)];
}

function guardRanges(masked: string, start: number, end: number): [number, number][] {
  const ranges: [number, number][] = [];
  const ifPattern = /\bif \(/g;
  ifPattern.lastIndex = start;
  for (let m = ifPattern.exec(masked); m && m.index < end; m = ifPattern.exec(masked)) {
    const condClose = matchClose(masked, m.index + m[0].length - 1);
    const rest = masked.slice(condClose + 1, condClose + 200).replace(/^\s*\{?\s*/, "");
    if (rest.startsWith("throw ")) ranges.push([m.index, condClose]);
  }
  return ranges;
}

interface Edit {
  at: number;
  before: string;
  after: string;
  operator: string;
}

function editsIn(source: string, masked: string, start: number, end: number): Edit[] {
  const edits: Edit[] = [];
  const scan = (pattern: RegExp, make: (m: RegExpExecArray) => Edit | undefined): void => {
    pattern.lastIndex = start;
    for (let m = pattern.exec(masked); m && m.index < end; m = pattern.exec(masked)) {
      const edit = make(m);
      if (edit) edits.push(edit);
    }
  };
  scan(/(?<= )(<=|>=|===|!==|&&|\|\||<|>|\+|-)(?= )/g, (m) => {
    const before = m[1] ?? "";
    return { at: m.index, before, after: BINARY_SWAPS[before] ?? before, operator: "binary" };
  });
  scan(/Math\.(max|min)\(/g, (m) => ({
    at: m.index,
    before: m[0],
    after: m[1] === "max" ? "Math.min(" : "Math.max(",
    operator: "max-min",
  }));
  scan(/Math\.(floor|ceil|round)\(/g, (m) => ({
    at: m.index,
    before: m[0],
    after: m[1] === "floor" ? "Math.ceil(" : "Math.floor(",
    operator: "rounding",
  }));
  scan(/(?<![\w.$])(\d[\d_]*)(n?)(?![\w.])/g, (m) => {
    const value = BigInt((m[1] ?? "0").replaceAll("_", "")) + 1n;
    return { at: m.index, before: m[0], after: `${value}${m[2]}`, operator: "literal+1" };
  });
  scan(/"\s+"/g, (m) => {
    const literal = source.slice(m.index, m.index + m[0].length);
    const swapped = ROUNDING_SWAPS[literal.slice(1, -1)];
    return swapped ? { at: m.index, before: literal, after: `"${swapped}"`, operator: "rounding-mode" } : undefined;
  });
  scan(/\bif \(/g, (m) => {
    const condClose = matchClose(masked, m.index + m[0].length - 1);
    const cond = source.slice(m.index + m[0].length, condClose);
    return { at: m.index, before: source.slice(m.index, condClose + 1), after: `if (!(${cond}))`, operator: "branch-flip" };
  });
  return edits;
}

export function generateMutants(rel: string, source: string, functions: readonly string[]): Mutant[] {
  const masked = maskLiterals(source);
  const mutants: Mutant[] = [];
  const lines = source.split("\n");
  for (const fn of functions) {
    const [start, end] = functionBody(masked, fn);
    const guards = guardRanges(masked, start, end);
    const inGuard = (at: number): boolean => guards.some(([a, b]) => at >= a && at <= b);
    const edits = editsIn(source, masked, start, end).filter((e) => !inGuard(e.at));
    edits.sort((a, b) => a.at - b.at || a.operator.localeCompare(b.operator));
    for (const edit of edits) {
      const line = source.slice(0, edit.at).split("\n").length;
      const text = source.slice(0, edit.at) + edit.after + source.slice(edit.at + edit.before.length);
      mutants.push({
        id: `${rel}:${line}:${edit.operator}:${edit.before}->${edit.after}`,
        rel,
        fn,
        line,
        operator: edit.operator,
        before: edit.before,
        after: edit.after,
        lineText: (lines[line - 1] ?? "").trim(),
        occurrence: 1,
        text,
      });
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

function bodyBrace(masked: string, from: number): number {
  let open = masked.indexOf("{", from);
  while (/[:|&<,]$/.test(masked.slice(from, open).trimEnd())) open = masked.indexOf("{", matchClose(masked, open));
  return open;
}
