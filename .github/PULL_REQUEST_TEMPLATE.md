## Summary

<!-- What changed and why. Link related issues. -->

## Verification

- [ ] `make check-fast`
- [ ] Relevant targeted `bunx vitest run --maxWorkers=2 ...` runs (list files below)
- [ ] `make verify-all` (for `main` / tax-law, extraction, export, or readiness changes)
- [ ] Bug fixes or tax-law changes include an observable-behavior property test in `tests/**/properties*.test.ts` using an independent oracle

Tests run:

## Checklist

- [ ] Follows the tax-law and privacy boundaries in [AGENTS.md](https://github.com/eddiefleurent/taxharness/blob/main/AGENTS.md) and [CONTRIBUTING.md](https://github.com/eddiefleurent/taxharness/blob/main/CONTRIBUTING.md)
- [ ] No tax arithmetic in an LLM; cents summed deterministically via `sumSafeCents`
- [ ] Filing/advisory items stay in `warnings`, never `invariants`
- [ ] Zero new comments under `src/`, `scripts/`, and `tests/` (`make lint-comments`), no `as any` / double casts, and all files within the line-count ceilings (`make lint-filesize`)
- [ ] No external model/network calls introduced
- [ ] No personal tax data, real credentials, `.env` files, private fixtures, or raw PDFs committed
- [ ] Docs and `.env.example` updated if env vars, commands, or behavior changed
