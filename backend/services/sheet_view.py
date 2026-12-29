"""Замечания ведомости вместе с решениями (спека проверки ведомости §1, §3).

Единственный путь счёта: экран, список, карточка объекта, запись решения и скачивание
берут замечания отсюда. В базе замечаний и счётчиков нет — они вычисляются при чтении, а
результат держится в памяти под отпечатком всех входов.

Списку нужны только счётчики, а полные строки полусотни ведомостей читаются секундами,
поэтому он берёт урезанные строки: без ячеек, кроме граф, по которым есть решения (только
там нужен `item_key`). Замечания, группы и счёт — те же функции, что у проверки.
"""
from __future__ import annotations

import hashlib
import json
import threading
from collections import OrderedDict
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import ObjectModel, SheetCheck, SheetDecision, WorkCategory
from services.sheet_decisions import CellEdit, Decision, build_edits, item_keys
from services.sheet_file import is_editable
from services.sheet_parse import Column, SheetCell, SheetRow, rows_from_json
from services.sheet_rules import RULES_VERSION, Article, Finding, run_rules

#: Сколько проверок держать в памяти: список из полусотни не должен пересчитываться.
_CACHE_SIZE = 256


@dataclass(frozen=True)
class FindingGroup:
    id: str
    findings: tuple[Finding, ...]
    keys: tuple[str, ...]
    decisions: tuple[Decision | None, ...]
    editable: tuple[bool, ...]


@dataclass(frozen=True)
class SheetCounts:
    """Группы, по которым осталось решить: по видам и всего."""

    questions: int
    typos: int
    articles: int
    open: int


@dataclass(frozen=True)
class SheetView:
    groups: tuple[FindingGroup, ...]
    counts: SheetCounts


_lock = threading.Lock()
_views: OrderedDict[tuple, SheetView] = OrderedDict()
#: Счётчики проверок, посчитанные по урезанным строкам.
_counts: OrderedDict[tuple, SheetCounts] = OrderedDict()


def clear_cache() -> None:
    with _lock:
        _views.clear()
        _counts.clear()


def _cached[T](cache: OrderedDict[tuple, T], key: tuple) -> T | None:
    with _lock:
        value = cache.get(key)
        if value is not None:
            cache.move_to_end(key)
        return value


def _remember[T](cache: OrderedDict[tuple, T], key: tuple, value: T) -> None:
    with _lock:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > _CACHE_SIZE:
            cache.popitem(last=False)


def load_articles(db: Session) -> tuple[Article, ...]:
    rows = db.execute(
        sa.select(WorkCategory.code, WorkCategory.title).order_by(WorkCategory.sort_order)
    )
    return tuple(Article(code, title) for code, title in rows)


def _model_findings(
    db: Session, checks: Sequence[SheetCheck]
) -> Mapping[int, tuple[Finding, ...]]:
    """Замечания модели по проверкам. Ответов модели ещё нет."""
    return {}


def _group_id(finding: Finding, title: str) -> str:
    text = json.dumps(
        [
            finding.rule,
            finding.column,
            finding.fragment,
            finding.replacement,
            finding.why,
            title,
        ],
        ensure_ascii=False,
    )
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _findings(
    rows: Sequence[SheetRow],
    *,
    articles: Sequence[Article],
    card_area: Decimal | None,
    model: Sequence[Finding],
) -> list[Finding]:
    program = run_rules(rows, articles=articles, card_area=card_area)
    return sorted((*program, *model), key=lambda finding: finding.row_no)


def _grouped(findings: Sequence[Finding], by_row: Mapping[int, SheetRow]) -> dict[str, list[int]]:
    """Группа экрана → номера её замечаний, в порядке первого появления."""
    groups: dict[str, list[int]] = {}
    for index, finding in enumerate(findings):
        groups.setdefault(_group_id(finding, by_row[finding.row_no].title), []).append(index)
    return groups


def _tally(open_kinds: Sequence[str]) -> SheetCounts:
    return SheetCounts(
        questions=open_kinds.count("question"),
        typos=open_kinds.count("typo"),
        articles=open_kinds.count("article"),
        open=len(open_kinds),
    )


