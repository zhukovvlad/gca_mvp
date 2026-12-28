"""Группы замечаний файла этапа: правила, свёртка, перевод и полнота правил.

Полноту держит разбор кода (а не список источников, написанный руками): от любой
записи в столбец `ImportJob.warnings` назад до текста. Выражение, которое разбор
не понимает, — отказ с именем файла и строки, а не пропуск.

Чего разбор не видит: запись SQL-текстом и вызов функции через значение
(`add_task(f, …)`) — параметр без единого вызова он считает неразобранным.
"""
from __future__ import annotations

import ast
from dataclasses import dataclass
from functools import cache, lru_cache
from pathlib import Path

import pytest

from services import import_warnings
from services.import_warnings import WARNING_GROUPS, WarningItem, group_of, grouped_warnings

BACKEND = Path(__file__).resolve().parents[2]

#: Три известных пути записи в историю; четвёртый валит проверку, пока его не разобрали.
KNOWN_WRITES = {
    ("services/import_pipeline.py", "add_warnings"),
    ("services/import_pipeline.py", "finalize_done"),
    ("services/maintenance.py", "purge_expired_error_job_files"),
}

PURE_CALLS = {"len", "list", "tuple", "sorted", "set", "sum", "bool", "any", "enumerate", "reversed", "fromkeys", "join", "dumps"}
QUIET_METHODS = {"sort", "reverse", "remove", "pop", "clear", "count", "index", "copy"}


class Unparsed(Exception):
    pass


@dataclass(frozen=True)
class Leaf:
    head: str
    complete: bool
    where: str


@dataclass(frozen=True)
class Scope:
    module: str
    func: ast.FunctionDef | ast.AsyncFunctionDef | None


@lru_cache(maxsize=1)
def server_sources() -> dict[str, str]:
    found = {}
    for path in BACKEND.rglob("*.py"):
        parts = path.relative_to(BACKEND).parts
        if set(parts) & {"tests", "alembic", ".venv", "venv", "__pycache__"}:
            continue
        found["/".join(parts)] = path.read_text(encoding="utf-8")
    return found


