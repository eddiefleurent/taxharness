import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import type { MutationTarget } from "./mutants.ts";
import { CERTIFIED_SIDECAR_RUNNERS, type CertifiedSidecarSpec } from "./oracles.ts";

let cachedTs: typeof ts | null = null;

function loadTs(): typeof ts {
  if (cachedTs === null) {
    const mod: typeof ts = createRequire(import.meta.url)("typescript5");
    cachedTs = mod;
  }
  return cachedTs;
}

export function extractRuntimeRelativeImports(fileName: string, text: string): string[] {
  const tsMod = loadTs();
  const kind = fileName.endsWith(".js") ? tsMod.ScriptKind.JS : tsMod.ScriptKind.TS;
  const sf = tsMod.createSourceFile(fileName, text, tsMod.ScriptTarget.Latest, false, kind);
  const specifiers: string[] = [];

  for (const stmt of sf.statements) {
    if (tsMod.isImportDeclaration(stmt) && tsMod.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith(".")) continue;
      const clause = stmt.importClause;
      if (!clause) {
        specifiers.push(spec);
        continue;
      }
      if (clause.isTypeOnly) continue;
      if (!clause.name && clause.namedBindings && tsMod.isNamedImports(clause.namedBindings)) {
        const elems = clause.namedBindings.elements;
        if (elems.length > 0 && elems.every((el) => el.isTypeOnly)) continue;
      }
      specifiers.push(spec);
    } else if (tsMod.isExportDeclaration(stmt) && stmt.moduleSpecifier && tsMod.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith(".")) continue;
      if (stmt.isTypeOnly) continue;
      if (stmt.exportClause && tsMod.isNamedExports(stmt.exportClause)) {
        const elems = stmt.exportClause.elements;
        if (elems.length > 0 && elems.every((el) => el.isTypeOnly)) continue;
      }
      specifiers.push(spec);
    }
  }

  const visitDynamic = (node: ts.Node): void => {
    if (
      tsMod.isCallExpression(node) &&
      node.expression.kind === tsMod.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      const first = node.arguments[0];
      if (first && tsMod.isStringLiteral(first) && first.text.startsWith(".")) {
        specifiers.push(first.text);
      }
    }
    tsMod.forEachChild(node, visitDynamic);
  };
  visitDynamic(sf);

  return specifiers;
}

function normalizeRel(root: string, filePath: string): string {
  return path.relative(root, filePath).split(path.sep).join("/");
}

export function resolveModuleSpecifier(root: string, fromRel: string, specifier: string): string | null {
  const baseDir = path.dirname(path.resolve(root, fromRel));
  const rawBases = [path.resolve(baseDir, specifier)];
  if (fromRel.startsWith("formal/z3/") && (specifier.startsWith("./src/") || specifier.startsWith("./formal/"))) {
    rawBases.unshift(path.resolve(root, specifier.slice(2)));
  }
  for (const raw of rawBases) {
    const candidates = [raw];
    if (raw.endsWith(".js")) candidates.unshift(`${raw.slice(0, -3)}.ts`);
    if (!path.extname(raw)) {
      candidates.push(`${raw}.ts`, `${raw}.js`, path.join(raw, "index.ts"), path.join(raw, "index.js"));
    }
    for (const candidate of candidates) {
      if (existsSync(candidate)) return normalizeRel(root, candidate);
    }
  }
  return null;
}

const SKIP_DIRS = new Set(["__pycache__", "node_modules", "dist"]);

function listCodeFiles(root: string, dirRel: string, excludeDirRels: ReadonlySet<string>): string[] {
  const start = path.resolve(root, dirRel);
  if (!existsSync(start)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (excludeDirRels.has(normalizeRel(root, full))) continue;
        walk(full);
      } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
        out.push(normalizeRel(root, full));
      }
    }
  };
  walk(start);
  return out;
}

export interface ModuleImportGraphs {
  forward: Map<string, Set<string>>;
  reverse: Map<string, Set<string>>;
}

