# TaxCalcBench TY2025 evaluation

Use only [Column Tax’s pinned synthetic checkout](https://github.com/column-tax/tax-calc-bench/commit/69907a4a). Never use real returns. Replay existing snapshots or run the questionnaire with structured sidecars.

## Replay offline

Set `TCB` to the checkout root. No API key is needed.

```sh
# Free replay. No credentials or network needed.
make eval-tcb TCB="$TCB" TCB_ARGS='--snapshot pilot1'
# Free questionnaire and optional structured sidecars only.
make eval-tcb TCB="$TCB" TCB_ARGS='--no-pdf'
```

Repeat `--household` for a specific set. Use `--household ty25-ny-003`, `--state va` or `--limit 3` to narrow a run. Plain replay defaults to the snapshot named `default`. Missing, changed or invalid snapshots fail the run and suppress partial aggregate scores. A structured sidecar replaces all PDFs for its household.

Snapshots under ignored `.tcb-snapshots/<name>/` contain the frozen normalized synthetic tax input plus historical metadata from the removed live capture (creation time, model names, reported cost and review counts). They exclude raw PDFs, API keys, prompts and raw responses. The key binds the household, sorted PDF filenames and bytes, year, filing status and state. Replay verifies the stored digest against the selected synthetic household.

Replay is offline and frozen-snapshot only; live capture has been removed, so the named snapshot must already exist under `.tcb-snapshots/<name>/`. Replay recomputes the questionnaire mapping, merge, calculations and scores against frozen extraction. It cannot detect changes in PDF handling, model behavior, prompts or conversion to normalized records. There is no model spend or scheduled run. An interrupted replay may leave a household lock file. Confirm no replay process is using it before removing that lock and resuming.

## Verified results

TaxCalcBench TY2025 covered all 50 households in [Column Tax's benchmark](https://github.com/column-tax/tax-calc-bench/tree/69907a4a) at `69907a4a`. Offline replay used frozen transcriptions of all 214 current-year PDFs.

| Input and answer key | Exact households | Exact cells |
| --- | ---: | ---: |
| Replay with corrected key | **50/50** | **820/820 (100.0%)** |
| Replay with raw published XML | 44/50 | 798/820 (97.3%) |
| Questionnaire-only baseline (`--no-pdf`), corrected | 2/50 | 324/820 (39.5%) |
| Questionnaire-only baseline (`--no-pdf`), raw | 2/50 | 327/820 (39.9%) |

The corrected key uses 22 rows from Pramaana Labs’ independent MIT-licensed ledger and zero TaxHarness-only rows. Replay had zero unavailable cells and zero corrected discrepancies. Raw XML matched 10/10 households (100.0%) each for US, IL and CA. The six raw mismatches (three NY and three VA) reflect upstream XML issues documented in the ledger and Column Tax’s README.

The questionnaire-only baseline omits most document income. Repeated identifiers, absent owner hints, unsupported state fields and partial questionnaire mapping limit interpretation. Verify discrepancies against the source document and governing instructions before changing tax logic.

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

For offline regression runs, use `--record-baseline FILE` to create a new file of scored and exact corrected line labels per household. It stores no amounts and refuses overwrites. Replay with `--baseline FILE` to fail on lost matches, changed fields or a different set of households, even when total accuracy improves. Both flags apply to offline replay only.

Each household is scored on the upstream fields for its own jurisdiction. The XML reader supports absolute element paths and terminal attributes and rejects DTDs. Blank or absent expected cells are zero for scoring, following upstream. Each ledger correction requires a matching published amount before applying the corrected value; a missing XML cell matches only a zero-published ledger row because absent XML cells are treated as `0` for those rows. Any other mismatch fails the household and sets a nonzero exit status.

The published and corrected score percentages each use all scored cells as the denominator. Unavailable TaxHarness values are counted as misses and reported separately. Within $1 includes exact matches. Aggregate percentages are cell-weighted. Discrepancy rankings include numeric mismatches and show frequency, direction and mean absolute difference. State coverage depends on exposed engine fields. New York refund and tax totals use the engine's state-only amounts and can differ on fixtures with local income taxes. Refund amounts use the calculated overpayment, subject to engine coverage.

The local ledger retains 22 Pramaana Labs corrections. At `69907a4a`, the Virginia age deduction and California mortgage interest corrections no longer apply. The published `ty25-ca-007` key stands because only Consulting sponsors the plan under [Treas. Reg. § 1.401-10(b)(2)](https://www.law.cornell.edu/cfr/text/26/1.401-10).

## Attribution

[Pramaana Labs, `pramaana-labs/pramaana-tcb-1040`](https://github.com/pramaana-labs/pramaana-tcb-1040) published the [46-row correction ledger](https://github.com/pramaana-labs/pramaana-tcb-1040/blob/3fc6d4ce3111c71d44563448775613de2df72767/corrections/key-corrections.csv) under the MIT license. The original license is in [LICENSE.pramaana](LICENSE.pramaana).

[Column Tax, Inc., `column-tax/tax-calc-bench`](https://github.com/column-tax/tax-calc-bench) published the benchmark and [TY2025 scoring paths](https://github.com/column-tax/tax-calc-bench/blob/69907a4a/tax_calc_bench/ty25_scoring.py) under the MIT license. The original license is in [LICENSE.column-tax](LICENSE.column-tax).
