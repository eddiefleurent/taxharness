"""Static AST discovery mapping registered Z3 proof tasks in check-tax.py to their invoked .js Bun sync runners."""

from __future__ import annotations

import ast
from collections.abc import Callable
from pathlib import Path


def _py_module_imports_and_js_refs(
    z3_dir: Path,
    mod_name: str,
    cache: dict[str, tuple[frozenset[str], frozenset[str]]],
) -> tuple[frozenset[str], frozenset[str]]:
    cached = cache.get(mod_name)
    if cached is not None:
        return cached
    py_path = z3_dir / f"{mod_name}.py"
    if not py_path.is_file():
        empty = (frozenset(), frozenset())
        cache[mod_name] = empty
        return empty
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
            if (z3_dir / f"{top}.py").is_file():
                local_imports.add(top)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if (z3_dir / f"{top}.py").is_file():
                    local_imports.add(top)
        else:
            ref = _runner_ref(node)
            if ref is not None and (z3_dir / ref).is_file():
                js_refs.add(ref)
    result = (frozenset(local_imports), frozenset(js_refs))
    cache[mod_name] = result
    return result


def _py_closure(
    z3_dir: Path,
    seed_modules: set[str],
    cache: dict[str, tuple[frozenset[str], frozenset[str]]],
) -> tuple[set[str], set[str]]:
    visited: set[str] = set()
    js_refs: set[str] = set()
    stack = list(seed_modules)
    while stack:
        mod = stack.pop()
        if mod in visited:
            continue
        visited.add(mod)
        imports, refs = _py_module_imports_and_js_refs(z3_dir, mod, cache)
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
) -> frozenset[str]:
    root_abs = root.resolve()
    z3_dir = (root_abs / "formal" / "z3").resolve()
    expanded: set[str] = set()
    stack = [z3_dir / runner for runner in runners if (z3_dir / runner).is_file()]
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
    imports: dict[str, str] = {}
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.module:
            for alias in node.names:
                imports[alias.asname or alias.name] = node.module
    task_mods: dict[str, set[str]] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if not (isinstance(target, ast.Name) and isinstance(node.value, ast.Dict)):
                    continue
                if target.id in {"_PROVE_PAIR_TASKS", "_ZERO_ARG_TASKS", "_TABLE_ARG_TASKS"}:
                    for k, v in zip(node.value.keys, node.value.values):
                        if isinstance(k, ast.Constant) and isinstance(k.value, str) and isinstance(v, ast.Name) and v.id in imports:
                            task_mods.setdefault(k.value, set()).add(imports[v.id])
                elif target.id == "_REPLAY_TASKS":
                    for k, v in zip(node.value.keys, node.value.values):
                        if isinstance(k, ast.Constant) and isinstance(k.value, str) and isinstance(v, ast.Tuple):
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
) -> dict[str, frozenset[str]]:
    """Map each registered proof task in check-tax.py to the .js runner(s) it invokes."""
    z3_dir = root.resolve() / "formal" / "z3"
    py_cache: dict[str, tuple[frozenset[str], frozenset[str]]] = {}
    es_cache = {} if import_cache is None else import_cache
    bun_sync_mods, bun_sync_js = _py_closure(z3_dir, {"bun_sync"}, py_cache)
    shared_runners = _expand_js_sub_runners(bun_sync_js, root, direct_imports_fn, es_cache)
    task_mods = _discover_task_modules(root)
    result: dict[str, frozenset[str]] = {}
    for task, mods in task_mods.items():
        _, direct_js = _py_closure(z3_dir, mods, py_cache)
        if direct_js:
            result[task] = _expand_js_sub_runners(direct_js, root, direct_imports_fn, es_cache)
        elif mods & bun_sync_mods:
            result[task] = shared_runners
        else:
            result[task] = frozenset()
    return result
