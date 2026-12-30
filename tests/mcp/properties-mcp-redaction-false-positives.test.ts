import { describe, expect, it } from "vitest";
import { collectCallerLabels, createDiagnosticSanitizer } from "../../src/mcp/core/sanitize.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const STATE_CODES = ["CA", "OR", "IN", "ID", "ME", "OH", "OK", "HI", "LA", "DE", "AL"] as const;
const WORDS = ["or", "in", "id", "me", "oh", "ok", "hi", "la", "de", "al", "is", "of", "to", "on", "no", "a"] as const;
const PROSE = `Residency is incomplete or inconsistent in ${STATE_CODES.join(", ")}; ${WORDS.join(" ")} stay readable.`;
const LABEL_KEYS = ["id", "employer", "payer", "name", "description", "firstName", "lastName", "address", "box20LocalityName"] as const;

function anyCase(rng: SeededRng, value: string): string {
  return [...value].map((char) => (rng.bool() ? char.toUpperCase() : char.toLowerCase())).join("");
}

function collected(value: unknown): string[] {
  const labels = new Set<string>();
  collectCallerLabels(value, labels);
  return [...labels];
}

describe("MCP redaction leaves ordinary words and state codes readable", () => {
  it("never treats a state code or short English word in any caller field as a needle", () => {
    runProperty({
      name: "short non-identifying labels",
      runs: 100,
      baseSeed: 9100,
      generate: (rng) => ({ key: rng.pick(LABEL_KEYS), value: anyCase(rng, rng.pick([...STATE_CODES, ...WORDS])) }),
      check: ({ key, value }) => {
        expect(createDiagnosticSanitizer(collected({ rows: [{ [key]: value }] }))(PROSE)).toBe(PROSE);
        expect(createDiagnosticSanitizer([value, ` ${value} `])(PROSE)).toBe(PROSE);
      },
    });
  });

  it("keeps part-year diagnostics intact when record labels equal the residence states", () => {
    runProperty({
      name: "part-year validate diagnostics",
      runs: 60,
      baseSeed: 9200,
      generate: (rng) => {
        const [from, to] = rng.pick([
          ["CA", "OR"],
          ["IN", "ME"],
          ["ID", "OK"],
          ["ME", "CA"],
          ["OR", "IN"],
        ] as const);
        return { from, to, employer: anyCase(rng, from), recordId: anyCase(rng, to) };
      },
      check: ({ from, to, employer, recordId }) => {
        const validate = (share: { apportionmentRatio?: number }) => {
          const result = dispatchToolCall("taxharness_validate", {
            input: {
              taxYear: 2025,
              filingStatus: "single",
              partYearStates: [
                { state: from, residency: "part_year", ...share },
                { state: to, residency: "part_year", ...share },
              ],
              w2s: [{ id: recordId, employer, owner: "primary", box1WagesCents: 8_000_000, box2FedWithheldCents: 900_000 }],
            },
          });
          return result.content[0]?.type === "text" ? result.content[0].text : "";
        };
        const missing = validate({});
        expect(missing).toContain(
          `Complete partYearStates for ${from}, ${to}: residency, and stateSourceIncomeCents or apportionmentRatio.`,
        );
        expect(missing).not.toContain("[redacted]");
        const short = validate({ apportionmentRatio: 0.2 });
        expect(short).toContain("leaving multi-state income allocation incomplete or inconsistent.");
        expect(short).not.toContain("[redacted]");
      },
    });
  });

  it("still redacts names, SSNs, street addresses, account numbers and employers beside state values", () => {
    runProperty({
      name: "real PII stays redacted",
      runs: 100,
      baseSeed: 9300,
      generate: (rng) => ({
        state: rng.pick(STATE_CODES),
        firstName: rng.pick(["Li", "Wu", "Bo", "Ed", "Ng", "Priyanka", "Oren", "Alma"]),
        lastName: rng.pick(["Orwell", "Inman", "Meadows", "Idris", "Calloway"]),
        ssn: `${rng.int(100, 899)}-${rng.int(10, 99)}-${rng.int(1000, 9999)}`,
        address: `${rng.int(10, 9999)} ${rng.pick(["Maple", "Juniper", "Harbor"])} Street`,
        accountNumber: rng.digits(12),
        employer: `${rng.pick(["Cascade", "Sierra", "Willamette"])} ${rng.pick(["Widgets", "Logistics"])} LLC`,
      }),
      check: ({ state, ...pii }) => {
        const sanitize = createDiagnosticSanitizer(collected({ state, filer: pii, w2s: [{ id: state, employer: pii.employer }] }));
        for (const secret of Object.values(pii)) {
          expect(sanitize(`Review ${secret} for ${state} or ME.`)).toBe(`Review [redacted] for ${state} or ME.`);
        }
      },
    });
  });
});
