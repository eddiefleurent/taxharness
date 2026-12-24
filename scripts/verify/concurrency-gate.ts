export interface ConcurrencyGate {
  acquire: () => Promise<void>;
  release: () => void;
}

export function createConcurrencyGate(limit: number): ConcurrencyGate {
  const max = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiters: Array<() => void> = [];
  return {
    acquire: () => {
      if (active < max) {
        active += 1;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        waiters.push(() => {
          active += 1;
          resolve();
        });
      });
    },
    release: () => {
      active -= 1;
      const next = waiters.shift();
      if (next !== undefined) next();
    },
  };
}
