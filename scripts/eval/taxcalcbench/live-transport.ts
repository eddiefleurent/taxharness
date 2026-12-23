import { z } from "zod";

const responseSchema = z.object({ error: z.unknown().optional(), choices: z.array(z.object({ error: z.unknown().optional() })).nullish() });
export function liveTransport(send: typeof fetch = fetch) {
  let failure: Error | undefined;
  let tail = Promise.resolve();
  const check = () => {
    if (failure) throw failure;
  };
  const fetchImpl: typeof fetch = async (...args) => {
    const next = tail.then(async () => {
      check();
      try {
        const response = await send(...args);
        if (!response.ok) throw new Error(`Gateway HTTP ${response.status}`);
        const body = responseSchema.parse(await response.clone().json());
        if (body.error || body.choices?.some((choice) => choice.error)) throw new Error("Provider error");
        return response;
      } catch (error) {
        const status = error instanceof Error && /^Gateway HTTP \d{3}$/.test(error.message) ? error.message : "Gateway failure";
        failure = new Error(`${status}. Paid capture stopped.`);
        throw failure;
      }
    });
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  return { fetchImpl, check };
}
