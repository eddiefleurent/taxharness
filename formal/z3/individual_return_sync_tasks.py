"""Dispatcher for year-table, deduction-choice, filed-line, estimated-tax, retirement, and kiddie-tax Z3 proofs."""

from __future__ import annotations

from estimated_tax_penalty_sync import estimated_tax_penalty_sync_cases, estimated_tax_penalty_sync_expected, prove_estimated_tax_penalty_sync
from filed_return_lines_sync import filed_return_lines_sync_cases, filed_return_lines_sync_expected, prove_filed_return_lines_sync
from itemize_or_standard_sync import itemize_or_standard_sync_cases, itemize_or_standard_sync_expected, prove_itemize_or_standard_sync
from kiddie_tax_sync import kiddie_tax_sync_cases, kiddie_tax_sync_expected, prove_kiddie_tax_sync
from retirement_distributions_sync import prove_retirement_distributions_sync, retirement_distributions_sync_cases, retirement_distributions_sync_expected
from year_table_builders_sync import prove_year_table_builders_sync, year_table_builders_sync_cases, year_table_builders_sync_expected

INDIVIDUAL_RETURN_SYNC_EVALUATORS = {
    "yearTableBuilders": year_table_builders_sync_expected,
    "itemizeOrStandard": itemize_or_standard_sync_expected,
    "filedReturnLines": filed_return_lines_sync_expected,
    "estimatedTaxPenalty": estimated_tax_penalty_sync_expected,
    "retirementIncome": retirement_distributions_sync_expected,
    "kiddieTax": kiddie_tax_sync_expected,
}

INDIVIDUAL_RETURN_SYNC_SPECS = (
    ("yearTableBuilders", "published federal year-table builder rows"),
    ("itemizeOrStandard", "itemized-versus-standard selection, IRC 68, and state Schedule A context rows"),
    ("filedReturnLines", "Form 1040-X filed line reconciliation rows"),
    ("estimatedTaxPenalty", "Form 2210 safe-harbor, installment, due-date, and daily penalty rows"),
    ("retirementIncome", "Form 8606 and Form 1099-R retirement distribution rows"),
    ("kiddieTax", "Form 8615 parent-rate tax rows"),
)

INDIVIDUAL_RETURN_SYNC_CHUNK_SIZES = {"itemizeOrStandard": 40, "estimatedTaxPenalty": 40, "retirementIncome": 60, "kiddieTax": 40}


def individual_return_sync_cases() -> dict[str, list[dict]]:
    return {
        "yearTableBuilders": year_table_builders_sync_cases(),
        "itemizeOrStandard": itemize_or_standard_sync_cases(),
        "filedReturnLines": filed_return_lines_sync_cases(),
        "estimatedTaxPenalty": estimated_tax_penalty_sync_cases(),
        "retirementIncome": retirement_distributions_sync_cases(),
        "kiddieTax": kiddie_tax_sync_cases(),
    }


def prove_individual_return_sync() -> None:
    prove_year_table_builders_sync()
    prove_itemize_or_standard_sync()
    prove_filed_return_lines_sync()
    prove_estimated_tax_penalty_sync()
    prove_retirement_distributions_sync()
    prove_kiddie_tax_sync()