def _compute(
    rows: Sequence[SheetRow],
    *,
    revision: int,
    articles: Sequence[Article],
    card_area: Decimal | None,
    model: Sequence[Finding],
    decisions: Mapping[str, Decision],
) -> SheetView:
    findings = _findings(rows, articles=articles, card_area=card_area, model=model)
    keys = item_keys(findings, rows, revision=revision)
    by_row = {row.row_no: row for row in rows}

    groups = []
    left: list[str] = []
    for group_id, indexes in _grouped(findings, by_row).items():
        found = tuple(findings[index] for index in indexes)
        made = tuple(decisions.get(keys[index]) for index in indexes)
        if None in made:
            left.append(found[0].kind)
        groups.append(
            FindingGroup(
                id=group_id,
                findings=found,
                keys=tuple(keys[index] for index in indexes),
                decisions=made,
                editable=tuple(is_editable(by_row[f.row_no], f.column) for f in found),
            )
        )
    return SheetView(tuple(groups), _tally(left))


def _count(
    rows: Sequence[SheetRow],
    *,
    revision: int,
    articles: Sequence[Article],
    card_area: Decimal | None,
    model: Sequence[Finding],
    decisions: Mapping[str, Decision],
    columns: frozenset[str],
) -> SheetCounts:
    """Счётчики `_compute` без ключей там, где решений по графе нет. `columns` — графы с
    решениями: только их ячейки обязаны быть в строках."""
    findings = _findings(rows, articles=articles, card_area=card_area, model=model)
    keyed = [index for index, finding in enumerate(findings) if finding.column in columns]
    decided = set()
    if keyed:
        keys = item_keys([findings[index] for index in keyed], rows, revision=revision)
        decided = {index for index, key in zip(keyed, keys, strict=True) if key in decisions}
    by_row = {row.row_no: row for row in rows}
    return _tally(
        [
            findings[indexes[0]].kind
            for indexes in _grouped(findings, by_row).values()
            if not decided.issuperset(indexes)
        ]
    )


@dataclass(frozen=True)
class _Inputs:
    """Всё, кроме строк, от чего зависят замечания проверки, и отпечаток этого."""

    fingerprint: tuple
    card_area: Decimal | None
    model: tuple[Finding, ...]
    decisions: Mapping[str, Decision]
    columns: frozenset[str]


def _inputs(
    db: Session, checks: Sequence[SheetCheck], articles: tuple[Article, ...]
) -> dict[int, _Inputs]:
    """Число запросов не зависит от числа проверок."""
    object_ids = {check.object_id for check in checks if check.object_id is not None}
    areas: dict[int, Decimal | None] = {}
    if object_ids:
        areas = dict(
            db.execute(
                sa.select(ObjectModel.id, ObjectModel.area_total_sp).where(
                    ObjectModel.id.in_(object_ids)
                )
            )
            .tuples()
            .all()
        )
    decisions: dict[int, dict[str, Decision]] = {}
    columns: dict[int, set[str]] = {}
    for check_id, key, action, value, cell in db.execute(
        sa.select(
            SheetDecision.check_id,
            SheetDecision.item_key,
            SheetDecision.action,
            SheetDecision.value,
            SheetDecision.cell,
        ).where(SheetDecision.check_id.in_([check.id for check in checks]))
    ):
        decisions.setdefault(check_id, {})[key] = Decision(key, action, value)
        columns.setdefault(check_id, set()).add(cell)
    model = _model_findings(db, checks)

    result = {}
    for check in checks:
        area = areas.get(check.object_id)
        made = decisions.get(check.id, {})
        found = model.get(check.id, ())
        fingerprint = (
            check.id,
            check.revision,
            check.file_sha256,
            check.sheet_name,
            area,
            RULES_VERSION,
            articles,
            found,
            frozenset(made.values()),
        )
        result[check.id] = _Inputs(
            fingerprint, area, found, made, frozenset(columns.get(check.id, ()))
        )
    return result


#: Поля строки, которые читают правила и ключ замечания.
_SLIM_FIELDS: tuple[tuple[str, str], ...] = (
    ("row_no", "int"),
    ("kind", "text"),
    ("number", "text"),
    ("article", "text"),
    ("title", "text"),
    ("unit", "text"),
    ("quantity", "text"),
    ("comment", "text"),
    ("parent", "int"),
    ("level", "int"),
    ("part", "int"),
)
_CELL_COLUMNS: tuple[Column, ...] = (
    "number",
    "article",
    "title",
    "unit",
    "quantity",
    "offered_quantity",
    "comment",
)


