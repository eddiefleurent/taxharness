export class ZipSafetyError extends Error {
  override name = "ZipSafetyError";
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, start) => {
  let crc = start;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

export function crc32Update(crc: number, bytes: Uint8Array): number {
  let next = crc;
  for (let i = 0; i < bytes.length; i++) {
    next = (next >>> 8) ^ (CRC_TABLE[(next ^ (bytes[i] ?? 0)) & 0xff] ?? 0);
  }
  return next;
}

export function crc32Final(crc: number): number {
  return (crc ^ 0xffffffff) >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  return crc32Final(crc32Update(0xffffffff, bytes));
}

interface NodeInflateRawStream extends AsyncIterable<Uint8Array> {
  destroyed: boolean;
  write(chunk: Uint8Array): boolean;
  end(): void;
  destroy(): void;
  on(event: "drain" | "close" | "error", listener: () => void): void;
  off(event: "drain" | "close" | "error", listener: () => void): void;
}

type NodeCreateInflateRaw = (options: { maxOutputLength: number; chunkSize: number }) => NodeInflateRawStream;

const INFLATE_CHUNK_BYTES = 16 * 1024;

async function* inflateRawNodeStream(data: Uint8Array, size: number): AsyncIterable<Uint8Array> {
  const moduleName = ["node", "zlib"].join(":");
  let createInflateRaw: NodeCreateInflateRaw | undefined;
  try {
    const mod: { createInflateRaw?: NodeCreateInflateRaw } = await import(moduleName);
    createInflateRaw = mod.createInflateRaw;
  } catch {
    createInflateRaw = undefined;
  }
  if (typeof createInflateRaw !== "function") {
    throw new ZipSafetyError("Browser deflate-raw decompression is unavailable");
  }
  const inflate = createInflateRaw({ maxOutputLength: Math.max(1, size), chunkSize: INFLATE_CHUNK_BYTES });
  const feed = async (): Promise<void> => {
    try {
      for (let offset = 0; offset < data.length; offset += INFLATE_CHUNK_BYTES) {
        if (inflate.destroyed) return;
        const chunk = data.subarray(offset, Math.min(offset + INFLATE_CHUNK_BYTES, data.length));
        if (!inflate.write(chunk)) {
          await new Promise<void>((resolve) => {
            const done = () => {
              inflate.off("drain", done);
              inflate.off("close", done);
              inflate.off("error", done);
              resolve();
            };
            inflate.on("drain", done);
            inflate.on("close", done);
            inflate.on("error", done);
          });
        }
      }
      if (!inflate.destroyed) inflate.end();
    } catch {
      inflate.destroy();
    }
  };
  queueMicrotask(() => {
    void feed();
  });
  let written = 0;
  let finished = false;
  try {
    for await (const rawChunk of inflate) {
      const chunk = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
      if (chunk.byteLength === 0) continue;
      if (written + chunk.byteLength > size) {
        inflate.destroy();
        throw new ZipSafetyError("ZIP output exceeds its declared size");
      }
      written += chunk.byteLength;
      yield chunk;
    }
    finished = true;
  } catch (error) {
    if (error instanceof ZipSafetyError) throw error;
    throw new ZipSafetyError("Invalid or oversized ZIP deflate data");
  } finally {
    if (!finished && !inflate.destroyed) inflate.destroy();
  }
  if (written !== size) throw new ZipSafetyError("ZIP output differs from its declared size");
}

export async function* inflateRawStream(data: Uint8Array, size: number): AsyncIterable<Uint8Array> {
  let stream: DecompressionStream | null = null;
  if (typeof DecompressionStream === "function") {
    try {
      stream = new DecompressionStream("deflate-raw");
    } catch {
      stream = null;
    }
  }
  if (!stream) {
    yield* inflateRawNodeStream(data, size);
    return;
  }

  let offset = 0;
  const packed = new ReadableStream<BufferSource>({
    pull(controller) {
      const end = Math.min(offset + INFLATE_CHUNK_BYTES, data.length);
      const chunk = new Uint8Array(end - offset);
      chunk.set(data.subarray(offset, end));
      controller.enqueue(chunk);
      offset = end;
      if (offset === data.length) controller.close();
    },
  });
  const reader = packed.pipeThrough(stream).getReader();
  let written = 0;
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      if (written + value.byteLength > size) {
        await reader.cancel();
        throw new ZipSafetyError("ZIP output exceeds its declared size");
      }
      written += value.byteLength;
      yield value;
    }
    finished = true;
  } catch (error) {
    if (error instanceof ZipSafetyError) throw error;
    throw new ZipSafetyError("Invalid ZIP deflate data");
  } finally {
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        void 0;
      }
    }
    reader.releaseLock();
  }
  if (written !== size) throw new ZipSafetyError("ZIP output differs from its declared size");
}

export async function inflateRawEntry(data: Uint8Array, size: number): Promise<Uint8Array> {
  const output = new Uint8Array(size);
  let written = 0;
  for await (const chunk of inflateRawStream(data, size)) {
    output.set(chunk, written);
    written += chunk.byteLength;
  }
  return output;
}
