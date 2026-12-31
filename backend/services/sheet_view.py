"""Замечания ведомости вместе с решениями (спека проверки ведомости §1, §3).

Единственный путь счёта: экран, список, карточка объекта, запись решения и скачивание
берут замечания отсюда. В базе замечаний и счётчиков нет — они вычисляются при чтении, а
результат держится в памяти под отпечатком всех входов.

Замечания модели требуют нынешней нарезки на части, а сборка текста занимает секунды.
Она держится в памяти под отпечатком всех входов `build_outgoing`, а её итог —
отпечатки, номера строк и цены частей — в `sheet_checks.parts_map` с двумя отпечатками:
своих входов ведомости и общих. Экрану проверки и действиям нужны оба совпавшими, списку —
только свой.

Списку нужны только счётчики, а полные строки полусотни ведомостей читаются секундами,
поэтому он берёт урезанные строки: без ячеек, кроме граф, по которым есть решения (только
там нужен `item_key`). Замечания, группы и счёт — те же функции, что у проверки.
"""
from __future__ import annotations

import functools
import hashlib
import json
import threading
from collections import OrderedDict
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from pathlib import Path

import sqlalchemy as sa
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import set_committed_value

import config
from config import Settings
from models import (
    ObjectModel,
    SheetCheck,
    SheetDecision,
    SheetDictionaryRelease,
    SheetModelRequest,
    WorkCategory,
    WorkType,
)
from services import (
    semantic_privacy,
    sheet_answer,
    sheet_decisions,
    sheet_outgoing,
    sheet_parse,
    sheet_request,
)
from services.semantic_privacy import build_privacy_dictionary
from services.sheet_answer import accepted_findings
from services.sheet_decisions import CellEdit, Decision, build_edits, item_keys, standing
from services.sheet_file import is_editable
from services.sheet_outgoing import Checks, Outgoing, build_outgoing
from services.sheet_parse import Column, SheetCell, SheetRow, rows_from_json
from services.sheet_request import PROMPT_VERSION, SheetPart, estimate_usd
from services.sheet_rules import RULES_VERSION, Article, Finding, article_code, run_rules

#: Сколько проверок держать в памяти: список из полусотни не должен пересчитываться.
_CACHE_SIZE = 256
#: Сборки текста: на большой ведомости это мегабайты, а нужны они только недавним.
_BUILDS_SIZE = 16
#: Запасы ответов проверки: у недавних ведомостей, каждый с пределом веса.
_CHECKS_SIZE = 4
#: Графы, которые читает перепроверка ответа модели.
_MODEL_COLUMNS: frozenset[str] = frozenset({"title", "comment", "unit", "quantity"})
#: Несохранённые `parts_map` сессии — пишет их `save_parts_maps`.
_PENDING = "sheet_parts_maps"


def _code_version() -> str:
    """Отпечаток кода сборки: сохранённый `parts_map` переживает перезапуск, а правка
    замен или нарезки меняет тела при тех же входах."""
    modules = (
        sheet_outgoing,
        sheet_request,
        sheet_answer,
        semantic_privacy,
        sheet_decisions,  # состав строки
        sheet_parse,  # запись чисел
    )
    source = b"".join(Path(module.__file__).read_bytes() for module in modules)
    return hashlib.sha256(source).hexdigest()


_CODE_VERSION = _code_version()


@dataclass(frozen=True)
class FindingGroup:
    id: str
    findings: tuple[Finding, ...]
    keys: tuple[str, ...]
    decisions: tuple[Decision | None, ...]
    editable: tuple[bool, ...]


@dataclass(frozen=True)
class SheetCounts:
    """Группы, по которым осталось решить: по видам и всего. Рядом — то, что из строк
    берёт ориентир стоимости: список читает их одним проходом."""

    questions: int
    typos: int
    articles: int
    open: int
    #: Все группы, вместе с решёнными.
    total: int
    #: Коды статей первого уровня у разделов ведомости.
    article_codes: tuple[str, ...]
    #: Разделы с собственными работами, без статьи и у себя, и выше по цепочке; работы вне
    #: разделов — ещё один.
    sections_without_article: int


