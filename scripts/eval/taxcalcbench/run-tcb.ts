import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { calculateReturn } from "../../../src/tax/engine.js";
import { type AnswerKey, type GradedCell, gradeHousehold, score, topDiscrepancies } from "./compare.js";
import { indexCorrections } from "./corrections.js";
import { mapHousehold, mergeExtractedInput } from "./mapper.js";
import { priorReturnFactsFromPdf } from "./prior-return.js";
import { Baseline, type LineReport, lineReport, regressions } from "./regression.js";
import { includeRentalTrades } from "./rental-qbi.js";
import { applyScheduleBOwners } from "./scheduleb-link.js";
import { applyScheduleCLinkage } from "./schedulec-link.js";
import { isJurisdiction } from "./scoring-fields.js";
import { captureSynthetic, digestPriorReturn, snapshot } from "./snapshots.js";

const USAGE =
  "bun scripts/eval/taxcalcbench/run-tcb.ts --tcb <checkout> [--household <id> ...] [--state <us|ca|il|ny|va>] [--limit <n>] [--baseline FILE | --record-baseline FILE] [--snapshot NAME [--live-missing] | --no-pdf]";
const HOUSEHOLD = /^ty25-(us|ca|il|ny|va)-\d{3}$/;
const KEYS = ["published", "corrected"] as const;

