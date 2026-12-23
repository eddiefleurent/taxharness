import { runHttp } from "./test-mcp-live-http.js";
import { createLiveChecks } from "./test-mcp-live-shared.js";
import { runStdio } from "./test-mcp-live-stdio.js";

async function main(): Promise<void> {
  const ctx = createLiveChecks();
  await runStdio(ctx);
  await runHttp(ctx);
  const { passed, failed } = ctx.summary();
  console.log(`\nMCP live smoke: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

await main();
