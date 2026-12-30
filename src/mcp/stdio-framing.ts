export const DEFAULT_MAX_PENDING_FRAMES = 64;
export const DEFAULT_MAX_PENDING_BYTES = 4 * 1024 * 1024;

interface StdioLineFramerOptions {
  maxBytes: number;
  onFrame: (frame: Buffer) => void;
  onOversized: () => void;
}

interface StdioLineFramer {
  push: (incoming: Buffer) => void;
  flush: () => void;
}

interface BoundedFrameQueueOptions {
  onFrame: (frame: Buffer) => Promise<void>;
  maxPendingFrames?: number;
  maxPendingBytes?: number;
  resumePendingFrames?: number;
  resumePendingBytes?: number;
  onPause?: () => void;
  onResume?: () => void;
}

interface BoundedFrameQueueStats {
  pendingFrames: number;
  pendingBytes: number;
  paused: boolean;
}

interface BoundedFrameQueue {
  enqueue: (frame: Buffer) => void;
  drain: () => Promise<void>;
  stats: () => BoundedFrameQueueStats;
}

function isAsciiWhitespaceByte(byte: number): boolean {
  return byte === 32 || byte === 9 || byte === 13 || byte === 11 || byte === 12;
}

function isAsciiWhitespaceRange(buf: Buffer, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    const byte = buf[i];
    if (byte === undefined || !isAsciiWhitespaceByte(byte)) return false;
  }
  return true;
}

export function createStdioLineFramer(options: StdioLineFramerOptions): StdioLineFramer {
  const { maxBytes, onFrame, onOversized } = options;
  let partialChunks: Buffer[] = [];
  let partialBytes = 0;
  let partialAllWhitespace = true;
  let discarding = false;

  const resetPartial = (): void => {
    partialChunks = [];
    partialBytes = 0;
    partialAllWhitespace = true;
  };

  const push = (incoming: Buffer): void => {
    if (incoming.length === 0) return;
    let cursor = 0;

    if (discarding) {
      const newlineIndex = incoming.indexOf(10, cursor);
      if (newlineIndex === -1) return;
      discarding = false;
      cursor = newlineIndex + 1;
      if (cursor >= incoming.length) return;
    }

    while (cursor < incoming.length) {
      const newlineIndex = incoming.indexOf(10, cursor);
      if (newlineIndex === -1) {
        const remaining = incoming.length - cursor;
        if (partialBytes + remaining > maxBytes) {
          discarding = true;
          resetPartial();
          onOversized();
          return;
        }
        const tail = Buffer.from(incoming.subarray(cursor));
        partialChunks.push(tail);
        partialBytes += remaining;
        if (partialAllWhitespace && !isAsciiWhitespaceRange(tail, 0, tail.length)) {
          partialAllWhitespace = false;
        }
        return;
      }

      const segmentLen = newlineIndex - cursor;
      const frameLen = partialBytes + segmentLen;
      if (frameLen > maxBytes) {
        resetPartial();
        cursor = newlineIndex + 1;
        onOversized();
        continue;
      }

      const segmentWhitespace = isAsciiWhitespaceRange(incoming, cursor, newlineIndex);
      if (partialAllWhitespace && segmentWhitespace) {
        if (partialChunks.length > 0) resetPartial();
        cursor = newlineIndex + 1;
        continue;
      }

      let frame: Buffer;
      if (partialChunks.length === 0) {
        frame = Buffer.from(incoming.subarray(cursor, newlineIndex));
      } else {
        if (segmentLen > 0) partialChunks.push(incoming.subarray(cursor, newlineIndex));
        frame = Buffer.concat(partialChunks, frameLen);
        resetPartial();
      }
      cursor = newlineIndex + 1;
      onFrame(frame);
    }
  };

  const flush = (): void => {
    if (discarding) {
      discarding = false;
      resetPartial();
      return;
    }
    if (partialBytes === 0) return;
    if (partialBytes > maxBytes) {
      resetPartial();
      onOversized();
      return;
    }
    if (partialAllWhitespace) {
      resetPartial();
      return;
    }
    const singleChunk = partialChunks.length === 1 ? partialChunks[0] : undefined;
    const frame = singleChunk ?? Buffer.concat(partialChunks, partialBytes);
    resetPartial();
    onFrame(frame);
  };

  return { push, flush };
}

export function createBoundedFrameQueue(options: BoundedFrameQueueOptions): BoundedFrameQueue {
  const maxPendingFrames = Math.max(1, options.maxPendingFrames ?? DEFAULT_MAX_PENDING_FRAMES);
  const maxPendingBytes = Math.max(1, options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES);
  const resumePendingFrames = Math.min(maxPendingFrames - 1, Math.max(0, options.resumePendingFrames ?? Math.floor(maxPendingFrames / 2)));
  const resumePendingBytes = Math.min(maxPendingBytes - 1, Math.max(0, options.resumePendingBytes ?? Math.floor(maxPendingBytes / 2)));
  const items: Array<Buffer | undefined> = [];
  let head = 0;
  let pendingFrames = 0;
  let pendingBytes = 0;
  let paused = false;
  let running = false;
  const idleWaiters: Array<() => void> = [];

  const resolveIdleWaiters = (): void => {
    if (idleWaiters.length === 0) return;
    const waiters = idleWaiters.splice(0, idleWaiters.length);
    for (const resolveWaiter of waiters) resolveWaiter();
  };

  const pump = async (): Promise<void> => {
    while (head < items.length) {
      const frame = items[head];
      items[head] = undefined;
      head += 1;
      if (head === items.length) {
        items.length = 0;
        head = 0;
      } else if (head >= 64 && head * 2 >= items.length) {
        items.splice(0, head);
        head = 0;
      }
      if (frame === undefined) continue;
      try {
        await Promise.resolve()
          .then(() => options.onFrame(frame))
          .catch(() => undefined);
      } finally {
        pendingFrames -= 1;
        pendingBytes -= frame.length;
        if (paused && pendingFrames <= resumePendingFrames && pendingBytes <= resumePendingBytes) {
          paused = false;
          options.onResume?.();
        }
      }
    }
    running = false;
    if (head < items.length) {
      running = true;
      void pump();
      return;
    }
    resolveIdleWaiters();
  };

  const enqueue = (frame: Buffer): void => {
    items.push(frame);
    pendingFrames += 1;
    pendingBytes += frame.length;
    if (!paused && (pendingFrames >= maxPendingFrames || pendingBytes >= maxPendingBytes)) {
      paused = true;
      options.onPause?.();
    }
    if (!running) {
      running = true;
      void pump();
    }
  };

  const drain = (): Promise<void> => {
    if (!running && head === items.length) return Promise.resolve();
    return new Promise((resolveDrain) => {
      idleWaiters.push(resolveDrain);
    });
  };

  const stats = (): BoundedFrameQueueStats => ({ pendingFrames, pendingBytes, paused });

  return { enqueue, drain, stats };
}