@dataclass(frozen=True)
class SheetView:
    groups: tuple[FindingGroup, ...]
    counts: SheetCounts


_lock = threading.Lock()
_views: OrderedDict[tuple, SheetView] = OrderedDict()
#: Счётчики проверок, посчитанные по урезанным строкам.
_counts: OrderedDict[tuple, SheetCounts] = OrderedDict()
_builds: OrderedDict[tuple, Outgoing] = OrderedDict()
#: Ответы проверки текста по ведомостям; берутся под замком сборки.
_checks: OrderedDict[tuple, Checks] = OrderedDict()
#: Замки сборки по проверкам: после смены словаря потоки не собирают один текст вчетвером.
_build_locks: dict[int, threading.Lock] = {}


def clear_cache() -> None:
    with _lock:
        _views.clear()
        _counts.clear()
        _builds.clear()
        _checks.clear()


def _cached[T](cache: OrderedDict[tuple, T], key: tuple) -> T | None:
    with _lock:
        value = cache.get(key)
        if value is not None:
            cache.move_to_end(key)
        return value


def _remember[T](
    cache: OrderedDict[tuple, T], key: tuple, value: T, size: int = _CACHE_SIZE
) -> None:
    with _lock:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > size:
            cache.popitem(last=False)


# --- Сборка частей ----------------------------------------------------------


@dataclass(frozen=True)
class PartRef:
    """Что от сборки нужно счётчикам и замечаниям."""

    request_hash: str
    row_nos: tuple[int, ...]
    price_usd: Decimal
    reserve_usd: Decimal


def _digest(value: object) -> str:
    text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def own_keys(
    db: Session, checks: Sequence[SheetCheck], *, settings: Settings
) -> dict[int, str]:
    """Отпечатки своих входов сборки: файл, объект, скрытое, убранное, разрешения и
    настройки. Строки и строка «Лот №…» меняются только вместе с файлом. Число запросов не
    зависит от числа проверок."""
    ids = [check.id for check in checks]
    lots = dict(
        db.execute(
            sa.select(SheetCheck.id, SheetCheck.layout["lot"].astext).where(SheetCheck.id.in_(ids))
        )
        .tuples()
        .all()
    )
    object_ids = {check.object_id for check in checks if check.object_id is not None}
    objects = {
        object_id: (title, address)
        for object_id, title, address in db.execute(
            sa.select(ObjectModel.id, ObjectModel.title, ObjectModel.address).where(
                ObjectModel.id.in_(object_ids)
            )
        )
    }
    releases: dict[int, list] = {}
    record = SheetDictionaryRelease
    for check_id, *values in db.execute(
        sa.select(
            record.check_id,
            record.entry_kind,
            record.entry_text,
            record.revision,
            record.rows_hash,
        )
        .where(record.check_id.in_(ids))
        .order_by(record.entry_kind, record.entry_text)
    ):
        releases.setdefault(check_id, []).append(values)
    configured = [
        _CODE_VERSION,
        PROMPT_VERSION,
        settings.SHEET_CHECK_CUSTOMER_NAMES,
        settings.SHEET_CHECK_MODEL,
        settings.SHEET_CHECK_MAX_TOKENS,
        settings.SHEET_CHECK_REASONING_EFFORT,
        str(settings.SHEET_CHECK_PRICE_INPUT_PER_M),
        str(settings.SHEET_CHECK_PRICE_OUTPUT_PER_M),
    ]
    return {
        check.id: _digest(
            [
                configured,
                check.revision,
                check.file_sha256,
                check.sheet_name,
                lots.get(check.id),
                check.object_id,
                objects.get(check.object_id),
                check.hidden_words,
                check.skipped_rows,
                releases.get(check.id, []),
            ]
        )
        for check in checks
    }


def shared_key(db: Session) -> str:
    """Отпечаток общих для всех ведомостей входов: словарь приватности, виды работ и
    названия объектов."""
    return _digest(
        [
            build_privacy_dictionary(db).digest,
            db.scalars(sa.select(WorkType.title).order_by(WorkType.title)).all(),
            [
                list(row)
                for row in db.execute(
                    sa.select(ObjectModel.id, ObjectModel.title).order_by(ObjectModel.id)
                )
            ],
        ]
    )


