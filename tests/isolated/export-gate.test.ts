import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_FORM_8949_PDF_SHEETS } from "../../src/export/acroform-filler.js";
import { EXPORT_BLOCKED_ERROR, evaluateExportGate } from "../../src/export/export-gate.js";
import { FORM_8949_ROWS_PER_PAGE } from "../../src/export/federal/irs-field-maps.js";
import { app } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FilingReadiness, filingReadiness } from "../../src/tax/filing-readiness.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { requestPdfExport } from "../../src/ui/shared/api.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { WorkspaceBanners } from "../../src/ui/workbench/WorkspaceChrome.js";
import { actUntil } from "../helpers/act-settle.js";
import { confirmNoFederalDependents, editReturnViaJsonInspector } from "../helpers/json-inspector-edit.js";

function waitButton(container: Element, selector: string, match: (text: string) => boolean): Promise<HTMLButtonElement> {
  return actUntil(
    () => [...container.querySelectorAll<HTMLButtonElement>(selector)].find((el) => match(el.textContent ?? "")) ?? null,
    10_000,
  );
}

function readyInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: 90_000_00,
        box2FedWithheldCents: 15_000_00,
        state: "NC",
        box16StateWagesCents: 90_000_00,
        box17StateWithheldCents: 4_000_00,
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        broker: "Broker",
        description: "TEST LOT",
        source: "1099-b",
        term: "short",
        covered: false,
        proceedsCents: 2_000_00,
        costBasisCents: 1_500_00,
      },
    ],
    ...overrides,
  };
}

interface MountedDom {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const openMounts: MountedDom[] = [];

async function mount(element: ReactElement): Promise<MountedDom> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const win = new Window({ url: "http://localhost/" });
  for (const key of [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "Node",
    "Element",
    "getComputedStyle",
  ] as const) {
    vi.stubGlobal(key, key === "window" ? win : (win as unknown as Record<string, unknown>)[key]);
  }
  const container = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.appendChild(container as never);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as never);
  await act(async () => {
    root.render(element);
  });
  const handle = { win, container, root };
  openMounts.push(handle);
  return handle;
}

