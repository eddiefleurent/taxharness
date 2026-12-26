import type { PrCheckCommand } from "./pr-check-plan.js";

export interface ProgressStep {
  name: string;
  kind: string;
  commands: readonly PrCheckCommand[];
}

export interface ProgressOutcome {
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  reason: string | null;
  summary?: readonly string[];
}

const MUTATION_SUMMARY_LINE = /^(module |src\/\S+ +\d|kill rate: )/;

export function mutationSummaryLines(output: string): string[] {
  return output.split(/\r?\n/).filter((line) => MUTATION_SUMMARY_LINE.test(line));
}

export interface PrCheckProgress {
  heartbeatMs?: number;
  onStepStart?: (step: ProgressStep) => void;
  onStepFinish?: (step: ProgressStep, outcome: ProgressOutcome) => void;
  onCommandStart?: (step: ProgressStep, command: PrCheckCommand, index: number, total: number) => void;
  onHeartbeat?: (step: ProgressStep, command: PrCheckCommand, elapsedMs: number, lastOutput: string) => void;
}

export interface HeartbeatHandle {
  note: (chunk: string) => void;
  stop: () => void;
}

export function formatPrCheckCommand(command: PrCheckCommand): string {
  return [command.command, ...command.args].join(" ");
}

export function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export function startHeartbeat(
  step: ProgressStep,
  command: PrCheckCommand,
  intervalMs: number | undefined,
  sink: PrCheckProgress["onHeartbeat"],
): HeartbeatHandle {
  if (sink === undefined || intervalMs === undefined || intervalMs <= 0) {
    return { note: () => undefined, stop: () => undefined };
  }
  const started = performance.now();
  let lastOutput = "";
  const timer = setInterval(() => {
    sink(step, command, Math.round(performance.now() - started), lastOutput);
  }, intervalMs);
  timer.unref();
  return {
    note: (chunk: string) => {
      const lines = chunk
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length === 0) return;
      const raw = lines.at(-1) ?? "";
      const clean = Array.from(raw, (ch) => {
        const code = ch.charCodeAt(0);
        return code < 32 || code === 127 ? " " : ch;
      }).join("");
      lastOutput = clean.slice(-160);
    },
    stop: () => clearInterval(timer),
  };
}

export function createStderrProgress(env: NodeJS.ProcessEnv = process.env): PrCheckProgress {
  const write = (line: string) => process.stderr.write(`${line}\n`);
  const heartbeatMs = parsePositiveInt(env.TAXHARNESS_PR_CHECK_HEARTBEAT_MS) ?? 30_000;
  return {
    heartbeatMs,
    onStepStart: (step) => {
      if (step.commands.length === 0) write(`[pr-check] start ${step.name}`);
      else if (step.commands.length === 1 && step.commands[0] !== undefined) {
        write(`[pr-check] start ${step.name}: ${formatPrCheckCommand(step.commands[0])}`);
      } else write(`[pr-check] start ${step.name} (${step.commands.length} commands)`);
    },
    onCommandStart: (step, command, index, total) => {
      write(`[pr-check] run ${step.name} [${index + 1}/${total}]: ${formatPrCheckCommand(command)}`);
    },
    onStepFinish: (step, outcome) => {
      const label = outcome.status === "passed" ? "PASS" : outcome.status === "failed" ? "FAIL" : "SKIP";
      const reason = outcome.reason === null ? "" : ` (${outcome.reason})`;
      write(`[pr-check] ${label} ${step.name} ${outcome.durationMs} ms${reason}`);
      for (const line of outcome.summary ?? []) write(line);
    },
    onHeartbeat: (step, command, elapsedMs, lastOutput) => {
      const seconds = (elapsedMs / 1000).toFixed(1);
      const tail = lastOutput.length === 0 ? "" : `; last output: ${lastOutput}`;
      write(`[pr-check] running ${step.name} (${formatPrCheckCommand(command)}) for ${seconds}s${tail}`);
    },
  };
}
