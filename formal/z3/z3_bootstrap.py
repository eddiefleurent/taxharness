import os
import subprocess
import sys
from pathlib import Path

Z3_SOLVER_VERSION = "5.4.1.0"
Z3_SOLVER_PIN = f"z3-solver=={Z3_SOLVER_VERSION}"


def z3_pin_ok() -> bool:
    try:
        from importlib.metadata import PackageNotFoundError, version
    except ImportError:
        return False
    try:
        return version("z3-solver") == Z3_SOLVER_VERSION
    except PackageNotFoundError:
        return False


def ensure_z3(script: Path, venv: Path) -> None:
    if z3_pin_ok():
        return
    if os.environ.get("TAXHARNESS_TAX_PROOF_PY") == "1":
        sys.exit(f"{Z3_SOLVER_PIN} is missing and the local virtualenv could not provide it")
    py = venv / "bin" / "python"
    pip = venv / "bin" / "pip"
    if not py.exists():
        subprocess.check_call([sys.executable, "-m", "venv", str(venv)])
    subprocess.check_call([str(pip), "install", Z3_SOLVER_PIN])
    env = os.environ.copy()
    env["TAXHARNESS_TAX_PROOF_PY"] = "1"
    os.execve(str(py), [str(py), str(script), *sys.argv[1:]], env)
