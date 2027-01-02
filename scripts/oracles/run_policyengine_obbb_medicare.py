import json
import sys
from contextlib import redirect_stdout
from pathlib import Path

from run_policyengine import dollars


def main():
    vectors = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    with redirect_stdout(sys.stderr):
        from policyengine_us import Simulation

        results = {
            vector["taxsimid"]: dollars(
                Simulation(situation=vector["situation"]).calculate(
                    "additional_medicare_tax", vector["year"]
                )[0]
            )
            for vector in vectors
        }
    print(json.dumps(results, allow_nan=False))


if __name__ == "__main__":
    main()
