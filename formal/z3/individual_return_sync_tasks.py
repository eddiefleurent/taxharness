"""Individual return, income routing, equity compensation and wash-sale replay tasks."""

from __future__ import annotations

from break_tables_sync import break_tables, prove_break_tables
import sale_intervals_sync
import broker_statement_sync
import box_review_sync
import record_copies_sync
import lot_copies_sync
import return_ledger_sync
import equity_review_sync
import income_routing_sync
import wash_index_sync
import wash_matching_sync
import ira_contributions_sync
import special_adjustments_sync
import amended_return_sync
import eic_year_tables_sync
import individual_limits_sync
import itemized_limits_sync
import student_records_sync
import surtax_lines_sync
import trader_election_sync
import workplace_deferrals_sync
import money_sync
import statutory_params_sync
import tax_brackets_sync
from estimated_tax_penalty_sync import estimated_tax_penalty_sync_cases, estimated_tax_penalty_sync_expected, prove_estimated_tax_penalty_sync
from filed_return_lines_sync import filed_return_lines_sync_cases, filed_return_lines_sync_expected, prove_filed_return_lines_sync
from itemize_or_standard_sync import itemize_or_standard_sync_cases, itemize_or_standard_sync_expected, prove_itemize_or_standard_sync
from kiddie_tax_sync import kiddie_tax_sync_cases, kiddie_tax_sync_expected, prove_kiddie_tax_sync
from retirement_distributions_sync import prove_retirement_distributions_sync, retirement_distributions_sync_cases, retirement_distributions_sync_expected
from year_table_builders_sync import prove_year_table_builders_sync, year_table_builders_sync_cases, year_table_builders_sync_expected

INDIVIDUAL_RETURN_SYNC_EVALUATORS = {
    "saleIntervals": sale_intervals_sync.expected,
    "brokerStatement": broker_statement_sync.expected,
    "boxReview": box_review_sync.expected,
    "recordCopies": record_copies_sync.expected,
    "lotCopies": lot_copies_sync.expected,
    "returnLedger": return_ledger_sync.expected,
    "washMatching": wash_matching_sync.expected,
    "washIndex": wash_index_sync.expected,
    "incomeRouting": income_routing_sync.expected,
    "equityReview": equity_review_sync.expected,
    "breakTables": break_tables,
    "yearTableBuilders": year_table_builders_sync_expected,
    "itemizeOrStandard": itemize_or_standard_sync_expected,
    "filedReturnLines": filed_return_lines_sync_expected,
    "estimatedTaxPenalty": estimated_tax_penalty_sync_expected,
    "retirementIncome": retirement_distributions_sync_expected,
    "kiddieTax": kiddie_tax_sync_expected,
    "iraContributions": ira_contributions_sync.expected,
    "workplaceDeferrals": workplace_deferrals_sync.expected,
    "specialAdjustments": special_adjustments_sync.expected,
    "centArithmetic": money_sync.expected,
    "statutoryParams": statutory_params_sync.expected,
    "taxBrackets": tax_brackets_sync.expected,
    "eicYearTables": eic_year_tables_sync.expected,
    "traderElection": trader_election_sync.expected,
    "studentRecords": student_records_sync.expected,
    "amendedReturn": amended_return_sync.expected,
    "surtaxLines": surtax_lines_sync.expected,
    "individualLimits": individual_limits_sync.expected,
    "itemizedLimits": itemized_limits_sync.expected,
}

INDIVIDUAL_RETURN_SYNC_SPECS = (
    ("saleIntervals", "sale intervals"),
    ("brokerStatement", "broker statement"),
    ("boxReview", "box review"),
    ("recordCopies", "record copies"),
    ("lotCopies", "lot copies"),
    ("returnLedger", "return ledger"),
    ("washMatching", "cross-account wash matching, reserves and deferred basis"),
    ("washIndex", "wash-sale holdings, microshares and replacement indexes"),
    ("incomeRouting", "federal source aggregation and gain routing"),
    ("equityReview", "equity basis, W-2 evidence and review warnings"),
    ("breakTables", "individual deduction and credit limits"),
    ("yearTableBuilders", "published federal year-table builder rows"),
    ("itemizeOrStandard", "itemized-versus-standard selection, IRC 68, and state Schedule A context rows"),
    ("filedReturnLines", "Form 1040-X filed line reconciliation rows"),
    ("estimatedTaxPenalty", "Form 2210 safe-harbor, installment, due-date, and daily penalty rows"),
    ("retirementIncome", "Form 8606 and Form 1099-R retirement distribution rows"),
    ("kiddieTax", "Form 8615 parent-rate tax rows"),
    ("iraContributions", "IRA limits, spousal compensation, phase-outs and excess contribution rows"),
    ("workplaceDeferrals", "IRC 402(g), SIMPLE, catch-up and excess deferral rows"),
    ("specialAdjustments", "Form 2106, Form 3903, legal-fee, educator and section 501(c)(18)(D) rows"),
    ("centArithmetic", "rate, rounding, proportional share and whole-dollar line rows"),
    ("statutoryParams", "statutory limit, dependent amount and document owner rows"),
    ("taxBrackets", "rate schedule, Tax Table, capital gain worksheet and Form 1116 rate group rows"),
    ("eicYearTables", "IRC 32(b) and 32(j) credit table rows for 2022-2026 and the filing status rules"),
    ("traderElection", "IRC 475(f) ordinary gain, Schedule D exclusion and election warning rows"),
    ("studentRecords", "Form 8863 student identity, conflict, id and 20-student limit rows"),
    ("amendedReturn", "Form 1040-X line, settlement, refundable credit and explanation rows"),
    ("surtaxLines", "IRC 1411 and Form 8959 surtax, uncollected FICA and Schedule 2 total rows"),
    ("individualLimits", "IRC 86, 221, 529A, 25B and 23 limits with educator and MAGI add-back rows"),
    ("itemizedLimits", "second home, noncash gift, mortgage insurance and surtax deduction limit rows"),
)

