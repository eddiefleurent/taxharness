import { runWave1CreditChecks } from "./bun_sync_runner_wave1_credits.js";
import { runWave1FederalChecks } from "./bun_sync_runner_wave1_federal.js";
import { runWave1FormChecks } from "./bun_sync_runner_wave1_forms.js";
import { wave1Context } from "./bun_sync_runner_wave1_helpers.js";
import { runWave1PtcChecks } from "./bun_sync_runner_wave1_ptc.js";

export function runWave1Checks(input) {
  const ctx = wave1Context();
  runWave1FederalChecks(input, ctx);
  runWave1PtcChecks(input, ctx);
  runWave1CreditChecks(input, ctx);
  runWave1FormChecks(input, ctx);
}
