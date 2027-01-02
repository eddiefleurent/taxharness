"""Reuse of finished proofs whose inputs have not changed.

Off unless TAXHARNESS_PROOF_CACHE is "read-write" or "write-only"; the nightly run never sets it.
An entry records every repository file the process opened up to the end of the proof, with its hash,
and every absent file or package name in formal/z3/ that could shadow a module the proof imported.
It is reused only when each opened file still has the same hash, none of those absent shadow names
now exist next to this module, and Python, Z3, the solver budgets and the proof's own arguments are
the same. Only a proof that returned normally is saved. A proof that started a process, listed a
folder of the repository or loaded a module from UNTRACKED_MODULES is never saved, because the file
record cannot show what it depended on.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import os
import sys
import tempfile
from collections.abc import Callable
from importlib.machinery import BYTECODE_SUFFIXES, EXTENSION_SUFFIXES, SOURCE_SUFFIXES
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

SCHEMA = "2"
HERE = Path(__file__).resolve().parent
_HERE_ENTRIES = frozenset(path.name for path in HERE.iterdir() if path.name != "__pycache__")
_SHADOW_SUFFIXES = frozenset(("", *SOURCE_SUFFIXES, *BYTECODE_SUFFIXES, *EXTENSION_SUFFIXES))
ROOT = HERE.parents[1]
CACHE_DIR = Path(os.environ.get("TAXHARNESS_FORMAL_CACHE_DIR") or Path.home() / ".cache" / "taxharness-formal").resolve() / "proofs"
_OWN_DIRS = (ROOT / "formal" / ".venv", CACHE_DIR)
UNTRACKED_MODULES = frozenset({"allowlist_audit", "coverage_ratchet", "coverage_ratchet_allowlist", "coverage_ratchet_direct", "coverage_ratchet_tasks", "proof_sync_gate", "proof_sync_map"})
SOLVER_ENV = ("TAXHARNESS_Z3_TIMEOUT_MS", "TAXHARNESS_Z3_MUTANT_TIMEOUT_MS", "TAXHARNESS_Z3_FAST_PATH_MS")
MODES = ("read-write", "write-only")

_opened: set[str] = set()
_imported: set[str] = set()
_replayed_absent: set[str] = set()
_escapes = 0
_hashes: dict[str, str | None] = {}


def _repo_path(raw: object) -> str | None:
    if isinstance(raw, bytes):
        raw = os.fsdecode(raw)
    if not isinstance(raw, (str, os.PathLike)):
        return None
    full = Path(os.path.realpath(raw))
    if not full.is_relative_to(ROOT) or any(full.is_relative_to(own) for own in _OWN_DIRS) or full.parent.name == "__pycache__":
        return None
    return full.relative_to(ROOT).as_posix()


def _audit(event: str, args: tuple) -> None:
    global _escapes
    if event == "open":
        rel = _repo_path(args[0])
        if rel is not None:
            _opened.add(rel)
    elif event == "import":
        if args and isinstance(args[0], str):
            top = args[0].partition(".")[0]
            if top:
                _imported.add(top)
    elif event in ("os.listdir", "os.scandir"):
        rel = _repo_path(args[0] if args[0] is not None else ".")
        if rel is not None and rel != "formal/z3":
            _escapes += 1
    elif event in ("subprocess.Popen", "os.system", "os.exec", "os.posix_spawn", "os.fork", "socket.connect"):
        _escapes += 1


def _loaded_repo_modules() -> set[str]:
    files = (getattr(module, "__file__", None) for module in list(sys.modules.values()))
    return {rel for file in files if file and (rel := _repo_path(file)) is not None}


def _z3_version() -> str:
    try:
        return version("z3-solver")
    except PackageNotFoundError:
        return "none"


MODE = os.environ.get("TAXHARNESS_PROOF_CACHE", "")
if MODE and MODE not in MODES:
    raise SystemExit(f"TAXHARNESS_PROOF_CACHE={MODE!r} is not one of {', '.join(MODES)}")
_LOADED_BEFORE = _loaded_repo_modules()
_STARTED_FIRST = _LOADED_BEFORE <= {"formal/z3/check-tax.py", "formal/z3/proof_cache.py"}
_Z3_VERSION = _z3_version() if MODE else "none"
if MODE:
    sys.addaudithook(_audit)


def enabled() -> bool:
    return bool(MODE) and _STARTED_FIRST


def _digest(rel: str) -> str | None:
    if rel not in _hashes:
        try:
            _hashes[rel] = hashlib.sha256((ROOT / rel).read_bytes()).hexdigest()
        except OSError:
            _hashes[rel] = None
    return _hashes[rel]


def _entry_path(name: str, args: object) -> Path:
    identity = {
        "schema": SCHEMA,
        "name": name,
        "args": args,
        "python": sys.version,
        "z3": _Z3_VERSION,
        "env": {key: os.environ.get(key) for key in SOLVER_ENV},
    }
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    return CACHE_DIR / f"{key}.json"


def _same_json(value: object) -> bool:
    def plain(item: object) -> bool:
        if item is None or type(item) in (bool, int, str):
            return True
        if type(item) is list:
            return all(plain(part) for part in item)
        return type(item) is dict and all(type(key) is str and plain(part) for key, part in item.items())

    return plain(value)


def _absent_names() -> list[str]:
    top_names = {name.partition(".")[0] for name in list(sys.modules) if name} | _imported
    candidates = {f"{mod}{suffix}" for mod in top_names for suffix in _SHADOW_SUFFIXES}
    return sorted((candidates | _replayed_absent) - _HERE_ENTRIES)


def lookup(name: str, args: object) -> dict | None:
    if not enabled() or MODE != "read-write":
        return None
    try:
        entry = json.loads(_entry_path(name, args).read_text())
    except (OSError, ValueError):
        return None
    files = entry.get("files")
    absent = entry.get("absent")
    if (
        entry.get("name") != name
        or not isinstance(files, dict)
        or not files
        or not isinstance(absent, list)
        or any(not isinstance(candidate, str) or candidate in _HERE_ENTRIES for candidate in absent)
        or any(_digest(rel) != seen for rel, seen in files.items())
    ):
        return None
    return entry


def _save(name: str, args: object, value: object, output: str) -> None:
    files = {rel: _digest(rel) for rel in sorted(_opened | _loaded_repo_modules())}
    if None in files.values() or not _same_json(value):
        return
    target = _entry_path(name, args)
    target.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=target.parent, suffix=".tmp")
    with os.fdopen(handle, "w") as out:
        json.dump({"name": name, "files": files, "absent": _absent_names(), "value": value, "output": output}, out)
    os.replace(temporary, target)


def replay(name: str, entry: dict, announce: bool = True) -> None:
    _opened.update(entry["files"])
    _replayed_absent.update(entry["absent"])
    print(entry["output"], end="")
    if announce:
        print(f"reused: {name}, no input changed")


@contextlib.contextmanager
def capture():
    record = {"before": _escapes, "output": "", "ok": False}
    output = io.StringIO()
    try:
        with contextlib.redirect_stdout(output):
            yield record
        record["ok"] = True
    finally:
        record["output"] = output.getvalue()
        print(record["output"], end="")


def finish(name: str, args: object, value: object, record: dict) -> None:
    if record["ok"] and _escapes == record["before"] and not UNTRACKED_MODULES & set(sys.modules):
        with contextlib.suppress(OSError):
            _save(name, args, value, record["output"])


def reuse(name: str, args: object, run: Callable[[], object], announce: bool = True) -> object:
    entry = lookup(name, args)
    if entry is not None:
        replay(name, entry, announce=announce)
        return entry["value"]
    if not enabled():
        return run()
    with capture() as captured:
        value = run()
    finish(name, args, value, captured)
    return value
