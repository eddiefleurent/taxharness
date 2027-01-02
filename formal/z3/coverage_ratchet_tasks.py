"""Static AST discovery mapping registered Z3 proof tasks in check-tax.py to their invoked .js Bun sync runners."""

from __future__ import annotations

import ast
from collections.abc import Callable
from pathlib import Path


def list_z3_files(z3_dir: Path) -> frozenset[str]:
    return frozenset(p.name for p in z3_dir.iterdir() if p.is_file()) if z3_dir.is_dir() else frozenset()


def merge_shared(shared: dict[str, object] | None, **overrides: object) -> dict[str, object]:
    merged = dict(shared) if shared else {}
    if "allowlist_sources" in overrides and isinstance(merged.get("allowlist_sources"), dict) and isinstance(overrides["allowlist_sources"], dict):
        overrides["allowlist_sources"] = {**merged["allowlist_sources"], **overrides["allowlist_sources"]}
    merged.update(overrides)
    return merged


def _py_module_imports_and_js_refs(
    z3_dir: Path,
    mod_name: str,
    cache: dict[str, tuple[frozenset[str], frozenset[str]]],
    z3_files: frozenset[str] | None = None,
) -> tuple[frozenset[str], frozenset[str]]:
    cached = cache.get(mod_name)
    if cached is not None:
        return cached
    files = list_z3_files(z3_dir) if z3_files is None else z3_files
    py_name = f"{mod_name}.py"
    if py_name not in files:
        empty = (frozenset(), frozenset())
        cache[mod_name] = empty
        return empty
    py_path = z3_dir / py_name
    def _runner_ref(node: ast.AST) -> str | None:
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "with_name"
            and len(node.args) == 1
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
            and node.args[0].value.endswith(".js")
        ):
            return node.args[0].value
        if (
            isinstance(node, ast.BinOp)
            and isinstance(node.op, ast.Div)
            and isinstance(node.right, ast.Constant)
            and isinstance(node.right.value, str)
            and node.right.value.endswith(".js")
        ):
            return node.right.value
        return None

    tree = ast.parse(py_path.read_text(encoding="utf-8"))
    local_imports: set[str] = set()
    js_refs: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            top = node.module.split(".")[0]
            if f"{top}.py" in files:
                local_imports.add(top)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if f"{top}.py" in files:
                    local_imports.add(top)
        else:
            ref = _runner_ref(node)
            if ref is not None and ref in files:
                js_refs.add(ref)
    result = (frozenset(local_imports), frozenset(js_refs))
    cache[mod_name] = result
    return result


def _py_closure(
    z3_dir: Path,
    seed_modules: set[str],
    cache: dict[str, tuple[frozenset[str], frozenset[str]]],
    z3_files: frozenset[str] | None = None,
) -> tuple[set[str], set[str]]:
    visited: set[str] = set()
    js_refs: set[str] = set()
    stack = list(seed_modules)
    while stack:
        mod = stack.pop()
        if mod in visited:
            continue
        visited.add(mod)
        imports, refs = _py_module_imports_and_js_refs(z3_dir, mod, cache, z3_files)
        js_refs.update(refs)
        for nxt in imports:
            if nxt not in visited:
                stack.append(nxt)
    return visited, js_refs


def _expand_js_sub_runners(
    runners: set[str],
    root: Path,
    direct_imports_fn: Callable[[Path, Path, Path, dict[Path, tuple[Path, ...]]], tuple[Path, ...]],
    import_cache: dict[Path, tuple[Path, ...]],
    z3_files: frozenset[str] | None = None,
) -> frozenset[str]:
    root_abs = root.resolve()
    z3_dir = (root_abs / "formal" / "z3").resolve()
    files = list_z3_files(z3_dir) if z3_files is None else z3_files
    expanded: set[str] = set()
    stack = [z3_dir / runner for runner in runners if runner in files]
    while stack:
        cur = stack.pop().resolve()
        if cur.parent != z3_dir or cur.suffix != ".js" or cur.name in expanded:
            continue
        expanded.add(cur.name)
        for target in direct_imports_fn(cur, root_abs, z3_dir, import_cache):
            if target.parent == z3_dir and target.suffix == ".js" and target.name not in expanded:
                stack.append(target)
    return frozenset(expanded)