def input_key(db: Session, check: SheetCheck, *, settings: Settings) -> tuple[str, str, str]:
    """Отпечаток всех входов `build_outgoing` по той же транзакции."""
    return (
        own_keys(db, [check], settings=settings)[check.id],
        shared_key(db),
        _digest(check.rows),
    )


def peek_outgoing(db: Session, check: SheetCheck, *, settings: Settings) -> Outgoing | None:
    """Готовая сборка по нынешним входам; собирать не берётся — это для захвата под замком."""
    return _cached(_builds, input_key(db, check, settings=settings))


def _accepted(
    db: Session, check: SheetCheck, *, settings: Settings
) -> tuple[Outgoing, tuple[str, str, str] | None]:
    """Сборка и отпечаток, под которым она принята; None — входы менялись всё время."""
    with _lock:
        building = _build_locks.setdefault(check.id, threading.Lock())
    for _ in range(3):
        key = input_key(db, check, settings=settings)
        found = _cached(_builds, key)
        if found is not None:
            return found, key
        # Ждущий здесь может держать замки строк; сборка только читает и на них не встанет.
        with building:
            key = input_key(db, check, settings=settings)
            found = _cached(_builds, key)
            if found is not None:
                return found, key
            # Сборка берёт объекты из карты сессии: она не вправе быть старше отпечатка.
            fresh = db.scalars(
                sa.select(ObjectModel).execution_options(populate_existing=True)
            ).all()
            checks = _cached(_checks, (check.id,)) or Checks()
            try:
                built = build_outgoing(db, check, settings=settings, checks=checks)
            finally:
                checks.finish()
            _remember(_checks, (check.id,), checks, _CHECKS_SIZE)
            del fresh
            # Входы сменились во время сборки — под прежний отпечаток она не кладётся.
            if input_key(db, check, settings=settings) == key:
                _remember(_builds, key, built, _BUILDS_SIZE)
                return built, key
    return built, None


def cached_outgoing(db: Session, check: SheetCheck, *, settings: Settings) -> Outgoing:
    """`build_outgoing` с памятью под отпечатком входов."""
    return _accepted(db, check, settings=settings)[0]


def _refs(stored: Mapping) -> tuple[PartRef, ...]:
    return tuple(
        PartRef(
            part["hash"],
            tuple(part["rows"]),
            Decimal(part["price"]),
            Decimal(part["reserve"]),
        )
        for part in stored["parts"]
    )


def _assembled(db: Session, check: SheetCheck, *, settings: Settings) -> tuple[PartRef, ...]:
    """Собирает части заново и откладывает их `parts_map` на запись — под отпечатком, под
    которым принята сборка."""
    outgoing, key = _accepted(db, check, settings=settings)
    parts: tuple[SheetPart, ...] = outgoing.parts
    stored = {
        "parts": [
            {
                "hash": part.request_hash,
                "rows": list(part.row_nos),
                "price": str(estimate_usd(part, settings)),
                "reserve": str(part.reserve_usd),
            }
            for part in parts
        ],
    }
    if key is None:
        return _refs(stored)
    stored["own"], stored["shared"], _ = key
    db.info.setdefault(_PENDING, {})[check.id] = (check.revision, stored)
    set_committed_value(check, "parts_map", stored)
    return _refs(stored)


def parts_of(db: Session, check: SheetCheck, *, settings: Settings) -> tuple[PartRef, ...]:
    """Нынешние части проверки — точно: сохранённые годятся только при тех же входах."""
    own = own_keys(db, [check], settings=settings)[check.id]
    shared = shared_key(db)
    stored = check.parts_map
    if stored and stored["own"] == own and stored["shared"] == shared:
        return _refs(stored)
    return _assembled(db, check, settings=settings)


def save_parts_maps(db: Session) -> None:
    """Пишет собранные `parts_map` и коммитит. Занятую другой правкой проверку пропускает:
    ждать ради этого нечего, соберётся в следующий раз."""
    pending = db.info.pop(_PENDING, None)
    if not pending:
        return
    for check_id, (revision, stored) in pending.items():
        free = (
            sa.select(SheetCheck.id)
            .where(SheetCheck.id == check_id, SheetCheck.revision == revision)
            .with_for_update(key_share=True, skip_locked=True)
        )
        db.execute(
            sa.update(SheetCheck)
            .where(SheetCheck.id.in_(free))
            .values(parts_map=stored)
            .execution_options(synchronize_session=False)
        )
    db.commit()


