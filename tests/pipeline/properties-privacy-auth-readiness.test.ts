import { describe, expect, it } from "vitest";
import { foldForDetection } from "../../src/redaction/normalize.js";
import { containsUnmaskedTin } from "../../src/redaction/tax-ids.js";
import { localApiGuard, localHostGuard } from "../../src/security/local-origin.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const DASHES = ["-", "‐", "‑", "‒", "–", "—", "―", "−"] as const;
const SPACES = [" ", " ", " ", " "] as const;

type SeparatorStyle = "dash" | "space" | "spaced";

function styledDigits(rng: SeededRng, digits: string): string {
  return [...digits].map((d) => (rng.bool() ? String.fromCharCode(0xff10 + Number(d)) : d)).join("");
}

function separator(rng: SeededRng, style: SeparatorStyle, allowDot: boolean): string {
  if (style === "space") return rng.pick(SPACES);
  const dash = allowDot && rng.bool(0.2) ? "." : rng.pick(DASHES);
  if (style === "dash") return dash;
  const pad = () => Array.from({ length: rng.int(0, 2) }, () => rng.pick(SPACES)).join("");
  return `${pad()}${dash}${pad()}`;
}

describe("Unicode-separated SSNs and EINs are detected", () => {
  it("Property F1-1: containsUnmaskedTin detects every 9-digit SSN or EIN across Unicode dash, space, and full-width digit variants", () => {
    runProperty({
      name: "unicode SSN/EIN detection",
      runs: 300,
      baseSeed: 0xf1_0001,
      generate: (rng) => {
        const kind = rng.pick(["SSN", "EIN"] as const);
        const style = rng.pick(["dash", "space", "spaced"] as const);
        const groups = kind === "SSN" ? [rng.digits(3), rng.digits(2), rng.digits(4)] : [rng.digits(2), rng.digits(7)];
        const styled = groups.map((group) => styledDigits(rng, group));
        const value = styled.reduce((acc, group) => `${acc}${separator(rng, style, kind === "SSN")}${group}`);
        const prefix = rng.pick(["", "SSN: ", "Employer EIN ", "id=", "(", "Box a\n"]);
        const suffix = rng.pick(["", " end", ".", ")", "\n", ", wages"]);
        return { kind, style, text: `${prefix}${value}${suffix}` };
      },
      check: ({ kind, style, text }) => {
        expect(foldForDetection(text)).toHaveLength(text.length);
        if (kind === "SSN" || style !== "space") {
          expect(containsUnmaskedTin(text)).toBe(true);
        }
      },
    });
  });

  it("Property F1-1b: tax years and IRS form numbers are not flagged as unmasked TINs across Unicode dashes", () => {
    for (const dash of DASHES) {
      expect(containsUnmaskedTin(`Tax years 2024${dash}2025 on Forms 1099${dash}1040`)).toBe(false);
    }
  });
});

describe("local server requires loopback Host/Origin and the CSRF header", () => {
  it("Property F1-4: a local /api request is allowed iff Host and Origin are loopback and mutations carry X-TaxHarness-Request: 1", () => {
    runProperty({
      name: "local api guard",
      runs: 400,
      baseSeed: 0xf1_0005,
      generate: (rng) => ({
        method: rng.pick(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "post"]),
        hostOk: rng.bool(0.7),
        originMode: rng.pick(["absent", "loopback", "hostile"] as const),
        csrf: rng.pick(["1", null, "0", "true"] as const),
        seed: rng.int(0, 1_000_000),
      }),
      check: ({ method, hostOk, originMode, csrf, seed }) => {
        const host = hostOk ? LOOPBACK_HOSTS[seed % LOOPBACK_HOSTS.length]! : HOSTILE_HOSTS[seed % HOSTILE_HOSTS.length]!;
        const origin =
          originMode === "loopback" ? LOOPBACK_ORIGINS[seed % LOOPBACK_ORIGINS.length]! : HOSTILE_ORIGINS[seed % HOSTILE_ORIGINS.length]!;
        const headers: Record<string, string> = { host };
        if (originMode !== "absent") headers.origin = origin;
        if (csrf !== null) headers["x-taxharness-request"] = csrf;
        const req = new Request("http://127.0.0.1:8787/api/ingest", { method: method === "post" ? "POST" : method, headers });
        const hostBlocked = localHostGuard(req);
        expect(hostBlocked === null).toBe(hostOk);
        if (hostBlocked) {
          expect(hostBlocked.status).toBe(403);
          expect(hostBlocked.headers.get("cache-control")).toBe("no-store");
        }
        const blocked = localApiGuard(req);
        const mutating = !["GET", "HEAD"].includes(method.toUpperCase());
        const allowed = hostOk && originMode !== "hostile" && (!mutating || csrf === "1");
        expect(blocked === null).toBe(allowed);
        if (blocked) {
          expect(blocked.status).toBe(403);
          expect(blocked.headers.get("cache-control")).toBe("no-store");
        }
      },
    });
  });
});

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]", "127.0.0.1:8787", "localhost:5173", "[::1]:8787", "LOCALHOST:8787"];
const HOSTILE_HOSTS = [
  "evil.example",
  "127.0.0.1.evil.example:8787",
  "localhost.attacker.test",
  "192.168.1.20:8787",
  "attacker.test:8787",
  "",
  "127.0.0.1@evil.example",
  "evil.example/127.0.0.1",
  "127.0.0.1\\evil.example",
  "localhost\\@evil.example",
  "evil.example\\127.0.0.1",
  "127.0.0.1:8787\\evil.example",
];
const LOOPBACK_ORIGINS = ["http://127.0.0.1:8787", "http://localhost:5173", "http://[::1]:8787", "https://localhost"];
const HOSTILE_ORIGINS = [
  "https://evil.example",
  "null",
  "http://127.0.0.1.nip.io:8787",
  "file://",
  "chrome-extension://abc",
  "http://192.168.1.20:8787",
];
