"""OSTC eligibility gates: investment/passive income, wage-only and border-state worksheet.

The model takes return facts in integer cents. The HSA taxable-distribution fact
follows Form 8889: gross less excess earnings less qualified medical expenses,
with each form box rounded before subtraction. A 1099-SA on an Archer or
Medicare Advantage MSA, or with code 6, has no worksheet here and counts when
its gross is positive. Rollovers, timely withdrawals and codes 4 and 5 are not
modeled, nor is Schedule C parsing beyond border, other and unknown addresses.
"""

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT, ROUNDING_MODES, CheckError, _line_nonneg, _line_signed, concrete_values,
    expect_counterexample, prove, read,
)
from state_anchor_definitions import STATE_OSTC_ELIGIBILITY_ANCHORS

LOC_BORDER, LOC_OTHER, LOC_UNKNOWN = 0, 1, 2
AMOUNTS = (
    "interest", "dividends", "pension", "ssa", "rents", "royalties", "misc_other", "substitute", "box6",
    "sa_gross", "sa_qualified", "sa_earnings", "muni_int", "muni_div", "wages", "total", "agi", "nec", "k_amount",
    "schc", "spouse_schc", "biz", "w2_border", "w2_other", "fed_se", "source", "double", "taxable",
)
SIGNED = ("sche", "g4797", "st_gain", "lt_gain")
FLAGS = (
    "joint", "ssa_spouse", "misc_spouse", "box6_non_se", "misc_border", "sa_msa", "sa_code6", "sa_spouse",
    "lots", "properties", "k1", "passive", "total_present", "muni_spouse", "w2_other_spouse", "nec_border",
    "k_personal", "k_border", "biz_spouse", "fed_se_present", "source_present", "ratio_full", "double_present",
    "border_rule", "full_year", "one_resident", "one_nonresident",
)
INVESTMENT_AMOUNTS = ("interest", "dividends", "pension")
PASSIVE_SIGNED = ("sche", "g4797", "st_gain", "lt_gain")
PASSIVE_FLAGS = ("lots", "properties", "k1", "passive")


def _symbols():
    facts = {name: Int(f"elig_{name}") for name in AMOUNTS + SIGNED}
    facts.update({name: Bool(f"elig_{name}") for name in FLAGS})
    facts["biz_loc"] = Int("elig_biz_loc")
    return facts


def _domain(f):
    signed = ("schc", "spouse_schc", "biz", "fed_se", "total", "agi")
    return [f[name] >= 0 for name in AMOUNTS if name not in signed] + [f["biz_loc"] >= 0, f["biz_loc"] <= LOC_UNKNOWN]


def _mine(f, spouse_flag):
    return Or(f["joint"], Not(f[spouse_flag]))


def _savings(f, mode, mutant=None):
    gross, earnings, qualified = (_line_nonneg(f[k], mode) for k in ("sa_gross", "sa_earnings", "sa_qualified"))
    unworksheeted = And(f["sa_gross"] > 0, Or(f["sa_msa"], f["sa_code6"]))
    if mutant == "msa_ignored":
        unworksheeted = BoolVal(False)
    worksheet = And(Not(f["sa_msa"]), Not(f["sa_code6"]), _mine(f, "sa_spouse"))
    kept = If(earnings < gross, earnings, gross)
    taxable = gross - kept - (IntVal(0) if mutant == "qualified_counts" else qualified)
    return Or(unworksheeted, And(worksheet, Or(taxable > 0, kept > 0)))


def _misc_included(f):
    return _mine(f, "misc_spouse")


def _investment(f, mode, mutant=None):
    if mutant == "skip_investment":
        return BoolVal(False)
    misc = Or(f["rents"] > 0, f["royalties"] > 0, f["misc_other"] > 0, f["substitute"] > 0,
              And(f["box6_non_se"], f["box6"] > 0))
    return Or(
        *[f[name] > 0 for name in INVESTMENT_AMOUNTS],
        _savings(f, mode, mutant),
        And(_mine(f, "ssa_spouse"), f["ssa"] > 0),
        And(_misc_included(f), misc),
        *[f[name] != 0 for name in PASSIVE_SIGNED],
        *[f[name] for name in PASSIVE_FLAGS],
    )


def _misc_se(f):
    return If(And(_misc_included(f), Not(f["box6_non_se"])), f["box6"], IntVal(0))


def _schedule_c(f):
    return (f["schc"] + f["nec"] + If(f["k_personal"], IntVal(0), f["k_amount"]) + _misc_se(f)
            + If(_mine(f, "biz_spouse"), f["biz"], IntVal(0)) + If(f["joint"], f["spouse_schc"], IntVal(0)))


