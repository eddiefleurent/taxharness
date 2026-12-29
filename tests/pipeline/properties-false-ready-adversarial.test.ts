import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";

type Rec = Record<string, unknown>;

interface Spec {
  filingStatus: "single" | "mfj" | "hoh";
  state: "PA" | "NC" | "TX";
  primary: string[];
  spouse: string[];
  files: Array<{ name: string; content: string }>;
  documents: Rec[];
  answers: Rec[];
  confirm: { resolveUnreadPages: Rec[]; confirmW2Owners: Rec[]; confirmWarnings: string[]; reviewedWarnings: string[] };
}

interface Control {
  id: string;
  spec: Spec;
}

interface Surface {
  name: string;
  ready: boolean;
  codes: string[];
}

interface Outcome {
  surfaces: Surface[];
  confirmable: Record<string, boolean>;
  submit: Rec;
  confirmed: McpToolCallResult | null;
}

const SURFACES = ["workspace_status", "validate", "calculate", "filing_plan", "transfer_sheet", "txf"] as const;
const noConfirm = (): Spec["confirm"] => ({ resolveUnreadPages: [], confirmW2Owners: [], confirmWarnings: [], reviewedWarnings: [] });
const FED_ID = { primaryTin: "work_ssn" };
const csvHeader =
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered";

const money = (cents: number): string => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const page = (documentId: string, extra: Rec): Rec => ({ documentId, pageNumber: 1, legibility: "clear", ...extra });

function w2(name: string, employer: string, wages: number, fedWithheld: number, state: string, stateWithheld: number): Rec {
  return {
    employeeName: name,
    payerOrEmployerName: employer,
    box1Wages: money(wages),
    box2FedWithheld: money(fedWithheld),
    box3SsWages: money(wages),
    box4SsWithheld: money(Math.round(wages * 0.062)),
    box5MedicareWages: money(wages),
    box6MedicareWithheld: money(Math.round(wages * 0.0145)),
    ...(state ? { states: [{ box15State: state, box16StateWages: money(wages), box17StateWithheld: money(stateWithheld) }] } : {}),
  };
}

const CONTROLS: Control[] = [
  {
    id: "single-brokerage-pa",
    spec: {
      filingStatus: "single",
      state: "PA",
      primary: ["Avery Sample"],
      spouse: [],
      files: [
        {
          name: "fidelity-2025.csv",
          content: [
            csvHeader,
            'ACCT-1,Vanguard Total Market,VTI,000001000,2022-03-15,2025-06-10,"$9,000.00","$6,500.00",--,Long Term,Yes',
            'ACCT-1,Microsoft Corp,MSFT,000002000,2025-02-03,2025-08-12,"$4,000.00","$4,600.00",--,Short Term,Yes',
          ].join("\n"),
        },
      ],
      documents: [
        page("a-w2", { w2s: [w2("Avery Sample", "Acme Co", 40_000_00, 3_100_00, "PA", 1_228_00)] }),
        page("a-int", { form1099Ints: [{ payerOrEmployerName: "First Bank", box1Interest: "1,250.00" }] }),
      ],
      answers: [{ op: "set", field: "federalDependentCredits", value: { ...FED_ID, specialSituations: false, dependents: [] } }],
      confirm: noConfirm(),
    },
  },
  {
    id: "mfj-wash-sale-nc",
    spec: {
      filingStatus: "mfj",
      state: "NC",
      primary: ["Alex Sample"],
      spouse: ["Blair Sample"],
      files: [
        {
          name: "broker-2025.txf",
          content: txfFile([
            txfRecord(323, ["P100 sh SYN", "D01/10/2023", "D02/15/2025", "$4000.00", "$12500.00"], "D"),
            txfRecord(321, ["PWash lot", "D03/01/2025", "D03/20/2025", "$1000.00", "$800.00", "$50.00"], "D"),
          ]),
        },
      ],
      documents: [
        page("b-w2a", { w2s: [w2("Alex Sample", "Acme Co", 80_000_00, 12_500_00, "NC", 3_000_00)] }),
        page("b-w2b", { w2s: [w2("Blair Sample", "Beta Inc", 60_000_00, 2_000_00, "NC", 2_000_00)] }),
        page("b-int", { form1099Ints: [{ payerOrEmployerName: "First Bank", box1Interest: "1,000.00" }] }),
      ],
      answers: [
        {
          op: "set",
          field: "federalDependentCredits",
          value: { ...FED_ID, spouseTin: "work_ssn", specialSituations: false, dependents: [] },
        },
      ],
      confirm: noConfirm(),
    },
  },
  {
    id: "hoh-schedule-c-dependent-tx",
    spec: {
      filingStatus: "hoh",
      state: "TX",
      primary: ["Casey Sample"],
      spouse: [],
      files: [],
      documents: [
        page("c-w2", { w2s: [w2("Casey Sample", "Gamma LLC", 30_000_00, 6_800_00, "", 0)] }),
        page("c-nec", { form1099Necs: [{ payerOrEmployerName: "Client One", box1NonemployeeComp: "46,000.00" }] }),
      ],
      answers: [
        { op: "set", field: "scheduleCExpensesCents", value: 6_000_00 },
        {
          op: "set",
          field: "federalDependentCredits",
          value: {
            ...FED_ID,
            specialSituations: false,
            dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
        },
      ],
      confirm: noConfirm(),
    },
  },
];

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const body = (result: McpToolCallResult): Rec => JSON.parse(result.content[0]?.text ?? "{}") as Rec;
const rows = (value: unknown): Rec[] => (Array.isArray(value) ? (value as Rec[]) : []);
const codesOf = (value: unknown): string[] => rows(value).map((row) => String(row.code));
const tempDir = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
};

