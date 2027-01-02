"""Derive nonresident and part-year state tax from PolicyEngine full-year results.

PolicyEngine-US models full-year residents only. Each case names the statutory
method its state uses, and this bridge applies that method to PolicyEngine's own
income, deduction, credit and tax variables. No TaxHarness amount is an input.
"""

import argparse
import json
import multiprocessing
import sys
from contextlib import redirect_stdout
from copy import deepcopy
from pathlib import Path

from run_policyengine import dollars


def total(sim, variable, year):
    return float(sum(sim.calculate(variable, year)))


def income_ratio(case, income=None):
    ratio = case["ratio"]
    if income is not None:
        ratio = max(0, min(1, case["source"] / income)) if income > 0 else 0
    decimals = case["method"].get("ratioDecimals")
    return ratio if decimals is None else round(ratio, decimals)


def apportioned_tax(simulation, sim, case, resident_tax):
    year, method = case["year"], case["method"]
    taxable = total(sim, method["taxableVariable"], year)
    income = total(sim, method.get("incomeVariable", "adjusted_gross_income"), year)
    income += sum(total(sim, name, year) for name in method.get("incomeAddbacks", []))
    ratio = income_ratio(case, income if "incomeVariable" in method else None)
    deduction_share = method.get(
        "deductionRatio", 1.0 if method["deductions"] == "full" else ratio
    )
    state_deductions = (income - taxable) * deduction_share
    if "timeBasedDeductions" in method:
        timed = method["timeBasedDeductions"]
        deduction = sum(total(sim, name, year) for name in timed["variables"])
        allocation = ratio if timed.get("useIncomeRatio") else timed["ratio"]
        state_deductions += deduction * (allocation - deduction_share)
    state_taxable = max(0.0, case["source"] - state_deductions)
    refundable, limited, resident_only, flat = (
        sum(total(sim, name, year) for name in method.get(key, []))
        for key in (
            "refundableCredits",
            "limitedResidentCredits",
            "residentOnlyCredits",
            "unproratedTaxes",
        )
    )
    credits = total(sim, method["taxVariable"], year) - (
        resident_tax + refundable + limited + resident_only - flat
    )

    override = deepcopy(case["situation"])
    if method["entity"] == "person":
        for name, person in override["people"].items():
            person[method["taxableVariable"]] = {
                str(year): state_taxable if name == "primary" else 0
            }
    else:
        override["tax_units"]["filer"][method["taxableVariable"]] = {
            str(year): state_taxable
        }
    tax = total(simulation(situation=override), method["taxVariable"], year)
    credit_share = method.get("creditRatio", ratio)
    after_credits = max(0.0, tax - credits * credit_share)
    return max(0.0, after_credits - limited * credit_share) - refundable * credit_share + flat


def ratio_of_tax(sim, case, resident_tax):
    year, method = case["year"], case["method"]
    income = total(sim, method["incomeVariable"], year) if "incomeVariable" in method else None
    ratio = income_ratio(case, income)
    withheld = sum(
        total(sim, name, year) for name in method.get("residentOnlyCredits", [])
    )
    flat = sum(total(sim, name, year) for name in method.get("unproratedTaxes", []))
    tax = (resident_tax + withheld - flat) * ratio + flat
    if "roundedRate" in method:
        rounding = method["roundedRate"]
        taxable = total(sim, rounding["taxableVariable"], year)
        gross = total(sim, rounding["taxVariable"], year)
        if taxable > 0:
            tax += (
                taxable * ratio * round(gross / taxable, rounding["decimals"])
                - gross * ratio
            )
    if "surtax" in method:
        tax += (
            total(sim, method["surtax"]["taxableVariable"], year)
            * ratio
            * method["surtax"]["rate"]
        )
    return tax


def credit_limit_base(sim, case, resident_tax):
    year, method = case["year"], case["method"]
    refundable = sum(
        total(sim, name, year) for name in method.get("refundableCredits", [])
    )
    flat = sum(total(sim, name, year) for name in method.get("unproratedTaxes", []))
    return resident_tax + refundable - flat


def calculate_group(cases):
    from policyengine_us import Simulation

    sim = Simulation(situation=cases[0]["situation"])
    results = []
    for case in cases:
        try:
            kind = case["method"]["kind"]
            if kind == "local_tax":
                local = dollars(total(sim, case["method"]["variable"], case["year"]))
                results.append({"id": case["id"], "resident": local, "expected": local})
                continue
            resident_tax = total(sim, "state_income_tax", case["year"])
            row = {"id": case["id"], "resident": dollars(resident_tax)}
            if kind == "resident":
                row["expected"] = dollars(credit_limit_base(sim, case, resident_tax))
                if "creditIncomeVariable" in case["method"]:
                    row["creditIncome"] = dollars(
                        total(sim, case["method"]["creditIncomeVariable"], case["year"])
                    )
            elif kind == "ratio_of_tax":
                row["expected"] = dollars(ratio_of_tax(sim, case, resident_tax))
            elif kind == "apportioned_income":
                row["expected"] = dollars(
                    apportioned_tax(Simulation, sim, case, resident_tax)
                )
            else:
                raise ValueError(f"unknown method {kind}")
            results.append(row)
        except Exception as error:
            raise RuntimeError(f"PolicyEngine failed for {case['id']}") from error
    return results


def group_by_situation(cases):
    groups = {}
    for case in cases:
        groups.setdefault(
            json.dumps([case["year"], case["situation"]], sort_keys=True), []
        ).append(case)
    return list(groups.values())


def calculate(cases, jobs):
    groups = group_by_situation(cases)
    if jobs == 1:
        batches = [calculate_group(group) for group in groups]
    else:
        with multiprocessing.get_context("spawn").Pool(jobs) as pool:
            batches = pool.map(calculate_group, groups, chunksize=1)
    return [row for batch in batches for row in batch]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "input", type=Path, help="mapped JSON file produced by oracle-multi-state.ts"
    )
    parser.add_argument(
        "--jobs", type=int, default=1, help="PolicyEngine worker processes"
    )
    args = parser.parse_args()
    with args.input.open(encoding="utf-8") as file:
        cases = json.load(file)
    with redirect_stdout(sys.stderr):
        rows = calculate(cases, max(1, args.jobs))
    json.dump(rows, sys.stdout, allow_nan=False)
    print()


if __name__ == "__main__":
    main()
