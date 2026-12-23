export function createWarningIndex(files: readonly string[], origins: WeakMap<object, number>, unlisted: readonly object[]) {
  const names = new Map<string, Set<number>>();
  const addName = (name: string, index: number | undefined) => {
    if (index !== undefined) names.set(name, (names.get(name) ?? new Set<number>()).add(index));
  };
  files.forEach(addName);
  const skipped = new Set(unlisted);
  return {
    addName,
    claim(warnings: readonly object[], start: number, index: number | undefined): void {
      if (index === undefined) return;
      for (const warning of warnings.slice(start)) origins.set(warning, index);
    },
    indexOf(warning: { filename: string }): number | undefined {
      if (skipped.has(warning)) return undefined;
      const own = origins.get(warning);
      if (own !== undefined) return own;
      const slash = warning.filename.indexOf("/");
      const named = names.get(warning.filename) ?? (slash > 0 ? names.get(warning.filename.slice(0, slash)) : undefined);
      return named?.size === 1 ? [...named][0] : undefined;
    },
  };
}
