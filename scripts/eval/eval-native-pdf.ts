#!/usr/bin/env bun
import { PDFDocument } from "pdf-lib";
import { resolveNativePdfModels } from "../../src/ai/index.js";
import { ingestDocuments } from "../../src/pipeline/index.js";
import { calculateReturn } from "../../src/tax/engine.js";

const GATEWAY = "https://openrouter.ai";
const ENVELOPE = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

const TRANSCRIPTIONS = [
  {
    ...ENVELOPE,
    w2s: [
      {
        payerOrEmployerName: "Synthetic Employer",
        employeeName: "Synthetic Employee",
        box1Wages: "50000.00",
        box2FedWithheld: "5500.00",
        states: [{ box15State: "NC", box16StateWages: "50000.00", box17StateWithheld: "2200.00" }],
      },
    ],
  },
  { ...ENVELOPE, form1099Ints: [{ payerOrEmployerName: "Synthetic Bank", box1Interest: "1000.00" }] },
] as const;

function fail(message: string): never {
  throw new Error(`native-pdf eval: ${message}`);
}

export async function runNativePdfEval(): Promise<{ wagesCents: number; interestCents: number; totalIncomeCents: number }> {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  pdf.addPage([401, 600]);
  const bytes = await pdf.save();
  const models = resolveNativePdfModels();
  let modelCalls = 0;
  const fetchImpl: typeof fetch = async (url, options) => {
    modelCalls++;
    const body = JSON.parse(String(options?.body));
    if (String(url) !== `${GATEWAY}/api/v1/chat/completions`) fail(`unexpected model endpoint ${String(url)}`);
    if (body.provider?.zdr !== true) fail("model request must carry provider.zdr");
    const fileData = String(body.messages[1].content[1].file.file_data);
    const single = await PDFDocument.load(fileData);
    const index = single.getPage(0).getWidth() - 400;
    const output = TRANSCRIPTIONS[index];
    if (!output) fail(`unknown synthetic page width ${single.getPage(0).getWidth()}`);
    if (body.model !== models.extractorA && body.model !== models.extractorB && body.model !== models.escalation) {
      fail(`unexpected model ${String(body.model)}`);
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }], usage: { cost: 0 } });
  };
  const config = { apiKey: "stub", fetchImpl };
  const ingested = await ingestDocuments(
    [{ filename: "synthetic-eval.pdf", mimeType: "application/pdf", content: bytes, uploadIndex: 0 }],
    "native-pdf-eval",
    2025,
    { decisionsConfig: config, extractorConfig: config, filingStatus: "single", state: "NC" },
  );
  if (modelCalls === 0) fail("native PDF pipeline made no model calls");
  if (ingested.taxInput.w2s.length !== 1) fail(`expected 1 W-2, got ${ingested.taxInput.w2s.length}`);
  if (ingested.taxInput.form1099Ints.length !== 1) fail(`expected 1 Form 1099-INT, got ${ingested.taxInput.form1099Ints.length}`);
  const w2 = ingested.taxInput.w2s[0] ?? fail("missing W-2");
  const interest = ingested.taxInput.form1099Ints[0] ?? fail("missing Form 1099-INT");
  if (w2.box1WagesCents !== 5_000_000) fail(`W-2 wages ${w2.box1WagesCents} !== 5000000`);
  if (w2.box2FedWithheldCents !== 550_000) fail(`W-2 federal withholding ${w2.box2FedWithheldCents} !== 550000`);
  if (w2.box16StateWagesCents !== 5_000_000) fail(`W-2 state wages ${w2.box16StateWagesCents} !== 5000000`);
  if (w2.box17StateWithheldCents !== 220_000) fail(`W-2 state withholding ${w2.box17StateWithheldCents} !== 220000`);
  if (interest.box1InterestCents !== 100_000) fail(`1099-INT interest ${interest.box1InterestCents} !== 100000`);
  const result = calculateReturn(ingested.taxInput);
  if (result.invariants.length > 0) fail(`invariants not empty: ${result.invariants.map((entry) => entry.code).join(",")}`);
  if (result.federal.wagesCents !== 5_000_000) fail(`federal wages ${result.federal.wagesCents} !== 5000000`);
  if (result.federal.taxableInterestCents !== 100_000) fail(`federal interest ${result.federal.taxableInterestCents} !== 100000`);
  if (result.federal.totalIncomeCents !== 5_100_000) fail(`total income ${result.federal.totalIncomeCents} !== 5100000`);
  if (result.federal.agiCents !== 5_100_000) fail(`AGI ${result.federal.agiCents} !== 5100000`);
  return { wagesCents: w2.box1WagesCents, interestCents: interest.box1InterestCents, totalIncomeCents: result.federal.totalIncomeCents };
}

if (import.meta.main) {
  try {
    const summary = await runNativePdfEval();
    console.log(
      `native-pdf extraction eval: PASS (wages ${summary.wagesCents}c, interest ${summary.interestCents}c, total income ${summary.totalIncomeCents}c, $0 stubbed gateway)`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