async function evaluate(spec: Spec): Promise<Outcome> {
  const root = tempDir("taxharness-adversarial-root-");
  const inputs = tempDir("taxharness-adversarial-files-");
  const workspace = "household";
  await dispatchWorkspaceTool(
    "taxharness_workspace_open",
    { workspace, taxYear: 2025, filingStatus: spec.filingStatus, state: spec.state, roundingMode: "wholeDollar" },
    { root },
  );
  const paths = spec.files.map((file) => {
    const path = join(inputs, file.name);
    writeFileSync(path, file.content);
    return path;
  });
  if (paths.length > 0) await dispatchLocalIngestFiles({ paths, workspace }, { root });
  const submit = body(
    await dispatchLocalSubmitExtraction(
      { workspace, primaryNames: spec.primary, spouseNames: spec.spouse, documents: spec.documents },
      { root },
    ),
  );
  const patched = await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace, operations: spec.answers }, { root });
  if (patched.isError) throw new Error(`patch rejected: ${patched.content[0]?.text}`);
  const confirmArgs = Object.fromEntries(Object.entries(spec.confirm).filter(([, value]) => value.length > 0));
  const confirmed =
    Object.keys(confirmArgs).length > 0
      ? await dispatchWorkspaceTool("taxharness_workspace_confirm", { workspace, ...confirmArgs }, { root })
      : null;
  const call = async (name: string): Promise<{ isError: boolean; body: Rec }> => {
    const resolved = await resolveLocalToolArgs(name, { workspace }, root);
    if (!resolved.ok) throw new Error(resolved.error);
    const result = dispatchToolCall(name, resolved.args);
    return { isError: result.isError === true, body: body(result) };
  };
  const status = body(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace }, { root }));
  const [validate, calculate, plan, sheet, txf] = [
    await call("taxharness_validate"),
    await call("taxharness_calculate"),
    await call("taxharness_filing_plan"),
    await call("taxharness_transfer_sheet"),
    await call("taxharness_txf"),
  ];
  const gated = (name: string, ready: boolean, reasons: unknown): Surface => ({ name, ready, codes: codesOf(reasons) });
  return {
    submit,
    confirmed,
    confirmable: Object.fromEntries(rows(plan.body.blockingReasons).map((reason) => [String(reason.code), reason.confirmable === true])),
    surfaces: [
      gated("workspace_status", status.filingReadiness === "ready", status.blockingReasons),
      gated("validate", validate.body.filingReadiness === "ready", validate.body.blockingReasons),
      gated("calculate", calculate.body.filingReadiness === "ready", calculate.body.blockingReasons),
      gated("filing_plan", plan.body.readyToFile === true, plan.body.blockingReasons),
      gated("transfer_sheet", !sheet.isError, sheet.body.reasons),
      gated("txf", !txf.isError, txf.body.reasons),
    ],
  };
}

