# External tax oracle

The runner uses the TAXSIM-35 generator's synthetic returns, IDs, seed and strata.
The default mode writes both inputs without Python or network access.

```sh
bun scripts/oracles/oracle-external.ts --dry-run --seed 20260101 --count 51
uv venv reports/oracle-venv
uv pip install --python reports/oracle-venv/bin/python policyengine-us==2.178.0
bun scripts/oracles/oracle-external.ts --live --seed 20260101 --count 51
```

The default output directory is `reports/oracle-external`. Use `--out` to keep
runs separate and `--python` or `POLICYENGINE_PYTHON` to choose an interpreter.
The default corpus has 459 returns across 50 states and DC. Use a smaller count
for a quick smoke test.

Run TAXSIM on the generated `taxsim-input.csv` with detailed output enabled
(the CSV sets `idtl=2`). Supply that output to either live or offline comparison
using the same seed and count. For example, with NBER's locally installed
[TAXSIM beta binary](https://taxsim.nber.org/taxsimtest/low-level-local.html):

```sh
taxsimtest < reports/oracle-external/taxsim-input.csv > reports/oracle-external/taxsim-output.csv
bun scripts/oracles/oracle-external.ts --count 51 \
  --external reports/oracle-external/policyengine-output.json \
  --taxsim reports/oracle-external/taxsim-output.csv
```

The bridge also accepts `--format csv` when run directly with
`policyengine-input.json` as its positional argument. Both output formats use
`taxsimid,year,state,fiitax,siitax` and optional `eitc`. Taxes are in dollars,
net of refundable credits, and may be negative. Federal tax includes NIIT and
excludes Additional Medicare Tax, regular payroll, and self-employment tax
(matching TAXSIM-35 `fiitax`).
State zero means federal-only and uses Wyoming as the PolicyEngine household
location.

`comparison.json` records amounts, strata and classifications per federal
and state field. The default tolerance is one dollar. A TaxHarness outlier
requires agreement between both external oracles and a difference from both
for TaxHarness. An oracle disagreement requires TaxHarness to match exactly one
of the two disagreeing oracles. When those rules and all-pairs agreement leave
a result ambiguous, it is inconclusive. A PolicyEngine-only run reports
pairwise differences. A run exits nonzero for missing or unexpected result
IDs, invalid output, or TaxHarness outliers. Results with missing or inconsistent
case identities cannot establish an outlier.

## Pass-through and QBI sweep

`--pass-through` compares federal tax only for a fixed corpus: 1065 and 1120-S
K-1s, general partner self-employment earnings, the W-2 wage and UBIA limits,
SSTB phase-in and elimination, Schedule C QBI attributes and the 2026
§ 199A(i) minimum, across 2024-2026 and every filing status.

```sh
bun scripts/oracles/oracle-external.ts --pass-through --live
```

PolicyEngine holds the SSTB flag, W-2 wages and UBIA per person and derives QBI
from business income. The pass-through mapper reports a scope gap for returns it
cannot express that way: K-1 QBI that differs from ordinary business income,
mixed SSTB and other businesses under one owner, several wage-limited businesses
under one owner, losses, passive activities, estate K-1s and unmapped fields.
Synthetic W-2s carry box 3, because TaxHarness reads a blank box 3 as no Social
Security wages while PolicyEngine derives them from employment income. The sweep
exits nonzero for any scope gap or unexplained difference.

## OBBB and federal depth sweep

The standalone TY2025–2026 sweep covers qualified tips, FLSA overtime
premiums, qualified auto loan interest, the enhanced senior deduction, SALT,
QBI, CTC/ODC, EITC, NIIT, Additional Medicare Tax, and preferential-rate
stacking of long-term gains and qualified dividends. It also measures AMT,
the charitable floor and top-bracket itemized deduction reduction, dependent
care, education and Saver's credits, premium tax credit, Social Security
taxability, and the Schedule E passive loss allowance.

```sh
uv venv --python 3.12 reports/oracle-venv
uv pip install --python reports/oracle-venv/bin/python policyengine-us==2.178.0
bun scripts/oracles/oracle-obbb.ts --live
bun scripts/oracles/oracle-obbb.ts --external reports/oracle-obbb/policyengine-output.json
```

Without `--live` or `--external`, it only writes synthetic inputs and the
profile manifest. The OBBB bridge measures federal income tax (including
NIIT), EITC, Additional Medicare Tax, and the individual lines for the depth
profiles. Offline replay requires the expanded output JSON from this bridge.
Use `--out` to select a different report directory and
`--python` or `POLICYENGINE_PYTHON` to select an interpreter.

The bridge adds the ISO spread to PolicyEngine's own computed AMTI because
the installed model has no dedicated ISO input. It compares gross premium tax
credit separately from income tax; PolicyEngine takes enrollment and benchmark
premiums but does not reconcile APTC. The bridge passes raw rental losses,
not TaxHarness's allowed losses, because PolicyEngine has no Form 8582
activity or allowance inputs. The report lists these mapping limitations
without suppressing any differences.

`comparison.json` shows cent-level exact matches and compares each field at a
$1 tolerance. Deltas are PolicyEngine minus TaxHarness. A difference larger
than $1 fails unless it matches a cited divergence in `divergences-obbb.ts`.

## Part-year and nonresident sweep

PolicyEngine-US models full-year residents only. `oracle-multi-state.ts` gets an
independent answer by applying each state's own apportionment method to
PolicyEngine's full-year income, deduction, credit and tax amounts.

```sh
bun scripts/oracles/oracle-multi-state.ts --live --jobs 4
bun scripts/oracles/oracle-multi-state.ts --external reports/oracle-multi-state/policyengine-output.json
```

`--states CA,NY` narrows the sweep, and `--python` or `POLICYENGINE_PYTHON`
chooses the interpreter. Without `--live` or `--external` it only writes the
PolicyEngine input.

Baseline profiles, for tax year 2025, single and joint: a commuter living in a state with
no income tax, a high-earning commuter, a mid-year mover, a high-earning mover,
a resident who works in two other states, and commuters covered by Kentucky and
Wisconsin wage reciprocity. Income shares are whole percentages, so ratio
rounding rules do not add noise. Paired profiles additionally compare both
filings for Single, MFJ and HOH households in 2025 and 2026 across 27 state pairs: PA/NJ,
VA/MD, VA/DC, MD/DC, every pair drawn from IL/WI/MI/KY, and NJ/NY, CT/NY,
CA/OR, CA/WA, MA/NH, GA/NC, CO/UT, NY/PA, NY/MA, MA/RI, VA/NC, OR/WA,
KS/MO, MN/WI, OH/PA, DE/PA and DE/MD. Commuters earn 40% of their wages in
the work state; movers earn the same wages after changing residence on July
1, with no overlap. Reciprocal agreements are exercised in both directions;
the DC wage exemption is exercised in the DC work-state direction.

`multi-state-methods.ts` and `multi-state-border-methods.ts` hold the methods and citations for states that do
not simply multiply resident tax by the income ratio. The methods are read from
state forms, instructions and statutes, never from `src/tax`. Each result is one of:

- `match`: within one dollar.
- `inherited_baseline`: the full-year comparison already differs, for example by
  a tax table.
- `scope_gap`: PolicyEngine amounts cannot express the state's method.
- `reported_engine_defect`: a cited TaxHarness defect listed in
  `REPORTED_ENGINE_DEFECTS`. Remove the entry when the engine is fixed.
- `unexplained`: a new difference. The run exits nonzero.

The sweep also exits nonzero if adding state residency changes federal tax.
The NJ/NY, CA/OR, PA/NJ, VA/MD, IL/WI and MA/NH single-filer commuter pairs also
exercise long-term gains and qualified dividends, a private pension and Social
Security, and Schedule A deductions. Only the wages are sourced to the work
state in these profiles. Paired HOH returns include one qualifying child.

Local resident profiles compare local liabilities independently from state tax:
NYC, Yonkers, Montgomery County (MD), Marion County (IN), and Philadelphia.
PolicyEngine-US 2.178.0 does not model Ohio municipal or school-district income
tax in this sweep. TaxHarness does not model Philadelphia wage tax, so these
comparisons are scope gaps and retain the PolicyEngine amounts.

The mappers describe scope gaps for unsupported inputs such as itemization,
ordinary Form 4797 losses, and business and passive-loss details. They use the
TAXSIM age conventions and net capital-loss carryforwards into gains by term,
so state-specific carryforward treatment and dependent facts can differ.
TAXSIM infers Medicare wages from employment income. PolicyEngine and
TaxHarness use the W-2 Medicare wages when present. EITC claimed automatically
by an oracle can be reported as a scope gap when it explains a difference
and the return lacks TaxHarness EITC eligibility inputs. TaxHarness warnings for
New Hampshire interest and dividends tax and Washington capital gains excise
tax mark the state comparison as a scope gap when those taxes may apply.