# --- Ответы модели ----------------------------------------------------------


def model_findings(
    parts: Sequence[SheetPart],
    answers: Mapping[str, Sequence[dict]],
    rows: Sequence[SheetRow],
    program: Sequence[Finding],
) -> tuple[Finding, ...]:
    """Замечания модели по строкам нынешних частей: от части нужны отпечаток и `row_nos`."""
    by_row = {row.row_no: row for row in rows}
    found: list[Finding] = []
    for part in parts:
        answer = answers.get(part.request_hash)
        if answer is not None:
            found += accepted_findings(answer, [by_row[n] for n in part.row_nos], program)
    return tuple(found)


@dataclass(frozen=True)
class _Model:
    """Ответы одной проверки: `key` — для отпечатка кэша, `find` читает их при промахе."""

    key: tuple
    find: Callable[[Sequence[SheetRow], Sequence[Finding]], tuple[Finding, ...]] = field(
        compare=False
    )
    #: Номера строк, ячейки которых читает `find`; None — любых. Списку незачем читать
    #: ячейки остальных.
    referenced: Callable[[], set[int]] | None = field(default=None, compare=False)


def _answers(db: Session, check_id: int, ids: Sequence[int]) -> dict[str, list[dict]]:
    return {
        request_hash: answer["findings"]
        for request_hash, answer in db.execute(
            sa.select(SheetModelRequest.request_hash, SheetModelRequest.answer).where(
                SheetModelRequest.check_id == check_id, SheetModelRequest.id.in_(ids)
            )
        )
    }


def _source(
    db: Session, check_id: int, parts: tuple[PartRef, ...], done: Mapping[str, tuple]
) -> _Model | None:
    used = {p.request_hash: done[p.request_hash] for p in parts if p.request_hash in done}
    if not used:
        return None

    @functools.cache
    def answers() -> dict[str, list[dict]]:
        return _answers(db, check_id, [request_id for request_id, _ in used.values()])

    def find(rows: Sequence[SheetRow], program: Sequence[Finding]) -> tuple[Finding, ...]:
        return model_findings(parts, answers(), rows, program)

    def referenced() -> set[int]:
        found = answers()
        return {
            part.row_nos[number - 1]
            for part in parts
            for item in found.get(part.request_hash, ())
            for number in item["rows"]
        }

    key = (tuple((p.request_hash, p.row_nos) for p in parts), tuple(sorted(used.items())))
    return _Model(key, find, referenced)


def _model_sources(
    db: Session, checks: Sequence[SheetCheck], *, settings: Settings, exact: bool
) -> dict[int, _Model]:
    """Проверки с готовыми ответами. Без них сборки нет вовсе. `exact=False` — список: при
    прежних своих входах берёт сохранённую сборку и после смены общих."""
    done: dict[int, dict[str, tuple]] = {}
    request = SheetModelRequest
    for check_id, request_hash, request_id, answered_at in db.execute(
        sa.select(
            request.check_id, request.request_hash, request.id, request.answered_at
        ).where(
            request.check_id.in_([check.id for check in checks]), request.status == "done"
        )
    ):
        done.setdefault(check_id, {})[request_hash] = (request_id, str(answered_at))
    answered = [check for check in checks if check.id in done]
    if not answered:
        return {}

    owns = own_keys(db, answered, settings=settings)
    shared = shared_key(db) if exact else None
    result = {}
    for check in answered:
        stored = check.parts_map
        if (
            stored
            and stored["own"] == owns[check.id]
            and (shared is None or stored["shared"] == shared)
        ):
            parts = _refs(stored)
        else:
            parts = _assembled(db, check, settings=settings)
        source = _source(db, check.id, parts, done[check.id])
        if source is not None:
            result[check.id] = source
    return result


