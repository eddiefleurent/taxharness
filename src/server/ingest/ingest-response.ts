import type { Context } from "hono";
import { INGEST_STREAM_TYPE, type IngestProgress } from "../../pipeline/index.js";
import { genericErrorHandler } from "../../security/index.js";

const HEARTBEAT_MS = 15_000;

export function respondToIngest(
  c: Context,
  run: (onProgress?: (progress: IngestProgress) => void, signal?: AbortSignal) => Promise<Response>,
): Promise<Response> | Response {
  c.header("Vary", "Accept", { append: true });
  if (
    !c.req
      .header("Accept")
      ?.split(",")
      .some((range) => range.trim().toLowerCase() === INGEST_STREAM_TYPE)
  ) {
    return run();
  }

  const abort = new AbortController();
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const writeLine = (json: string) => {
        if (abort.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${json}\n`));
        } catch {
          return;
        }
      };
      const send = (event: unknown) => writeLine(JSON.stringify(event));
      const sendResult = async (response: Response) => {
        if (abort.signal.aborted) return;
        const json = await response.text();
        writeLine(`{"type":"result","status":${response.status},"data":${json}}`);
      };
      send({ type: "progress", progress: { stage: "preparing", completed: 0 } });
      heartbeat = setInterval(() => {
        if ((controller.desiredSize ?? 0) > 0) send({ type: "heartbeat" });
      }, HEARTBEAT_MS);
      void (async () => {
        try {
          const response = await run((progress) => send({ type: "progress", progress }), abort.signal);
          await sendResult(response);
        } catch (error) {
          if (abort.signal.aborted) return;
          try {
            const response = await genericErrorHandler(error instanceof Error ? error : new Error(), c);
            await sendResult(response);
          } catch {
            writeLine(`{"type":"result","status":500,"data":{"error":"internal_error"}}`);
          }
        } finally {
          clearInterval(heartbeat);
          if (!abort.signal.aborted) {
            try {
              controller.close();
            } catch (error) {
              void error;
            }
          }
        }
      })();
    },
    cancel() {
      clearInterval(heartbeat);
      abort.abort();
    },
  });

  return c.newResponse(body, 200, { "Content-Type": `${INGEST_STREAM_TYPE}; charset=utf-8`, "Cache-Control": "no-store, no-transform" });
}