const clone = (spec: Spec): Spec => structuredClone(spec);
const SPOUSE_DOC = /w2b$/;
const spouseDocIndex = (spec: Spec): number => spec.documents.findIndex((doc) => SPOUSE_DOC.test(String(doc.documentId)));
const firstW2Index = (spec: Spec): number => spec.documents.findIndex((doc) => Array.isArray(doc.w2s));
const mapDoc = (spec: Spec, index: number, change: (doc: Rec) => Rec): Spec => {
  const next = clone(spec);
  next.documents[index] = change(next.documents[index] as Rec);
  return next;
};
const mapW2 = (doc: Rec, change: (row: Rec) => Rec): Rec => ({ ...doc, w2s: rows(doc.w2s).map(change) });
const UNREAD_PAGE = { document: 9, page: 3, reason: "empty_read" };
const lotOp = (term: "short" | "long"): Rec => ({
  op: "add",
  collection: "capitalLots",
  record: {
    id: "adversarial-lot",
    source: "1099-b",
    broker: "Synthetic Broker",
    description: "Synthetic Fund",
    term,
    dateAcquired: "2023-01-10",
    dateSold: "2025-02-15",
    proceedsCents: 100_000,
    costBasisCents: 50_000,
    covered: true,
  },
});

interface Mutation {
  id: string;
  codes: string[];
  mfjOnly?: boolean;
  apply: (spec: Spec, state: "broken" | "fixed") => Spec;
}

const MUTATIONS: Mutation[] = [
  {
    id: "unread-pdf-page",
    codes: ["EXTRACTION_FAILED"],
    apply: (spec, state) => {
      const next = clone(spec);
      next.answers.push({ op: "add", collection: "unreadPages", record: UNREAD_PAGE });
      if (state === "fixed") next.confirm.resolveUnreadPages.push(UNREAD_PAGE);
      return next;
    },
  },
  {
    id: "spouse-w2-owner-missing",
    codes: ["W2_OWNER_UNCONFIRMED"],
    mfjOnly: true,
    apply: (spec, state) => {
      const next = mapDoc(spec, spouseDocIndex(spec), (doc) => mapW2(doc, ({ employeeName: _name, ...row }) => row));
      if (state === "fixed") next.confirm.confirmW2Owners.push({ index: 1, owner: "spouse" });
      return next;
    },
  },
  {
    id: "spouse-w2-owner-unmatched",
    codes: ["W2_OWNER_UNCONFIRMED"],
    mfjOnly: true,
    apply: (spec, state) =>
      state === "fixed"
        ? clone(spec)
        : mapDoc(spec, spouseDocIndex(spec), (doc) => mapW2(doc, (row) => ({ ...row, employeeName: "Pat Unrelated" }))),
  },
  {
    id: "conflicting-duplicate-source",
    codes: ["EXTRACTION_NEEDS_REVIEW"],
    apply: (spec, state) => {
      const next = clone(spec);
      const index = firstW2Index(spec);
      if (state === "broken") next.documents.push(mapW2(next.documents[index] as Rec, (row) => ({ ...row, box1Wages: "99,999.00" })));
      return next;
    },
  },
  {
    id: "transposed-payroll-box",
    codes: ["EXTRACTION_NEEDS_REVIEW"],
    apply: (spec, state) =>
      state === "fixed"
        ? clone(spec)
        : mapDoc(spec, firstW2Index(spec), (doc) => mapW2(doc, (row) => ({ ...row, box4SsWithheld: "1.00" }))),
  },
  {
    id: "degraded-page-unacknowledged",
    codes: ["EXTRACTION_NEEDS_REVIEW"],
    apply: (spec, state) => {
      const next = mapDoc(spec, firstW2Index(spec), (doc) => ({ ...doc, legibility: "degraded" }));
      if (state === "fixed") next.confirm.confirmWarnings.push("EXTRACTION_NEEDS_REVIEW");
      return next;
    },
  },
  {
    id: "stale-confirmation-new-review",
    codes: ["EXTRACTION_NEEDS_REVIEW"],
    apply: (spec, state) => {
      const next = mapDoc(spec, firstW2Index(spec), (doc) => ({ ...doc, legibility: "degraded" }));
      next.confirm.reviewedWarnings.push("CAPITAL_LOT_CONSISTENCY_REVIEW");
      if (state === "fixed") next.confirm.confirmWarnings.push("EXTRACTION_NEEDS_REVIEW");
      return next;
    },
  },
  {
    id: "scope-fenced-form-8863",
    codes: ["FORM_8863_DETAILS_INCOMPLETE"],
    apply: (spec, state) => {
      const next = clone(spec);
      const students = [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true }];
      next.answers.push({ op: "set", field: "form8863", value: state === "broken" ? { students } : null });
      return next;
    },
  },
  {
    id: "unconfirmed-lot-consistency",
    codes: ["CAPITAL_LOT_CONSISTENCY_REVIEW"],
    apply: (spec, state) => {
      const next = clone(spec);
      next.answers.push(lotOp(state === "broken" ? "short" : "long"));
      return next;
    },
  },
];