def load_articles(db: Session) -> tuple[Article, ...]:
    rows = db.execute(
        sa.select(WorkCategory.code, WorkCategory.title).order_by(WorkCategory.sort_order)
    )
    return tuple(Article(code, title) for code, title in rows)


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
    model: _Model | None,
) -> list[Finding]:
    program = run_rules(rows, articles=articles, card_area=card_area)
    found = () if model is None else model.find(rows, program)
    return sorted((*program, *found), key=lambda finding: finding.row_no)


def _grouped(findings: Sequence[Finding], by_row: Mapping[int, SheetRow]) -> dict[str, list[int]]:
    """Группа экрана → номера её замечаний, в порядке первого появления."""
    groups: dict[str, list[int]] = {}
    for index, finding in enumerate(findings):
        groups.setdefault(_group_id(finding, by_row[finding.row_no].title), []).append(index)
    return groups


def _scope(rows: Sequence[SheetRow]) -> tuple[tuple[str, ...], int]:
    """`article_codes` и `sections_without_article`: деньги каких разделов ориентир не видит.
    Замечание `article_missing` сюда не идёт — оно ставится разделу под статьёй."""
    codes: set[str] = set()
    missing: set[int | None] = set()
    covered: dict[int | None, bool] = {}
    for row in rows:  # родитель всегда выше по файлу
        if row.kind == "section":
            code = article_code(row.article)
            covered[row.row_no] = code is not None or covered.get(row.parent, False)
            if code is not None:
                codes.add(code.split(".")[0])
        elif not covered.get(row.parent, False):
            missing.add(row.parent)
    return tuple(sorted(codes)), len(missing)


def _tally(
    open_kinds: Sequence[str], total: int, scope: tuple[tuple[str, ...], int]
) -> SheetCounts:
    return SheetCounts(
        article_codes=scope[0],
        sections_without_article=scope[1],
        questions=open_kinds.count("question"),
        typos=open_kinds.count("typo"),
        articles=open_kinds.count("article"),
        open=len(open_kinds),
        total=total,
    )


def _compute(
    rows: Sequence[SheetRow],
    *,
    revision: int,
    articles: Sequence[Article],
    card_area: Decimal | None,
    model: _Model | None,
    decisions: Mapping[str, Decision],
) -> SheetView:
    findings = _findings(rows, articles=articles, card_area=card_area, model=model)
    keys = item_keys(findings, rows, revision=revision)
    by_row = {row.row_no: row for row in rows}

    groups = []
    left: list[str] = []
    for group_id, indexes in _grouped(findings, by_row).items():
        found = tuple(findings[index] for index in indexes)
        made = tuple(standing(findings[index], decisions.get(keys[index])) for index in indexes)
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
    return SheetView(tuple(groups), _tally(left, len(groups), _scope(rows)))


