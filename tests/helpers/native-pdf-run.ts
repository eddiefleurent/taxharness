import { expect } from "vitest";
import { parseNativeTranscription, readNativePdf, resolveNativePdfModels } from "../../src/ai/native-pdf/native-pdf.js";

export const gateway = "https://openrouter.ai";
export const models = resolveNativePdfModels();
export const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
export const bank = { payerOrEmployerName: "Synthetic Bank", accountLast4: "4321" };
export const employer = { payerOrEmployerName: "Agreed Employer Zed", employeeName: "Agreed Person Zed", box1Wages: "5150.94" };

export const page = (wire: object) => parseNativeTranscription(JSON.stringify({ ...envelope, ...wire })).page;
export const dollars = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

type Reply = object | string | number;
interface Call {
  model: string;
  prompt: string;
  system: string;
}

export async function run(replies: { a: Reply[]; b: Reply[]; judge?: Reply[] }) {
  const calls: Call[] = [];
  const seen = { a: 0, b: 0, judge: 0 };
  const fetchImpl: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    expect(body.provider).toEqual({ zdr: true });
    const which = body.model === models.extractorA ? "a" : body.model === models.extractorB ? "b" : "judge";
    expect(String(_url)).toBe(`${gateway}/api/v1/chat/completions`);
    calls.push({ system: body.messages[0].content, model: body.model, prompt: body.messages[1].content[0].text });
    const queue = replies[which] ?? [];
    const reply = queue[Math.min(seen[which]++, queue.length - 1)]!;
    if (reply instanceof Response) return reply.clone();
    if (typeof reply === "number") return new Response("synthetic", { status: reply });
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: typeof reply === "string" ? reply : JSON.stringify(reply) } }],
      usage: { cost: 0.001 },
    });
  };
  const config = { apiKey: "stub", fetchImpl };
  const telemetry: Parameters<typeof readNativePdf>[0]["telemetry"] = [];
  const read = await readNativePdf({
    pdfUrl: "data:application/pdf;base64,AAAA",
    image: null,
    context: { taxYear: 2025, pageNumber: 1, totalPages: 1 },
    models,
    extractor: config,
    decisions: config,
    telemetry,
  });
  const count = (model: string) => calls.filter((call) => call.model === model).length;
  return { read, calls, telemetry, count };
}
