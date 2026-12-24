import { equivalenceKey, MUTATION_TARGETS, type Mutant, type MutationTarget } from "./mutants.ts";

export interface Outcome {
  mutant: Mutant;
  killer: string | null;
  detail: string;
  anchor: string | null;
}

const pad = (value: string | number, width: number): string => String(value).padEnd(width);

export function report(
  outcomes: Outcome[],
  equivalents: Outcome[],
  verbose: boolean,
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
): number {
  console.log(
    `\n${pad("module", 36)}${pad("live", 6)}${pad("z3-replay", 11)}${pad("gap-sweep", 11)}${pad("ast-check", 11)}${pad("anchored", 10)}${pad("anchor-only", 13)}${pad("equiv", 7)}survived`,
  );
  let total = 0;
  let killed = 0;
  let semantic = 0;
  let probes = 0;
  let anchorOnlyTotal = 0;
  for (const { rel } of targets) {
    const mine = outcomes.filter((o) => o.mutant.rel === rel);
    if (mine.length === 0) continue;
    const by = (name: string) => mine.filter((o) => o.killer === name).length;
    const anchorOnly = mine.filter((o) => o.killer === null && o.anchor !== null).length;
    const survived = mine.filter((o) => o.killer === null).length;
    const anchored = mine.filter((o) => o.anchor !== null).length;
    const equiv = equivalents.filter((o) => o.mutant.rel === rel).length;
    console.log(
      `${pad(rel, 36)}${pad(mine.length, 6)}${pad(by("z3-replay"), 11)}${pad(by("gap-sweep"), 11)}${pad(by("ast-check"), 11)}${pad(anchored, 10)}${pad(anchorOnly, 13)}${pad(equiv, 7)}${survived}`,
    );
    total += mine.length;
    killed += mine.length - survived;
    semantic += by("z3-replay") + by("gap-sweep");
    probes += by("ast-check");
    anchorOnlyTotal += anchorOnly;
  }
  console.log(`\nkill rate: ${killed}/${total} live mutants (${semantic} by certified Z3 replay, ${probes} by isolated AST contract probes, ${anchorOnlyTotal} anchor-only survivors)`);
  for (const o of outcomes) {
    if (o.killer !== null && !verbose) continue;
    const tag = o.killer !== null ? `killed[${o.killer}]` : o.anchor === null ? "SURVIVED" : "SURVIVED[anchor-only]";
    const { rel, line, fn, operator, before, after, lineText } = o.mutant;
    console.log(`${tag} ${rel}:${line} [${fn}] ${operator} \`${before}\` -> \`${after}\` :: ${lineText}${o.killer ? ` :: ${o.detail}` : ""}`);
    if (o.killer === null) console.log(`  key: ${JSON.stringify(equivalenceKey(o.mutant))}`);
  }
  return total - killed;
}