def _discover_task_modules(root: Path) -> dict[str, set[str]]:
    z3_dir = root / "formal" / "z3"
    tree = ast.parse((z3_dir / "check-tax.py").read_text(encoding="utf-8"))
    replay_tree = ast.parse((z3_dir / "replay_tasks.py").read_text(encoding="utf-8"))
    imports: dict[str, str] = {}
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.module:
            for alias in node.names:
                imports[alias.asname or alias.name] = node.module
    task_mods: dict[str, set[str]] = {}
    for node in [*tree.body, *replay_tree.body]:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if not (isinstance(target, ast.Name) and isinstance(node.value, ast.Dict)):
                    continue
                if target.id in {"_PROVE_PAIR_TASKS", "_ZERO_ARG_TASKS", "_TABLE_ARG_TASKS", "REPLAY_TASKS"}:
                    for k, v in zip(node.value.keys, node.value.values):
                        if not (isinstance(k, ast.Constant) and isinstance(k.value, str)):
                            continue
                        if isinstance(v, ast.Name) and v.id in imports:
                            task_mods.setdefault(k.value, set()).add(imports[v.id])
                        elif isinstance(v, ast.Tuple) and v.elts:
                            if isinstance(v.elts[0], ast.Constant) and isinstance(v.elts[0].value, str):
                                task_mods.setdefault(k.value, set()).add(v.elts[0].value)
                            else:
                                for elt in v.elts:
                                    if isinstance(elt, ast.Name) and elt.id in imports:
                                        task_mods.setdefault(k.value, set()).add(imports[elt.id])
        elif isinstance(node, ast.FunctionDef) and node.name == "_run_proof_task":
            for sub in ast.walk(node):
                if (
                    isinstance(sub, ast.If)
                    and isinstance(sub.test, ast.Compare)
                    and isinstance(sub.test.left, ast.Name)
                    and sub.test.left.id == "name"
                    and len(sub.test.comparators) == 1
                    and isinstance(sub.test.comparators[0], ast.Constant)
                    and isinstance(sub.test.comparators[0].value, str)
                ):
                    tname = sub.test.comparators[0].value
                    for stmt in sub.body:
                        if isinstance(stmt, ast.ImportFrom) and stmt.module:
                            task_mods.setdefault(tname, set()).add(stmt.module)
                        for call in ast.walk(stmt):
                            if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id in imports:
                                task_mods.setdefault(tname, set()).add(imports[call.func.id])
    rtree = ast.parse((z3_dir / "reconciler_tasks.py").read_text(encoding="utf-8"))
    for node in rtree.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Dict):
            if any(isinstance(t, ast.Name) and t.id == "RECONCILER_PROOFS" for t in node.targets):
                for k in node.value.keys:
                    if isinstance(k, ast.Constant) and isinstance(k.value, str):
                        task_mods.setdefault(k.value, set()).add("reconciler_tasks")
    return task_mods


def discover_task_runners(
    root: Path,
    direct_imports_fn: Callable[[Path, Path, Path, dict[Path, tuple[Path, ...]]], tuple[Path, ...]],
    import_cache: dict[Path, tuple[Path, ...]] | None = None,
    z3_files: frozenset[str] | None = None,
) -> dict[str, frozenset[str]]:
    """Map each registered proof task in check-tax.py to the .js runner(s) it invokes."""
    z3_dir = root.resolve() / "formal" / "z3"
    files = list_z3_files(z3_dir) if z3_files is None else z3_files
    py_cache: dict[str, tuple[frozenset[str], frozenset[str]]] = {}
    es_cache = {} if import_cache is None else import_cache
    task_mods = _discover_task_modules(root)
    result: dict[str, frozenset[str]] = {}
    for task, mods in task_mods.items():
        _, direct_js = _py_closure(z3_dir, mods, py_cache, files)
        if direct_js:
            result[task] = _expand_js_sub_runners(direct_js, root, direct_imports_fn, es_cache, files)
        else:
            result[task] = frozenset()
    return result
