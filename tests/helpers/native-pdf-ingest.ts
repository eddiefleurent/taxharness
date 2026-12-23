import { PDFDocument } from "pdf-lib";
import { expect } from "vitest";
import { type IngestPipelineDeps, ingestDocuments } from "../../src/pipeline/ingest.js";
import { patchAwareContent } from "./native-patch-stub.js";
import { gateway, models } from "./native-pdf-run.js";

type Scenario = {
  a: object | string;
  b?: object | string;
  tie?: object | string;
  triage?: { profile?: string; choice: string; confidence: number } | "error" | "redirect";
};

export async function runPdf(
  pages: readonly Scenario[],
  renderPageImage?: IngestPipelineDeps["renderPageImage"],
  maxReturnCostUsd?: number,
  beforeRepair?: (models: string[]) => Promise<void>,
  beforePage?: (models: string[]) => Promise<void>,
  onNativePage?: IngestPipelineDeps["onNativePage"],
) {
  const pdf = await PDFDocument.create();
  for (const [index] of pages.entries()) pdf.addPage([400 + index, 600]);
  const bytes = await pdf.save();
  const calls: Array<{ model: string; pageIndex: number }> = [];
  const fetchImpl: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer stub");
    expect(body.provider).toEqual({ zdr: true });
    if (String(url) === `${gateway}/api/v1/decisions`) {
      expect(body.model).toBe(models.triage);
      expect(body.state[0]).toBe("Classify this tax document page for extraction routing.");
      expect(body.state[1]).toMatchObject({ type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) } });
      expect(body.questions.page_route.type).toBe("choice");
      const tag = body.state[1].image_url.url.split(",")[1];
      const index = Number(atob(tag));
      calls.push({ model: body.model, pageIndex: index });
      const answer = pages[index]?.triage;
      if (answer === "error") return new Response("synthetic error", { status: 503 });
      if (answer === "redirect") return Response.redirect("https://off-gateway.example/", 302);
      return Response.json({
        answers: {
          page_profile: { choice: answer?.profile },
          page_route: { choice: answer?.choice, probabilities: { [answer?.choice ?? "tax_data"]: answer?.confidence } },
        },
        usage: { cost: 0.001 },
      });
    }
    expect(String(url)).toBe(`${gateway}/api/v1/chat/completions`);
    expect(body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
    expect(body.max_tokens).toBe(8192);
    expect(body.temperature).toBe(0);
    const { filename, file_data } = body.messages[1].content[1].file;
    expect(filename).toBe("page.pdf");
    expect(file_data).toMatch(/^data:application\/pdf;base64,/);
    const single = await PDFDocument.load(file_data);
    expect(single.getPageCount()).toBe(1);
    const index = single.getPage(0).getWidth() - 400;
    calls.push({ model: body.model, pageIndex: index });
    const scenario = pages[index]!;
    const output =
      body.model === models.extractorB
        ? (scenario.b ?? scenario.a)
        : body.model === models.escalation
          ? (scenario.tie ?? scenario.a)
          : scenario.a;
    const content = patchAwareContent(body.messages[1].content[0].text, output);
    return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.002 } });
  };
  const config = { apiKey: "stub", fetchImpl };
  const result = await ingestDocuments(
    [
      { filename: "synthetic.pdf", mimeType: "application/pdf", content: bytes, uploadIndex: 0 },
      {
        filename: "sales.csv",
        mimeType: "text/csv",
        content: "Symbol,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis\nACME,1,2024-01-01,2025-03-01,5.00,4.00\n",
      },
    ],
    "synthetic",
    2025,
    {
      beforeModelRepair: beforeRepair ? () => beforeRepair(calls.map((call) => call.model)) : undefined,
      beforeModelPage: beforePage ? () => beforePage(calls.map((call) => call.model)) : undefined,
      decisionsConfig: config,
      extractorConfig: config,
      renderPageImage,
      maxReturnCostUsd,
      concurrency: maxReturnCostUsd === undefined ? 3 : 1,
      ownerHints: { spouseNames: ["Synthetic Employee"] },
      onNativePage,
    },
  );
  return { result, calls };
}