INDIVIDUAL_RETURN_SYNC_CHUNK_SIZES = {"itemizeOrStandard": 40, "estimatedTaxPenalty": 40, "retirementIncome": 60, "kiddieTax": 40, "iraContributions": 60, "workplaceDeferrals": 80, "specialAdjustments": 80, "centArithmetic": 200, "statutoryParams": 90, "taxBrackets": 200, "studentRecords": 40, "surtaxLines": 100, "individualLimits": 100, "itemizedLimits": 80, "amendedReturn": 60, "traderElection": 60}


def individual_return_sync_cases() -> dict[str, list[dict]]:
    return {
        "saleIntervals": sale_intervals_sync.cases(),
        "brokerStatement": broker_statement_sync.cases(),
        "boxReview": box_review_sync.cases(),
        "recordCopies": record_copies_sync.cases(),
        "lotCopies": lot_copies_sync.cases(),
        "returnLedger": return_ledger_sync.cases(),
        "washMatching": wash_matching_sync.cases(),
        "washIndex": wash_index_sync.cases(),
        "incomeRouting": income_routing_sync.cases(),
        "equityReview": equity_review_sync.cases(),
        "breakTables": [{"year": y} for y in range(2022, 2027)],
        "yearTableBuilders": year_table_builders_sync_cases(),
        "itemizeOrStandard": itemize_or_standard_sync_cases(),
        "filedReturnLines": filed_return_lines_sync_cases(),
        "estimatedTaxPenalty": estimated_tax_penalty_sync_cases(),
        "retirementIncome": retirement_distributions_sync_cases(),
        "kiddieTax": kiddie_tax_sync_cases(),
        "iraContributions": ira_contributions_sync.cases(),
        "workplaceDeferrals": workplace_deferrals_sync.cases(),
        "specialAdjustments": special_adjustments_sync.cases(),
        "centArithmetic": money_sync.cases(),
        "statutoryParams": statutory_params_sync.cases(),
        "taxBrackets": tax_brackets_sync.cases(),
        "eicYearTables": eic_year_tables_sync.cases(),
        "traderElection": trader_election_sync.cases(),
        "studentRecords": student_records_sync.cases(),
        "amendedReturn": amended_return_sync.cases(),
        "surtaxLines": surtax_lines_sync.cases(),
        "individualLimits": individual_limits_sync.cases(),
        "itemizedLimits": itemized_limits_sync.cases(),
    }


def prove_individual_return_sync() -> None:
    sale_intervals_sync.proof()
    broker_statement_sync.proof()
    box_review_sync.proof()
    record_copies_sync.proof()
    lot_copies_sync.proof()
    return_ledger_sync.proof()
    prove_break_tables()
    equity_review_sync.proof()
    income_routing_sync.proof()
    wash_index_sync.proof()
    wash_matching_sync.proof()
    prove_year_table_builders_sync()
    prove_itemize_or_standard_sync()
    prove_filed_return_lines_sync()
    prove_estimated_tax_penalty_sync()
    prove_retirement_distributions_sync()
    prove_kiddie_tax_sync()
    ira_contributions_sync.proof()
    workplace_deferrals_sync.proof()
    special_adjustments_sync.proof()
    money_sync.proof()
    statutory_params_sync.proof()
    tax_brackets_sync.proof()
    eic_year_tables_sync.proof()
    trader_election_sync.proof()
    student_records_sync.proof()
    amended_return_sync.proof()
    surtax_lines_sync.proof()
    individual_limits_sync.proof()
    itemized_limits_sync.proof()
