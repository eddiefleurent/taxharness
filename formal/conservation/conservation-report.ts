import { prototypes, recordCache, runOrder } from "./conservation-harness.js";
import { verifyMultiBatchConservation } from "./conservation-multibatch.js";
import { engineRecord, project } from "./conservation-oracle.js";
import { ALL_CONSERVATION_KINDS, assertConservationRegistryExhaustive, CONSERVATION_REGISTRY } from "./conservation-registry.js";
import { buildFamilies, observationOrders, parsedTxfRecord } from "./conservation-scenarios.js";
import {
  BASE_CENTS,
  ConservationFailure,
  FINDING_CE,
  PARTY_A,
  SOURCE_A,
  fmt,
  orderText,
  sum,
  type ConservationReport,
  type Family,
  type Observation,
  type RunView,
} from "./conservation-types.js";

function failureText(family: Family, view: RunView): string {
  return [
    family.id,
    orderText(view.order),
    `verdict ${view.verdict} tags ${view.tags.join(",") || "-"}`,
    `expected ${fmt(view.expected)}`,
    `predicted ${fmt(view.predicted)}`,
    `actual ${fmt(view.actual)}`,
    `warnings ${view.warnings.join(" | ") || "-"}`,
  ].join("\n");
}

function isFindingKey(id: string): id is keyof typeof FINDING_CE {
  return id in FINDING_CE;
}

function witnessLines(id: string, family: Family, view: RunView): string[] {
  const ce = isFindingKey(id) ? FINDING_CE[id] : id;
  return [
    `KNOWN finding ${id} (${ce})`,
    `scenario: ${family.id}`,
    `form: ${CONSERVATION_REGISTRY[family.kind].displayName}`,
    `order: ${orderText(view.order)}`,
    `expected: ${fmt(view.expected)}`,
    `actual: ${fmt(view.actual)}`,
    `duplicatesDropped: ${view.duplicatesDropped}`,
    `warnings: ${view.warnings.join(" | ") || "-"}`,
    `oracle agiCents=${view.oracleAgiCents} totalTaxCents=${view.oracleTotalTaxCents}`,
    `actual agiCents=${view.agiCents} totalTaxCents=${view.totalTaxCents}`,
  ];
}

function warnsAboutCrossFormatDuplicate(view: RunView): boolean {
  return view.warnings.some((warning) => warning.startsWith("Possible duplicate "));
}

function warnsAboutLifecycle(family: Family, view: RunView): boolean {
  const hasVoid = family.observations.some((o) => o.lifecycle === "void");
  const hasCorrected = family.observations.some((o) => o.lifecycle === "corrected");
  const voidOk = !hasVoid || view.warnings.some((w) => w.includes("skipped (void statement)"));
  const correctedOk = !hasCorrected || view.warnings.some((w) => w.includes("was replaced by a corrected statement"));
  return voidOk && correctedOk;
}

