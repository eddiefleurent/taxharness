import { z } from "zod";
import { form1040LineLabels } from "./core/index.js";
import {
  FilingStatusSchema,
  RoundingModeSchema,
  StateCodeSchema,
  type TaxReturnInput,
  TaxReturnInputSchema,
  TaxYearSchema,
} from "./core/schemas.js";
import { type FiledLineEvidence, FiledLineEvidenceSchema, filedLineShape, stateMatchesForm } from "./filed-packet-evidence.js";
import type { TaxCalculationResult } from "./results.js";
import { comparablePacketLines, PACKET_FORMS, type PacketLine, packetKey, SCHEDULE_2_LAYOUTS } from "./second-opinion-lines.js";

export { comparablePacketLines, PACKET_FORMS, type PacketLine, packetKey };

const FiledLineSchema = z.strictObject({ ...filedLineShape, evidence: FiledLineEvidenceSchema.optional() }).refine(stateMatchesForm);

export const AuditInputSchema = TaxReturnInputSchema.strict().safeExtend({
  taxYear: TaxYearSchema,
  filingStatus: FilingStatusSchema,
  state: StateCodeSchema,
  roundingMode: RoundingModeSchema,
});

export const FiledPacketSchema = z.strictObject({
  taxYear: TaxYearSchema.optional(),
  schedule2Layout: z.enum(SCHEDULE_2_LAYOUTS).optional(),
  lines: z.array(FiledLineSchema).min(1).max(500),
  input: AuditInputSchema.optional(),
  inputsConfirmed: z.boolean().default(false),
});
export type FiledPacket = z.output<typeof FiledPacketSchema>;
export type SecondOpinionStatus = "match" | "input_mismatch" | "computation_disagreement" | "unresolved" | "not_compared";
export interface SecondOpinionRow {
  index: number;
  form: PacketLine["form"];
  line: string | null;
  state?: string | undefined;
  status: SecondOpinionStatus;
  filedCents: number;
  workspaceCents: number | null;
  replayCents: number | null;
  deltaCents: number | null;
  worksheet: string | null;
  evidence?: FiledLineEvidence;
}
export type SecondOpinionReport = ReturnType<typeof secondOpinion>;

function uniqueRows(rows: PacketLine[]) {
  const values = new Map<string, number | null>();
  for (const row of rows) {
    const key = packetKey(row);
    values.set(key, values.has(key) ? null : row.amountCents);
  }
  return values;
}

function canonical<T extends PacketLine>(row: T, year: number | undefined): T {
  if (row.form !== "Form 1040" || !year || year < 2025) return row;
  const labels = form1040LineLabels(year);
  const line = new Map<string, string>([
    ["7", labels.capitalGain],
    ["11", labels.agi],
    ["12", labels.deduction],
    ["24", labels.totalTax],
  ]).get(row.line);
  return line && line !== row.line ? { ...row, line } : row;
}

function safeDelta(a: number, b: number): number | null {
  const difference = BigInt(a) - BigInt(b);
  return Number.isSafeInteger(Number(difference)) ? Number(difference) : null;
}

function worksheetFor(row: PacketLine, values: Map<string, number | null>, replay: number, totalTaxLine: string) {
  const readAmount = (line: string) => values.get(packetKey({ ...row, line }));
  const noPenalty = readAmount("38") === 0;
  const verify = (a: string, b: string, sign: 1 | -1, floor = false) => {
    const first = readAmount(a),
      second = readAmount(b);
    if (first == null || second == null) return null;
    const total = BigInt(first) + BigInt(sign) * BigInt(second);
    return (floor && total < 0n ? 0n : total) === BigInt(replay) ? `${row.form} ${a}${sign === 1 ? " + " : " − "}${b}` : null;
  };
  if (row.form === "Form 1040") {
    if (row.line === "11" || row.line === "11a") return verify("9", "10", -1);
    if (row.line === "34") return verify("33", totalTaxLine, -1, true);
    if (noPenalty && row.line === "37") return verify(totalTaxLine, "33", -1, true);
  }
  if (row.form === "Schedule D" && row.line === "16") return verify("7", "15", 1);
  if (row.form === "Form 8949" && row.line.endsWith(".h")) {
    const prefix = row.line.slice(0, -1);
    const proceeds = readAmount(`${prefix}d`),
      basis = readAmount(`${prefix}e`),
      adjustment = readAmount(`${prefix}g`);
    if (proceeds != null && basis != null && adjustment != null && BigInt(proceeds) - BigInt(basis) + BigInt(adjustment) === BigInt(replay))
      return "Form 8949 (d) − (e) + (g)";
  }
  return null;
}