def _count(
    rows: Sequence[SheetRow],
    *,
    revision: int,
    articles: Sequence[Article],
    card_area: Decimal | None,
    model: _Model | None,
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
        decided = {
            index
            for index, key in zip(keyed, keys, strict=True)
            if standing(findings[index], decisions.get(key)) is not None
        }
    by_row = {row.row_no: row for row in rows}
    grouped = _grouped(findings, by_row).values()
    return _tally(
        [
            findings[indexes[0]].kind
            for indexes in grouped
            if not decided.issuperset(indexes)
        ],
        len(grouped),
        _scope(rows),
    )


@dataclass(frozen=True)
class _Inputs:
    """Всё, кроме строк, от чего зависят замечания проверки, и отпечаток этого."""

    fingerprint: tuple
    card_area: Decimal | None
    model: _Model | None
    decisions: Mapping[str, Decision]
    columns: frozenset[str]


def _inputs(
    db: Session,
    checks: Sequence[SheetCheck],
    articles: tuple[Article, ...],
    *,
    settings: Settings,
    exact: bool,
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
    model = _model_sources(db, checks, settings=settings, exact=exact)

    result = {}
    for check in checks:
        area = areas.get(check.object_id)
        made = decisions.get(check.id, {})
        found = model.get(check.id)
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


def _cell_values(names: Sequence[str]) -> list[str]:
    return [f"r.cells->'{name}'->'{key}'" for name in names for key in ("value", "is_formula")]


def _cells(names: Sequence[str], values: Sequence) -> dict[str, SheetCell]:
    return {
        name: SheetCell("", values[2 * index], values[2 * index + 1])
        for index, name in enumerate(names)
        if values[2 * index + 1] is not None
    }


def _slim_rows(
    db: Session,
    ids: Sequence[int],
    columns: frozenset[str],
    model_columns: frozenset[str] = frozenset(),
    model_rows: Sequence[int] = (),
) -> Iterator[tuple[int, tuple[SheetRow, ...]]]:
    """Строки проверок без лишнего: из ячеек — только графы `columns` и, у строк
    `model_rows`, графы `model_columns`, одним запросом.

    По одной проверке: живые строки всей полусотни разом гоняли бы сборщик мусора."""
    wanted = [name for name in _CELL_COLUMNS if name in columns]
    extra = [name for name in _CELL_COLUMNS if name in model_columns - columns]
    values = [f"r.{name}" for name, _ in _SLIM_FIELDS] + _cell_values(wanted)
    parameters: dict = {"ids": list(ids)}
    if extra:
        values.append(
            "CASE WHEN r.row_no = ANY(:model_rows) "
            f"THEN json_build_array({', '.join(_cell_values(extra))}) END"
        )
        parameters["model_rows"] = list(model_rows)
    declared = ", ".join(f"{name} {kind}" for name, kind in (*_SLIM_FIELDS, ("cells", "jsonb")))
    query = sa.text(
        f"SELECT c.id, (SELECT json_agg(json_build_array({', '.join(values)})) "
        f"FROM jsonb_to_recordset(c.rows) AS r({declared})) "
        "FROM sheet_checks c WHERE c.id IN :ids"
    ).bindparams(sa.bindparam("ids", expanding=True))

    for check_id, items in db.execute(query, parameters):
        rows = []
        for item in sorted(items or [], key=lambda item: item[0]):
            row_no, kind, number, article, title, unit, quantity, comment, parent, level, part = (
                item[: len(_SLIM_FIELDS)]
            )
            rest = item[len(_SLIM_FIELDS) :]
            cells = _cells(wanted, rest)
            if extra and rest[-1] is not None:
                cells |= _cells(extra, rest[-1])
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


def load_view(db: Session, check: SheetCheck, *, settings: Settings | None = None) -> SheetView:
    articles = load_articles(db)
    settings = settings or config.settings
    inputs = _inputs(db, [check], articles, settings=settings, exact=True)[check.id]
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


def load_counts(
    db: Session, checks: Sequence[SheetCheck], *, settings: Settings | None = None
) -> Mapping[int, SheetCounts]:
    """Счётчики многих проверок. Строки читаются только у тех, чего нет в памяти."""
    if not checks:
        return {}
    articles = load_articles(db)
    inputs = _inputs(db, checks, articles, settings=settings or config.settings, exact=False)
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
    # Ячейки для ответов модели нужны только у названных в них строк.
    model_columns: frozenset[str] = frozenset()
    model_rows: set[int] = set()
    for check in missing:
        model = inputs[check.id].model
        if model is None:
            continue
        if model.referenced is None:
            columns |= _MODEL_COLUMNS
        else:
            model_columns = _MODEL_COLUMNS
            model_rows |= model.referenced()
    by_id = {check.id: check for check in missing}
    slim = _slim_rows(db, list(by_id), columns, model_columns, sorted(model_rows))
    for check_id, rows in slim:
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


def decided_keys(view: SheetView) -> dict[str, int]:
    """Ключи действующих решений и строка замечания каждого."""
    return {
        key: finding.row_no
        for group in view.groups
        for finding, key, decision in zip(
            group.findings, group.keys, group.decisions, strict=True
        )
        if decision is not None
    }


def edits_of(view: SheetView, check: SheetCheck) -> tuple[CellEdit, ...]:
    """Правки ячеек по решениям, которые действуют сейчас."""
    decided = [
        (finding, decision)
        for group in view.groups
        for finding, decision in zip(group.findings, group.decisions, strict=True)
        if decision is not None
    ]
    return build_edits(decided, rows_from_json(check.rows))
