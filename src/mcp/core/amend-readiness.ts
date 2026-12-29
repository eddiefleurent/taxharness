import type { FiledPacket, SecondOpinionReport } from "../../tax/index.js";

type Row = SecondOpinionReport["rows"][number];

function indexes(rows: readonly Row[]): number[] {
  return rows.map((row) => row.index);
}

function list(rows: readonly Row[]): string {
  return indexes(rows).join(", ");
}

export function amendmentReadiness(report: SecondOpinionReport, packet: FiledPacket) {
  const actionable = report.rows.filter(
    (row) => row.status !== "match" && row.status !== "not_compared" && row.deltaCents !== null && row.deltaCents !== 0,
  );
  const compared = report.rows.filter((row) => row.status !== "not_compared");
  const unresolved = report.rows.filter((row) => row.status === "unresolved");
  const allComparedMatch = compared.length > 0 && compared.every((row) => row.status === "match");
  const degraded = report.rows.filter((row) => row.evidence?.legibility === "degraded");
  const unsourced = actionable.filter((row) => row.evidence === undefined);
  const disagreements = actionable.filter((row) => row.status === "computation_disagreement");
  const sameYear = report.filedTaxYear === report.taxYear;
  const baselineConfirmed = packet.input !== undefined && packet.inputsConfirmed;
  const hints: string[] = [];
  if (!actionable.length && sameYear) {
    if (allComparedMatch) {
      hints.push("No compared line differs from the workspace, so these lines suggest no Form 1040-X.");
    } else if (unresolved.length > 0) {
      hints.push(
        `Packet indexes ${list(unresolved)} are unresolved; supply Form 1040 lines 24, 33, and 38 to resolve them before ruling out Form 1040-X.`,
      );
    } else if (compared.length === 0) {
      hints.push(
        `No supplied lines could be compared (packet indexes ${list(report.rows)}); supply comparable lines including Form 1040 lines 24, 33, and 38 before ruling out Form 1040-X.`,
      );
    } else {
      const nonMatch = compared.filter((row) => row.status !== "match");
      hints.push(
        `Packet indexes ${list(nonMatch)} did not cleanly match; review them and supply Form 1040 lines 24, 33, and 38 before ruling out Form 1040-X.`,
      );
    }
  } else if (sameYear) {
    const unresolvedWithoutDelta = unresolved.filter((row) => row.deltaCents === null || row.deltaCents === 0);
    if (unresolvedWithoutDelta.length > 0) {
      hints.push(`Packet indexes ${list(unresolvedWithoutDelta)} are unresolved; supply Form 1040 lines 24, 33, and 38 to resolve them.`);
    }
  }
  if (!sameYear) hints.push("Set packet.taxYear to the workspace tax year before preparing Form 1040-X.");
  if (degraded.length) hints.push(`Re-read packet indexes ${list(degraded)} on the filed PDF; their printed amounts were hard to read.`);
  if (unsourced.length) hints.push(`Add page and printedLabel evidence for packet indexes ${list(unsourced)} before relying on them.`);
  if (disagreements.length)
    hints.push(
      `Replay disagrees with the filed computation at packet indexes ${list(disagreements)}. This is not evidence of preparer error.`,
    );
  if (actionable.length && !baselineConfirmed)
    hints.push("Pass the confirmed original return input as amendment.original to taxharness_amend_return.");
  const candidate = actionable.length > 0 && sameYear;
  return {
    candidate,
    ready: candidate && degraded.length === 0 && unsourced.length === 0,
    actionableIndexes: indexes(actionable),
    degradedIndexes: indexes(degraded),
    unsourcedIndexes: indexes(unsourced),
    baselineConfirmed,
    hints,
  };
}

type AmendReadiness = ReturnType<typeof amendmentReadiness>;

export function readinessFromFormFields(readiness: AmendReadiness): AmendReadiness {
  return {
    ...readiness,
    ready: readiness.candidate && readiness.degradedIndexes.length === 0,
    unsourcedIndexes: [],
    hints: readiness.hints.filter((hint) => !hint.startsWith("Add page and printedLabel evidence")),
  };
}