def _total(f):
    return If(f["total_present"], f["total"], f["agi"])


def _wage_only(f, mode, mutant=None):
    matches = BoolVal(True) if mutant == "skip_total" else _total(f) == f["wages"]
    no_nec = BoolVal(True) if mutant == "net_nec" else f["nec"] <= 0
    return And(f["wages"] > 0, _schedule_c(f) == 0, no_nec, Not(_investment(f, mode, mutant)), matches)


def _border(f, mode, mutant=None):
    total = _total(f)
    wage_or_business = And(Not(_investment(f, mode, mutant)), total > 0, total >= f["wages"])
    exempt = And(_mine(f, "muni_spouse"), Or(f["muni_int"] > 0, f["muni_div"] > 0))
    other_w2 = And(_mine(f, "w2_other_spouse"), f["w2_other"] > 0)
    biz_in = _mine(f, "biz_spouse")
    non_border_se = Or(
        And(f["nec"] > 0, Not(f["nec_border"])),
        And(Not(f["k_personal"]), f["k_amount"] > 0, Not(f["k_border"])),
        And(_misc_included(f), _misc_se(f) > 0, Not(f["misc_border"])),
        And(biz_in, f["biz"] != 0, f["biz_loc"] == LOC_OTHER),
    )
    unattributed = Or(
        f["schc"] > 0,
        And(f["joint"], f["spouse_schc"] > 0),
        And(biz_in, f["biz_loc"] != LOC_BORDER, f["biz"] > 0),
    )
    full_source = If(f["source_present"], _line_nonneg(f["source"], mode) >= total, f["ratio_full"])
    attributed = BoolVal(True) if mutant == "unattributed_ignored" else Implies(unattributed, full_source)
    schedule_c = If(f["fed_se_present"], f["fed_se"], _line_signed(_schedule_c(f), mode))
    evidenced = _line_nonneg(f["w2_border"], mode) + schedule_c
    exact = And(f["total_present"], mutant != "covers_ge")
    covers = If(exact, evidenced == total, evidenced >= total)
    capped = BoolVal(True) if mutant == "skip_taxable_cap" else f["taxable"] >= f["double"]
    return And(
        f["border_rule"], f["full_year"], f["one_resident"], f["one_nonresident"],
        f["double_present"], f["double"] > 0, capped, wage_or_business,
        Not(exempt), Not(other_w2), Not(non_border_se), attributed,
        schedule_c >= 0, covers, evidenced >= f["double"],
    )


def _wage_return(f):
    zero = [f[name] == 0 for name in AMOUNTS + SIGNED if name not in ("wages", "total", "agi", "w2_border", "double", "taxable")]
    off = [Not(f[name]) for name in PASSIVE_FLAGS + ("sa_msa", "sa_code6", "fed_se_present")]
    return And(*zero, *off, f["wages"] > 0, _total(f) == f["wages"])