def chain(node: ast.AST) -> str:
    """`имя` или `имя.поле.поле`; пусто для всего остального."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = chain(node.value)
        return f"{base}.{node.attr}" if base else ""
    return ""


@cache
def parsed(source: str) -> tuple[ast.Module, tuple[ast.AST, ...], dict[ast.AST, ast.AST]]:
    tree = ast.parse(source)
    nodes = tuple(ast.walk(tree))
    return tree, nodes, {child: node for node in nodes for child in ast.iter_child_nodes(node)}


class Flow:
    def __init__(self, sources: dict[str, str]) -> None:
        files = {module: parsed(source) for module, source in sources.items()}
        self.sources = sources
        self.trees = {module: tree for module, (tree, _, _) in files.items()}
        self.parents: dict[ast.AST, ast.AST] = {}
        self._bindings: dict = {}
        self._uses: dict = {}
        self._targets: dict = {}
        self._arguments: dict = {}
        self._nested: dict = {}
        self._returns: dict = {}
        self.module_of: dict[ast.AST, str] = {}
        self.defs: dict[str, list[tuple[str, ast.FunctionDef]]] = {}
        self.classes: dict[str, list[tuple[str, ast.ClassDef]]] = {}
        self.calls: dict[str, list[ast.Call]] = {}
        self.imports: dict[str, dict[str, tuple[str, str | None]]] = {}
        for module, (_, nodes, parents) in files.items():
            self.imports[module] = {}
            self.parents.update(parents)
            for node in nodes:
                self.module_of[node] = module
                if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                    self.defs.setdefault(node.name, []).append((module, node))
                elif isinstance(node, ast.ClassDef):
                    self.classes.setdefault(node.name, []).append((module, node))
                elif isinstance(node, ast.Call):
                    self.calls.setdefault(self._tail(node.func), []).append(node)
                elif isinstance(node, ast.ImportFrom):
                    package = module.split("/")[: -node.level] if node.level else []
                    origin = ".".join([*package, *([node.module] if node.module else [])])
                    for alias in node.names:
                        dotted = f"{origin}.{alias.name}"
                        target = (dotted, None) if self._path(dotted) in sources else (origin, alias.name)
                        self.imports[module][alias.asname or alias.name] = target
        self._active: set = set()

    # -- общее --

    @staticmethod
    def _tail(func: ast.expr) -> str:
        return func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""

    def _path(self, dotted: str) -> str:
        base = dotted.replace(".", "/")
        package = f"{base}/__init__.py"
        return package if package in self.sources else f"{base}.py"

    def where(self, node: ast.AST) -> str:
        return f"{self.module_of[node]}:{node.lineno}"

    def fail(self, node: ast.AST, why: str = "") -> Unparsed:
        return Unparsed(f"{self.where(node)}: выражение не разобрано: {ast.unparse(node)[:80]} {why}".rstrip())

    def scope_of(self, node: ast.AST) -> Scope:
        current = self.parents.get(node)
        while current is not None and not isinstance(current, ast.FunctionDef | ast.AsyncFunctionDef):
            current = self.parents.get(current)
        return Scope(self.module_of[node], current)

    def guarded(self, key, compute) -> list:
        """Цикл (`x = f(x)`, рекурсия) не добавляет новых текстов."""
        if key in self._active:
            return []
        self._active.add(key)
        try:
            return compute()
        finally:
            self._active.discard(key)

    # -- имена и вызовы --

    def params(self, func) -> list[str]:
        a = func.args
        return [x.arg for x in (*a.posonlyargs, *a.args, *a.kwonlyargs, a.vararg, a.kwarg) if x is not None]

    def bindings(self, name: str, scope: Scope) -> list[tuple]:
        """Как имя получает значение в этой области (без вложенных функций)."""
        if scope not in self._bindings:
            self._bindings[scope] = self.scope_bindings(scope)
        return self._bindings[scope].get(name, [])

    def scope_bindings(self, scope: Scope) -> dict[str, list[tuple]]:
        root = scope.func or self.trees[scope.module]
        found: dict[str, list[tuple]] = {}
        if scope.func is not None:
            for name in self.params(scope.func):
                found[name] = [("param",)]
        stack = list(ast.iter_child_nodes(root))
        while stack:
            node = stack.pop()
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                continue
            stack.extend(ast.iter_child_nodes(node))
            targets, value = [], None
            if isinstance(node, ast.Assign):
                targets, value = node.targets, node.value
            elif isinstance(node, ast.AnnAssign) and node.value is not None:
                targets, value = [node.target], node.value
            elif isinstance(node, ast.For | ast.comprehension):
                simple = isinstance(node.target, ast.Name)
                for target in ast.walk(node.target):
                    if isinstance(target, ast.Name):
                        found.setdefault(target.id, []).append(("iter" if simple else "opaque", node.iter))
            for target in targets:
                if isinstance(target, ast.Name):
                    found.setdefault(target.id, []).append(("assign", value))
                elif isinstance(target, ast.Tuple):
                    for i, element in enumerate(target.elts):
                        if isinstance(element, ast.Name):
                            found.setdefault(element.id, []).append(("unpack", value, i))
        return found

    def owner(self, name: str, scope: Scope) -> tuple[Scope, list[tuple]]:
        while True:
            found = self.bindings(name, scope)
            if found or scope.func is None:
                return scope, found
            scope = self.scope_of(scope.func)

    def targets(self, func: ast.expr, scope: Scope) -> list[tuple[str, ast.AST]]:
        """Определения, которые может вызвать это выражение: функции и классы."""
        key = (func, scope)
        if key not in self._targets:
            found = self.resolve(func, scope)
            if self._active:
                return found  # ответ внутри цикла неполон — не запоминать
            self._targets[key] = found
        return self._targets[key]

    def resolve(self, func: ast.expr, scope: Scope) -> list[tuple[str, ast.AST]]:
        if isinstance(func, ast.BoolOp):
            return [t for value in func.values for t in self.targets(value, scope)]
        if isinstance(func, ast.Attribute):
            if isinstance(func.value, ast.Name):
                if not self.known(func.value.id, scope):
                    return []
                imported = self.imports[scope.module].get(func.value.id)
                if imported and imported[1] is None:
                    return self._in_module(self._path(imported[0]), func.attr)
                if func.value.id in self.classes:
                    return self._methods(func.attr)
            return self._methods(func.attr)
        if not isinstance(func, ast.Name):
            return []
        current = scope
        while current.func is not None:
            if current.func not in self._nested:
                self._nested[current.func] = [n for n in ast.walk(current.func)
                                              if isinstance(n, ast.FunctionDef) and n is not current.func]
            nested = [n for n in self._nested[current.func] if n.name == func.id]
            if nested:
                return [(current.module, n) for n in nested]
            if self.bindings(func.id, current):
                return self.guarded(("callee", current, func.id), lambda s=current: self._from_variable(func.id, s))
            current = self.scope_of(current.func)
        own = self._in_module(scope.module, func.id)
        if own:
            return own
        imported = self.imports[scope.module].get(func.id)
        if imported and imported[1] is not None:
            return self._in_module(self._path(imported[0]), imported[1])
        return []

    def known(self, name: str, scope: Scope) -> bool:
        return bool(self.owner(name, scope)[1]) or name in self.imports[scope.module] or name in self.classes

    def _from_variable(self, name: str, scope: Scope) -> list[tuple[str, ast.AST]]:
        found = []
        for binding in self.bindings(name, scope):
            if binding[0] == "assign":
                found.extend(self.targets(binding[1], scope))
            elif binding[0] == "param":
                for arg, caller in self.arguments(scope.module, scope.func, name):
                    if not (isinstance(arg, ast.Constant) and arg.value is None):
                        found.extend(self.targets(arg, caller))
        return found

    def _in_module(self, module: str, name: str) -> list[tuple[str, ast.AST]]:
        tree = self.trees.get(module)
        if tree is None:
            return []
        own = [(module, n) for n in tree.body
               if isinstance(n, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef) and n.name == name]
        imported = self.imports[module].get(name)
        if own or not imported or imported[1] is None:
            return own
        return self._in_module(self._path(imported[0]), imported[1])

    def _methods(self, name: str) -> list[tuple[str, ast.AST]]:
        return [(m, n) for m, n in self.defs.get(name, []) if isinstance(self.parents[n], ast.ClassDef)]

    def arguments(self, module: str, func, param: str) -> list[tuple[ast.expr, Scope]]:
        """Что получает параметр в каждом вызове функции (с учётом значения по умолчанию)."""
        if (func, param) not in self._arguments:
            self._arguments[func, param] = self.call_arguments(module, func, param)
        return self._arguments[func, param]

    def call_arguments(self, module: str, func, param: str) -> list[tuple[ast.expr, Scope]]:
        a = func.args
        positional = [x.arg for x in (*a.posonlyargs, *a.args)]
        defaults = dict(zip(positional[len(positional) - len(a.defaults):], a.defaults, strict=True))
        defaults.update({x.arg: d for x, d in zip(a.kwonlyargs, a.kw_defaults, strict=True) if d is not None})
        method = isinstance(self.parents[func], ast.ClassDef) and positional[:1] in (["self"], ["cls"])
        if method:
            positional = positional[1:]
        found = []
        for call in self.calls.get(func.name, []):
            caller = self.scope_of(call)
            if isinstance(call.func, ast.Name) and self.bindings(call.func.id, caller):
                continue
            if not any(node is func for _, node in self.targets(call.func, caller)):
                continue
            named = {k.arg: k.value for k in call.keywords if k.arg}
            index = positional.index(param) if param in positional else None
            if param in named:
                found.append((named[param], caller))
            elif index is not None and index < len(call.args):
                if any(isinstance(x, ast.Starred) for x in call.args[: index + 1]):
                    raise self.fail(call)
                found.append((call.args[index], caller))
            elif any(k.arg is None for k in call.keywords):
                raise self.fail(call, "(** в вызове)")
            elif param in defaults:
                found.append((defaults[param], Scope(module, None)))
        return found

    def required_arguments(self, scope: Scope, name: str, node: ast.AST) -> list[tuple[ast.expr, Scope]]:
        found = self.arguments(scope.module, scope.func, name)
        if not found:
            raise self.fail(node, f"(параметр {name} без вызовов)")
        return found

    def returns(self, func) -> list[ast.expr]:
        if func not in self._returns:
            self._returns[func] = self.return_values(func)
        return self._returns[func]

    def return_values(self, func) -> list[ast.expr]:
        stack, found = list(func.body), []
        while stack:
            node = stack.pop()
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef | ast.Lambda):
                continue
            stack.extend(ast.iter_child_nodes(node))
            if isinstance(node, ast.Return) and node.value is not None:
                found.append(node.value)
        return found

    def returned(self, func, call: ast.Call) -> list[ast.expr]:
        values = self.returns(func)
        if not values:
            raise self.fail(call, f"({func.name} ничего не возвращает)")
        return values

    def functions(self, call: ast.Call, scope: Scope) -> list[tuple[str, ast.AST]]:
        found = self.targets(call.func, scope)
        if not found or any(isinstance(n, ast.ClassDef) for _, n in found):
            raise self.fail(call, "(вызов не найден в коде сервера)")
        return found

    # -- список текстов --

    def items(self, expr: ast.expr, scope: Scope, previous: str = "") -> list[Leaf]:
        def again(e, s=scope):
            return self.items(e, s, previous)

        if isinstance(expr, ast.List | ast.Tuple):
            return [leaf for e in expr.elts
                    for leaf in (again(e.value) if isinstance(e, ast.Starred) else self.text(e, scope))]
        if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Add):
            return again(expr.left) + again(expr.right)
        if isinstance(expr, ast.IfExp):
            return again(expr.body) + again(expr.orelse)
        if isinstance(expr, ast.BoolOp):
            return [leaf for value in expr.values for leaf in again(value)]
        if isinstance(expr, ast.Constant) and expr.value is None:
            return []
        if isinstance(expr, ast.Subscript) and isinstance(expr.slice, ast.Slice):
            return again(expr.value)
        if isinstance(expr, ast.ListComp | ast.GeneratorExp):
            return self.text(expr.elt, self.scope_of(expr.elt))
        if isinstance(expr, ast.Name):
            return self.name_items(expr, scope)
        if isinstance(expr, ast.Attribute):
            # Прежнее значение того же столбца — единственное чтение, которое не разбирается.
            if ast.unparse(expr) in (previous, "ImportJob.warnings"):
                return []
            return self.attr_items(expr.value, expr.attr, scope)
        if isinstance(expr, ast.Call):
            if self._tail(expr.func) in {"list", "tuple", "sorted", "reversed", "fromkeys"}:
                return again(expr.args[0]) if expr.args else []
            return [leaf for module, func in self.functions(expr, scope)
                    for value in self.returned(func, expr)
                    for leaf in self.guarded(("ret", value), lambda v=value, s=Scope(module, func): again(v, s))]
        raise self.fail(expr)

    def name_items(self, expr: ast.Name, scope: Scope) -> list[Leaf]:
        name = expr.id
        owner, found = self.owner(name, scope)
        if not found:
            raise self.fail(expr, "(имя не найдено)")

        def compute():
            leaves = self.mutations(name, owner)
            for binding in found:
                if binding[0] == "assign":
                    leaves += self.items(binding[1], owner)
                elif binding[0] == "param":
                    for arg, caller in self.required_arguments(owner, name, expr):
                        leaves += self.items(arg, caller)
                else:
                    raise self.fail(expr)
            return leaves

        return self.guarded(("items", owner, name), compute)

    def uses(self, text: str, scope: Scope) -> list[ast.expr]:
        if scope not in self._uses:
            index: dict[str, list[ast.expr]] = {}
            for node in ast.walk(scope.func or self.trees[scope.module]):
                if isinstance(node, ast.Name | ast.Attribute):
                    index.setdefault(chain(node), []).append(node)
            self._uses[scope] = index
        return self._uses[scope].get(text, [])

    def mutations(self, text: str, scope: Scope) -> list[Leaf]:
        """Тексты, которые дописывают в список `text`. Незнакомое использование — отказ."""
        return self.guarded(("mut", scope, text), lambda: [
            leaf for use in self.uses(text, scope) for leaf in self.use(use, scope)])

    def use(self, node: ast.expr, scope: Scope) -> list[Leaf]:
        parent = self.parents[node]
        inner = self.scope_of(node)
        if isinstance(parent, ast.AugAssign) and parent.target is node:
            return self.items(parent.value, inner)
        if isinstance(node.ctx, ast.Store):
            return []
        if isinstance(parent, ast.BoolOp | ast.IfExp):
            return self.use_value(parent, node, scope)
        return self.use_value(node, node, scope)

    def use_value(self, value: ast.expr, node: ast.expr, scope: Scope) -> list[Leaf]:
        parent = self.parents[value]
        inner = self.scope_of(node)
        if isinstance(parent, ast.BoolOp | ast.IfExp):
            return self.use_value(parent, node, scope)
        if isinstance(parent, ast.Attribute):
            call = self.parents[parent]
            if isinstance(call, ast.Call) and call.func is parent:
                if parent.attr in ("append", "insert"):
                    return self.text(call.args[-1], inner)
                if parent.attr == "extend":
                    return self.items(call.args[0], inner)
                if parent.attr in QUIET_METHODS:
                    return []
            raise self.fail(parent)
        if isinstance(parent, ast.keyword):
            return self.passed(self.parents[parent], value, parent.arg, scope)
        if isinstance(parent, ast.Call) and value in parent.args:
            return self.passed(parent, value, None, scope)
        if isinstance(parent, ast.Assign | ast.AnnAssign) and parent.value is value:
            targets = parent.targets if isinstance(parent, ast.Assign) else [parent.target]
            if all(isinstance(t, ast.Name) for t in targets):
                return [leaf for t in targets for leaf in self.mutations(t.id, inner)]
            raise self.fail(parent)
        if isinstance(parent, ast.Subscript) and not isinstance(parent.ctx, ast.Load):
            raise self.fail(parent)
        quiet = (ast.Starred, ast.BinOp, ast.Compare, ast.UnaryOp, ast.If, ast.While, ast.For,
                 ast.comprehension, ast.Return, ast.Subscript, ast.FormattedValue)
        if isinstance(parent, quiet):
            return []
        raise self.fail(parent)

    def passed(self, call: ast.Call, value: ast.expr, keyword: str | None, scope: Scope) -> list[Leaf]:
        if self._tail(call.func) in PURE_CALLS:
            return []
        if isinstance(call.func, ast.Attribute) and call.func.attr == "extend":
            return []  # копирование в другой список: тот разбирается по своим использованиям
        found = self.targets(call.func, self.scope_of(call))
        if not found:
            raise self.fail(call, "(список уходит в неизвестный вызов)")
        leaves = []
        for module, func in found:
            if isinstance(func, ast.ClassDef):
                continue
            leaves += self.mutations(self.param_of(func, call, value, keyword), Scope(module, func))
        return leaves

    def param_of(self, func, call: ast.Call, value: ast.expr, keyword: str | None) -> str:
        if keyword:
            return keyword
        positional = [x.arg for x in (*func.args.posonlyargs, *func.args.args)]
        if isinstance(self.parents[func], ast.ClassDef) and positional[:1] in (["self"], ["cls"]):
            positional = positional[1:]
        index = call.args.index(value)
        if index >= len(positional):
            raise self.fail(call)
        return positional[index]

    # -- поле объекта --

    def attr_items(self, base: ast.expr, field: str, scope: Scope) -> list[Leaf]:
        if isinstance(base, ast.Name):
            owner, found = self.owner(base.id, scope)
            if not found:
                raise self.fail(base, "(имя не найдено)")

            def compute():
                leaves = self.field_mutations(base.id, field, owner)
                for binding in found:
                    if binding[0] == "assign":
                        leaves += self.attr_items(binding[1], field, owner)
                    elif binding[0] == "param":
                        for arg, caller in self.required_arguments(owner, base.id, base):
                            leaves += self.attr_items(arg, field, caller)
                    else:
                        raise self.fail(base)
                return leaves

            return self.guarded(("attr", owner, base.id, field), compute)
        if isinstance(base, ast.Constant) and base.value is None:
            return []
        if isinstance(base, ast.BoolOp | ast.IfExp):
            values = base.values if isinstance(base, ast.BoolOp) else [base.body, base.orelse]
            return [leaf for value in values for leaf in self.attr_items(value, field, scope)]
        if isinstance(base, ast.Call):
            found = self.targets(base.func, scope)
            if not found:
                raise self.fail(base, "(вызов не найден в коде сервера)")
            leaves = []
            for module, node in found:
                if isinstance(node, ast.ClassDef):
                    leaves += self.constructed(node, base, field, scope)
                    continue
                for value in self.returns(node):
                    leaves += self.guarded(
                        ("ret-attr", value, field),
                        lambda v=value, s=Scope(module, node): self.attr_items(v, field, s),
                    )
            return leaves
        raise self.fail(base)

    def constructed(self, cls: ast.ClassDef, call: ast.Call, field: str, scope: Scope) -> list[Leaf]:
        declared = {n.target.id: n for n in cls.body if isinstance(n, ast.AnnAssign)}
        if field not in declared:
            raise self.fail(call, f"(у {cls.name} нет поля {field})")
        leaves = [leaf for method in cls.body if isinstance(method, ast.FunctionDef)
                  for leaf in self.mutations(f"self.{field}", Scope(self.module_of[cls], method))]
        for keyword in call.keywords:
            if keyword.arg == field:
                return leaves + self.items(keyword.value, scope)
            if keyword.arg is None:
                raise self.fail(call)
        order = list(declared)
        if order.index(field) < len(call.args):
            return leaves + self.items(call.args[order.index(field)], scope)
        default = declared[field].value
        if default is not None and ast.unparse(default) != "field(default_factory=list)":
            raise self.fail(declared[field], "(значение по умолчанию)")
        return leaves

    def field_mutations(self, name: str, field: str, scope: Scope) -> list[Leaf]:
        """Дописывания в `name.field` — здесь и в функциях, получивших сам объект."""
        leaves = self.mutations(f"{name}.{field}", scope)
        for node in self.uses(name, scope):
            parent = self.parents[node]
            keyword = parent.arg if isinstance(parent, ast.keyword) else None
            call = self.parents[parent] if keyword else parent
            if not isinstance(call, ast.Call) or call.func is node or self._tail(call.func) in PURE_CALLS:
                continue
            for module, func in self.targets(call.func, self.scope_of(call)):
                if not isinstance(func, ast.ClassDef):
                    param = self.param_of(func, call, node, keyword)
                    leaves += self.guarded(
                        ("field", func, param, field),
                        lambda p=param, s=Scope(module, func): self.field_mutations(p, field, s),
                    )
        return leaves

    # -- один текст --

    def text(self, expr: ast.expr, scope: Scope) -> list[Leaf]:
        """Начало текста — до первой части, которую статически не узнать."""
        here = self.where(expr) if expr in self.module_of else ""
        if isinstance(expr, ast.Constant):
            if expr.value is None:
                return []
            if isinstance(expr.value, str):
                return [Leaf(expr.value, True, here)]
            raise self.fail(expr, "(не строка)")  # в тексте это обрывает его начало
        if isinstance(expr, ast.JoinedStr):
            heads = [("", True)]
            for part in expr.values:
                if isinstance(part, ast.Constant):
                    heads = [(h + part.value, True) if done else (h, False) for h, done in heads]
                    continue
                if not any(done for _, done in heads):
                    break
                subs: list[Leaf] = []
                if part.format_spec is None and part.conversion == -1:
                    try:
                        subs = self.text(part.value, scope)
                    except Unparsed:
                        subs = []
                grown = []
                for head, done in heads:
                    if done and subs:
                        grown += [(head + s.head, s.complete) for s in subs]
                    else:
                        grown.append((head, False))
                heads = list(dict.fromkeys(grown))
            return [Leaf(head, done, here) for head, done in heads]
        if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Add):
            leaves = []
            for left in self.text(expr.left, scope):
                if not left.complete:
                    leaves.append(left)
                    continue
                try:
                    rights = self.text(expr.right, scope)
                except Unparsed:
                    rights = []
                leaves += [Leaf(left.head + r.head, r.complete, here) for r in rights] \
                    or [Leaf(left.head, False, here)]
            return leaves
        if isinstance(expr, ast.IfExp):
            return self.text(expr.body, scope) + self.text(expr.orelse, scope)
        if isinstance(expr, ast.BoolOp):
            return [leaf for value in expr.values for leaf in self.text(value, scope)]
        if isinstance(expr, ast.Name):
            return self.name_text(expr, scope)
        if isinstance(expr, ast.Call):
            if self._tail(expr.func) == "format":
                return [Leaf(t.head.split("{")[0], t.complete and "{" not in t.head, t.where)
                        for t in self.text(expr.func.value, scope)]
            return [leaf for module, func in self.functions(expr, scope)
                    for value in self.returns(func)
                    for leaf in self.guarded(("text", value), lambda v=value, s=Scope(module, func): self.text(v, s))]
        raise self.fail(expr)

    def name_text(self, expr: ast.Name, scope: Scope) -> list[Leaf]:
        name = expr.id
        owner, found = self.owner(name, scope)
        if not found:
            imported = self.imports[scope.module].get(name)
            if imported and imported[1]:
                source = Scope(self._path(imported[0]), None)
                if source.module in self.trees:
                    return self.name_text(ast.Name(id=imported[1]), source)
            raise self.fail(expr) if expr in self.module_of else Unparsed(name)

        def compute():
            leaves = []
            for binding in found:
                if binding[0] == "assign":
                    leaves += self.text(binding[1], owner)
                elif binding[0] == "unpack":
                    leaves += self.element(binding[1], binding[2], owner)
                elif binding[0] == "iter":
                    leaves += self.items(binding[1], owner)
                elif binding[0] == "param":
                    for arg, caller in self.required_arguments(owner, name, expr):
                        leaves += self.text(arg, caller)
                else:
                    raise self.fail(binding[1])
            return leaves

        return self.guarded(("name-text", owner, name), compute)

    def element(self, value: ast.expr, index: int, scope: Scope) -> list[Leaf]:
        """`a, b = f()` — берётся только свой элемент возвращаемого кортежа."""
        if isinstance(value, ast.Tuple):
            return self.text(value.elts[index], scope)
        if isinstance(value, ast.IfExp):
            return self.element(value.body, index, scope) + self.element(value.orelse, index, scope)
        if isinstance(value, ast.Call):
            return [leaf for module, func in self.functions(value, scope)
                    for returned in self.returns(func)
                    for leaf in self.element(returned, index, Scope(module, func))]
        raise self.fail(value)

    # -- записи в столбец --

    def writes(self) -> list[tuple[ast.expr, str]]:
        """(записываемое выражение, прежнее значение) для каждой записи в столбец."""
        found: list[tuple[ast.expr, str]] = []
        for tree in self.trees.values():
            for node in ast.walk(tree):
                if isinstance(node, ast.Assign | ast.AugAssign | ast.AnnAssign) and node.value is not None:
                    targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                    found += [(node.value, ast.unparse(t)) for t in targets
                              if isinstance(t, ast.Attribute) and t.attr == "warnings"]
                if not isinstance(node, ast.Call):
                    continue
                name = self._tail(node.func)
                scope = self.scope_of(node)
                if name == "_warnings_concat":
                    found.append((node, ""))
                elif name == "setattr" and len(node.args) == 3 and getattr(node.args[1], "value", None) == "warnings":
                    found.append((node.args[2], ""))
                elif name == "ImportJob":
                    found += [(v, "") for v in self.keyword_values(node, scope)]
                elif name in ("values", "update") and isinstance(node.func, ast.Attribute) \
                        and (node.args or node.keywords) and self.writes_jobs(node.func.value, scope):
                    found += [(v, "") for v in self.keyword_values(node, scope)]
                    found += [(v, "") for arg in node.args for v in self.entries(arg, scope)]
                elif name in ("execute", "scalars", "scalar", "bulk_update_mappings", "bulk_insert_mappings") \
                        and self.targets_jobs(node, scope):
                    rows = [*node.args[1:2], *(k.value for k in node.keywords if k.arg in ("params", "mappings"))]
                    found += [(v, "") for arg in rows for v in self.entries(arg, scope)]
        return found

    def targets_jobs(self, call: ast.Call, scope: Scope) -> bool:
        """Запрос `execute(…, строки)` или таблица `bulk_*_mappings(…, строки)` — про задания.
        Оба аргумента передают и по месту, и по имени."""
        targets = [*call.args[:1], *(k.value for k in call.keywords if k.arg in ("statement", "mapper"))]
        return any(chain(target) == "ImportJob" or self.writes_jobs(target, scope) for target in targets)

    def writes_jobs(self, statement: ast.expr, scope: Scope) -> bool:
        """Выражение `.values()`/`.update()` относится к таблице заданий."""
        for node in ast.walk(statement):
            if isinstance(node, ast.Call) and self._tail(node.func) in ("update", "insert", "pg_insert", "query") \
                    and any(isinstance(a, ast.Name) and a.id == "ImportJob" for a in node.args):
                return True
            if isinstance(node, ast.Name):
                for binding in self.bindings(node.id, scope):
                    if binding[0] == "assign" and self.guarded(
                        ("stmt", scope, node.id), lambda b=binding: [self.writes_jobs(b[1], scope)]
                    ) == [True]:
                        return True
        return False

    def keyword_values(self, call: ast.Call, scope: Scope) -> list[ast.expr]:
        found = []
        for keyword in call.keywords:
            if keyword.arg == "warnings":
                found.append(keyword.value)
            elif keyword.arg is None:
                found += self.entries(keyword.value, scope)
        return found

    def entries(self, expr: ast.expr, scope: Scope) -> list[ast.expr]:
        """Значения ключа `warnings` в словаре или списке словарей, уходящем в UPDATE или INSERT."""
        if isinstance(expr, ast.List | ast.Tuple):
            return [v for row in expr.elts for v in self.entries(row, scope)]
        if isinstance(expr, ast.ListComp | ast.GeneratorExp):
            return self.entries(expr.elt, scope)
        if isinstance(expr, ast.Dict):
            found = []
            for key, value in zip(expr.keys, expr.values, strict=True):
                if key is None:
                    found += self.entries(value, scope)
                elif getattr(key, "value", None) == "warnings" or ast.unparse(key) == "ImportJob.warnings":
                    found.append(value)
                elif not isinstance(key, ast.Constant | ast.Attribute):
                    raise self.fail(expr)
            return found
        if isinstance(expr, ast.Call):
            if self._tail(expr.func) == "dict":
                return self.keyword_values(expr, scope)
            return [v for module, func in self.functions(expr, scope)
                    for value in self.returns(func) for v in self.entries(value, Scope(module, func))]
        if isinstance(expr, ast.Name):
            owner, found = self.owner(expr.id, scope)
            if not found:
                raise self.fail(expr, "(имя не найдено)")
            return self.guarded(("entries", owner, expr.id), lambda: self.name_entries(expr, owner, found))
        raise self.fail(expr)

    def name_entries(self, expr: ast.Name, owner: Scope, found: list[tuple]) -> list[ast.expr]:
        values = []
        for binding in found:
            if binding[0] == "assign":
                values += self.entries(binding[1], owner)
            elif binding[0] != "param":
                raise self.fail(expr)
            elif owner.func.args.kwarg and owner.func.args.kwarg.arg == expr.id:
                for call in self.calls.get(owner.func.name, []):
                    caller = self.scope_of(call)
                    if any(node is owner.func for _, node in self.targets(call.func, caller)):
                        for keyword in call.keywords:
                            if keyword.arg == "warnings":
                                values.append(keyword.value)
                            elif keyword.arg is None:
                                values += self.entries(keyword.value, caller)
            else:
                for arg, caller in self.required_arguments(owner, expr.id, expr):
                    values += self.entries(arg, caller)
        for node in self.uses(expr.id, owner):
            parent = self.parents[node]
            if isinstance(parent, ast.Subscript) and isinstance(parent.ctx, ast.Store):
                key = getattr(parent.slice, "value", None)
                if key is None:
                    raise self.fail(parent)
                if key == "warnings":
                    values.append(self.parents[parent].value)
            elif isinstance(parent, ast.Attribute) and parent.attr in ("update", "append", "extend"):
                for arg in self.parents[parent].args:
                    values += self.entries(arg, owner)
        return values


def analyse(sources: dict[str, str]) -> tuple[tuple[str, ...], tuple[Leaf, ...]]:
    """(нарушения самого разбора, начала всех текстов, доходящих до столбца)."""
    flow = Flow(sources)
    problems: list[str] = []
    leaves: list[Leaf] = []
    paths = set()
    try:
        writes = flow.writes()
    except Unparsed as exc:
        return (str(exc),), ()
    for value, previous in writes:
        scope = flow.scope_of(value)
        function = scope.func.name if scope.func else "<module>"
        paths.add((scope.module, function))
        if (scope.module, function) not in KNOWN_WRITES:
            problems.append(f"{flow.where(value)}: новый путь записи в ImportJob.warnings ({function})")
        if isinstance(value, ast.Call) and flow._tail(value.func) == "_warnings_concat":
            value = value.args[0] if value.args else value.keywords[0].value
        try:
            leaves += flow.items(value, scope, previous)
        except Unparsed as exc:
            problems.append(str(exc))
    problems += [f"{module}: известный путь записи не найден ({function})"
                 for module, function in sorted(KNOWN_WRITES - paths)]
    return tuple(dict.fromkeys(problems)), tuple(dict.fromkeys(leaves))


@lru_cache(maxsize=1)
def real_analysis() -> tuple[tuple[str, ...], tuple[Leaf, ...]]:
    return analyse(server_sources())


def violations(analysis: tuple[tuple[str, ...], tuple[Leaf, ...]]) -> list[str]:
    """Нарушения полноты по действующим правилам: каждое называет файл и строку."""
    problems, leaves = analysis
    return [*problems, *(f"{leaf.where}: текст без правила группы: «{leaf.head}»"
                         for leaf in leaves if import_warnings.group_of(leaf.head) == "other")]


def check_completeness(sources: dict[str, str]) -> list[str]:
    return violations(analyse(sources))


def patched(module: str, old: str, new: str, *, extra: dict[str, str] | None = None) -> tuple[dict, int]:
    """Копия исходников с заменой в памяти и номер строки, где стоит новое."""
    sources = dict(server_sources())
    assert sources[module].count(old) == 1, (module, old)
    before = sources[module].split(old)[0]
    sources[module] = sources[module].replace(old, new)
    marker = next(i for i, line in enumerate(new.splitlines()) if "ПРОБА" in line)
    sources.update(extra or {})
    return sources, before.count("\n") + 1 + marker


def test_every_written_text_has_a_group():
    assert violations(real_analysis()) == []


@pytest.mark.parametrize("index", range(len(import_warnings._RULES)))
def test_removing_any_rule_fails_with_file_and_line(index, monkeypatch):
    rules = import_warnings._RULES
    removed = rules[index]
    monkeypatch.setattr(import_warnings, "_RULES", rules[:index] + rules[index + 1:])
    lost = [leaf for leaf in real_analysis()[1] if leaf.head.startswith(removed.prefix)]
    assert lost, f"правило «{removed.prefix}» не нужно ни одному тексту"
    problems = violations(real_analysis())
    assert problems
    for problem in problems:
        assert removed.prefix in problem
        file, line = problem.split(": ")[0].rsplit(":", 1)
        assert file in server_sources() and int(line) > 0


PIPELINE = "services/import_pipeline.py"
ROUND = "services/round_import.py"
ADD = "        status.add_warnings(warnings)\n"
REPLACE = "    replace_round_estimates(db, tender_round.id, replace, outcome.warnings)\n"


@pytest.mark.parametrize(("module", "old", "new", "expected"), [
    pytest.param(
        PIPELINE, ADD, ADD + '        status.add_warnings(["Новый текст"])  # ПРОБА\n',
        "текст без правила", id="add_warnings-without-local-list"),
    pytest.param(
        PIPELINE, "warnings=domain_warnings + match.warnings,", 'warnings=["Новый текст"],  # ПРОБА',
        "текст без правила", id="finalize_done-keyword-literal"),
    pytest.param(
        PIPELINE, "    db.execute(sa.update(ImportJob).where(ImportJob.id == job_id).values(**values))\n",
        "    db.execute(sa.update(ImportJob).where(ImportJob.id == job_id).values(**values))\n"
        '    _warnings_concat(["Новый текст"])  # ПРОБА\n',
        "текст без правила", id="warnings_concat-positional"),
    pytest.param(
        "parser/get_proposals.py", "        warnings.extend(summary.warnings)\n",
        '        warnings.extend(summary.warnings)\n        warnings.append("Новый текст")  # ПРОБА\n',
        "текст без правила", id="parser-get_proposals"),
    pytest.param(
        "parser/read_lots_and_boundaries.py", "        warnings.extend(lot.warnings)\n",
        '        warnings.extend(lot.warnings)\n        warnings.append("Новый текст")  # ПРОБА\n',
        "текст без правила", id="parser-read_lots"),
    pytest.param(
        ROUND, REPLACE, REPLACE + "    outcome.warnings.append(db.info)  # ПРОБА\n",
        "выражение не разобрано", id="unparsed-expression"),
    pytest.param(
        ROUND, REPLACE, REPLACE + "    outcome.warnings.extend(external.check())  # ПРОБА\n",
        "выражение не разобрано", id="unknown-call"),
    pytest.param(
        ROUND, REPLACE, REPLACE + "    fill(outcome.warnings)  # ПРОБА\n",
        "выражение не разобрано", id="list-given-to-unknown-call"),
    pytest.param(
        ROUND, REPLACE, REPLACE + "    db.execute(sa.update(ImportJob).values(warnings=[]))  # ПРОБА\n",
        "новый путь записи", id="new-write-update-keyword"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    db.execute(sa.insert(ImportJob).values({"warnings": []}))  # ПРОБА\n',
        "новый путь записи", id="new-write-insert-dict"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    db.execute(sa.update(ImportJob), [{"id": 1, "warnings": ["Новый текст"]}])  # ПРОБА\n',
        "новый путь записи", id="new-write-execute-rows"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    db.execute(sa.insert(ImportJob), params={"warnings": []})  # ПРОБА\n',
        "новый путь записи", id="new-write-execute-params"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    db.execute(statement=sa.update(ImportJob), params=[{"id": 1, "warnings": []}])  # ПРОБА\n',
        "новый путь записи", id="new-write-execute-named-statement"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    db.bulk_insert_mappings(mapper=ImportJob, mappings=[{"warnings": []}])  # ПРОБА\n',
        "новый путь записи", id="new-write-bulk-named-mapper"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    stmt = sa.update(ImportJob)\n    rows = []\n'
        '    rows.append({"id": 1, "warnings": []})  # ПРОБА\n    db.execute(stmt, rows)\n',
        "новый путь записи", id="new-write-execute-rows-by-name"),
    pytest.param(
        ROUND, REPLACE, REPLACE + "    db.execute(sa.update(ImportJob), external.rows())  # ПРОБА\n",
        "выражение не разобрано", id="execute-rows-unparsed"),
    pytest.param(
        ROUND, REPLACE, REPLACE + '    db.bulk_update_mappings(ImportJob, [{"id": 1, "warnings": []}])  # ПРОБА\n',
        "новый путь записи", id="new-write-bulk-mappings"),
    pytest.param(
        ROUND, REPLACE, REPLACE + "    job.warnings = []  # ПРОБА\n",
        "новый путь записи", id="new-write-attribute"),
])
def test_probe_fails_and_names_the_place(module, old, new, expected):
    sources, line = patched(module, old, new)
    problems = check_completeness(sources)
    assert any(p.startswith(f"{module}:{line}:") and expected in p for p in problems), problems


def test_probe_text_built_by_a_function():
    sources, _ = patched(ROUND, REPLACE, REPLACE + "    outcome.warnings.append(_built(replace))  # ПРОБА\n")
    sources[ROUND] += '\n\ndef _built(value):\n    return f"{value} нового"\n'
    line = sources[ROUND].count("\n")
    problems = check_completeness(sources)
    assert any(p.startswith(f"{ROUND}:{line}:") and "текст без правила" in p for p in problems), problems


def test_probe_new_module_feeding_round_import():
    sources, _ = patched(
        ROUND, REPLACE, REPLACE + "    outcome.warnings.extend(new_checks())  # ПРОБА\n",
        extra={"services/new_checks.py": 'def new_checks():\n    return ["Новый текст"]\n'},
    )
    sources[ROUND] = sources[ROUND].replace(
        "from services.unit_resolution", "from services.new_checks import new_checks\nfrom services.unit_resolution"
    )
    problems = check_completeness(sources)
    assert any(p.startswith("services/new_checks.py:2:") for p in problems), problems


# ---------------------------------------------------------------------------
#  Таблица «начало текста → группа»: тексты выписаны здесь буквально
# ---------------------------------------------------------------------------

SAMPLES = [
    ("Код статьи «9.9» не найден в классификаторе (строк: 1): x.", "money"),
    ("«Статья СМР» заполнена, но код из неё не читается (строк: 1): x.", "money"),
    ("«Статья СМР» заполнена на строке, которая не раздел (строк: 1): x.", "money"),
    ("Строк вне структуры файла — без номера позиции и без номера раздела: 2: x.", "money"),
    ("Разделов без статьи: 2; позиций под ними: 5: x.", "money"),
    ("Структура разделов файла не определена, поэтому статьи не привязаны.", "money"),
    ("Ключ «Сведения о доп работах» похож на ожидаемый «…».", "money"),
    ("«Сведения по дополнительным работам» заполнены (3 стр.), но агрегатной строки нет.", "money"),
    ("«Сведения по дополнительным работам» пусты, а агрегатная строка «x» есть.", "money"),
    ("Владелец «Сведения по дополнительным работам» неоднозначен.", "money"),
    ("Агрегатная строка «x» предложения «lot_1» не несёт суммы.", "money"),
    ("Разобранные строки «Сведения» дают 5, что БОЛЬШЕ суммы агрегатной строки 4.", "money"),
    ("Нечитаемых строк «Сведения» (1): x.", "money"),
    ("Строк без ссылки на раздел (1): x.", "money"),
    ("Ссылка не разрешилась в статью (1): x.", "money"),
    ("Нераспределённый остаток 1 = 2 − 1.", "money"),
    ("Позиции есть (5), но ни у одной не заполнена ни одна денежная колонка.", "money"),
    ("позиция «5»: значение «abc» не число, записано NULL", "money"),
    ("позиция «5»: цена за единицу отрицательная (-1), сохранена как есть", "money"),
    ("итог «total»: значение «abc» не число, записано NULL", "money"),
    ("…и ещё 3 подобных значений записаны как NULL.", "money"),
    ("Утрачено ручных решений о статьях: 2 (последнее — 01.01.2026).", "money"),
    ("Поправки «комплект или ставка» по строкам прежней сметы (1) не перенесены", "money"),
    ("Отметки «не аналог» и «не ошибка» по строкам прежней сметы (1) не перенесены", "money"),
    ("Заменой раунда снесён ручной разнос статей; решений потеряно: 2.", "money"),
    ("Заменой раунда удалены решения по строкам КП: договорённостей — 1.", "money"),
    ("Блок итогов не найден: от строки 20 до конца листа нет ни одной строки.", "money"),
    ("лот «lot_1», ставка НДС: значение «x» не число, записано NULL", "vat"),
    ("Заменена смета с ручной поправкой ставки НДС (база: 20%); поправка снята.", "vat"),
    ("В строке «В том числе НДС» (строка 40) суммы не указаны.", "vat"),
    ("Валовое ИТОГО отсутствует: строки «…» в блоке нет.", "vat"),
    ("Арифметика НДС не сходится в колонках: 1 — x.", "vat"),
    ("Арифметика НДС не проверена из-за неполных данных: 1 — x.", "vat"),
    ("Ставка НДС не получена из шапки ценового блока: x.", "vat"),
    ("Шапки ценового блока заявляют разные ставки НДС: x.", "vat"),
    ("Заявленная ставка НДС расходится с блоком итогов: 1 — x.", "vat"),
    ("Сверка ставки НДС с блоком итогов не проведена: 1 — x.", "vat"),
    ("Объект в файле («А») не совпадает с карточкой («Б»).", "card"),
    ("Адрес объекта в файле («А») не совпадает с карточкой («Б»).", "card"),
    ("Подрядчик в файле («А») не совпадает с карточкой («Б»).", "card"),
    ("ИНН подрядчика в файле («1») не совпадает с карточкой («2»).", "card"),
    ("Адрес подрядчика в файле («А») не совпадает с карточкой («Б»).", "card"),
    ("Аккредитация подрядчика в файле («А») не совпадает с карточкой («Б»).", "card"),
    ("Дата составления «вчера» не распознана; сравнение пойдёт по дате договора.", "card"),
    ("Название статьи «1.1» в файле («А») не совпадает со справочником («Б»).", "names"),
    ("В книге 2 листов (a, b); разобран первый — «a».", "file"),
    ("В смете ГП ожидается один подрядчик, найдено 3. Разобраны все найденные блоки.", "file"),
    ("В смете ожидается один лот, найдено 2. Проверьте файл.", "file"),
    ("Набор колонок блока подрядчика «А» не совпадает с ожидаемым для сметы ГП — x.", "file"),
    ("В блоке итогов не распознано меток: 1 — x.", "file"),
    ("В блоке итогов метка встретилась дважды: 1 — x.", "file"),
    ("Заменена смета estimate_id=1 от 2026-01-01.", "file"),
    ("В лоте «lot_1» найдено предложение расчётной стоимости («x»).", "file"),
    ("Позиций без наименования работы: 2.", "file"),
    ("Наименование работы длиннее 1000 символов — таких позиций: 1.", "file"),
    ("Участник «А» (ИНН 1) заведён в справочник подрядчиков из файла раунда.", "file"),
    ("Заменён раунд: удалено смет предыдущей загрузки — 3.", "file"),
    ("Расчётная стоимость в файле раунда не заполнена ни в одном лоте — baseline-смета не создана.", "file"),
    ("Расчётная стоимость заполнена не во всех лотах; без базы: lot_2.", "file"),
    ("Единица измерения «пог.м» не найдена ни среди канонических (позиций: 3).", "file"),
    ("Позиций, наименование которых после нормализации становится пустым: 1.", "file"),
    ("Исходный файл удалён по ретенции (30 дн.) 2026-01-01.", "file"),
    ("Смета — копия КП участника «А» этапа 1 тендера № 2", "file"),
]


@pytest.mark.parametrize(("text", "group"), SAMPLES)
def test_text_goes_to_its_group(text, group):
    assert group_of(text) == group


def test_samples_cover_every_rule():
    uncovered = [r.prefix for r in import_warnings._RULES if not any(t.startswith(r.prefix) for t, _ in SAMPLES)]
    assert uncovered == []


def test_group_is_decided_by_the_start_only():
    text = "Позиций без наименования работы: 1. Ставка НДС не получена из шапки; Разделов без статьи: 2"
    assert group_of(text) == "file"
    assert group_of("Наименование «Ставка НДС не получена»") == "other"


def test_unknown_text_is_other_and_empty_groups_are_absent():
    result = grouped_warnings(["Что-то новое", "Ставка НДС не получена: x", "Разделов без статьи: 1"])
    assert [group for group, _ in result] == ["money", "vat", "other"]
    assert result[-1][1] == [WarningItem("Что-то новое", 1)]
    assert grouped_warnings([]) == []


def test_groups_follow_the_declared_order():
    texts = ["незнакомое"] + [text for text, _ in SAMPLES]
    assert [group for group, _ in grouped_warnings(texts)] == list(WARNING_GROUPS)
    assert WARNING_GROUPS == ("money", "vat", "card", "names", "file", "other")


def test_equal_texts_are_counted():
    text = "Разделов без статьи: 1; позиций под ними: 2: x."
    assert grouped_warnings([text, "Разделов без статьи: 3.", text]) == [
        ("money", [WarningItem(text, 2), WarningItem("Разделов без статьи: 3.", 1)])
    ]


def test_column_set_warnings_differ_by_columns_not_by_contractor():
    from parser.layout import column_set_warning

    first = column_set_warning("ООО «Альфа»", ["лишние: suggested_quantity"])
    second = column_set_warning("ООО «Бета»", ["лишние: suggested_quantity"])
    third = column_set_warning("ООО «Бета»", ["отсутствуют: suggested_quantity"])
    [(group, items)] = grouped_warnings([first, second, third])
    assert group == "file"
    assert [item.count for item in items] == [2, 1]
    assert "«ООО «Альфа»»" in items[0].text and "отсутствуют" in items[1].text


def translated(text: str) -> str:
    [(_, [item])] = grouped_warnings([text])
    return item.text


def test_internal_column_names_are_translated_after_the_contractor_title():
    from parser.layout import column_set_warning

    text = column_set_warning(
        "comment_contractor",
        ["отсутствуют: comment_contractor, suggested_quantity",
         "лишние: deviation_from_baseline_cost, total_cost_for_organizer_quantity"],
    )
    shown = translated(text)
    assert "блока подрядчика «comment_contractor»" in shown
    assert "отсутствуют: «Комментарий подрядчика», «Предлагаемое количество»" in shown
    assert "лишние: «Отклонение от расчётной стоимости», «Стоимость на объём организатора»" in shown


@pytest.mark.parametrize(("stored", "shown"), [
    ("Расчётная стоимость в файле раунда не заполнена ни в одном лоте — baseline-смета не создана.",
     "Расчётная стоимость в файле этапа не заполнена ни в одном лоте — сравнения с ней не будет."),
    ("Расчётная стоимость заполнена не во всех лотах; без базы: lot_2. Baseline-смета создана только по лотам с базой.",
     "Расчётная стоимость заполнена не во всех лотах; без базы: lot_2. "
     "Смета расчётной стоимости создана только по лотам с базой."),
    ("Заменён раунд: удалено смет предыдущей загрузки — 3.", "Заменён этап: удалено смет предыдущей загрузки — 3."),
    ("Заменой раунда снесён ручной разнос статей; решений потеряно: 2.",
     "Заменой этапа снесён ручной разнос статей; решений потеряно: 2."),
    ("Заменой раунда удалены решения по строкам КП: договорённостей — 1.",
     "Заменой этапа удалены решения по строкам КП: договорённостей — 1."),
    ("Участник «Раунд» (ИНН 1) заведён в справочник подрядчиков из файла раунда.",
     "Участник «Раунд» (ИНН 1) заведён в справочник подрядчиков из файла этапа."),
])
def test_round_and_baseline_are_translated(stored, shown):
    assert translated(stored) == shown


def test_translation_does_not_touch_quoted_names():
    text = "Объект в файле («Раунд») не совпадает с карточкой («comment_contractor, baseline-смета»)."
    assert translated(text) == text
