export interface TestShard {
  index: number;
  count: number;
}

export function parseShardSpec(raw: string): TestShard {
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!match) throw new Error(`Invalid --shard value "${raw}"; expected <index>/<count> (e.g. 1/3)`);
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 1 || index > count) {
    throw new Error(`Invalid --shard range "${raw}"; expected 1 <= index <= count`);
  }
  return { index, count };
}