function safePath(root: string, path: string): string {
  const resolved = realpathSync(path);
  if (resolved.split(sep).join("/").includes("/data/private/") || resolved.endsWith(`${sep}data${sep}private`)) {
    throw new Error("Use synthetic TaxCalcBench fixtures only. data/private/ is forbidden.");
  }
  const fromRoot = relative(root, resolved);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`)) throw new Error("Fixture path leaves the TaxCalcBench checkout");
  return resolved;
}

function formatScore(cells: readonly GradedCell[], key: AnswerKey): string {
  const { exact, withinOne, total, unavailable } = score(cells, key);
  const percent = (n: number) => ((100 * n) / total).toFixed(1);
  return `${key} ${percent(exact)}% exact (${exact}/${total}), ${percent(withinOne)}% within $1 (${withinOne}/${total}), ${unavailable} unavailable`;
}

async function run(): Promise<void> {
  const { values } = parseArgs({
    options: {
      tcb: { type: "string" },
      household: { type: "string", multiple: true },
      state: { type: "string" },
      limit: { type: "string" },
      snapshot: { type: "string" },
      "live-missing": { type: "boolean" },
      "no-pdf": { type: "boolean" },
      baseline: { type: "string" },
      "record-baseline": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!values.tcb) throw new Error(`Missing --tcb. Usage: ${USAGE}`);
  const record = values["record-baseline"];
  if (values.baseline !== undefined || record !== undefined) {
    if (values["live-missing"] || values.baseline === "" || record === "" || (values.baseline !== undefined && record !== undefined))
      throw new Error("Choose one nonempty baseline path for offline evaluation only");
  }
  const previous = values.baseline ? Baseline.parse(JSON.parse(readFileSync(values.baseline, "utf8"))) : undefined;
  const report: LineReport = {};
  const selected = new Set(values.household);
  if (values.household?.some((id) => !HOUSEHOLD.test(id))) throw new Error("Invalid TY2025 household ID");
  const state = values.state?.toLowerCase();
  if (state !== undefined && !isJurisdiction(state)) throw new Error("Unknown TY2025 jurisdiction");
  const limit = values.limit === undefined ? Number.MAX_SAFE_INTEGER : Number(values.limit);
  if (values.limit !== undefined && (!/^\d+$/.test(values.limit) || !Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error("--limit must be a positive integer");
  }
  const live = values["live-missing"];
  if (live && !values.snapshot) throw new Error("Live capture requires an explicit --snapshot NAME");
  if (values.snapshot !== undefined && (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(values.snapshot) || values["no-pdf"]))
    throw new Error("Invalid snapshot name or conflicting --no-pdf");
  const name = values.snapshot ?? "default";
  const dir = fileURLToPath(new URL(`../../../.tcb-snapshots/${name}/`, import.meta.url));
  console.log(
    values["no-pdf"] ? "Questionnaire/sidecar only" : `${live ? "Paid capture of missing households" : "Offline replay"} · ${name}`,
  );
  const root = realpathSync(values.tcb);
  const testData = safePath(root, join(root, "tax_calc_bench", "ty25", "test_data"));
  const households = readdirSync(testData, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && HOUSEHOLD.test(entry.name))
    .map((entry) => entry.name)
    .filter((id) => (!selected.size || selected.has(id)) && (state === undefined || id.startsWith(`ty25-${state}-`)))
    .sort()
    .slice(0, limit);
  if (selected.size && households.length !== selected.size)
    throw new Error("Not all requested households are available with those filters");
  if (!households.length) throw new Error("No matching TY2025 households");

  const ledger = fileURLToPath(new URL("./key-corrections.csv", import.meta.url));
  const corrections = indexCorrections(readFileSync(ledger, "utf8"));
  const aggregate: GradedCell[] = [];
  let completed = 0;
  let captureCost = 0;
  let replayCost = 0;
  let currentYearPdfs = 0;
  let snapshots = 0,
    pdfs = 0;
  const strict = { published: 0, corrected: 0 };
  for (const household of households) {
    let stage = "reading fixture";
    try {
      const directory = safePath(root, join(testData, household, "input"));
      const filenames = readdirSync(directory);
      const json = (file: string): unknown => JSON.parse(readFileSync(safePath(root, join(directory, file)), "utf8"));
      const docs = filenames.includes("input.json") ? json("input.json") : undefined;
      const questionnaire = json("remaining_data.json");
      const xml = readFileSync(safePath(root, join(testData, household, "output.xml")), "utf8");
      const jurisdiction = HOUSEHOLD.exec(household)?.[1];
      if (!jurisdiction || !isJurisdiction(jurisdiction)) throw new Error("Invalid jurisdiction");

      stage = "mapping inputs";
      const allPdfs = filenames.filter((file) => file.toLowerCase().endsWith(".pdf")).sort();
      pdfs += allPdfs.length;
      const files = allPdfs.filter((file) => file !== "1040_2024.pdf");
      currentYearPdfs += files.length;
      const priorYearPdfBytes = allPdfs.includes("1040_2024.pdf")
        ? new Uint8Array(readFileSync(safePath(root, join(directory, "1040_2024.pdf"))))
        : undefined;
      const priorReturn = priorYearPdfBytes ? await priorReturnFactsFromPdf(priorYearPdfBytes) : undefined;
      const {
        input: base,
        warnings,
        retirement,
        scheduleCLinkage,
        scheduleBOwners: scheduleB,
        saltElection,
      } = mapHousehold(questionnaire, jurisdiction, { documents: docs, priorReturn });
      if (files.length !== allPdfs.length) warnings.push("Prior-year 1040 excluded from current-year extraction");
      let input = base;
      if (files.length && docs === undefined && !values["no-pdf"]) {
        stage = "loading extraction snapshot";
        const pdfs = files.map((filename) => ({
          filename,
          content: new Uint8Array(readFileSync(safePath(root, join(directory, filename)))),
        }));
        const priorYearPdf = priorYearPdfBytes;
        const { data, fresh } = await snapshot(
          dir,
          household,
          pdfs,
          base,
          live ? () => captureSynthetic(household, pdfs, base, priorYearPdf) : undefined,
          priorYearPdf ? digestPriorReturn(priorYearPdf) : undefined,
        );
        if (fresh) captureCost += data.costUsd;
        else replayCost += data.costUsd;
        input = applyScheduleBOwners(
          applyScheduleCLinkage(mergeExtractedInput(base, data.taxInput, retirement, saltElection), files, scheduleCLinkage),
          files,
          scheduleB,
        );
        snapshots += files.length;
        warnings.push(
          `${fresh ? "Captured" : "Replayed"} ${files.length} PDFs · ${data.pagesNeedingReview} pages need review · ${data.warnings} import warnings · original cost USD ${data.costUsd}`,
        );
      } else if (files.length) warnings.push(`${files.length} PDFs skipped (${docs === undefined ? "--no-pdf" : "structured sidecar"})`);
      stage = "calculating return";
      input = includeRentalTrades(input, questionnaire);
      const result = calculateReturn(input);
      for (const warning of result.warnings) warnings.push(`Engine warning ${warning.code}`);
      for (const invariant of result.invariants) warnings.push(`Engine invariant ${invariant.code}`);

      stage = "grading";
      const cells = gradeHousehold(household, jurisdiction, xml, input, result, corrections);
      report[household] = lineReport(cells);
      aggregate.push(...cells);
      completed++;
      for (const key of KEYS) if (cells.length && cells.every((c) => c.actual === c[key])) strict[key]++;
      console.log(`${household} | ${KEYS.map((key) => formatScore(cells, key)).join(" | ")}`);
      for (const warning of new Set(warnings)) console.log(`  - ${warning}`);
    } catch (error) {
      const message = error instanceof Error && stage !== "reading fixture" && stage !== "calculating return" ? ` (${error.message})` : "";
      console.error(`${household} failed while ${stage}${message}`);
      if (live) break;
    }
  }

  console.log(`\nHouseholds graded: ${completed}/${households.length}`);
  if (completed !== households.length) process.exitCode = 1;
  console.log(`Current-year PDFs in snapshots: ${snapshots}/${currentYearPdfs}. Prior returns excluded: ${pdfs - currentYearPdfs}.`);
  console.log(
    `Reported cost for completed captures: USD ${captureCost.toFixed(7)}. Historical cost of replayed snapshots: USD ${replayCost.toFixed(7)}.`,
  );
  if (completed !== households.length || !aggregate.length) return;
  if (record || previous) {
    const current = Baseline.parse(report);
    if (record) writeFileSync(record, `${JSON.stringify(current, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    if (previous) {
      const failures = regressions(previous, current);
      for (const failure of failures) console.error(failure);
      console.log(`Baseline failures: ${failures.length}`);
      if (failures.length) process.exitCode = 1;
    }
  }
  for (const key of KEYS) {
    console.log(`All scored lines exact (${key}): ${strict[key]}/${households.length}`);
    console.log(`Aggregate ${formatScore(aggregate, key)}`);
    console.log(`Top systematic discrepancies (${key}):`);
    for (const row of topDiscrepancies(aggregate, key)) {
      console.log(
        `  ${row.label}: ${row.count} mismatches (${row.high} high, ${row.low} low); mean absolute $ ${row.meanAbsoluteDollars.toFixed(2)}`,
      );
    }
  }
}

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : "TaxCalcBench evaluation failed");
  process.exitCode = 1;
}
