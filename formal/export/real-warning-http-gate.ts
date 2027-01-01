import assert from "node:assert/strict";
import { app, type Env } from "../../src/server/app.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import {
  REAL_FEDERAL_BLOCKING_FIXTURES,
  REAL_STATE_BLOCKING_FIXTURES,
} from "../federal/real-emission-fixtures-blocking.js";
import { REAL_CONFIRMABLE_FIXTURES } from "../federal/real-emission-fixtures-confirmable.js";
import { SCOPE_FENCE_FIXTURES } from "../federal/scope-fence-fixtures.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const HTTP_ROUTES = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringField(obj: Record<string, unknown> | null, key: string): string | undefined {
  const value = obj?.[key];
  return typeof value === "string" ? value : undefined;
}

const SAMPLE_VALID_REVIEWED_WARNINGS = ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] as const;

async function assertBlockedHttpFixture(
  fixture: { readonly code: string; readonly draft: TaxReturnInputDraft },
  reviewedWarnings: readonly string[],
  dynamicTemplateLoader: (body: Record<string, unknown>) => Env["LOAD_OFFICIAL_IRS_TEMPLATE"],
  defaultSyntheticStateTemplate: Env["LOAD_OFFICIAL_STATE_TEMPLATE"],
): Promise<number> {
  let checked = 0;
  for (const reviewed of [false, true]) {
    const requestBody: Record<string, unknown> = reviewed
      ? { ...fixture.draft, reviewedWarnings }
      : { ...fixture.draft };
    for (const path of HTTP_ROUTES) {
      const env: Env = {
        LOAD_OFFICIAL_IRS_TEMPLATE: dynamicTemplateLoader(requestBody),
        LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate,
      };
      const response = await app.request(
        `http://localhost${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify(requestBody),
        },
        env,
      );
      const reasonsHeader = (response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").split(",").filter(Boolean);
      assert.equal(response.status, 422, `${fixture.code} reviewed=${String(reviewed)} on ${path} must block with 422`);
      assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `${fixture.code} on ${path} must stay draft`);
      assert.ok(
        reasonsHeader.includes(fixture.code),
        `${fixture.code} on ${path} must report ${fixture.code}, got [${reasonsHeader.join(",")}]`,
      );
      const rawJson: unknown = await response.json();
      const json = isRecord(rawJson) ? rawJson : null;
      assert.equal(asStringField(json, "error"), "export_blocked_not_ready", `${fixture.code} on ${path} error code`);
      checked++;
    }
  }
  return checked;
}

export async function verifyRealWarningFixturesHttpGate(
  dynamicTemplateLoader: (body: Record<string, unknown>) => Env["LOAD_OFFICIAL_IRS_TEMPLATE"],
  defaultSyntheticStateTemplate: Env["LOAD_OFFICIAL_STATE_TEMPLATE"],
): Promise<number> {
  let checked = 0;

  for (const fixture of [...REAL_FEDERAL_BLOCKING_FIXTURES, ...REAL_STATE_BLOCKING_FIXTURES]) {
    const policy = warningReadinessPolicy(fixture.code);
    assert.equal(policy?.disposition, "blocking", `${fixture.code} must be blocking`);
    checked += await assertBlockedHttpFixture(fixture, [fixture.code], dynamicTemplateLoader, defaultSyntheticStateTemplate);
  }

  for (const fixture of SCOPE_FENCE_FIXTURES) {
    checked += await assertBlockedHttpFixture(
      fixture,
      SAMPLE_VALID_REVIEWED_WARNINGS,
      dynamicTemplateLoader,
      defaultSyntheticStateTemplate,
    );
  }

  for (const fixture of REAL_CONFIRMABLE_FIXTURES) {
    const policy = warningReadinessPolicy(fixture.code);
    assert.equal(policy?.disposition, "confirmable", `${fixture.code} must be confirmable`);
    for (const reviewed of [false, true]) {
      const requestBody: Record<string, unknown> = reviewed
        ? { ...fixture.draft, reviewedWarnings: [fixture.code] }
        : { ...fixture.draft };
      const routes = reviewed ? (["/api/export/sheet"] as const) : HTTP_ROUTES;
      for (const path of routes) {
        const env: Env = {
          LOAD_OFFICIAL_IRS_TEMPLATE: dynamicTemplateLoader(requestBody),
          LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate,
        };
        const response = await app.request(
          `http://localhost${path}`,
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
            body: JSON.stringify(requestBody),
          },
          env,
        );
        const reasonsHeader = (response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").split(",").filter(Boolean);
        if (reviewed) {
          assert.equal(response.status, 200, `${fixture.code} reviewed=true on ${path} must pass with 200`);
          assert.equal(response.headers.get("X-TaxHarness-Readiness"), "ready", `${fixture.code} on ${path} must be ready`);
          assert.ok(!reasonsHeader.includes(fixture.code), `${fixture.code} on ${path} must clear from reasons`);
        } else {
          assert.equal(response.status, 422, `${fixture.code} reviewed=false on ${path} must block with 422`);
          assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `${fixture.code} on ${path} must be draft`);
          assert.ok(
            reasonsHeader.includes(fixture.code),
            `${fixture.code} on ${path} must report ${fixture.code}, got [${reasonsHeader.join(",")}]`,
          );
          const rawJson: unknown = await response.json();
          const json = isRecord(rawJson) ? rawJson : null;
          assert.equal(asStringField(json, "error"), "export_blocked_not_ready", `${fixture.code} on ${path} error code`);
        }
        checked++;
      }
    }
  }

  return checked;
}