def _slim_rows(
    db: Session, ids: Sequence[int], columns: frozenset[str]
) -> Iterator[tuple[int, tuple[SheetRow, ...]]]:
    """Строки проверок без лишнего: из ячеек — только графы `columns`, одним запросом.

    По одной проверке: живые строки всей полусотни разом гоняли бы сборщик мусора."""
    wanted = [name for name in _CELL_COLUMNS if name in columns]
    values = [f"r.{name}" for name, _ in _SLIM_FIELDS]
    for name in wanted:
        values += [f"r.cells->'{name}'->'value'", f"r.cells->'{name}'->'is_formula'"]
    declared = ", ".join(f"{name} {kind}" for name, kind in (*_SLIM_FIELDS, ("cells", "jsonb")))
    query = sa.text(
        f"SELECT c.id, (SELECT json_agg(json_build_array({', '.join(values)})) "
        f"FROM jsonb_to_recordset(c.rows) AS r({declared})) "
        "FROM sheet_checks c WHERE c.id IN :ids"
    ).bindparams(sa.bindparam("ids", expanding=True))

    for check_id, items in db.execute(query, {"ids": list(ids)}):
        rows = []
        for item in sorted(items or [], key=lambda item: item[0]):
            row_no, kind, number, article, title, unit, quantity, comment, parent, level, part = (
                item[: len(_SLIM_FIELDS)]
            )
            rest = item[len(_SLIM_FIELDS) :]
            cells = {
                name: SheetCell("", rest[2 * index], rest[2 * index + 1])
                for index, name in enumerate(wanted)
                if rest[2 * index + 1] is not None
            }
            rows.append(
                SheetRow(
                    row_no,
                    kind,
                    number,
                    article,
                    title,
                    unit,
                    None if quantity is None else Decimal(quantity),
                    None,
                    comment,
                    parent,
                    level,
                    part,
                    cells,
                )
            )
        yield check_id, tuple(rows)


def load_view(db: Session, check: SheetCheck) -> SheetView:
    articles = load_articles(db)
    inputs = _inputs(db, [check], articles)[check.id]
    view = _cached(_views, inputs.fingerprint)
    if view is None:
        view = _compute(
            rows_from_json(check.rows),
            revision=check.revision,
            articles=articles,
            card_area=inputs.card_area,
            model=inputs.model,
            decisions=inputs.decisions,
        )
        _remember(_views, inputs.fingerprint, view)
    return view


def load_counts(db: Session, checks: Sequence[SheetCheck]) -> Mapping[int, SheetCounts]:
    """Счётчики многих проверок. Строки читаются только у тех, чего нет в памяти."""
    if not checks:
        return {}
    articles = load_articles(db)
    inputs = _inputs(db, checks, articles)
    result: dict[int, SheetCounts] = {}
    missing: list[SheetCheck] = []
    for check in checks:
        fingerprint = inputs[check.id].fingerprint
        view = _cached(_views, fingerprint)
        counts = view.counts if view else _cached(_counts, fingerprint)
        if counts is None:
            missing.append(check)
        else:
            result[check.id] = counts
    if not missing:
        return result

    columns = frozenset().union(*(inputs[check.id].columns for check in missing))
    by_id = {check.id: check for check in missing}
    for check_id, rows in _slim_rows(db, list(by_id), columns):
        check, found = by_id[check_id], inputs[check_id]
        counts = _count(
            rows,
            revision=check.revision,
            articles=articles,
            card_area=found.card_area,
            model=found.model,
            decisions=found.decisions,
            columns=found.columns,
        )
        _remember(_counts, found.fingerprint, counts)
        result[check.id] = counts
    return result


def edits_of(view: SheetView, check: SheetCheck) -> tuple[CellEdit, ...]:
    """Правки ячеек по решениям, которые действуют сейчас."""
    decided = [
        (finding, decision)
        for group in view.groups
        for finding, decision in zip(group.findings, group.decisions, strict=True)
        if decision is not None
    ]
    return build_edits(decided, rows_from_json(check.rows))
