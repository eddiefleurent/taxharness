import json
import sys
from contextlib import redirect_stdout
from pathlib import Path

from run_policyengine import dollars

FIELDS = {
    "fiitax": "income_tax",
    "eitc": "eitc",
    "additionalMedicareTax": "additional_medicare_tax",
    "amt": "alternative_minimum_tax",
    "amtExemption": "amt_exemption",
    "charitableDeduction": "charitable_deduction",
    "itemizedDeductionReduction": "itemized_taxable_income_deductions_reduction",
    "cdcc": "cdcc",
    "educationNonrefundable": "education_tax_credits",
    "educationRefundable": "refundable_american_opportunity_credit",
    "saversCredit": "savers_credit",
    "ptc": "used_aca_ptc",
    "taxableSocialSecurity": "tax_unit_taxable_social_security",
    "seniorDeduction": "additional_senior_deduction",
    "scheduleE": "tax_unit_rental_income",
    "niit": "net_investment_income_tax",
}


def calculate(vectors):
    from policyengine_us import Simulation

    rows = []
    for vector in vectors:
        year = vector["year"]
        situation = vector["situation"]
        try:
            filer = dict(situation["tax_units"]["filer"])
            iso = filer.pop("amt_non_agi_income", None)
            if iso is not None:
                situation = {
                    **situation,
                    "tax_units": {**situation["tax_units"], "filer": filer},
                }
            sim = Simulation(situation=situation)
            if iso:
                amti = sim.calculate("amt_income_before_separate_addition", year)
                sim.set_input(
                    "amt_income_before_separate_addition", year, amti + iso[str(year)]
                )
            row = {
                field: dollars(sim.calculate(variable, year)[0])
                for field, variable in FIELDS.items()
            }
        except Exception as error:
            raise RuntimeError(
                f"PolicyEngine failed for taxsimid {vector['taxsimid']}"
            ) from error
        rows.append(dict(row, taxsimid=vector["taxsimid"], year=year, state=0, siitax=0))
    return rows


def main():
    vectors = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    with redirect_stdout(sys.stderr):
        rows = calculate(vectors)
    print(json.dumps(rows, allow_nan=False))


if __name__ == "__main__":
    main()