def prove_state_ostc_eligibility():
    try:
        check_snippets(STATE_OSTC_ELIGIBILITY_ANCHORS, {path: read(path) for path in STATE_OSTC_ELIGIBILITY_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    f = _symbols()
    domain = _domain(f)
    no_other_source = [f[name] == 0 for name in INVESTMENT_AMOUNTS + ("ssa", "rents", "royalties", "misc_other", "substitute", "box6")]
    no_other_source += [f[name] == 0 for name in PASSIVE_SIGNED] + [Not(f[name]) for name in PASSIVE_FLAGS]
    qualified = [Not(f["sa_msa"]), Not(f["sa_code6"]), f["sa_earnings"] == 0, f["sa_qualified"] >= f["sa_gross"]]
    for mode in ROUNDING_MODES:
        taxable_hsa = And(Not(f["sa_msa"]), Not(f["sa_code6"]), _mine(f, "sa_spouse"), f["sa_earnings"] == 0,
                          _line_nonneg(f["sa_gross"], mode) > _line_nonneg(f["sa_qualified"], mode))
        sources = [f[name] > 0 for name in INVESTMENT_AMOUNTS]
        sources += [f[name] != 0 for name in PASSIVE_SIGNED] + [f[name] for name in PASSIVE_FLAGS]
        sources += [And(f["sa_gross"] > 0, Or(f["sa_msa"], f["sa_code6"])), taxable_hsa]
        gated = And(*[Not(source) for source in sources])
        wage_law = And(f["wages"] > 0, _total(f) == f["wages"], f["nec"] <= 0, gated)

        def savings_law(mutant=None, m=mode):
            return Not(_investment(f, m, mutant))

        def inclusion_law(mutant=None, m=mode, included=taxable_hsa):
            flagged = Or(And(f["sa_gross"] > 0, Or(f["sa_msa"], f["sa_code6"])), included)
            return Implies(flagged, _investment(f, m, mutant))

        def border_law(mutant=None, m=mode, clear=gated):
            borderline = _line_nonneg(f["w2_border"], m) + If(f["fed_se_present"], f["fed_se"], _line_signed(_schedule_c(f), m))
            return Implies(_border(f, m, mutant), And(
                clear, f["border_rule"], f["full_year"], f["one_resident"], f["one_nonresident"],
                f["double"] > 0, f["double"] <= f["taxable"], f["double"] <= borderline,
                _total(f) > 0, _total(f) >= f["wages"],
                Implies(f["total_present"], borderline == _total(f)), borderline >= _total(f),
                Implies(And(_mine(f, "muni_spouse"), f["muni_int"] + f["muni_div"] > 0), BoolVal(False)),
                Implies(And(f["schc"] > 0, Not(f["source_present"])), f["ratio_full"]),
            ))

        prove(f"wage-only implies wages alone and no investment source [{mode}]",
              [*domain, Not(Implies(_wage_only(f, mode), wage_law))])
        prove(f"a pure wage return is wage-only [{mode}]",
              [*domain, _wage_return(f), Not(_wage_only(f, mode))])
        prove(f"a fully qualified HSA distribution is not investment income [{mode}]",
              [*domain, *no_other_source, *qualified, Not(savings_law())])
        prove(f"taxable HSA, code 6 and MSA distributions are investment income [{mode}]",
              [*domain, Not(inclusion_law())])
        prove(f"investment or passive income blocks both gates [{mode}]",
              [*domain, _investment(f, mode), Or(_wage_only(f, mode), _border(f, mode))])
        prove(f"border worksheet requires evidenced border-state income [{mode}]", [*domain, Not(border_law())])
        prove(f"a pure border-wage return qualifies for the worksheet [{mode}]",
              [*domain, _wage_return(f), f["w2_border"] == f["wages"], f["double"] > 0,
               f["double"] <= _line_nonneg(f["wages"], mode), f["double"] <= f["taxable"],
               _line_nonneg(f["wages"], mode) == f["wages"], f["double_present"], f["border_rule"],
               f["full_year"], f["one_resident"], f["one_nonresident"], Not(_border(f, mode))])
        expect_counterexample(f"wage-only ignores total income [{mode}]",
                              [*domain, Not(Implies(_wage_only(f, mode, "skip_total"), wage_law))])
        expect_counterexample(f"wage-only nets a NEC away [{mode}]",
                              [*domain, Not(Implies(_wage_only(f, mode, "net_nec"), wage_law))])
        expect_counterexample(f"qualified HSA distribution counted [{mode}]",
                              [*domain, *no_other_source, *qualified, f["sa_gross"] > 0,
                               Not(savings_law("qualified_counts"))])
        expect_counterexample(f"MSA and code 6 distributions ignored [{mode}]",
                              [*domain, f["sa_gross"] > 0, f["sa_msa"], Not(inclusion_law("msa_ignored"))])
        expect_counterexample(f"investment gate skipped [{mode}]",
                              [*domain, Not(border_law("skip_investment"))])
        for mutant in ("skip_taxable_cap", "covers_ge"):
            expect_counterexample(f"border worksheet {mutant} [{mode}]", [*domain, Not(border_law(mutant))])
        expect_counterexample(f"border worksheet ignores unattributed profit [{mode}]",
                              [*domain, Not(border_law("unattributed_ignored"))])


BASE = dict(
    {name: 0 for name in AMOUNTS + SIGNED}, **{name: False for name in FLAGS},
)
BASE.update(
    biz_loc=LOC_BORDER, wages=8_000_000, total=8_000_000, agi=8_000_000, w2_border=8_000_000,
    double=5_000_000, taxable=7_000_000, total_present=True, double_present=True, border_rule=True,
    full_year=True, one_resident=True, one_nonresident=True,
)


def _business(amount, **extra):
    return dict(w2_border=8_000_000 - amount, wages=8_000_000 - amount, **extra)


VARIANTS = (
    {},
    *[{name: 10_000} for name in INVESTMENT_AMOUNTS + ("ssa", "rents", "royalties", "misc_other", "substitute")],
    *[{name: value} for name in PASSIVE_SIGNED for value in (10_000, -10_000)],
    *[{name: True} for name in PASSIVE_FLAGS],
    {"ssa": 10_000, "ssa_spouse": True},
    {"ssa": 10_000, "ssa_spouse": True, "joint": True},
    {"rents": 10_000, "misc_spouse": True},
    {"rents": 10_000, "misc_spouse": True, "joint": True},
    {"box6": 10_000, "box6_non_se": True},
    _business(10_000, box6=10_000, misc_border=True),
    _business(10_000, box6=10_000),
    {"sa_gross": 50_000, "sa_qualified": 50_000},
    {"sa_gross": 50_000, "sa_qualified": 60_000},
    {"sa_gross": 50_000},
    {"sa_gross": 50_049, "sa_qualified": 50_000},
    {"sa_gross": 50_000, "sa_qualified": 50_000, "sa_earnings": 2_000},
    {"sa_gross": 50_000, "sa_qualified": 50_000, "sa_code6": True},
    {"sa_gross": 50_000, "sa_qualified": 50_000, "sa_msa": True},
    {"sa_msa": True},
    {"sa_gross": 50_000, "sa_spouse": True},
    {"sa_gross": 50_000, "sa_spouse": True, "joint": True},
    {"sa_gross": 50_000, "sa_spouse": True, "sa_msa": True},
    {"wages": 0}, {"total": 8_000_100}, {"total": 7_999_900},
    {"total_present": False}, {"total_present": False, "agi": 7_999_900},
    {"total_present": False, "w2_border": 8_000_100},
    {"w2_border": 8_000_100}, {"w2_border": 7_999_900},
    {"muni_int": 100}, {"muni_div": 100}, {"muni_int": 100, "muni_spouse": True},
    {"muni_int": 100, "muni_spouse": True, "joint": True},
    {"w2_other": 100}, {"w2_other": 100, "w2_other_spouse": True},
    {"nec": 10_000, "schc": -10_000},
    _business(10_000, nec=10_000, nec_border=True),
    _business(10_000, nec=10_000),
    _business(10_000, k_amount=10_000, k_border=True),
    _business(10_000, k_amount=10_000),
    {"k_amount": 10_000, "k_personal": True},
    _business(10_000, biz=10_000),
    _business(10_000, biz=10_000, biz_loc=LOC_OTHER),
    _business(10_000, biz=10_000, biz_loc=LOC_UNKNOWN),
    _business(10_000, biz=10_000, biz_loc=LOC_UNKNOWN, source_present=True, source=8_000_000),
    _business(10_000, biz=10_000, biz_loc=LOC_UNKNOWN, ratio_full=True),
    {"biz": 10_000, "biz_spouse": True, "biz_loc": LOC_OTHER},
    _business(10_000, schc=10_000),
    _business(10_000, schc=10_000, ratio_full=True),
    _business(10_000, schc=10_000, source_present=True, source=7_999_900, ratio_full=True),
    _business(10_000, joint=True, spouse_schc=10_000, ratio_full=True),
    _business(10_000, joint=True, spouse_schc=10_000),
    {"spouse_schc": 10_000},
    {"fed_se_present": True, "fed_se": -100, "w2_border": 8_000_100},
    _business(10_000, schc=10_000, ratio_full=True, fed_se_present=True, fed_se=10_000),
    {"double": 0}, {"double_present": False}, {"taxable": 4_999_999}, {"taxable": 5_000_000},
    {"double": 8_000_100, "taxable": 9_000_000},
    {"border_rule": False}, {"full_year": False}, {"one_resident": False}, {"one_nonresident": False},
)


def _expected(vector, mutant=None):
    facts = {key: BoolVal(value) if isinstance(value, bool) else IntVal(value) for key, value in vector.items() if key != "mode"}
    mode = vector["mode"]
    return concrete_values(dict(
        investment=_investment(facts, mode, mutant),
        wageOnly=_wage_only(facts, mode, mutant),
        border=_border(facts, mode, mutant),
    ))


def replay_state_ostc_eligibility():
    vectors = [dict(BASE, **variant, mode=mode) for mode in ROUNDING_MODES for variant in VARIANTS]
    rows = [dict(vector=vector, expected=_expected(vector)) for vector in vectors]
    mutants = ("skip_total", "net_nec", "qualified_counts", "msa_ignored", "skip_investment",
               "skip_taxable_cap", "covers_ge", "unattributed_ignored")
    for mutant in mutants:
        if all(_expected(row["vector"], mutant) == row["expected"] for row in rows):
            raise CheckError(3, f"OSTC eligibility replay does not distinguish {mutant}")
    try:
        completed = subprocess.run(["bun", str(Path(__file__).with_name("bun_sync_state_ostc_eligibility.js"))],
                                   input=json.dumps(dict(rows=rows)), cwd=ROOT, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"OSTC eligibility Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"OSTC eligibility Bun replay failed: {completed.stderr}")
    if json.loads(completed.stdout) != len(rows):
        raise CheckError(3, "OSTC eligibility incomplete engine comparisons")
    print(f"  State OSTC eligibility replay: {len(rows)} fact vectors x 3 exported functions")