const PAIR_REPRESENTATIVES = [
  "unread-pdf-page",
  "spouse-w2-owner-missing",
  "conflicting-duplicate-source",
  "scope-fenced-form-8863",
  "unconfirmed-lot-consistency",
];
const applicable = (control: Control, mutation: Mutation): boolean => !mutation.mfjOnly || control.spec.filingStatus === "mfj";
const build = (spec: Spec, steps: Array<[Mutation, "broken" | "fixed"]>): Spec =>
  steps.reduce((acc, [mutation, state]) => mutation.apply(acc, state), spec);
const byId = (id: string): Mutation => MUTATIONS.find((mutation) => mutation.id === id) as Mutation;

function misses(label: string, outcome: Outcome, expected: string[]): string[] {
  return outcome.surfaces.flatMap((surface) => [
    ...(surface.ready ? [`${label}: ${surface.name} reported ready`] : []),
    ...expected.filter((code) => !surface.codes.includes(code)).map((code) => `${label}: ${surface.name} missing ${code}`),
  ]);
}

function falseBlocks(label: string, outcome: Outcome): string[] {
  return outcome.surfaces.flatMap((surface) =>
    surface.ready && surface.codes.length === 0 ? [] : [`${label}: ${surface.name} blocked clean state with [${surface.codes.join(",")}]`],
  );
}