export function buildRuntimeModuleGraphs(root: string): ModuleImportGraphs {
  const forward = new Map<string, Set<string>>();
  const reverse = new Map<string, Set<string>>();
  const exclude = new Set<string>();
  const files = [
    ...listCodeFiles(root, "src/tax", exclude),
    ...listCodeFiles(root, "src/pipeline", exclude),
    ...listCodeFiles(root, "src/ai/native-pdf", exclude),
    ...listCodeFiles(root, "formal/z3", exclude),
  ];

  const queued = new Set(files);
  for (const rel of files) {
    const text = readFileSync(path.resolve(root, rel), "utf8");
    let fwd = forward.get(rel);
    if (!fwd) {
      fwd = new Set<string>();
      forward.set(rel, fwd);
    }
    for (const spec of extractRuntimeRelativeImports(rel, text)) {
      const imported = resolveModuleSpecifier(root, rel, spec);
      if (!imported) continue;
      if (!queued.has(imported) && /\.(?:ts|js)$/.test(imported)) {
        queued.add(imported);
        files.push(imported);
      }
      fwd.add(imported);
      let rev = reverse.get(imported);
      if (!rev) {
        rev = new Set<string>();
        reverse.set(imported, rev);
      }
      rev.add(rel);
    }
  }
  return { forward, reverse };
}

