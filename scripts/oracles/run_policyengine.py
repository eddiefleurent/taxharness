"""Read mapped synthetic PolicyEngine situations and emit normalized tax dollars."""

import argparse
import csv
import json
import math
import sys
from contextlib import redirect_stdout
from pathlib import Path

FIELDS = ("taxsimid", "year", "state", "fiitax", "siitax", "eitc")


def dollars(amount):
    amount = float(amount)
    if not math.isfinite(amount):
        raise ValueError("PolicyEngine returned non-finite tax")
    return round(amount, 2)


def calculate(vectors):
    from policyengine_us import Simulation

    results = []
    for vector in vectors:
        identity = {key: vector[key] for key in FIELDS[:3]}
        year = identity["year"]
        try:
            sim = Simulation(situation=vector["situation"])
            federal = sim.calculate("income_tax", year)[0]
            state = sim.calculate("state_income_tax", year)[0] if identity["state"] else 0
            eitc = sim.calculate("eitc", year)[0]
            results.append(dict(identity, fiitax=dollars(federal),
                                siitax=dollars(state), eitc=dollars(eitc)))
        except Exception as error:
            raise RuntimeError(f"PolicyEngine failed for taxsimid {identity['taxsimid']}") from error
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="mapped JSON file produced by oracle-external.ts")
    parser.add_argument("--format", choices=("json", "csv"), default="json")
    args = parser.parse_args()
    with args.input.open(encoding="utf-8") as file:
        vectors = json.load(file)
    with redirect_stdout(sys.stderr):
        rows = calculate(vectors) if vectors else []
    if args.format == "csv":
        writer = csv.DictWriter(sys.stdout, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    else:
        json.dump(rows, sys.stdout, allow_nan=False)
        print()


if __name__ == "__main__":
    main()