describe("false-ready adversarial suite", () => {
  describe.each(CONTROLS)("$id", (control) => {
    it("control household is ready on every surface with zero blockers", async () => {
      const outcome = await evaluate(control.spec);
      expect(outcome.submit.needs_review).toEqual([]);
      expect(outcome.surfaces.map((surface) => surface.name)).toEqual([...SURFACES]);
      expect(falseBlocks(control.id, outcome)).toEqual([]);
    });

    for (const mutation of MUTATIONS) {
      it(`${mutation.id}: blocks every surface with its own code, and resolving the defect clears it`, async () => {
        if (!applicable(control, mutation)) {
          expect(mutation.mfjOnly).toBe(true);
          return;
        }
        const broken = await evaluate(build(control.spec, [[mutation, "broken"]]));
        expect(misses(`${control.id}/${mutation.id}`, broken, mutation.codes)).toEqual([]);
        const fixed = await evaluate(build(control.spec, [[mutation, "fixed"]]));
        expect(falseBlocks(`${control.id}/${mutation.id} fixed`, fixed)).toEqual([]);
      });

      it(`${mutation.id}: self-attested review marks never clear a non-confirmable blocker`, async () => {
        if (!applicable(control, mutation)) return;
        const broken = build(control.spec, [[mutation, "broken"]]);
        const baseline = await evaluate(broken);
        const hardCodes = mutation.codes.filter((code) => baseline.confirmable[code] === false);
        if (hardCodes.length === 0) return;
        for (const route of ["confirmWarnings", "reviewedWarnings"] as const) {
          const spoofed = clone(broken);
          spoofed.confirm[route].push(...hardCodes);
          const outcome = await evaluate(spoofed);
          expect(misses(`${control.id}/${mutation.id} spoofed via ${route}`, outcome, hardCodes)).toEqual([]);
        }
      });
    }

    it("pairs of defects: resolving one clears only its own blocker and never masks the other", async () => {
      const reps = PAIR_REPRESENTATIVES.map(byId).filter((mutation) => applicable(control, mutation));
      const failures: string[] = [];
      for (const [i, first] of reps.entries()) {
        for (const second of reps.slice(i + 1)) {
          const label = `${control.id}/${first.id}+${second.id}`;
          const both = await evaluate(
            build(control.spec, [
              [first, "broken"],
              [second, "broken"],
            ]),
          );
          failures.push(...misses(`${label} both`, both, [...first.codes, ...second.codes]));
          const onlyFirstFixed = await evaluate(
            build(control.spec, [
              [first, "fixed"],
              [second, "broken"],
            ]),
          );
          failures.push(...misses(`${label} first fixed`, onlyFirstFixed, second.codes));
          for (const surface of onlyFirstFixed.surfaces) {
            for (const code of first.codes.filter((entry) => !second.codes.includes(entry))) {
              if (surface.codes.includes(code)) failures.push(`${label} first fixed: ${surface.name} still reports ${code}`);
            }
          }
          const onlySecondFixed = await evaluate(
            build(control.spec, [
              [first, "broken"],
              [second, "fixed"],
            ]),
          );
          failures.push(...misses(`${label} second fixed`, onlySecondFixed, first.codes));
          const bothFixed = await evaluate(
            build(control.spec, [
              [first, "fixed"],
              [second, "fixed"],
            ]),
          );
          failures.push(...falseBlocks(`${label} both fixed`, bothFixed));
        }
      }
      expect(failures).toEqual([]);
    });
  });

  it("detector self-check: a surface that reports ready or drops the expected code is counted as a miss", () => {
    const outcome: Outcome = {
      submit: {},
      confirmed: null,
      confirmable: {},
      surfaces: [
        { name: "validate", ready: true, codes: [] },
        { name: "txf", ready: false, codes: ["OTHER"] },
        { name: "filing_plan", ready: false, codes: ["EXTRACTION_FAILED"] },
      ],
    };
    expect(misses("synthetic", outcome, ["EXTRACTION_FAILED"])).toEqual([
      "synthetic: validate reported ready",
      "synthetic: validate missing EXTRACTION_FAILED",
      "synthetic: txf missing EXTRACTION_FAILED",
    ]);
    expect(falseBlocks("synthetic", outcome)).toHaveLength(2);
  });

  it("achieves 100% critical blocker recall across all households, defects and surfaces", async () => {
    let checks = 0;
    const failures: string[] = [];
    for (const control of CONTROLS) {
      for (const mutation of MUTATIONS.filter((entry) => applicable(control, entry))) {
        const outcome = await evaluate(build(control.spec, [[mutation, "broken"]]));
        checks += outcome.surfaces.length * mutation.codes.length;
        failures.push(...misses(`${control.id}/${mutation.id}`, outcome, mutation.codes));
      }
    }
    expect(checks).toBeGreaterThan(100);
    expect(failures).toEqual([]);
  });
});
