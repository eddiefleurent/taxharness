import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import { sanitizeSchemaIssues } from "../../src/ai/native-pdf/native-pdf-schema.js";
import { type CallTelemetry, estimateCostUsd, parseUsage } from "../../src/ai/telemetry.js";
import { bank, envelope, run } from "../helpers/native-pdf-run.js";
import { runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

const ssn = (rng: SeededRng) => `${rng.digits(3)}-${rng.digits(2)}-${rng.digits(4)}`;
const word = (rng: SeededRng) => rng.pick(["Alvarez", "Whitfield", "Okonkwo", "Marisol", "Thaddeus", "Quill"]) + rng.digits(3);
const amount = (rng: SeededRng) => `${rng.int(1, 999_999)}.${rng.digits(3)}`;
const ISSUE = /^[A-Za-z0-9*?.$]+\|[a-z_]+(?:\|expected=[a-z]+)?(?:\|received=[a-z]+)?$/;

function hostileWire(rng: SeededRng, secrets: string[]) {
  const name = word(rng);
  const id = ssn(rng);
  const money = amount(rng);
  secrets.push(name, id, money);
  return rng.pick([
    { ...envelope, legibility: name },
    { ...envelope, pageKind: id },
    { ...envelope, form1099Ints: [{ ...bank, payerOrEmployerName: `${name} ${id}`.repeat(20), box1Interest: money }] },
    { ...envelope, form1099Ints: [{ ...bank, box1Interest: money }], [name]: id },
    { ...envelope, w2s: [{ employeeName: name, box1Wages: 42, box2FedWithheld: id }] },
    { ...envelope, taxYear: id, form1099Divs: [{ ...bank, box1aOrdinaryDividends: money }] },
  ]);
}

describe("sanitized schema validation telemetry", () => {
  it("never carries raw strings, amounts or identifiers from a rejected transcription", async () => {
    await runAsyncProperty({
      name: "schema issues leak nothing",
      runs: 30,
      baseSeed: 0x5c4e,
      generate: (rng) => {
        const secrets: string[] = [];
        return { wire: hostileWire(rng, secrets), secrets };
      },
      check: async ({ wire, secrets }) => {
        const { telemetry } = await run({ a: [wire, wire], b: [wire, wire] });
        const failed = telemetry.filter((call) => call.error === "schema_validation");
        expect(failed.length).toBeGreaterThan(0);
        for (const call of failed) {
          expect(call.schemaIssues?.length).toBeGreaterThan(0);
          expect(call.schemaIssues!.length).toBeLessThanOrEqual(5);
          for (const issue of call.schemaIssues!) expect(issue).toMatch(ISSUE);
        }
        const serialized = JSON.stringify(telemetry);
        for (const secret of secrets) expect(serialized).not.toContain(secret);
      },
    });
  });

  it("normalizes array indices and replaces unknown path segments", () => {
    runProperty({
      name: "issue paths sanitized",
      runs: 40,
      baseSeed: 0x5c4f,
      generate: (rng) => ({ index: rng.int(0, 199), secret: ssn(rng), name: word(rng) }),
      check: ({ index, secret, name }) => {
        const issues = sanitizeSchemaIssues({
          issues: [
            { path: ["capitalLots", index, "proceeds"], code: "invalid_type", expected: "string", message: "received number" },
            { path: [name, secret], code: secret, expected: name, received: secret, input: secret },
            { path: `form1099Ints[${index}].box1Interest`, code: "too_many_decimals" },
          ],
        });
        expect(issues).toEqual([
          "capitalLots.*.proceeds|invalid_type|expected=string|received=number",
          "?.?|unknown",
          "form1099Ints.*.box1Interest|too_many_decimals",
        ]);
      },
    });
  });

  it("names the path of an invalid printed amount without its value", () => {
    let caught: unknown;
    try {
      parseNativeTranscription(JSON.stringify({ ...envelope, form1099Ints: [{ ...bank, box1Interest: "12.345" }] }));
    } catch (err) {
      caught = err;
    }
    expect(sanitizeSchemaIssues(caught)).toEqual(["form1099Ints.*.box1Interest|too_many_decimals"]);
  });
});

describe("cached prompt tokens and reported cost", () => {
  it("parses cached tokens from either usage shape and summarizes reported-cost share", () => {
    runProperty({
      name: "cached token summary",
      runs: 40,
      baseSeed: 0xcac4,
      generate: (rng) =>
        Array.from({ length: rng.int(1, 6) }, () => ({
          prompt: rng.int(0, 50_000),
          cached: rng.int(0, 50_000),
          completion: rng.int(0, 5_000),
          anthropic: rng.bool(),
          reported: rng.bool(),
          cost: rng.int(0, 10_000) / 1_000_000,
        })),
      check: (calls) => {
        const telemetry: CallTelemetry[] = calls.map((c) => {
          const usage = parseUsage(
            c.anthropic
              ? {
                  input_tokens: c.prompt,
                  output_tokens: c.completion,
                  cache_read_input_tokens: c.cached,
                  ...(c.reported ? { cost: c.cost } : {}),
                }
              : {
                  prompt_tokens: c.prompt,
                  completion_tokens: c.completion,
                  prompt_tokens_details: { cached_tokens: c.cached },
                  ...(c.reported ? { cost: c.cost } : {}),
                },
          );
          expect(usage.cachedPromptTokens).toBe(c.cached);
          const cost = estimateCostUsd("anthropic/claude-haiku-5.5", usage);
          return {
            stage: "extract_a",
            model: "anthropic/claude-haiku-5.5",
            promptTokens: usage.promptTokens,
            cachedPromptTokens: usage.cachedPromptTokens,
            completionTokens: usage.completionTokens,
            estimatedCostUsd: cost.costUsd,
            costReported: cost.reported,
            latencyMs: 0,
            escalated: false,
            shadowDisagreements: 0,
            ok: true,
          };
        });
        expect(telemetry).toHaveLength(calls.length);
        expect(telemetry.reduce((sum, call) => sum + (call.cachedPromptTokens ?? 0), 0)).toBe(calls.reduce((n, c) => n + c.cached, 0));
        expect(telemetry.reduce((sum, call) => sum + (call.promptTokens ?? 0), 0)).toBe(calls.reduce((n, c) => n + c.prompt, 0));
        expect(telemetry.filter((call) => call.costReported)).toHaveLength(calls.filter((c) => c.reported).length);
      },
    });
    expect(parseUsage({ prompt_tokens_details: { cached_tokens: -1 } }).cachedPromptTokens).toBeNull();
    expect(parseUsage(undefined).cachedPromptTokens).toBeNull();
  });
});