function replayEligible(packet: FiledPacket, year: number) {
  return packet.inputsConfirmed && packet.taxYear === year && packet.input?.taxYear === year && !packet.input.unreadPages?.length;
}

export function secondOpinion(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  packet: FiledPacket,
  calculate: (input: TaxReturnInput) => TaxCalculationResult,
) {
  const year = result.federal.taxYear;
  const totalTaxLine = form1040LineLabels(year).totalTax;
  const aligned = packet.taxYear === year && input.taxYear === year;
  const warnings: string[] = [];
  const packetOptions = packet.schedule2Layout ? { schedule2Layout: packet.schedule2Layout } : undefined;
  const workspace = uniqueRows(comparablePacketLines(input, result, packetOptions));
  const lines = packet.lines.map((row) => canonical(row, packet.taxYear));
  const filed = uniqueRows(lines);
  if (
    aligned &&
    year >= 2026 &&
    packet.schedule2Layout === undefined &&
    lines.some((row) => row.form === "Schedule 2" && (row.line === "11" || row.line === "12" || row.line === "13"))
  )
    warnings.push(
      'This 2026 packet has no schedule2Layout version. Confirm whether Schedule 2 lines 11, 12 and 13 use the legacy or 2026 layout; set schedule2Layout to "legacy" for older extracted JSON.',
    );
  let replay: Map<string, number | null> | undefined;
  if (!aligned) warnings.push("Verify that the filed packet and the workspace have the same tax year. No amounts were compared.");
  else if (result.invariants.length || result.warnings.length || input.unreadPages?.length)
    warnings.push("Review workspace calculation notices, invariants or unread pages before classifying differences.");
  else if (packet.input && packet.input.roundingMode !== input.roundingMode)
    warnings.push("Use the same rounding mode for both returns before attributing differences.");
  else if (packet.input && replayEligible(packet, year)) {
    const computed = calculate(packet.input);
    if (computed.federal.taxYear === year && !computed.invariants.length && !computed.warnings.length)
      replay = uniqueRows(comparablePacketLines(packet.input, computed, packetOptions));
    if (computed.warnings.length) warnings.push("The replay has calculation notices. Review assumptions and source records before acting.");
  }
  if (aligned && input.roundingMode === "cents")
    warnings.push("Cents mode is an estimate. Use whole-dollar inputs on both sides to check a whole-dollar filing.");
  if (aligned && !replay)
    warnings.push(
      "No verified replay: confirm the filed return’s own same-year inputs, including all source records. Differences remain unresolved.",
    );
  const penalty = filed.get(packetKey({ form: "Form 1040", line: "38" }));
  let penaltyReview = false;
  const rows = lines.map((row, index): SecondOpinionRow => {
    const key = packetKey(row);
    const known = workspace.has(key) || replay?.has(key);
    const base = {
      index,
      form: row.form,
      line: known ? row.line : null,
      ...(row.state && { state: row.state }),
      filedCents: row.amountCents,
      ...(row.evidence && { evidence: row.evidence }),
    };
    const current = workspace.get(key);
    const replayCents = replay?.get(key) ?? null;
    if (!aligned || filed.get(key) == null || current == null) {
      return { ...base, status: "not_compared", workspaceCents: null, replayCents: null, deltaCents: null, worksheet: null };
    }
    const deltaCents = safeDelta(current, row.amountCents);
    const comparison = { ...base, workspaceCents: current, replayCents, deltaCents };
    if (deltaCents === null) return { ...comparison, status: "not_compared", worksheet: null };
    if (
      row.form === "Form 1040" &&
      row.line === "37" &&
      penalty !== 0 &&
      (penalty != null || deltaCents !== 0 || (replayCents !== null && replayCents !== row.amountCents))
    ) {
      penaltyReview = true;
      return { ...comparison, replayCents: null, deltaCents: null, status: "unresolved", worksheet: null };
    }
    if (replayCents !== null && replayCents !== row.amountCents) {
      const worksheet = worksheetFor(row, filed, replayCents, totalTaxLine);
      return { ...comparison, status: "computation_disagreement", worksheet };
    }
    if (deltaCents === 0) return { ...comparison, status: "match", worksheet: null };
    return { ...comparison, status: replayCents === null ? "unresolved" : "input_mismatch", worksheet: null };
  });
  const compared = rows.filter((r) => r.status !== "not_compared").length;
  const differences = rows.filter(
    (row) =>
      row.status !== "not_compared" &&
      ((row.deltaCents !== null && row.deltaCents !== 0) || (row.replayCents !== null && row.replayCents !== row.filedCents)),
  ).length;
  const unresolved = rows.filter((row) => row.status === "unresolved").length;
  const get1040 = (line: string) => filed.get(packetKey({ form: "Form 1040", line }));
  const owed = get1040("37");
  const overpayment = get1040("34");
  if (aligned && (penaltyReview || (penalty != null && penalty > 0 && overpayment !== undefined))) {
    const tax = get1040(totalTaxLine);
    const payments = get1040("33");
    const valid = tax != null && tax >= 0 && payments != null && payments >= 0 && penalty != null && penalty >= 0;
    const balance = valid ? BigInt(tax) - BigInt(payments) : null;
    const floor = (value: bigint) => (value < 0n ? 0n : value);
    const complete = balance !== null && penalty != null && owed !== null && overpayment !== null;
    if (!complete)
      warnings.push(
        `Check Form 1040 lines ${totalTaxLine}, 33 and 38 before interpreting the amount owed. Enter a zero penalty only if verified.`,
      );
    else if (
      (owed !== undefined && BigInt(owed) !== floor(balance + BigInt(penalty))) ||
      (overpayment !== undefined && BigInt(overpayment) !== floor(-balance))
    )
      warnings.push(
        "One or more supplied Form 1040 lines 34 and 37 do not reconcile to the filed totals. Line 34 is gross overpayment before the penalty.",
      );
    else if (owed !== undefined)
      warnings.push("Filed Form 1040 line 37 reconciles after the reported line 38 penalty. Replay does not verify that penalty.");
    else warnings.push("Filed Form 1040 line 34 reconciles as gross overpayment before the reported line 38 penalty.");
  }
  if (compared < rows.length)
    warnings.push(
      "Some supplied lines were ambiguous, duplicated, unsupported, out of range or not comparable. Check their packet indexes.",
    );
  if (rows.some((r) => r.status === "computation_disagreement" && !r.worksheet))
    warnings.push("Replay differs from the filed amount without a confirming independent worksheet. Neither result is presumed correct.");
  if (rows.some((r) => r.status === "unresolved" && !(r.form === "Form 1040" && r.line === "37" && penaltyReview)) && replay)
    warnings.push("Some lines are unavailable in the filed-input replay. Check forms and jurisdictions.");
  return {
    taxYear: year,
    filedTaxYear: packet.taxYear ?? null,
    coverage: "supplied_lines_only",
    replayed: Boolean(replay),
    supplied: rows.length,
    compared,
    differences,
    unresolved,
    rows,
    warnings,
  };
}
