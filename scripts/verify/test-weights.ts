import measured from "./test-weights.json" with { type: "json" };

export const WEIGHT_PER_SECOND = 115_900;
export const LONG_TEST_SECONDS = 5;

const SECONDS = new Map<string, number>(Object.entries(measured.seconds));

export function measuredTestSeconds(file: string): number | undefined {
  return SECONDS.get(file.replaceAll("\\", "/").replace(/^\.\//, ""));
}

export function measuredTestWeight(file: string): number | undefined {
  const seconds = measuredTestSeconds(file);
  return seconds === undefined ? undefined : Math.round(seconds * WEIGHT_PER_SECOND);
}

export function longestFirst<T>(items: readonly T[], fileOf: (item: T) => string): T[] {
  const long: { item: T; seconds: number }[] = [];
  const rest: T[] = [];
  for (const item of items) {
    const seconds = measuredTestSeconds(fileOf(item)) ?? 0;
    if (seconds >= LONG_TEST_SECONDS) long.push({ item, seconds });
    else rest.push(item);
  }
  long.sort((a, b) => b.seconds - a.seconds);
  return [...long.map(({ item }) => item), ...rest];
}
