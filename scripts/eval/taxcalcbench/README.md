# TaxCalcBench TY2025 evaluation

Use only [Column Tax’s pinned synthetic checkout](https://github.com/column-tax/tax-calc-bench/commit/c18e71ca1). Never use real returns. The harness reuses TaxHarness’s native PDF ingestion pipeline. It has no separate PDF parser.

## Capture once and replay offline

Set `TCB` to the checkout root. Only commands with `--live-missing` can incur model charges. They require `OPENROUTER_API_KEY` in the environment and use the local production model settings (ZDR providers via OpenRouter). Start with one household and check actual provider usage before expanding. There is no aggregate spend cap.

```sh
# Paid pilot. Replace the snapshot name for a fresh generation.
make eval-tcb TCB="$TCB" TCB_ARGS='--snapshot pilot1 --live-missing --limit 1'
# Paid completion. Existing matching households are reused.
make eval-tcb TCB="$TCB" TCB_ARGS='--snapshot pilot1 --live-missing'
# Free replay. No credentials or network needed.
make eval-tcb TCB="$TCB" TCB_ARGS='--snapshot pilot1'
# Free questionnaire and optional structured sidecars only.
make eval-tcb TCB="$TCB" TCB_ARGS='--no-pdf'
```

Repeat `--household` for a specific set. Use `--household ty25-ny-003`, `--state va` or `--limit 3` to narrow a run. Plain replay defaults to the snapshot named `default`. Missing, changed or invalid snapshots fail the run and suppress partial aggregate scores. A structured sidecar replaces all PDFs for its household.

Snapshots under ignored `.tcb-snapshots/<name>/` contain the normalized synthetic tax input, creation time, model names, reported cost and review counts. They exclude raw PDFs, API keys, prompts and raw responses. The key binds the household, sorted PDF filenames and bytes, year, filing status and state. Live capture checks the [pinned household digests](pdf-digests.json) before sending anything. Each digest is SHA-256 of compact JSON pairs of filename and lowercase SHA-256 of file bytes, sorted by filename. Prior-year `1040_2024.pdf` is excluded from current-year extraction across all 50 households. The 214 remaining documents are eligible. A captured attachment does not guarantee a successful read.

Use a single named generation for routine engine regressions. Replay recomputes the questionnaire mapping, merge, calculations and scores against frozen extraction. It cannot detect changes in PDF handling, model behavior, prompts or conversion to normalized records. For those changes, run a small fresh generation first, then a new full generation before release or periodically. Compare identical households with the old generation. Keep the old snapshot for diagnosis. There is no scheduled spend. An interrupted run may leave a household lock file. Confirm the capturing process is gone before removing that lock and resuming.

## Scope

The questionnaire-only run scored 234/820 cells exactly across 50 households on December 11, 2026. It omits most document income. The five-household extraction pilot matched 74/95 fields after in-sample fixes. The earlier coordinate-parser score is retired. A synthetic transport test only establishes replay behavior. Repeated identifiers, absent owner hints, unsupported state fields and partial questionnaire mapping limit interpretation. Verify discrepancies against the source document and governing instructions before changing tax logic.

## Fixture input coverage

The pinned checkout has 50 directories under `tax_calc_bench/ty25/test_data/`. Each contains `input/remaining_data.json` with labeled questionnaire answers, source PDFs under `input/`, and the jurisdiction's `output.xml`. The harness maps supported questionnaire fields and reports unmapped fields and unread PDF counts per household. Most wages and withholding are PDF-only, so scores from the unmodified checkout measure this limited input coverage as well as calculation and grading behavior.

To evaluate additional structured inputs, a **synthetic** fixture can include an optional harness-specific `input/input.json` with TaxHarness document arrays `w2s`, `form1099Ints`, `form1099Divs`, `form1099Rs`, `form1099Necs`, `form1099Miscs` and `capitalLots` in the names and integer-cent units used by the engine. For example:

```json
{
  "w2s": [
    {
      "id": "w2-1",
      "owner": "primary",
      "employer": "Synthetic employer",
      "box1WagesCents": 4200000,
      "box2FedWithheldCents": 350000
    }
  ]
}
```

The mapper defaults to `followStatedNo: false`. A stated `No` does not discard an explicit non-zero dollar amount beside it, so the amount governs. Tests can exercise the alternate stated-No-wins interpretation with `followStatedNo: true`. Qualifying surviving spouse uses the engine's married-filing-jointly proxy and emits a warning.

## Scoring

For offline regression runs, use `--record-baseline FILE` to create a new file of scored and exact corrected line labels per household. It stores no amounts and refuses overwrites. Replay with `--baseline FILE` to fail on lost matches, changed fields or a different set of households, even when total accuracy improves. Both flags reject live capture.

Each household is scored on the upstream fields for its own jurisdiction. The XML reader supports absolute element paths and terminal attributes and rejects DTDs. Blank or absent expected cells are zero for scoring, following upstream. Each ledger correction requires a matching published amount before applying the corrected value; a missing XML cell matches only a zero-published ledger row because absent XML cells are treated as `0` for those rows. Any other mismatch fails the household and sets a nonzero exit status.

The published and corrected score percentages each use all scored cells as the denominator. Unavailable TaxHarness values are counted as misses and reported separately. Within $1 includes exact matches. Aggregate percentages are cell-weighted. Discrepancy rankings include numeric mismatches and show frequency, direction and mean absolute difference. State coverage depends on exposed engine fields. New York refund and tax totals use the engine's state-only amounts and can differ on fixtures with local income taxes. Refund amounts use the calculated overpayment, subject to engine coverage.

## Attribution

[Pramaana Labs, `pramaana-labs/pramaana-tcb-1040`](https://github.com/pramaana-labs/pramaana-tcb-1040) published the [46-row correction ledger](https://github.com/pramaana-labs/pramaana-tcb-1040/blob/3fc6d4ce3111c71d44563448775613de2df72767/corrections/key-corrections.csv) under the MIT license. The original license is in [LICENSE.pramaana](LICENSE.pramaana).

[Column Tax, Inc., `column-tax/tax-calc-bench`](https://github.com/column-tax/tax-calc-bench) published the benchmark and [TY2025 scoring paths](https://github.com/column-tax/tax-calc-bench/blob/c18e71ca1/tax_calc_bench/ty25_scoring.py) under the MIT license. The original license is in [LICENSE.column-tax](LICENSE.column-tax).
