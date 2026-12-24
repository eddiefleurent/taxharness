import { runAstMutationChecks } from "./formal/z3/bun_sync_runner_ast_checks.js";

const input = JSON.parse(await Bun.stdin.text());
runAstMutationChecks(input);
console.log("RESULT ok");