export function checkFamily(family: Family, views: RunView[], witnesses: Map<string, string[]>): void {
  const signatures = new Set(views.map((view) => view.taxSignature));
  if (signatures.size !== 1) {
    throw new ConservationFailure(1, `tax totals depend on document order\n${family.id}\n${[...signatures].join("\n")}`);
  }
  for (const view of views) {
    if (view.verdict === "unexpected") throw new ConservationFailure(1, failureText(family, view));
    for (const [fingerprint, count] of view.expected) {
      if ((view.actual.get(fingerprint) ?? 0) < count) {
        throw new ConservationFailure(1, `${family.id} omitted an expected record\n${failureText(family, view)}`);
      }
    }
  }
  if (family.expect === "conserved") {
    for (const view of views) {
      const confirmedImport = family.kind === "form_3922" ? "Form 3922 ESPP transfer" : family.kind === "form_1098" ? "Form 1098 record" : undefined;
      const expectedWarning = confirmedImport ? `Imported ${sum(view.expected)} ${confirmedImport}` : undefined;
      const hasPdfDuplicates =
        view.duplicatesDropped > 0 && family.observations.filter((o) => o.channel === "pdf").length > 1;
      const hasStructuredDuplicates =
        view.duplicatesDropped > 0 && family.observations.filter((o) => o.channel === "structured").length > 1;
      const hasCrossFormatIncomeDedupe =
        (family.kind === "1099_int" || family.kind === "1099_div") &&
        family.observations.some((o) => o.channel === "pdf") &&
        family.observations.some((o) => o.channel === "structured") &&
        view.duplicatesDropped > 0;
      const hasCrossFormatLotDedupe =
        family.kind === "1099_b" &&
        family.observations.some((o) => o.channel === "pdf") &&
        family.observations.some((o) => o.channel === "structured") &&
        view.duplicatesDropped > 0;
      const remaining = view.warnings.filter((warning) => {
        if (hasPdfDuplicates && warning.includes("was collapsed as an identical duplicate")) return false;
        if (hasPdfDuplicates && warning.startsWith("Dropped ") && warning.includes("duplicate ")) return false;
        if (hasStructuredDuplicates && warning.includes("duplicate records from an earlier TXF upload with identical content and were dropped.")) return false;
        if (hasCrossFormatIncomeDedupe && warning.includes("were dropped to avoid counting income twice.")) return false;
        if (hasCrossFormatLotDedupe && warning.includes("were dropped to avoid counting gains twice.")) return false;
        if (family.kind === "1099_misc" && warning.includes("subjectToSeTax defaults to false")) return false;
        if (family.kind === "1099_q" && warning.includes("Form 1099-Q was imported")) return false;
        if (family.kind === "1099_k" && warning.includes("Form 1099-K")) return false;
        if (family.kind === "schedule_k1" && warning.includes("Schedule K-1")) return false;
        if (family.kind === "form_1098t" && warning.includes("Form 1098-T")) return false;
        if (family.kind === "form_1095a" && warning.includes("Form 1095-A")) return false;
        if (family.kind === "1099_ltc" && warning.includes("Form 1099-LTC")) return false;
        if (family.kind === "1099_c" && warning.includes("Form 1099-C")) return false;
        return true;
      });
      if (expectedWarning ? remaining.length !== 1 || !remaining[0]?.startsWith(expectedWarning) : remaining.length !== 0) {
        throw new ConservationFailure(1, `${family.id} raised an unexpected warning\n${failureText(family, view)}`);
      }
      if (view.verdict !== "conserved" || view.taxSignature !== view.oracleSignature) {
        throw new ConservationFailure(1, failureText(family, view));
      }
    }
    return;
  }
  if (family.expect === "lifecycle") {
    for (const view of views) {
      if (!warnsAboutLifecycle(family, view)) {
        throw new ConservationFailure(1, `${family.id} missing expected lifecycle warning\n${failureText(family, view)}`);
      }
      if (view.verdict !== "conserved" || view.taxSignature !== view.oracleSignature) {
        throw new ConservationFailure(1, failureText(family, view));
      }
    }
    return;
  }
  for (const view of views) {
    if (view.verdict === "changed") throw new ConservationFailure(4, `CHANGED finding ${family.expect}\n${failureText(family, view)}`);
    if (!warnsAboutCrossFormatDuplicate(view)) {
      throw new ConservationFailure(1, `${family.id} did not warn about the cross-format duplicate\n${failureText(family, view)}`);
    }
    if (view.verdict !== "known" || view.tags.join("+") !== family.expect || view.taxSignature === view.oracleSignature) {
      throw new ConservationFailure(1, failureText(family, view));
    }
  }
  const [firstView] = views;
  if (!witnesses.has(family.expect)) {
    if (firstView === undefined) throw new ConservationFailure(1, `${family.id} has no observations for ${family.expect}`);
    witnesses.set(family.expect, witnessLines(family.expect, family, firstView));
  }
}

function assertChannelsAgree(): void {
  for (const kind of ["1099_int", "1099_div", "1099_b"] as const) {
    const observation: Observation = {
      obsId: "channel",
      sourceId: SOURCE_A,
      kind,
      channel: "pdf",
      party: PARTY_A,
      amountCents: BASE_CENTS,
    };
    const direct = project(kind, engineRecord(observation));
    const parsed = project(kind, parsedTxfRecord({ ...observation, channel: "structured" }));
    if (direct !== parsed) throw new Error(`PDF and TXF fingerprints differ for ${kind}\n${direct}\n${parsed}`);
  }
}

export async function verifySourceConservation(): Promise<ConservationReport> {
  assertConservationRegistryExhaustive();
  assertChannelsAgree();
  const families = buildFamilies();
  const coveredKinds = new Set(families.map((family) => family.kind));
  for (const kind of ALL_CONSERVATION_KINDS) {
    if (!coveredKinds.has(kind)) {
      throw new ConservationFailure(1, `missing single-batch conservation scenarios for registered kind ${kind}`);
    }
  }
  const recordFor = recordCache();
  const witnesses = new Map<string, string[]>();
  let scenarios = 0;
  const passes: string[] = [];
  for (const family of families) {
    const protos = prototypes(family.kind, family.observations, recordFor);
    const views: RunView[] = [];
    for (const order of observationOrders(family)) {
      views.push(await runOrder(family, order, recordFor, protos));
      scenarios += 1;
    }
    checkFamily(family, views, witnesses);
    const conserved = views.every((view) => view.verdict === "conserved" && view.totalTaxCents > 0);
    if (family.id.startsWith("duplicate-") && family.observations.every((o) => o.channel === "structured")) {
      if (!conserved || views.some((view) => view.duplicatesDropped !== 1)) {
        throw new ConservationFailure(1, `${family.id} must drop one duplicate TXF record in every order`);
      }
      passes.push(`PASS ${family.id} (CE-C2)`);
    }
  }
  const multiBatch = await verifyMultiBatchConservation();
  scenarios += multiBatch.scenarios;
  passes.push(...multiBatch.lines);
  const findings = [...witnesses.keys()].sort((a, b) => a.localeCompare(b));
  return {
    scenarios,
    findings,
    lines: [...passes, ...findings.flatMap((id) => witnesses.get(id) ?? [])],
  };
}

export { ConservationFailure };