export function transitiveClosure(graph: ReadonlyMap<string, ReadonlySet<string>>, seeds: readonly string[]): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const seed of seeds) {
    if (!visited.has(seed)) {
      visited.add(seed);
      queue.push(seed);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (current === undefined) continue;
    const neighbors = graph.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

const CORE_CHECKS_SHARED_ROOTS = ["src/tax/core/line-math.ts", "src/tax/core/params.ts"] as const;

export const REPLAY_SECTION_ROOTS: Readonly<Record<string, readonly string[]>> = {
  qdcg: ["src/tax/brackets.ts", "src/tax/core/params.ts"],
  scheduleDWorksheet: ["src/tax/brackets.ts", "src/tax/core/params.ts"],
  qbi: ["src/tax/form-8995a.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  carry: ["src/tax/schedule-d.ts", "src/tax/core/params.ts"],
  tapers: ["src/tax/core/tapers.ts", "src/tax/core/money.ts"],
  printedTariffs: ["src/tax/core/printed-tariff.ts"],
  "worksheets.scheduleA": ["src/tax/schedule-a.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "worksheets.form8582": ["src/tax/form-8582.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "worksheets.hsa": ["src/tax/core/form-8889.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "worksheets.dependent": [
    "src/tax/dependent-credits.ts",
    "src/tax/dependent-credits-special.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "worksheets.se": ["src/tax/core/self-employment.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.form1116": ["src/tax/credits.ts", "src/tax/core/line-math.ts"],
  "extraForms.form1116Baskets": [
    "src/tax/form-1116-baskets.ts",
    "src/tax/form-1116-vintages.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form6251": ["src/tax/form-6251.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.form8606": ["src/tax/form-8606.ts", "src/tax/core/line-math.ts"],
  "extraForms.retirement": ["src/tax/form-8606.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.form2210": ["src/tax/form-2210.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form2441": ["src/tax/core/form-2441.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.obbb": ["src/tax/obbb-deductions.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.qbiMulti": [
    "src/tax/form-8995a.ts",
    "src/tax/qbi-shared-deductions.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form8582Activities": [
    "src/tax/form-8582.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form461": ["src/tax/form-461.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.schedule8812WorksheetB": [
    "src/tax/schedule-8812-worksheet-b.ts",
    "src/tax/form-8396.ts",
    "src/tax/individual-breaks.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.formCollectionExpansion": ["src/tax/form-collection-expansion.ts", "src/tax/core/schemas.ts"],
  "extraForms.federalStateAllocations": [
    "src/tax/federal-state-allocations.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/params.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form8962": ["src/tax/core/form-8962.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.socialSecurity": ["src/tax/core/social-security.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.nonJointSpouse": ["src/tax/non-joint-spouse-guards.ts"],
  "extraForms.filerFacts": [
    "src/tax/form-4952.ts",
    "src/tax/form-8582.ts",
    "src/tax/obbb-deductions.ts",
    "src/tax/schedule-k1-routing.ts",
    "src/tax/schedule-r.ts",
  ],
  "extraForms.premiumCreditMonths": ["src/tax/core/form-8962.ts"],
  "extraForms.lineItemFlows": [
    "src/tax/dependent-credits-special.ts",
    "src/tax/engine.ts",
    "src/tax/form-4952.ts",
    "src/tax/form-8396.ts",
    "src/tax/k1-self-employment.ts",
    "src/tax/obbb-deductions.ts",
    "src/tax/qbi-shared-deductions.ts",
  ],
  "extraForms.form8959": ["src/tax/additional-medicare.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form8960": ["src/tax/core-engine.ts", "src/tax/federal-other-taxes.ts", "src/tax/form-4952.ts", "src/tax/core/schemas.ts"],
  "extraForms.form8949": ["src/tax/core/capital-adjustments.ts"],
  "extraForms.form8880": ["src/tax/individual-credits.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form8863": ["src/tax/core/form-8863.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form8839": ["src/tax/individual-credits.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.eic": ["src/tax/core/eic.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.creditWaterfall": [
    "src/tax/core-engine.ts",
    "src/tax/core/form-8962.ts",
    "src/tax/core/individual-adjustments.ts",
    "src/tax/form-8396.ts",
    "src/tax/schedule-r.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form982": ["src/tax/form-982.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.form6781": ["src/tax/form-6781.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.section1244": ["src/tax/section-1244.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.nolCarryforward": [
    "src/tax/nol-carryforward.ts",
    "src/tax/engine.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form8615Worksheet": ["src/tax/form-8615-worksheet.ts", "src/tax/core/line-math.ts"],
  "extraForms.form5329Part1": ["src/tax/form-5329-part1.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form5329": [
    "src/tax/form-5329.ts",
    "src/tax/form-5329-ira-excess.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
  ],
  "extraForms.retirementExcise": [
    "src/tax/form-5329.ts",
    "src/tax/form-5329-ira-excess.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
  ],
  "extraForms.form1040x": ["src/tax/form-1040x.ts", "src/tax/engine.ts", "src/tax/core/schemas.ts"],
  "extraForms.seBenefitsBusinesses": ["src/tax/se-benefits-businesses.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.magiAddBacks": [
    "src/tax/core/individual-adjustments.ts",
    "src/tax/ira-deduction.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
  ],
  "extraForms.washSaleChains": ["src/tax/wash-sale-holdings.ts", "src/tax/wash-sale-chains.ts", "src/tax/wash-sale-ledger.ts"],
  "extraForms.crypto1099daLots": ["src/tax/crypto-1099da-lots.ts", "src/tax/form-1099-da-reconcile.ts"],
  "extraForms.equityCompReconciler": ["src/tax/equity-comp-reconciler.ts"],
  "extraForms.form8949Allocation": ["src/tax/form-8949-allocation.ts", "src/tax/form-8949-boxes.ts", "src/tax/core/schemas.ts"],
  "extraForms.pipelineCrossfoot": ["src/pipeline/crossfoot.ts", "src/ai/native-pdf/native-pdf-crossfoot.ts"],
  "extraForms.pipelineDedupeLots": ["src/pipeline/dedupe-lots.ts"],
  "extraForms.disabilityRetirement": [
    "src/tax/disability-retirement.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form8582Depreciation": ["src/tax/form-8582-depreciation.ts", "src/tax/core/money.ts", "src/tax/core/schemas.ts"],
  "extraForms.form8863Merge": ["src/tax/form-8863-merge.ts"],
  "extraForms.pipelineDedupe": ["src/pipeline/dedupe.ts", "src/pipeline/dedupe-info-returns.ts", "src/tax/core/schemas.ts"],
  "extraForms.washSaleRollover": ["src/tax/wash-sale-rollover.ts"],
  "extraForms.priorPacketRollover": ["src/tax/prior-packet-rollover.ts"],
  "extraForms.form7203": ["src/tax/form-7203.ts", "src/tax/core/schemas-pass-through.ts"],
  "extraForms.form6198": ["src/tax/form-6198.ts"],
  "extraForms.form8801": ["src/tax/form-8801.ts", "src/tax/core/line-math.ts"],
  "extraForms.scheduleK1": ["src/tax/schedule-k1-routing.ts", "src/tax/core/schemas.ts"],
  "extraForms.k1SelfEmployment": [
    "src/tax/k1-self-employment.ts",
    "src/tax/core/self-employment.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
  ],
  "extraForms.k1Qbi": ["src/tax/k1-qbi.ts"],
  "extraForms.passThroughGains": [
    "src/tax/pass-through-gains.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.section904j": ["src/tax/section-904j.ts"],
  "extraForms.form2555": ["src/tax/form-2555.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.foreignAssets": ["src/tax/foreign-assets.ts", "src/tax/core/params.ts", "src/tax/core/schemas.ts"],
  "extraForms.statutoryExclusions": ["src/tax/statutory-exclusions.ts", "src/tax/core/line-math.ts"],
  "extraForms.healthExclusions": ["src/tax/health-exclusions.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.stateTaxRefund": ["src/tax/state-tax-refund.ts"],
  "extraForms.charitableGifts": [
    "src/tax/core/charitable-gifts.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.qcd": ["src/tax/qcd.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.dependentCredits": [
    "src/tax/dependent-credits.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.form1099q": ["src/tax/form-1099q.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form4137_8919": ["src/tax/form-4137-8919.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form8815": ["src/tax/form-8815.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.form8958": ["src/tax/form-8958.ts", "src/tax/core/line-math.ts"],
  "extraForms.irc1341": ["src/tax/irc-1341.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.scheduleH": ["src/tax/schedule-h.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.capitalLossSpecial": ["src/tax/capital-loss-special.ts", "src/tax/core/line-math.ts"],
  "extraForms.form6252": ["src/tax/form-6252.ts", "src/tax/core/line-math.ts"],
  "extraForms.form8824": ["src/tax/form-8824.ts", "src/tax/core/line-math.ts"],
  "extraForms.involuntaryConversion": ["src/tax/involuntary-conversion.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.section1045": ["src/tax/section-1045.ts"],
  "extraForms.section83i": ["src/tax/section-83i.ts"],
  "extraForms.carryoverCredits": ["src/tax/carryover-credits.ts"],
  "extraForms.form1116Resolution": ["src/tax/form-1116-baskets.ts", "src/tax/form-1116-warnings.ts"],
  "extraForms.form5695Credits": ["src/tax/form-5695.ts"],
  "extraForms.dependentCareFacts": ["src/tax/core/form-2441.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.foreignTaxVintages": ["src/tax/form-1116-vintages.ts", "src/tax/core/line-math.ts"],
  "extraForms.statementBoxes": ["src/tax/form-8949-boxes.ts", "src/tax/core/schemas.ts"],
  "extraForms.foreignCreditInputs": ["src/tax/foreign-tax-credit.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.foreignIncomeReturn": [
    "src/tax/form-2555.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
    "src/tax/core/schemas.ts",
  ],
  "extraForms.householdEstimateParams": ["src/tax/schedule-h.ts", "src/tax/core/params.ts"],
  "extraForms.occupationRules": ["src/tax/occupation-rules.ts", "src/tax/core/line-math.ts"],
  "extraForms.rentalSafeHarbors": ["src/tax/rental-safe-harbors.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.form8582DepreciationFull": ["src/tax/form-8582-depreciation.ts", "src/tax/core/schemas.ts"],
  "extraForms.seBenefits": ["src/tax/se-benefits.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.scheduleCSafeHarbors": ["src/tax/schedule-c-safe-harbors.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.seIncomeByOwner": ["src/tax/core/self-employment.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.amtWorksheets": ["src/tax/form-6251.ts", "src/tax/form-8801.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.washRollover": ["src/tax/wash-sale-rollover.ts"],
  "extraForms.scheduleCBreaks": ["src/tax/schedule-c-breaks.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.qsbsExclusion": ["src/tax/qsbs.ts", "src/tax/core/line-math.ts"],
  "extraForms.homeSaleExclusion": ["src/tax/home-sale-exclusion.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.opportunityZones": ["src/tax/opportunity-zones.ts", "src/tax/core/line-math.ts"],
  "extraForms.form1099DaReconcile": ["src/tax/form-1099-da-reconcile.ts"],
  "extraForms.capitalLotContext": ["src/tax/capital-lot-context.ts"],
  "extraForms.walletBasis": ["src/tax/crypto-1099da-lots.ts"],
  "extraForms.farmSchedule": ["src/tax/farm-schedule.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.vehicleCostSegregation": ["src/tax/form-4562-vehicles-costseg.ts", "src/tax/core/line-math.ts"],
  "extraForms.casualtyLoss": ["src/tax/form-4684.ts", "src/tax/core/line-math.ts"],
  "extraForms.homeOffice": ["src/tax/form-8829.ts", "src/tax/core/line-math.ts"],
  "extraForms.oilGasProperties": ["src/tax/oil-gas-breaks.ts", "src/tax/core/line-math.ts"],
  "extraForms.oilGasIncomeLimit": ["src/tax/oil-gas-fixed-point.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.yearTableBuilders": ["src/tax/core/params-years-builders.ts"],
  "extraForms.itemizeOrStandard": ["src/tax/deduction-selection.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.filedReturnLines": ["src/tax/filed-values.ts"],
  "extraForms.estimatedTaxPenalty": ["src/tax/form-2210.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.retirementIncome": ["src/tax/form-8606.ts", "src/tax/core/line-math.ts"],
  "extraForms.saleIntervals": ["src/ai/native-pdf/native-pdf-crossfoot.ts"],
  "extraForms.brokerStatement": ["src/ai/native-pdf/native-pdf-crossfoot.ts", "src/ai/native-pdf/native-pdf-statement.ts"],
  "extraForms.boxReview": ["src/pipeline/crossfoot.ts"],
  "extraForms.recordCopies": ["src/pipeline/dedupe-info-returns.ts", "src/pipeline/dedupe.ts"],
  "extraForms.lotCopies": ["src/pipeline/dedupe-lots.ts"],
  "extraForms.returnLedger": ["src/tax/core-engine.ts"],
  "extraForms.breakTables": ["src/tax/core/individual-breaks-params.ts"],
  "extraForms.incomeRouting": ["src/tax/federal-income-sources.ts"],
  "extraForms.equityReview": ["src/tax/equity-comp-reconciler.ts"],
  "extraForms.washIndex": ["src/tax/wash-sale-holdings.ts", "src/tax/wash-sale-ledger.ts"],
  "extraForms.washMatching": ["src/tax/wash-sale-chains.ts", "src/tax/wash-sale-holdings.ts", "src/tax/wash-sale-ledger.ts"],
  "extraForms.iraContributions": ["src/tax/ira-deduction.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.scheduleDNetting": ["src/tax/schedule-d.ts", "src/tax/capital-lot-context.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.macrsSection179": ["src/tax/form-4562.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.specialAdjustments": ["src/tax/special-adjustments.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.eicYearTables": ["src/tax/core/eic-params.ts"],
  "extraForms.traderElection": ["src/tax/trader-mtm.ts", "src/tax/core/line-math.ts"],
  "extraForms.studentRecords": ["src/tax/form-8863-merge.ts"],
  "extraForms.amendedReturn": ["src/tax/form-1040x.ts", "src/tax/filed-values.ts", "src/tax/core/schemas.ts"],
  "extraForms.surtaxLines": ["src/tax/federal-other-taxes.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts", "src/tax/core/schemas.ts"],
  "extraForms.individualLimits": [
    "src/tax/core/individual-adjustments.ts",
    "src/tax/core/social-security.ts",
    "src/tax/individual-credits.ts",
    "src/tax/core/params.ts",
    "src/tax/core/line-math.ts",
  ],
  "extraForms.itemizedLimits": ["src/tax/schedule-a.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.workplaceDeferrals": ["src/tax/core/elective-deferrals.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
  "extraForms.centArithmetic": ["src/tax/core/money.ts"],
  "extraForms.statutoryParams": ["src/tax/core/params.ts"],
  "extraForms.taxBrackets": ["src/tax/brackets.ts", "src/tax/core/money.ts"],
  "extraForms.kiddieTax": ["src/tax/form-8615.ts", "src/tax/core/params.ts", "src/tax/core/line-math.ts"],
};

export const SLOW_SECTIONS: ReadonlySet<string> = new Set([
  "extraForms.form8960",
  "extraForms.creditWaterfall",
  "extraForms.nolCarryforward",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function listPayloadSectionKeys(payload: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(payload)) {
    if (Array.isArray(v)) {
      keys.push(k);
    } else if (isRecord(v)) {
      for (const [subKey, subVal] of Object.entries(v)) {
        if (Array.isArray(subVal)) keys.push(`${k}.${subKey}`);
      }
    }
  }
  return keys;
}

export interface StaticReachability {
  gapReachableTargets: Set<string>;
  sidecarReachableTargets?: Map<string, Set<string>>;
  sectionReachableTargets: Map<string, Set<string> | "all">;
  reloadFilesFor(targetRel: string): string[];
  isGapReachable(targetRel: string): boolean;
  reachableSidecarsFor?(targetRel: string): string[];
  reachableSectionsFor(targetRel: string, allSections: readonly string[]): string[];
}

export function buildStaticReachability(
  root: string,
  allSections: readonly string[],
  sidecars: readonly CertifiedSidecarSpec[] = CERTIFIED_SIDECAR_RUNNERS,
): StaticReachability {
  const graphs = buildRuntimeModuleGraphs(root);
  const sidecarReachableTargets = new Map<string, Set<string>>();
  for (const spec of sidecars) {
    sidecarReachableTargets.set(spec.id, transitiveClosure(graphs.forward, [spec.runnerPath]));
  }
  const gapReachableTargets = sidecarReachableTargets.get("gap-sweep") ?? new Set<string>();
  const sectionReachableTargets = new Map<string, Set<string> | "all">();

  for (const section of allSections) {
    const roots = REPLAY_SECTION_ROOTS[section];
    if (roots === undefined) {
      sectionReachableTargets.set(section, "all");
    } else {
      sectionReachableTargets.set(section, transitiveClosure(graphs.forward, [...CORE_CHECKS_SHARED_ROOTS, ...roots]));
    }
  }

  const reloadCache = new Map<string, string[]>();
  return {
    gapReachableTargets,
    sidecarReachableTargets,
    sectionReachableTargets,
    reloadFilesFor(targetRel: string): string[] {
      let cached = reloadCache.get(targetRel);
      if (cached === undefined) {
        cached = [...transitiveClosure(graphs.reverse, [targetRel])].sort();
        reloadCache.set(targetRel, cached);
      }
      return cached;
    },
    isGapReachable(targetRel: string): boolean {
      return gapReachableTargets.has(targetRel);
    },
    reachableSidecarsFor(targetRel: string): string[] {
      const matched: string[] = [];
      for (const spec of sidecars) {
        if (sidecarReachableTargets.get(spec.id)?.has(targetRel)) matched.push(spec.id);
      }
      return matched;
    },
    reachableSectionsFor(targetRel: string, sections: readonly string[]): string[] {
      const fast: string[] = [];
      const slow: string[] = [];
      for (const section of sections) {
        const reach = sectionReachableTargets.get(section);
        if (reach === undefined || reach === "all" || reach.has(targetRel)) {
          if (SLOW_SECTIONS.has(section)) slow.push(section);
          else fast.push(section);
        }
      }
      return [...fast, ...slow];
    },
  };
}

export function evaluateTargetSliceReachability(
  targets: readonly MutationTarget[],
  reachability: StaticReachability,
): string[] {
  const errors: string[] = [];
  for (const target of targets) {
    if (target.slice.length === 0) {
      const sidecars = reachability.reachableSidecarsFor
        ? reachability.reachableSidecarsFor(target.rel)
        : reachability.isGapReachable(target.rel)
          ? ["gap-sweep"]
          : [];
      if (sidecars.length === 0) {
        errors.push(`${target.rel}: empty slice is not reachable from any wired certified sidecar runner`);
      }
      continue;
    }
    for (const section of target.slice) {
      const reach = reachability.sectionReachableTargets.get(section);
      if (reach === undefined) {
        errors.push(`${target.rel}: slice section "${section}" is missing from REPLAY_SECTION_ROOTS`);
        continue;
      }
      if (reach !== "all" && !reach.has(target.rel)) {
        errors.push(`${target.rel}: slice section "${section}" does not statically reach ${target.rel}`);
      }
    }
  }
  return errors;
}