afterEach(async () => {
  while (openMounts.length > 0) {
    const handle = openMounts.pop()!;
    await act(async () => handle.root.unmount());
    await handle.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Shared export gate", () => {
  it("returns HTTP 422 with export_blocked_not_ready, reasons, manualSteps, and readiness headers for non-ready returns", async () => {
    const blockedInput = readyInput({
      filingStatus: "mfs",
      state: "CA",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer 1", box1WagesCents: 90_000_00, box2FedWithheldCents: 0, state: "CA" }],
    });
    const gate = evaluateExportGate(blockedInput, calculateReturn(blockedInput));
    expect(gate.ok).toBe(false);
    if (gate.ok) return;
    expect(gate.response.status).toBe(422);
    expect(gate.response.headers.get("X-TaxHarness-Readiness")).toBe("draft");
    expect(gate.response.headers.get("X-TaxHarness-Readiness-Reasons")).toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
    const body = (await gate.response.json()) as {
      error: string;
      status: string;
      reasons: Array<{ code: string; message: string }>;
      manualSteps: Array<{ code: string; message: string }>;
    };
    expect(body.error).toBe(EXPORT_BLOCKED_ERROR);
    expect(body.status).toBe("draft");
    expect(body.reasons.map((r) => r.code)).toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
    expect(Array.isArray(body.manualSteps)).toBe(true);
  });

  it("blocks all four export routes with HTTP 422 for every scope fence, unread page, and unconfirmed W-2 owner", async () => {
    const blockedCases: Array<{ code: string; input: TaxReturnInputDraft }> = [
      {
        code: "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
        input: readyInput({
          w2s: [
            { id: "w1", owner: "primary", employer: "E1", box1WagesCents: 50_000_00, box2FedWithheldCents: 8_000_00, state: "NC" },
            { id: "w2", owner: "primary", employer: "E2", box1WagesCents: 50_000_00, box2FedWithheldCents: 8_000_00, state: "VA" },
          ],
        }),
      },
      {
        code: "FORM_8863_DETAILS_INCOMPLETE",
        input: readyInput({
          form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true }] },
        }),
      },
      {
        code: "FORM_8962_PART_IV_V_UNSUPPORTED",
        input: readyInput({
          form8962: {
            familySize: 1,
            sharedPolicyAllocation: true,
            annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 200_000 },
          },
        }),
      },
      {
        code: "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE",
        input: readyInput({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "E1",
              box1WagesCents: 20_000_00,
              box2FedWithheldCents: 1_000_00,
              state: "NC",
              box16StateWagesCents: 20_000_00,
              box17StateWithheldCents: 500_00,
            },
          ],
          earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        }),
      },
      { code: "COMMUNITY_PROPERTY_FORM_8958_REQUIRED", input: readyInput({ filingStatus: "mfs", state: "CA" }) },
      { code: "EXTRACTION_FAILED", input: readyInput({ unreadPages: [{ document: 0, page: 1, reason: "empty_read" }] }) },
      {
        code: "W2_OWNER_UNCONFIRMED",
        input: readyInput({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              ownerUncertain: true,
              employer: "E1",
              box1WagesCents: 90_000_00,
              box2FedWithheldCents: 15_000_00,
              state: "NC",
            },
          ],
        }),
      },
      ...(
        [
          ["DIV_QUALIFIED_EXCEEDS_ORDINARY", "box1bQualifiedDividendsCents"],
          ["DIV_TREASURY_EXCEEDS_ORDINARY", "usTreasuryDividendCents"],
          ["DIV_SECTION_199A_EXCEEDS_ORDINARY", "section199aDividendsCents"],
        ] as const
      ).map(([code, field]) => ({
        code,
        input: readyInput({ form1099Divs: [{ id: code, payer: "B", box1aOrdinaryDividendsCents: 100_00, [field]: 150_00 }] }),
      })),
      {
        code: "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
        input: readyInput({
          w2s: [
            { id: "w1", owner: "primary", employer: "E1", box1WagesCents: 50_000_00, box2FedWithheldCents: 60_000_00, state: "NC" },
            { id: "w2", owner: "primary", employer: "E2", box1WagesCents: 40_000_00, box2FedWithheldCents: 45_000_00, state: "NC" },
          ],
        }),
      },
      {
        code: "WASH_SALE_EXCEEDS_LOSS",
        input: readyInput({
          capitalLots: [
            { ...readyInput().capitalLots![0]!, proceedsCents: 1_000_00, costBasisCents: 1_200_00, washSaleDisallowedCents: 300_00 },
          ],
        }),
      },
    ];
    const routes = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf", "/api/export/pdf?form=8949"] as const;
    for (const { code, input } of blockedCases) {
      for (const path of routes) {
        const res = await app.request(path, {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1" },
          body: JSON.stringify(input),
        });
        expect(res.status, `${path} ${code}`).toBe(422);
        expect(res.headers.get("X-TaxHarness-Readiness"), `${path} ${code}`).toBe("draft");
        expect(res.headers.get("X-TaxHarness-Readiness-Reasons"), `${path} ${code}`).toContain(code);
        expect(res.headers.get("Content-Disposition"), `${path} ${code}`).toBeNull();
        const body = (await res.json()) as { error: string; status: string; reasons: Array<{ code: string }>; manualSteps: unknown[] };
        expect(body.error).toBe("export_blocked_not_ready");
        expect(body.status).toBe("draft");
        expect(
          body.reasons.filter((r) => r.code === code),
          `${path} ${code}`,
        ).toHaveLength(1);
        expect(Array.isArray(body.manualSteps)).toBe(true);
      }
    }
  });

  it("preserves 400 export_year_unsupported and 413 too_many_form_8949_sheets precedence over 422", async () => {
    const unsupportedYearDraft = readyInput({ taxYear: 2024, roundingMode: "cents" });
    const yearRes = await app.request("/api/export/pdf?form=8949", {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1" },
      body: JSON.stringify(unsupportedYearDraft),
    });
    expect(yearRes.status).toBe(400);
    expect(await yearRes.json()).toEqual({ error: "export_year_unsupported" });

    const tooManyLots = Array.from({ length: MAX_FORM_8949_PDF_SHEETS * FORM_8949_ROWS_PER_PAGE + 1 }, (_, i) => ({
      id: `l-${i}`,
      source: "1099-b" as const,
      broker: "Broker",
      description: `LOT ${i}`,
      term: "short" as const,
      proceedsCents: 10_000,
      costBasisCents: 9_000,
    }));
    const overSheetDraft = readyInput({ roundingMode: "cents", capitalLots: tooManyLots });
    const withTemplates = { LOAD_OFFICIAL_IRS_TEMPLATE: async () => new TextEncoder().encode("%PDF-1.4") };
    for (const [path, env] of [
      ["/api/export/pdf?form=8949", undefined],
      ["/api/export/pdf", withTemplates],
    ] as const) {
      const sheetRes = await app.request(
        path,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1" },
          body: JSON.stringify(overSheetDraft),
        },
        env,
      );
      expect(sheetRes.status, path).toBe(413);
      expect(await sheetRes.json()).toMatchObject({ error: "too_many_form_8949_sheets" });
    }
    const overSheetBlocked = readyInput({
      roundingMode: "cents",
      capitalLots: tooManyLots,
      unreadPages: [{ document: 0, page: 1, reason: "empty_read" }],
    });
    for (const [path, env] of [
      ["/api/export/pdf?form=8949", undefined],
      ["/api/export/pdf", withTemplates],
    ] as const) {
      const blockedRes = await app.request(
        path,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1" },
          body: JSON.stringify(overSheetBlocked),
        },
        env,
      );
      expect(blockedRes.status, path).toBe(413);
      expect(await blockedRes.json()).toMatchObject({ error: "too_many_form_8949_sheets" });
    }
    const noSourceBlocked = await app.request("/api/export/pdf", {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1" },
      body: JSON.stringify(overSheetBlocked),
    });
    expect(noSourceBlocked.status).toBe(422);
    expect(await noSourceBlocked.json()).toMatchObject({ error: "export_blocked_not_ready" });
    const transferSheet = await app.request("/api/export/pdf?mode=transfer-sheet", {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1" },
      body: JSON.stringify(readyInput({ capitalLots: tooManyLots })),
    });
    expect(transferSheet.status).toBe(200);
  });

  it("fails closed for a Schedule-8812-required return with no template source, and preserves the ready transfer-sheet fallback otherwise", async () => {
    const dependent = { tin: "work_ssn" as const, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true };
    const requiredInput = readyInput({
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [dependent, dependent],
      },
    });
    expect(calculateReturn(requiredInput).federal.dependentCredits.schedule8812?.lines[5]).toBe(440_000);
    const blocked = await app.request("/api/export/pdf", {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1" },
      body: JSON.stringify(requiredInput),
    });
    expect(blocked.status).toBe(503);
    expect(blocked.headers.get("Content-Disposition")).toBeNull();
    const blockedBody = (await blocked.json()) as { error: string; missingTemplates: string[] };
    expect(blockedBody.error).toBe("irs_template_unavailable");
    expect(blockedBody.missingTemplates).toContain("f1040s8");

    const fallback = await app.request("/api/export/pdf?mode=transfer-sheet", {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1" },
      body: JSON.stringify(readyInput()),
    });
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(fallback.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-transfer-sheet.pdf"');
    const bytes = new Uint8Array(await fallback.arrayBuffer());
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  });
});

