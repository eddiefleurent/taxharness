"""Replay case fixtures for src/tax/carryover-ledger-entries.ts."""

from __future__ import annotations


def _row(kind: str, amount: int, **kw) -> dict:
    return dict(kind=kind, amountCents=amount, provenance=kw.pop("provenance", "calculated"), **kw)


def carryover_ledger_entries_sync_cases() -> list[dict]:
    cases: list[dict] = []
    cases.append(dict(kind="pushUnique", list=["a"], message="b"))
    cases.append(dict(kind="pushUnique", list=["a", "b"], message="a"))

    all_scalar_entries = [
        _row("shortTerm", 100), _row("longTerm", 200), _row("qbi", 300), _row("sstb", 400),
        _row("amt", 500), _row("ira", 600), _row("spouseIra", 700), _row("passive", 800),
        _row("nol", 900),
    ]
    cases.append(dict(
        kind="reconcileScalars",
        ledger=dict(version=1, sourceYear=2024, provenance="calculated", entries=all_scalar_entries, expectedDocuments=[], warnings=[]),
        retained=dict(
            priorShortTermLossCarryforwardCents=100,
            priorLongTermLossCarryforwardCents=250,
            priorQbiLossCarryforwardCents=300,
            priorQbiSstbLossCarryforwardCents=450,
            priorYearAmtCreditCents=0,
            form8606=dict(priorBasisCents=600),
            spouseForm8606=dict(priorBasisCents=750),
            priorYearNonActivePassiveLossCents=800,
        ),
    ))
    cases.append(dict(
        kind="reconcileScalars",
        ledger=dict(version=1, sourceYear=2024, provenance="calculated", entries=[_row("shortTerm", 100)], expectedDocuments=[], warnings=[]),
        retained=dict(priorShortTermLossCarryforwardCents=100, priorLongTermLossCarryforwardCents=200),
    ))

    # Cleared kinds
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 100), _row("nol", 200)],
        incoming=[_row("shortTerm", 300), _row("longTerm", 400)],
        options=dict(policy="keep_existing", clearedKinds=["shortTerm"]),
    ))

    # Aggregate charity & passive reconciliation
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 300, originYear=2023), _row("charityNonCash", 200, originYear=2023)],
        incoming=[_row("charityCash", 500)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 300, originYear=2023)],
        incoming=[_row("charityCash", 400)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 300, originYear=2023)],
        incoming=[_row("charityCash", 400)],
        options=dict(policy="overwrite_incoming", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityNonCash", 200), _row("charityConservation", 300)],
        incoming=[_row("charityCash", 600)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 500)],
        incoming=[_row("charityCash", 300, originYear=2023), _row("charityNonCash", 200, originYear=2023)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 500)],
        incoming=[_row("charityCash", 400, originYear=2023)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 500)],
        incoming=[_row("charityCash", 400, originYear=2023)],
        options=dict(policy="overwrite_incoming", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0"), _row("passive", 200, source="a:1")],
        incoming=[_row("passive", 350)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 300)],
        incoming=[_row("passive", 100, source="a:0"), _row("passive", 200, source="a:1")],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))

    # Scalar kinds: overwrite_incoming + keep_existing with/without retainedScalars
    cases.append(dict(
        kind="merge",
        existing=[_row("nol", 10), _row("shortTerm", 100), _row("longTerm", 200)],
        incoming=[_row("shortTerm", 150)],
        options=dict(policy="overwrite_incoming"),
    ))
    cases.append(dict(
        kind="merge",
        existing=[],
        incoming=[_row("shortTerm", 100), _row("longTerm", 250)],
        options=dict(
            policy="keep_existing",
            retainedScalars=dict(priorShortTermLossCarryforwardCents=100, priorLongTermLossCarryforwardCents=200),
        ),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0")],
        incoming=[_row("passive", 100, source="a:0"), _row("passive", 200, source="a:1")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=300)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0")],
        incoming=[_row("passive", 150, source="a:0")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=300)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0")],
        incoming=[_row("passive", 100, source="a:0"), _row("passive", 250, source="a:1")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=300)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 100, originYear=2024)],
        incoming=[_row("shortTerm", 100), _row("longTerm", 200, originYear=2024)],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 100, originYear=2024)],
        incoming=[_row("shortTerm", 150)],
        options=dict(policy="keep_existing"),
    ))

    # Dated FTC + general keyed merge (including wash, duplicate identity, overwrite vs keep_existing)
    wash1 = dict(acquisitionId="acq1", lossLotId="lot1", shares=10)
    wash2 = dict(acquisitionId="acq1", lossLotId="lot2", shares=10)
    cases.append(dict(
        kind="merge",
        existing=[
            _row("ftcPassive", 100, originYear=2022),
            _row("wash", 50, wash=wash1),
            _row("basis", 70, source="scorp:1", lossCategory="ordinary"),
            _row("basis", 80, source="scorp:1", lossCategory="ordinary"),
        ],
        incoming=[
            _row("ftcPassive", 120, originYear=2022),
            _row("wash", 55, wash=wash1),
            _row("wash", 60, wash=wash2),
            _row("basis", 70, source="scorp:1", lossCategory="ordinary"),
            _row("basis", 85, source="scorp:1", lossCategory="ordinary"),
        ],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("wash", 50, wash=wash1), _row("nol", 100)],
        incoming=[_row("wash", 60, wash=wash1), _row("nol", 100)],
        options=dict(policy="overwrite_incoming"),
    ))

    # Exact 12,000 entry cap overflow in general loop and replacePredicateRows
    cases.append(dict(
        kind="merge",
        existing=[],
        existingRepeat=dict(count=12_000, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("depreciation", 20, source="new:0"), _row("depreciation", 30, source="new:1")],
        options=dict(policy="keep_existing"),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 50)],
        existingRepeat=dict(count=11_999, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("shortTerm", 60, source="s:0"), _row("shortTerm", 70, source="s:1")],
        options=dict(policy="overwrite_incoming"),
        summarizeLarge=True,
    ))
    # Kill remaining boundary mutants in wash identity, aggregate charity/passive, scalar reconciliation, overflow & reconcileLedgerAgainstScalars
    wash3 = dict(acquisitionId="acq2", lossLotId="lot1", shares=10)
    cases.append(dict(
        kind="merge",
        existing=[_row("wash", 50, wash=wash1)],
        incoming=[_row("wash", 60, wash=wash3), _row("wash", 70, wash=wash2)],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 100, originYear=2023)],
        incoming=[_row("charityCash", 100, originYear=2024)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 100, originYear=2023)],
        incoming=[_row("charityCash", 200)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 100)],
        incoming=[_row("charityCash", 200, originYear=2023)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 100)],
        incoming=[_row("charityCash", 100, originYear=2023)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100)],
        incoming=[_row("passive", 100, source="a:0")],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0")],
        incoming=[_row("passive", 100, source="a:1")],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityNonCash", 100)],
        incoming=[_row("charityCash", 100)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 100)],
        incoming=[_row("charityCash", 200)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 10)],
        existingRepeat=dict(count=11_999, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("passive", 5, source="a:0"), _row("passive", 5, source="a:1")],
        options=dict(policy="keep_existing", reconcileAggregates=True),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 1)],
        incoming=[_row("shortTerm", 2)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=1)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[],
        incoming=[_row("shortTerm", 1)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=1)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 1)],
        incoming=[_row("shortTerm", 1)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=2)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 1)],
        incoming=[_row("shortTerm", 2)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=2)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 1)],
        incoming=[_row("shortTerm", 1)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=1)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 10)],
        existingRepeat=dict(count=11_999, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("charityCash", 5, originYear=2023), _row("charityCash", 5, originYear=2024)],
        options=dict(policy="keep_existing", reconcileAggregates=True),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="merge",
        existing=[],
        incoming=[_row("shortTerm", 1)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=0)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0"), _row("passive", 100, source="a:0")],
        incoming=[_row("passive", 100, source="a:0"), _row("passive", 200, source="a:0")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=200)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 300, source="a:0")],
        incoming=[_row("passive", 200, source="a:0"), _row("passive", 100, source="a:1")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=300)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 100, source="a:0")],
        incoming=[_row("passive", 100, source="a:0"), _row("passive", 200, source="a:1")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=100)),
    ))
    cases.append(dict(
        kind="merge",
        existing=[],
        existingRepeat=dict(count=12_000, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("shortTerm", 10)],
        options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=10)),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("passive", 10, source="a:0")],
        existingRepeat=dict(count=11_999, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("passive", 10, source="a:0"), _row("passive", 20, source="a:1")],
        options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=30)),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("charityCash", 10)],
        existingRepeat=dict(count=11_999, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("charityCash", 5, originYear=2023), _row("charityCash", 5, originYear=2024)],
        options=dict(policy="keep_existing"),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("ftcPassive", 10, originYear=2022)],
        existingRepeat=dict(count=11_999, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("ftcPassive", 20, originYear=2023)],
        options=dict(policy="keep_existing"),
        summarizeLarge=True,
    ))
    cases.append(dict(
        kind="reconcileScalars",
        ledger=dict(version=1, sourceYear=2024, provenance="calculated", entries=[_row("shortTerm", 5)], expectedDocuments=[], warnings=[]),
        retained=dict(priorShortTermLossCarryforwardCents=1),
    ))
    cases.append(dict(
        kind="reconcileScalars",
        ledger=dict(version=1, sourceYear=2024, provenance="calculated", entries=[_row("shortTerm", 1)], expectedDocuments=[], warnings=[]),
        retained=dict(priorShortTermLossCarryforwardCents=1),
    ))
    cases.append(dict(
        kind="merge",
        existing=[_row("shortTerm", 50)],
        existingRepeat=dict(count=12_001, prefix="e:", template=_row("depreciation", 10)),
        incoming=[_row("shortTerm", 60, source="s:0")],
        options=dict(policy="overwrite_incoming"),
        summarizeLarge=True,
    ))
    cases.append(dict(kind="merge", existing=[], incoming=[_row("shortTerm", 10)], options=dict(policy="keep_existing", retainedScalars=dict(priorShortTermLossCarryforwardCents=1))))
    cases.append(dict(kind="merge", existing=[_row("passive", 100, source="a:0")], incoming=[_row("passive", 100, source="a:0")], options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=100))))
    cases.append(dict(kind="merge", existing=[_row("passive", 100, source="a:0"), _row("passive", 200, source="a:1")], incoming=[_row("passive", 200, source="a:1")], options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=300))))
    cases.append(dict(kind="merge", existing=[], incoming=[_row("charityCash", 100, originYear=2023)], options=dict(policy="keep_existing", reconcileAggregates=True)))
    cases.append(dict(kind="merge", existing=[_row("passive", 100, source="a:0")], incoming=[_row("passive", 100, source="a:1")], options=dict(policy="keep_existing", retainedScalars=dict(priorYearNonActivePassiveLossCents=100))))
    cases.append(dict(kind="merge", existing=[_row("charityCash", 50), _row("nol", 50), _row("charityCash", 50)], incoming=[_row("charityCash", 100, originYear=2023)], options=dict(policy="keep_existing", reconcileAggregates=True)))
    return cases