describe("UI export gate and 422 error display", () => {
  it("disables ReturnBar and EFileGuide export buttons when draft and updates WorkspaceChrome copy", async () => {
    const blockedInput = readyInput({ filingStatus: "mfs", state: "CA" });
    const result = calculateReturn(blockedInput);
    const blockedReadiness: FilingReadiness = filingReadiness(blockedInput, result);
    expect(blockedReadiness.status).toBe("draft");

    const dom = await mount(
      createElement("div", null, [
        createElement(ReturnBar, {
          key: "bar",
          taxYear: 2025,
          filingStatus: "mfs",
          state: "CA",
          roundingMode: "wholeDollar",
          loading: false,
          hasReturn: true,
          hasResult: true,
          exportMode: "ready",
          busy: null,
          draft: true,
          onOptionsChange: () => undefined,
          onExport: () => undefined,
          onExport8949: () => undefined,
        }),
        createElement(WorkspaceBanners, {
          key: "banners",
          calculating: false,
          readiness: blockedReadiness,
          exportMode: "ready",
          showFindings: false,
          openFindings: [],
          error: null,
          canRetry: false,
          ingestNotice: null,
          onRetry: () => undefined,
        }),
        createElement(NextActionBar, {
          key: "next-action",
          queueItems: [],
          readiness: blockedReadiness,
          queuedFileCount: 0,
          clueCount: 0,
          isReviewTab: false,
          railOpen: false,
          onAction: () => undefined,
          onToggleGuidedReview: () => undefined,
        }),
        createElement(EFileGuide, { key: "guide", input: blockedInput, result, readiness: blockedReadiness }),
      ]),
    );

    const pdfBtn = dom.container.querySelector<HTMLButtonElement>('[data-testid="export-filing-pdf"]')!;
    const f8949Btn = dom.container.querySelector<HTMLButtonElement>('[data-testid="export-form-8949"]')!;
    expect(pdfBtn.disabled).toBe(true);
    expect(pdfBtn.textContent).toContain("blocked");
    expect(f8949Btn.disabled).toBe(true);
    expect(f8949Btn.getAttribute("aria-label")).toContain("blocked");

    expect(dom.container.textContent).not.toContain("You can still download a draft PDF.");
    expect(dom.container.textContent).toContain("Exports unlock once blocking items are resolved");

    const fileTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("4. File"));
    if (fileTab) await act(async () => fileTab.click());
    const desktopTab = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("TurboTax Desktop"),
    )!;
    await act(async () => desktopTab.click());
    const txfBtn = dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!;
    expect(txfBtn.disabled).toBe(true);
    expect(dom.container.querySelector('[data-testid="txf-blocked-reason"]')?.textContent).toContain("Form 8958");
  });

  it("re-enables Filing PDF, Form 8949, and TXF buttons in Workspace immediately once blockers are resolved", async () => {
    const dom = await mount(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));
    const pdfBtn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="export-filing-pdf"]')!;
    const f8949Btn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="export-form-8949"]')!;
    expect(pdfBtn().disabled).toBe(true);
    expect(f8949Btn().disabled).toBe(true);

    const fileTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("4. File"));
    if (fileTab) await act(async () => fileTab.click());
    const desktopTab = await waitButton(dom.container, '[role="tab"]', (t) => t.includes("TurboTax Desktop"));
    await act(async () => desktopTab.click());
    expect(dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!.disabled).toBe(true);

    const modeSelect = dom.container.querySelector('select[aria-label="Calculation mode"]') as unknown as HTMLSelectElement;
    await act(async () => {
      modeSelect.value = "wholeDollar";
      modeSelect.dispatchEvent(new dom.win.Event("change", { bubbles: true }) as unknown as Event);
    });
    const reviewTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "2. Review")!;
    await act(async () => reviewTab.click());
    await editReturnViaJsonInspector(dom.container, confirmNoFederalDependents);

    expect(pdfBtn().disabled).toBe(false);
    expect(f8949Btn().disabled).toBe(false);

    const sheetTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("4. File"))!;
    await act(async () => sheetTab.click());
    const desktopTabAfter = await waitButton(dom.container, '[role="tab"]', (t) => t.includes("TurboTax Desktop"));
    await act(async () => desktopTabAfter.click());
    expect(dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!.disabled).toBe(false);
  }, 15_000);

  it("displays server-returned 422 blocking reason messages for stale PDF and TXF export requests", async () => {
    const serverReason = "Confirm the owner of each W-2 in Review & Fix.";
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        return new Response(
          JSON.stringify({
            error: "export_blocked_not_ready",
            status: "draft",
            reasons: [{ code: "W2_OWNER_UNCONFIRMED", message: serverReason }],
            manualSteps: [],
          }),
          { status: 422, headers: { "Content-Type": "application/json", "X-TaxHarness-Readiness": "draft" } },
        );
      }),
    );

    const pdfOutcome = await requestPdfExport(SAMPLE_2025_INPUT, false);
    expect(pdfOutcome.ok).toBe(false);
    if (!pdfOutcome.ok) {
      expect(pdfOutcome.error).toContain(serverReason);
      expect(pdfOutcome.readiness?.status).toBe("draft");
      expect(pdfOutcome.readiness?.reasons.map((r) => r.code)).toContain("W2_OWNER_UNCONFIRMED");
    }

    const clean = readyInput();
    const result = calculateReturn(clean);
    const dom = await mount(
      createElement(EFileGuide, { input: clean, result, readiness: { status: "ready", reasons: [], manualSteps: [] } }),
    );
    const fileTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("4. File"));
    if (fileTab) await act(async () => fileTab.click());
    const desktopTab = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("TurboTax Desktop"),
    )!;
    await act(async () => desktopTab.click());
    const txfBtn = dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!;
    await act(async () => txfBtn.click());
    expect(dom.container.querySelector('[data-testid="txf-message"]')?.textContent).toContain(serverReason);
  });

  it("reconciles a server 422 into Workspace readiness so export controls disable until recalculation", async () => {
    const serverReason = "Confirm the owner of each W-2 in Review & Fix.";
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        return new Response(
          JSON.stringify({
            error: "export_blocked_not_ready",
            status: "draft",
            reasons: [{ code: "W2_OWNER_UNCONFIRMED", message: serverReason }],
            manualSteps: [],
          }),
          { status: 422, headers: { "Content-Type": "application/json", "X-TaxHarness-Readiness": "draft" } },
        );
      }),
    );
    const dom = await mount(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));
    const pdfBtn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="export-filing-pdf"]')!;
    const f8949Btn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="export-form-8949"]')!;
    const modeSelect = dom.container.querySelector('select[aria-label="Calculation mode"]') as unknown as HTMLSelectElement;
    await act(async () => {
      modeSelect.value = "wholeDollar";
      modeSelect.dispatchEvent(new dom.win.Event("change", { bubbles: true }) as unknown as Event);
    });
    const reviewTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "2. Review")!;
    await act(async () => reviewTab.click());
    await editReturnViaJsonInspector(dom.container, confirmNoFederalDependents);
    expect(pdfBtn().disabled).toBe(false);
    expect(f8949Btn().disabled).toBe(false);

    await act(async () => pdfBtn().click());
    expect(pdfBtn().disabled).toBe(true);
    expect(pdfBtn().textContent).toContain("blocked");
    expect(f8949Btn().disabled).toBe(true);
    expect(dom.container.textContent).toContain(serverReason);

    const sheetTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("4. File"))!;
    await act(async () => sheetTab.click());
    const desktopTab = await waitButton(dom.container, '[role="tab"]', (t) => t.includes("TurboTax Desktop"));
    await act(async () => desktopTab.click());
    expect(dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!.disabled).toBe(true);

    const reviewTab2 = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "2. Review")!;
    await act(async () => reviewTab2.click());
    const modeSelect2 = dom.container.querySelector('select[aria-label="Calculation mode"]') as unknown as HTMLSelectElement;
    await act(async () => {
      modeSelect2.value = "cents";
      modeSelect2.dispatchEvent(new dom.win.Event("change", { bubbles: true }) as unknown as Event);
    });
    await act(async () => {
      modeSelect2.value = "wholeDollar";
      modeSelect2.dispatchEvent(new dom.win.Event("change", { bubbles: true }) as unknown as Event);
    });
    expect(pdfBtn().disabled).toBe(false);
    expect(f8949Btn().disabled).toBe(false);
  }, 15_000);
});
