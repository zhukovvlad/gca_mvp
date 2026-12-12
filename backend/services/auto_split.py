"""Автоделение контекстов «к делению» по разделам сметы, его отмена и «поправить»
(спека упрощения каталога §2.5, §2.7; спека разбиения по разделам §4–§6).

Предмет задания — родословная (`services/split_lineage.py`): исходная позиция и все части её не
отменённых системных делений. Вход — родословная, у которой хоть у одного контекста подсказка
«к делению» (`variant_split_hint` из `SPLIT_HINTS`): `'path_conflict'` — по путям членов модель не
смогла назвать одно значение главных параметров, `'path_suspect'` — она склеила в одно значение
части из разных разделов. Делит она по первому уровню цепочки разделов, на котором члены
расходятся (`plan_groups`): для каждой группы модель спрашивается отдельно по её путям, группы с
одинаковыми значениями сливаются, остальные получают свои контексты и правило маршрутизации по
заголовку (`choose_rule`).

Деление идёт только заданием очереди `auto_split`; его ключ (`request_hash`) — вход модели
(`auto_split_key`): тела запросов групп и причина запуска. Вызов модели стоит вне транзакции,
запись (`auto_split_context`) — одна транзакция под замками строки каталога, корзины, домена
корня и записей родословной (в этом порядке). Перед любой записью, под замками, заново читаются
применимость, родословная, план и ключ; ответы привязаны к `request_hash` запроса группы, а не к
состоянию частей. Устаревший ответ не пишет ничего.

Переделение родословной больше одного контекста отменяет прежние записи (`undone_by = NULL`,
`undo_decision = {"by": "auto_resplit", "action_id": <новая запись>}`) и пишет новое деление
корня одной транзакцией. Система действует от имени `actor_id = NULL`: правила и события без
автора. Автодействие пишется в «Журнал ИИ» (`services/ai_journal.py`) той же транзакцией.

Отмена (`undo_split`) берёт нынешних членов всех частей, снимает только правила записи и
возвращает контекст в «конфликт путей». Она недоступна после ручной правки частей
(`split_lock`). «Поправить» — та же отмена без пометки «автоделение не трогает» и новое
задание с заданным уровнем; оно ставится на контекст записи и делит только его нынешних членов.
"""
from __future__ import annotations

import copy
import hashlib
import logging
from collections import Counter
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from config import Settings
from config import settings as app_settings
from models import (
    UNDO_BY_AUTO_RESPLIT,
    CatalogAutoAction,
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    ContextFamilyBan,
    ContextMember,
    ContextParameterValue,
    ContextRoutingRule,
    FamilyParameter,
    FamilyParameterSchema,
    ParameterValueKind,
    PositionItem,
    RoutedBy,
    SchemaStatus,
    SemanticCancelReason,
    SemanticEvent,
    SemanticJob,
    SemanticJobKind,
    SemanticJobStatus,
    User,
    ValueSource,
)
from parser.sanitize_text import normalize_job_title_with_lemmatization
from services.ai_journal import record_action
from services.context_operations import merge_contexts, split_context
from services.context_routing import (
    PREDICATE_CHAPTER_CHAIN_CONTAINS,
    PREDICATE_CHAPTER_LEVEL_EQUALS,
    PREDICATE_NEAREST_CHAPTER_EQUALS,
    ChapterContext,
    RoutingError,
    RulePredicate,
    chapter_context,
    chapter_paths,
    evaluate_predicate,
    lock_buckets,
)
from services.semantic_answer import AnswerSchemaError
from services.semantic_events import record_event
from services.semantic_reconcile import (
    Fingerprint,
    _is_revivable,
    _job_conflict_arbiter,
    _job_row,
    deferred_reconcile,
)
from services.semantic_request import RenderedRequest
from services.split_lineage import Lineage, auto_split_key, lineage_of, part_ids
from services.split_suspect import dismiss_suspect, suspect_values
from services.value_filters import assembled_text, resolve_new_value, resolve_several
from services.variant_answer import ValueItem, ValuesAnswer
from services.variant_request import (
    VALUES_PROMPT_VERSION,
    SchemaParameterIn,
    load_values_material,
    paths_hash_of,
    render_values_request,
    top_paths,
)
from services.work_variants import (
    JobGuard,
    _acquire_domain_locks,
    _is_applicable,
    _listed_value_id,
    _lock_catalog_row_statement,
    _lock_job_statement,
    _owns,
    _range_value_id,
    _schema_error,
    active_main_ordinals,
    apply_values,
    normalize_value,
)

logger = logging.getLogger(__name__)

#: Подсказки «к делению», при которых ставится задание автоделения: расхождение путей и
#: подозрение на склейку разделов (спека разбиения по разделам §3.2).
SPLIT_HINTS = ("path_conflict", "path_suspect")

#: Ответ модели по одному параметру группы.
ValueAnswer = ValueItem

#: События, которые делает человек; после записи деления на любой из частей они
#: закрывают отмену (спека §2.5). Закрепление семьи и ожидание новой семьи — тоже выбор человека
#: на части (ревью Codex реализации, круг 1): переделение архивировало бы часть и потеряло его.
LOCK_EVENT_TYPES = (
    "members_moved",
    "context_split",
    "context_merged",
    "context_archived",
    "context_variant_assigned",
    "context_family_assigned",
    "context_family_pinned",
    "context_family_pending",
)

#: События замка, которые считаются только на контекстах, которые переделение заменит: на частях
#: записи, кроме её корня (первой группы). Решение корня — закрепление, ожидание семьи —
#: переделение сохраняет (`_inherit_family` переносит закрепление; ожидание на корне исключает
#: автоделение применимостью §5.2), поэтому оно замком не служит (ревью Codex, круг 2).
_REPLACED_PARTS_ONLY = frozenset({"context_family_pinned", "context_family_pending"})

#: Разделитель звеньев пути в запросе модели (как у `load_request_material`).
_PATH_SEPARATOR = " / "


# ---------------------------------------------------------------------------
#  Группы и правило — чистая часть
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class SplitGroup:
    """Группа членов с одним заголовком на уровне расхождения. Пустой `title` — группа
    «прочее»: цепочка члена короче уровня."""

    title: str
    member_ids: tuple[int, ...]


#: Откуда считается уровень плана: от ближайшего раздела члена или от корня (спека §4).
SplitBasis = Literal["nearest", "root"]


@dataclass(frozen=True)
class SplitPlan:
    """`level` — индекс звена цепочки с нуля: при `basis="nearest"` от ближайшего раздела
    члена, при `basis="root"` от корня. Первая группа остаётся в исходном контексте:
    «прочее», если оно есть, иначе группа с наименьшим id члена."""

    level: int
    groups: tuple[SplitGroup, ...]
    basis: SplitBasis


def _norm(title: str) -> str:
    return normalize_job_title_with_lemmatization(title) or ""


def _heading(normalized: Sequence[str], level: int) -> str | None:
    """Нормализованный заголовок на уровне; `None` — цепочка короче или заголовок пуст."""
    if level < len(normalized) and normalized[level]:
        return normalized[level]
    return None


def plan_groups(
    paths: Mapping[int, Sequence[str]], *, level: int | None = None,
    basis: SplitBasis = "nearest",
) -> SplitPlan | None:
    """Группы членов по заголовку на уровне расхождения; `None` — делить нечего.

    `paths` — путь каждого члена от корня до его раздела. Уровень расхождения — первый
    индекс, на котором различаются нормализованные заголовки тех членов, чья цепочка до него
    доходит; `level` задаёт его явно («поправить»). При `basis="nearest"` индекс считается от
    ближайшего раздела члена (0 — он), при `basis="root"` — от корня (спека §4). Члены с цепочкой
    короче уровня — группа «прочее». Деления нет, если групп меньше двух, а также если «прочее»
    стоит рядом с единственным заголовком.
    """
    if len(paths) < 2:
        return None
    ordered = {
        member_id: tuple(reversed(path)) if basis == "nearest" else tuple(path)
        for member_id, path in paths.items()
    }
    normalized = {member_id: tuple(_norm(title) for title in path) for member_id, path in ordered.items()}
    if level is None:
        depth = max(len(chain) for chain in normalized.values())
        level = next(
            (
                index
                for index in range(depth)
                if len({h for chain in normalized.values() if (h := _heading(chain, index))}) > 1
            ),
            None,
        )
        if level is None:
            return None

    by_heading: dict[str, list[int]] = {}
    rest: list[int] = []
    for member_id in sorted(paths):
        heading = _heading(normalized[member_id], level)
        if heading is None:
            rest.append(member_id)
        else:
            by_heading.setdefault(heading, []).append(member_id)
    if len(by_heading) < 2:
        return None
    groups = [
        SplitGroup(title=ordered[ids[0]][level], member_ids=tuple(ids))
        for ids in by_heading.values()
    ]
    if rest:
        groups.insert(0, SplitGroup(title="", member_ids=tuple(rest)))
    return SplitPlan(level=level, groups=tuple(groups), basis=basis)


def choose_rule(
    group: SplitGroup,
    others: Sequence[SplitGroup],
    chains: Mapping[int, ChapterContext],
    earlier_rules: Sequence[RulePredicate],
    *,
    basis: SplitBasis,
    level: int,
) -> RulePredicate | None:
    """Правило маршрутизации, которое ведёт в часть ровно члены `group`; `None` — такого нет.

    `basis` и `level` — `SplitPlan.basis` и `SplitPlan.level`. От ближайшего раздела (спека §4):
    уровень 0 — `nearest_chapter_equals`, выше — `chapter_level_equals` с уровнем плана
    (`ChapterContext.chain` тоже идёт от ближайшего). От корня — прежний выбор: заголовок
    группы ближайший раздел каждого её члена → `nearest_chapter_equals`, иначе
    `chapter_chain_contains`; уровень от корня здесь не годится, у цепочек разной глубины он
    означает разные уровни от ближайшего. Правило принято, только если настоящий
    `evaluate_predicate` покрывает всех членов группы (раньше правил корзины, `earlier_rules`, их
    никто не перехватывает) и не срабатывает ни на одном члене `others`: иначе перемаршрутизация
    перетащила бы чужие строки.
    """
    title = _norm(group.title)
    if not title:
        return None
    rule: RulePredicate
    if basis == "nearest":
        if level == 0:
            rule = {"kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": group.title}
        else:
            rule = {"kind": PREDICATE_CHAPTER_LEVEL_EQUALS, "value": group.title, "level": level}
    else:
        nearest = all(
            chains[member_id].nearest is not None and _norm(chains[member_id].nearest) == title
            for member_id in group.member_ids
        )
        rule = {
            "kind": PREDICATE_NEAREST_CHAPTER_EQUALS if nearest else PREDICATE_CHAPTER_CHAIN_CONTAINS,
            "value": group.title,
        }
    for member_id in group.member_ids:
        chapters = chains[member_id]
        if any(evaluate_predicate(earlier, chapters) for earlier in earlier_rules):
            return None
        if not evaluate_predicate(rule, chapters):
            return None
    for other in others:
        if any(evaluate_predicate(rule, chains[member_id]) for member_id in other.member_ids):
            return None
    return rule


# ---------------------------------------------------------------------------
#  Чтение: пути членов, применимость, запросы групп
# ---------------------------------------------------------------------------

def load_member_paths(db: Session, context_id: int) -> dict[int, tuple[str, ...]]:
    """Путь каждого члена контекста от корня до его раздела; без раздела — пустой.

    Raises:
        RoutingError: цикл в цепочке разделов.
    """
    rows = db.execute(
        sa.select(ContextMember.position_item_id, PositionItem.chapter_item_id)
        .join(PositionItem, PositionItem.id == ContextMember.position_item_id)
        .where(ContextMember.context_id == context_id)
    ).all()
    by_chapter = chapter_paths(db, {chapter_id for _, chapter_id in rows if chapter_id is not None})
    return {
        member_id: (by_chapter[chapter_id] if chapter_id is not None else ())
        for member_id, chapter_id in rows
    }


def _group_requests(
    material, plan: SplitPlan, paths: Mapping[int, Sequence[str]], *, settings: Settings
) -> list[RenderedRequest]:
    """Запрос значений для каждой группы плана: тот же рендер, что у контекста, на путях
    только этой группы (не больше `MAX_PATHS` самых частых). Материал — корня родословной:
    наименование, единица, статья и схема у всех её контекстов одни."""
    requests = []
    for group in plan.groups:
        counts = Counter(
            _PATH_SEPARATOR.join(paths[member_id])
            for member_id in group.member_ids
            if paths.get(member_id)
        )
        requests.append(
            render_values_request(
                replace(material, paths=top_paths(tuple(counts.items()))), settings=settings
            )
        )
    return requests


@dataclass(frozen=True)
class _Scope:
    """Применимая родословная: пути всех членов и члены каждого контекста."""

    lineage: Lineage
    paths: dict[int, tuple[str, ...]]
    members: dict[int, frozenset[int]]
    trigger: Literal["conflict", "suspect"]
    catalog_position_id: int


def _lineage_locked(db: Session, lineage: Lineage) -> bool:
    """Заперта ли хоть одна запись родословной (`split_locks`)."""
    if not lineage.action_ids:
        return False
    rows = db.execute(
        sa.select(CatalogAutoAction.id, CatalogAutoAction.created_at, CatalogAutoAction.payload)
        .where(CatalogAutoAction.id.in_(list(lineage.action_ids)))
    ).all()
    return bool(split_locks(db, [(row.id, row.created_at, part_ids(row.payload)) for row in rows]))


def _pin_of(row) -> tuple:
    """Закрепление семьи контекста: время, автор, причина, запись отмены."""
    return (
        row.family_pinned_at, row.family_pinned_by, row.family_pin_reason,
        row.family_pin_action_id,
    )


def _banned_families_by_context(db: Session, context_ids: Sequence[int]) -> dict[int, set[int]]:
    """Запреты семей контекстов: `{контекст: {семьи}}`, контекстов без запретов в ответе нет."""
    result: dict[int, set[int]] = {}
    for context_id, family_id in db.execute(
        sa.select(ContextFamilyBan.context_id, ContextFamilyBan.family_id)
        .where(ContextFamilyBan.context_id.in_(list(context_ids)))
    ):
        result.setdefault(context_id, set()).add(family_id)
    return result


def _part_decided_by_hand(root, rows, bans: Mapping[int, set[int]]) -> bool:
    """Выбор семьи на дочерней части, которого новые части не унаследуют (спека §5.2): у части
    ожидается семья, её семья не семья корня, она закреплена не так, как корень, либо набор
    запрещённых семей иной, чем у корня. Закрепление и запреты корня частям достаются по праву
    (`_inherit_family` копирует их), они не мешают."""
    root_bans = bans.get(root.id, set())
    return any(
        row.id != root.id
        and (
            row.pending_family_id is not None
            or row.work_family_id != root.work_family_id
            or (row.family_pinned_at is not None and _pin_of(row) != _pin_of(root))
            or bans.get(row.id, set()) != root_bans
        )
        for row in rows
    )


def _applicable_scope(
    db: Session, lineage: Lineage, *, assume_hint: bool = False
) -> _Scope | None:
    """Применимость задания (спека §5.2) по нынешним данным; `None` — предмет неприменим:
    корень архивирован, без семьи или она ожидается; у какого-либо контекста родословной стоит
    пометка «автоделение не трогает»; ни у одного нет подсказки «к делению»; у какого-либо
    есть член, перенесённый вручную; у какого-либо — значение параметра, поставленное вручную
    (`source = 'manual'`); у какой-либо части, кроме корня, ожидается семья, семья другая,
    закреплена иначе либо иной набор запрещённых семей, чем у корня; заперта хоть одна запись родословной; цепочка разделов
    зациклена. Схемы и плана здесь нет — их читает `prepare_auto_split`.

    `assume_hint` — считать, что подсказка «к делению» есть (разовый разбор печатает план
    склейки до того, как подсказка поставлена); причина запуска тогда — подозрение, если
    настоящего `path_conflict` нет."""
    rows = db.execute(
        sa.select(
            CatalogContext.id, CatalogContext.archived_at, CatalogContext.variant_split_hint,
            CatalogContext.auto_split_blocked_at, CatalogContext.work_family_id,
            CatalogContext.pending_family_id, CatalogContext.family_pinned_at,
            CatalogContext.family_pinned_by, CatalogContext.family_pin_reason,
            CatalogContext.family_pin_action_id, ContextBucket.catalog_position_id,
        )
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .where(CatalogContext.id.in_(list(lineage.context_ids)))
    ).all()
    by_id = {row.id: row for row in rows}
    root = by_id.get(lineage.root_id)
    if (
        set(by_id) != set(lineage.context_ids)
        or root is None
        or root.archived_at is not None
        or root.work_family_id is None
        or root.pending_family_id is not None
        or any(row.auto_split_blocked_at is not None for row in rows)
        or not (assume_hint or any(row.variant_split_hint in SPLIT_HINTS for row in rows))
        or _part_decided_by_hand(root, rows, _banned_families_by_context(db, lineage.context_ids))
    ):
        return None
    manual = db.execute(
        sa.select(
            sa.exists().where(
                ContextMember.context_id.in_(list(lineage.context_ids)),
                ContextMember.routed_by == RoutedBy.manual.value,
            ),
            # Значение, поставленное человеком («Слить с…»), ответ модели не затирает: ключ
            # задания — вход модели, ручных значений в нём нет, поэтому защищает применимость.
            sa.exists().where(
                ContextParameterValue.context_id.in_(list(lineage.context_ids)),
                ContextParameterValue.source == ValueSource.manual.value,
            ),
        )
    ).one()
    if any(manual):
        return None
    paths: dict[int, tuple[str, ...]] = {}
    members: dict[int, frozenset[int]] = {}
    try:
        for context_id in lineage.context_ids:
            own = load_member_paths(db, context_id)
            members[context_id] = frozenset(own)
            paths.update(own)
    except RoutingError:
        return None
    if _lineage_locked(db, lineage):
        return None
    trigger: Literal["conflict", "suspect"] = (
        "conflict" if any(row.variant_split_hint == "path_conflict" for row in rows) else "suspect"
    )
    return _Scope(
        lineage=lineage, paths=paths, members=members, trigger=trigger,
        catalog_position_id=root.catalog_position_id,
    )


@dataclass(frozen=True)
class _Prepared:
    """Что нужно заданию: родословная, план, запросы групп, сводный запрос (его
    `request_hash` — ключ задания, спека §6) и признак «разбиение уже такое»."""

    lineage: Lineage
    plan: SplitPlan
    requests: tuple[RenderedRequest, ...]
    parameters: tuple[SchemaParameterIn, ...]
    rendered: RenderedRequest
    unit_id: int | None
    trigger: Literal["conflict", "suspect"]
    same_partition: bool


def _aggregate(requests: Sequence[RenderedRequest], key: str) -> RenderedRequest:
    """Один запрос задания: тело первой группы с текстами всех групп и пределом ответа по
    числу вызовов. Для проверки приватности и резерва (оба читают тело) он покрывает все
    вызовы; `request_hash` — ключ задания."""
    first = requests[0]
    body = copy.deepcopy(first.body)
    user_text = "\n\n".join(request.body["messages"][1]["content"] for request in requests)
    body["messages"][1]["content"] = user_text
    body["max_tokens"] = first.body["max_tokens"] * len(requests)
    return RenderedRequest(
        body=body,
        request_hash=key,
        prefix_hash=first.prefix_hash,
        candidates_hash=first.candidates_hash,
        input_hash=hashlib.sha256(user_text.encode("utf-8")).hexdigest(),
        prefix_bytes=first.prefix_bytes,
        user_bytes=sum(request.user_bytes for request in requests),
        place_dictionary_version=first.place_dictionary_version,
    )


def prepare_auto_split(
    db: Session, context_id: int, *, level: int | None, settings: Settings,
    assume_hint: bool = False,
) -> _Prepared | None:
    """Что нужно заданию: родословная, план, запросы групп и сводный запрос. Без уровня
    `context_id` переводится в корень своей родословной; с уровнем («Поправить») предмет — сам
    этот контекст без записей (`Lineage.single`). `None` — предмет неприменим (спека §5.2):
    см. `_applicable_scope`; нет схемы у семьи корня; делить нечего. Читает без блокировок.
    `assume_hint` — см. `_applicable_scope`."""
    lineage = lineage_of(db, context_id) if level is None else Lineage.single(context_id)
    scope = _applicable_scope(db, lineage, assume_hint=assume_hint)
    if scope is None:
        return None
    plan = plan_groups(scope.paths, level=level, basis="root" if level is not None else "nearest")
    if plan is None:
        return None
    material = load_values_material(db, [lineage.root_id]).get(lineage.root_id)
    if material is None:
        return None
    requests = _group_requests(material, plan, scope.paths, settings=settings)
    key = auto_split_key(scope.trigger, [request.request_hash for request in requests])
    unit_id = db.execute(
        sa.select(CatalogPosition.unit_id).where(CatalogPosition.id == scope.catalog_position_id)
    ).scalar_one()
    return _Prepared(
        lineage=lineage, plan=plan, requests=tuple(requests), parameters=material.parameters,
        rendered=_aggregate(requests, key), unit_id=unit_id, trigger=scope.trigger,
        same_partition={frozenset(group.member_ids) for group in plan.groups}
        == set(scope.members.values()),
    )


# ---------------------------------------------------------------------------
#  Очередь
# ---------------------------------------------------------------------------

_LIVE_STATUSES = (
    SemanticJobStatus.pending.value,
    SemanticJobStatus.running.value,
    SemanticJobStatus.privacy_hold.value,
)
_FINISHED_STATUSES = (
    SemanticJobStatus.done.value,
    SemanticJobStatus.cancelled.value,
    SemanticJobStatus.error.value,
)


def cancel_live_auto_split_jobs(db: Session, context_id: int) -> int:
    """Открытые задания `auto_split` контекста закрываются как неприменимые; выполняющееся
    теряет захват, и его результат отбрасывается. Вызывающий держит замок контекста; задания
    берутся `FOR UPDATE` по `id`, как их берёт сверка."""
    job_ids = db.execute(
        sa.select(SemanticJob.id)
        .where(
            SemanticJob.kind == SemanticJobKind.auto_split.value,
            SemanticJob.context_id == context_id,
            SemanticJob.status.in_(_LIVE_STATUSES),
        )
        .order_by(SemanticJob.id)
        .with_for_update()
    ).scalars().all()
    if not job_ids:
        return 0
    db.execute(
        sa.update(SemanticJob)
        .where(SemanticJob.id.in_(job_ids))
        .values(
            status=SemanticJobStatus.cancelled.value,
            cancel_reason=SemanticCancelReason.not_applicable.value,
            claim_token=None,
        )
    )
    db.flush()
    return len(job_ids)


def _revive(job: SemanticJob) -> None:
    """Законченное задание того же ключа возвращается в `pending` с новым поколением попыток."""
    job.status = SemanticJobStatus.pending.value
    job.cancel_reason = None
    job.claim_token = None
    job.retry_generation = job.retry_generation + 1
    job.attempts_in_generation = 0
    job.next_attempt_at = sa.func.now()
    job.last_error_class = None
    job.privacy_released_matches = None


def _job_subject(prepared: _Prepared, context_id: int, level: int | None) -> int:
    """Предмет задания: без уровня — корень родословной, с уровнем — контекст записи."""
    return context_id if level is not None else prepared.lineage.root_id


def enqueue_auto_split(
    db: Session, *, context_id: int, settings: Settings, level: int | None = None,
    revive: bool = False,
) -> int | None:
    """Ставит задание `auto_split`; `id` задания либо `None` — предмет неприменим или задание
    этого ключа уже есть. Без уровня задание ставится корню родословной `context_id`, с уровнем
    («Поправить») — самому `context_id`. Ключ — вход модели (спека §6).

    Выполненное задание того же ключа — обработанный вход: без `revive` оно не оживляется.
    Отменённое с причиной из `_REVIVABLE_CANCEL_REASONS` — необработанный вход: возвращается в
    `pending` всегда. `revive` — вернуть в `pending` любое законченное задание того же ключа
    («поправить» и «вернуть автоматику» дают тот же вход, что уже разбирали). Поставленный
    вызывающим замок контекста держится."""
    prepared = prepare_auto_split(db, context_id, level=level, settings=settings)
    if prepared is None:
        return None
    subject_id = _job_subject(prepared, context_id, level)
    fingerprint = Fingerprint(
        SemanticJobKind.auto_split, subject_id, None, None, prepared.rendered.request_hash
    )
    row = _job_row(
        fingerprint, prepared.rendered, unit_id=prepared.unit_id,
        prompt_version=VALUES_PROMPT_VERSION,
    )
    row["split_level"] = level
    created = db.execute(
        pg_insert(SemanticJob)
        .on_conflict_do_nothing(index_elements=_job_conflict_arbiter())
        .returning(SemanticJob.id),
        [row],
    ).scalars().all()
    if created:
        return created[0]
    existing = db.execute(
        sa.select(SemanticJob)
        .where(
            SemanticJob.kind == SemanticJobKind.auto_split.value,
            SemanticJob.context_id == subject_id,
            SemanticJob.family_id.is_(None),
            SemanticJob.schema_id.is_(None),
            SemanticJob.section_chain_id.is_(None),
            SemanticJob.request_hash == prepared.rendered.request_hash,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()
    if revive:
        existing.split_level = level
        if existing.status in _FINISHED_STATUSES:
            _revive(existing)
        db.flush()
        return existing.id
    if not _is_revivable(existing):
        return None
    existing.split_level = level
    _revive(existing)
    db.flush()
    return existing.id


def split_job_to_queue(
    db: Session, *, context_id: int, settings: Settings
) -> RenderedRequest | None:
    """Сводный запрос задания, которое `enqueue_auto_split` поставило бы контексту сейчас;
    `None` — предмет неприменим или задание этого ключа уже есть (в любом состоянии).
    Только читает: так первый прогон печатает то же, что поставит."""
    prepared = prepare_auto_split(db, context_id, level=None, settings=settings)
    if prepared is None:
        return None
    exists = db.execute(
        sa.select(
            sa.exists().where(
                SemanticJob.kind == SemanticJobKind.auto_split.value,
                SemanticJob.context_id == prepared.lineage.root_id,
                SemanticJob.family_id.is_(None),
                SemanticJob.schema_id.is_(None),
                SemanticJob.section_chain_id.is_(None),
                SemanticJob.request_hash == prepared.rendered.request_hash,
            )
        )
    ).scalar_one()
    return None if exists else prepared.rendered


def schedule_auto_split(db: Session, *, context_id: int, settings: Settings) -> None:
    """Вызывается `apply_values` после того, как контексту поставлен вариант и пересчитана
    подсказка: родословная контекста «к делению» и применима — ставит задание её корню; нет —
    открытые задания корня и самого контекста снимает. Часть, оставшаяся «к делению», ставит
    задание корню, а не себе (спека §5.2); `auto_split_context` вызывает её же сразу после записи
    деления без уровня, если какая-то часть осталась в конфликте."""
    lineage = lineage_of(db, context_id)
    if _applicable_scope(db, lineage) is None:
        for subject_id in dict.fromkeys((lineage.root_id, context_id)):
            cancel_live_auto_split_jobs(db, subject_id)
        return
    enqueue_auto_split(db, context_id=context_id, settings=settings)


# ---------------------------------------------------------------------------
#  Запись
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class AutoSplitOutcome:
    """`split` — родословная поделена, `action_id` — запись журнала; `resolved` — после слияния
    групп осталась одна, значения поставлены, делить не пришлось (у родословной из нескольких
    контекстов — слияние в корень, `action_id` — запись `merge_back`); `not_split` — ничего
    не записано, исход назван причиной: `no_rule` (правила хоть одной группы нет),
    `conflict_persists` (после слияния осталась одна группа, но ответ по ней — конфликт либо, у
    родословной из нескольких контекстов, неопределённый: подсказка остаётся, новое задание не
    ставится), `same_partition` (разбиение уже такое), `value_unresolved` (у родословной из
    нескольких контекстов ответ группы без значения каталога: `none` или `off_list`),
    `suspect_not_confirmed` (сверка не подтвердила склейку разделов: значения прежние, при
    причине запуска `suspect` подсказка снята и записана отметка); `input_changed` — вход
    изменился после вызова модели (`reason = input_changed`, задание закрыто, корню поставлено
    задание нынешнего ключа) либо предмет стал неприменим (`reason = not_applicable`);
    `lost_claim` — задание уже не наше. Три последних ничего не записали."""

    status: Literal["split", "resolved", "not_split", "input_changed", "lost_claim"]
    action_id: int | None
    reason: str | None


#: Ответ на запрос одной группы: `{ordinal: ValueItem}` по всем активным параметрам.
AskGroupValues = Callable[[RenderedRequest], Mapping[int, ValueAnswer]]

#: Вид результата пробы по одному главному параметру: `definite` — ответ разрешился в значение
#: каталога; `off_list` (значение не из списка закрытого параметра), `none` и `conflict` —
#: неопределённые (спека разбиения по разделам §5.5, шаг 2).
ProbeKind = Literal["definite", "off_list", "none", "conflict"]


def _probe_item(db: Session, parameter, item: ValueItem, context_id: int) -> ProbeKind:
    """Вид результата одного ответа тем же путём, что у записи (`apply_values`, шаг 2):
    `resolve_new_value` для `new`, `resolve_several` для `several`, список и диапазон параметра.
    Те же ошибки схемы ответа, что у записи."""
    if item.kind == "value":
        _listed_value_id(db, parameter_id=parameter.id, text=item.value or "")
        return "definite"
    if item.kind == "conflict":
        return "conflict"
    if item.kind == "none":
        return "none"
    if item.kind == "new":
        if not normalize_value(item.value or ""):
            raise _schema_error(
                "empty_value", f"ordinal {item.ordinal}: значение пусто после нормализации"
            )
        text = (item.value or "").strip()
    else:
        if not all(normalize_value(part) for part in item.values or ()):
            raise _schema_error(
                "empty_value", f"ordinal {item.ordinal}: значение пусто после нормализации"
            )
        text = assembled_text(item.combine or "all", item.values or ())
    if parameter.value_kind == ParameterValueKind.range.value:
        if item.kind == "new" and _range_value_id(db, parameter_id=parameter.id, text=text) is not None:
            return "definite"
        return "off_list"
    if item.kind == "new":
        resolved = resolve_new_value(db, parameter_id=parameter.id, text=text, context_id=context_id)
    else:
        resolved = resolve_several(
            db, parameter_id=parameter.id, combine=item.combine or "all",
            texts=item.values or (), context_id=context_id,
        )
    if resolved.action in ("none", "off_list"):
        return resolved.action
    return "definite"


def _probe_answers(
    db: Session, *, schema_id: int, context_id: int,
    answers: Mapping[str, Mapping[int, ValueAnswer]], main: Sequence[int],
) -> dict[str, dict[int, ProbeKind]]:
    """Пробное разрешение ответов (спека §5.5, шаг 2): ответ каждой группы по главным
    параметрам `main` разрешается тем же путём, что у записи, во вложенной точке сохранения,
    которая откатывается ВСЕГДА, чем бы проба ни кончилась. Проба даёт только вид результата;
    добавленные значения, записи журнала (`equated`, `composite`, `value_added`), события и
    повышение версии схемы после отката не остаются. Шаг записи разрешает ответ заново, один раз,
    с `context_id` итоговой части. `context_id` пробы — корень: он нужен лишь записям пробы.

    Raises:
        AnswerSchemaError: ответ не согласуется со схемой (значение не из списка, пустое после
            нормализации) — те же ошибки, что у записи, но до любой записи."""
    parameters = {
        row.ordinal: row
        for row in db.execute(
            sa.select(FamilyParameter.id, FamilyParameter.ordinal, FamilyParameter.value_kind)
            .where(FamilyParameter.schema_id == schema_id)
        ).all()
    }
    kinds: dict[str, dict[int, ProbeKind]] = {}
    savepoint = db.begin_nested()
    try:
        for key, given in answers.items():
            kinds[key] = {
                ordinal: _probe_item(db, parameters[ordinal], given[ordinal], context_id)
                for ordinal in main
            }
    finally:
        savepoint.rollback()
    return kinds


def _members_by_context(db: Session, lineage: Lineage) -> dict[int, frozenset[int]]:
    """Члены каждого контекста родословной."""
    members: dict[int, set[int]] = {context_id: set() for context_id in lineage.context_ids}
    for context_id, member_id in db.execute(
        sa.select(ContextMember.context_id, ContextMember.position_item_id).where(
            ContextMember.context_id.in_(list(lineage.context_ids))
        )
    ):
        members[context_id].add(member_id)
    return {context_id: frozenset(ids) for context_id, ids in members.items()}


def _protected_values(
    db: Session, lineage: Lineage, schema_id: int
) -> dict[int, frozenset[int]]:
    """Защищённые значения родословной (спека §7): `{context_id: ordinal главных}` — главные
    параметры, чья строка в контексте — составное значение «из путей», по которому `is_suspect`
    по путям этого контекста истинно (принятый ответ модели, подозреваемый в склейке разделов).
    Контексты без таких значений не входят. Отметка «сверка не подтвердила» защиту не снимает."""
    main = set(active_main_ordinals(db, schema_id))
    protected: dict[int, frozenset[int]] = {}
    for context_id in lineage.context_ids:
        ordinals = frozenset(suspect_values(db, context_id)) & main
        if ordinals:
            protected[context_id] = ordinals
    return protected


def _suspect_not_confirmed(
    protected: Mapping[int, frozenset[int]], members: Mapping[int, frozenset[int]],
    plan: SplitPlan, kinds: Sequence[Mapping[int, ProbeKind]],
) -> bool:
    """Сверка не подтвердила склейку (спека §7): хоть одна группа, в которой есть член контекста
    с защищённым значением по параметру `p`, ответила по `p` неопределённо. `kinds[i]` — виды
    результата пробы группы `i` плана."""
    return any(
        kinds[index][ordinal] != "definite"
        for context_id, ordinals in protected.items()
        for index, group in enumerate(plan.groups)
        if not members[context_id].isdisjoint(group.member_ids)
        for ordinal in ordinals
    )


def _dismiss_suspect_hints(db: Session, lineage: Lineage) -> None:
    """Неподтверждённая сверка при причине запуска `suspect`: у контекстов родословной с
    подсказкой `'path_suspect'` пишется отметка §3.3 и подсказка снимается. Значения, варианты,
    контексты и правила не меняются."""
    hinted = db.execute(
        sa.select(CatalogContext.id)
        .where(
            CatalogContext.id.in_(list(lineage.context_ids)),
            CatalogContext.variant_split_hint == "path_suspect",
        )
        .order_by(CatalogContext.id)
    ).scalars().all()
    for context_id in hinted:
        dismiss_suspect(db, context_id)
    if hinted:
        _clear_hint(db, hinted)


def _lock_catalog_then_bucket(db: Session, bucket_id: int) -> None:
    """Строка каталога корзины `FOR UPDATE`, затем сама корзина: порядок слияния в Review и
    `apply_values` (каталог -> корзина -> семья -> схема -> вариант -> контекст), встречный
    порядок дал бы взаимную блокировку."""
    catalog_position_id = db.execute(
        sa.select(ContextBucket.catalog_position_id).where(ContextBucket.id == bucket_id)
    ).scalar_one()
    db.execute(_lock_catalog_row_statement(catalog_position_id)).scalar_one()
    lock_buckets(db, [bucket_id], exclusive=True)


def _close_job(job: SemanticJob, status: SemanticJobStatus, cancel: SemanticCancelReason | None = None) -> None:
    job.status = status.value
    job.cancel_reason = cancel.value if cancel is not None else None
    job.claim_token = None


def _item_key(item: ValueItem) -> tuple:
    """Значение главного параметра в ответе: вид, нормализованный текст, части и их связка."""
    return (
        item.kind,
        normalize_value(item.value) if item.value is not None else None,
        tuple(sorted(normalize_value(v) for v in item.values)) if item.values else None,
        item.combine,
    )


def _from_path(item: ValueItem) -> ValueItem:
    """Значения группы выведены из путей: источник `path`; конфликт и «нет значения» —
    без источника."""
    if item.kind in ("value", "new", "several"):
        return replace(item, source="path")
    return item


def _answer_for(group_answers: Mapping[int, ValueItem], ordinals: Collection[int]) -> ValuesAnswer:
    return ValuesAnswer(items=tuple(_from_path(group_answers[o]) for o in sorted(ordinals)))


def _active_ordinals(db: Session, schema_id: int) -> set[int]:
    return set(
        db.execute(
            sa.select(FamilyParameter.ordinal).where(
                FamilyParameter.schema_id == schema_id, FamilyParameter.archived_at.is_(None)
            )
        ).scalars()
    )


def _inherit_family(db: Session, source_id: int, target_id: int) -> None:
    """Часть наследует решение исходного контекста: семью с происхождением и состояние, закрепление
    и запреты семей. Вызывается под замком исходного контекста (`_acquire_domain_locks`) и читает
    его запреты здесь же: деление, ждавшее замка у «Вернуть автоматику», видит запрет уже снятым
    и ничего не копирует (спека пересмотра §5.1, план 2)."""
    source = db.get(CatalogContext, source_id)
    target = db.get(CatalogContext, target_id)
    target.work_family_id = source.work_family_id
    target.family_source = source.family_source
    target.family_by = source.family_by
    target.family_at = source.family_at
    # Закрепление копируется вместе с семьёй (спека пересмотра семей §5.1).
    target.family_pinned_at = source.family_pinned_at
    target.family_pinned_by = source.family_pinned_by
    target.family_pin_reason = source.family_pin_reason
    target.family_pin_action_id = source.family_pin_action_id
    target.semantic_state = source.semantic_state
    db.flush()
    # Часть - подмножество содержимого исходного контекста, и возражение человека против семьи
    # к ней относится: запрет копируется с той же записью-владельцем, автором и временем.
    bans = db.execute(
        sa.select(ContextFamilyBan)
        .where(ContextFamilyBan.context_id == source_id)
        .order_by(ContextFamilyBan.family_id)
    ).scalars().all()
    for ban in bans:
        db.add(
            ContextFamilyBan(
                context_id=target_id, family_id=ban.family_id, created_by=ban.created_by,
                created_at=ban.created_at, action_id=ban.action_id,
            )
        )
        db.flush()
        record_event(
            db, event_type="context_family_ban_set", context_id=target_id,
            actor_id=ban.created_by,
            payload={"family_id": ban.family_id, "action_id": ban.action_id},
        )


def _add_rule(
    db: Session, *, bucket_id: int, predicate: RulePredicate, context_id: int,
    member_ids: Sequence[int],
) -> int:
    """Ещё одно правило той же части (слитая группа с другим заголовком) и перенос под него
    своих членов."""
    ordinal = (
        db.execute(
            sa.select(sa.func.max(ContextRoutingRule.ordinal)).where(
                ContextRoutingRule.bucket_id == bucket_id
            )
        ).scalar_one()
        or 0
    )
    rule = ContextRoutingRule(
        bucket_id=bucket_id, ordinal=ordinal + 1, predicate=predicate, context_id=context_id,
        created_by=None,
    )
    db.add(rule)
    db.flush()
    db.execute(
        sa.update(ContextMember)
        .where(ContextMember.position_item_id.in_(list(member_ids)))
        .values(context_id=context_id, routed_by=RoutedBy.rule.value, routing_rule_id=rule.id)
    )
    db.flush()
    return rule.id


def _apply_group_values(
    db: Session, *, context_id: int, schema_id: int, answer: ValuesAnswer, settings: Settings
) -> None:
    paths = load_values_material(db, [context_id])[context_id].paths
    outcome = apply_values(
        db, context_id=context_id, schema_id=schema_id, answer=answer,
        paths_hash=paths_hash_of(paths), guard=None, settings=settings, queue_auto_split=False,
        split_suspect=False,
    )
    if not outcome.applied:
        raise ValueError(
            f"значения группы не применены к контексту {context_id}: {outcome.unapplied_reason}"
        )


def _value_ids(db: Session, context_id: int) -> list[int]:
    return list(
        db.execute(
            sa.select(ContextParameterValue.value_id)
            .where(
                ContextParameterValue.context_id == context_id,
                ContextParameterValue.value_id.is_not(None),
            )
            .order_by(ContextParameterValue.parameter_id)
        ).scalars()
    )


def _requeue_after_input_changed(
    db: Session, context_id: int, settings: Settings, level: int | None = None
) -> None:
    """Задание отменено как устаревшее: если предмет всё ещё применим, в той же транзакции
    ставится одно новое задание нынешнего ключа (иначе работа теряется: ставит задание только
    `apply_values`). `context_id` — предмет задания (корень либо, с уровнем, контекст записи).
    Цикла нет: новое задание живёт, пока вход не изменится снова, и тогда его отменит уже его
    собственный захват. Ключ, вернувшийся к прежнему, оживляет это же задание."""
    enqueue_auto_split(db, context_id=context_id, settings=settings, level=level)


def _lock_lineage_actions(db: Session, lineage: Lineage) -> None:
    """Записи родословной `FOR NO KEY UPDATE` по возрастанию `id`, с перечитыванием: их
    `undone_at` перечитывается под замком раньше любой записи (решение порядка замков: строка
    каталога -> корзина -> домен -> записи журнала). Вызывающий уже держит каталог и корзину."""
    if not lineage.action_ids:
        return
    db.execute(
        sa.select(CatalogAutoAction)
        .where(CatalogAutoAction.id.in_(list(lineage.action_ids)))
        .order_by(CatalogAutoAction.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    ).scalars().all()


def lock_split_scope(db: Session, action_id: int) -> None:
    """Строка каталога и корзина записи `split` — раньше самой записи. Ручная отмена и
    «Поправить» берут их первыми, как переделение родословной, иначе встречный порядок (запись,
    затем каталог) замкнулся бы с ним в цикл. Запись читается без замка; нет записи или она не
    деление — ничего не берётся."""
    bucket_id = db.execute(
        sa.select(CatalogContext.bucket_id)
        .join(CatalogAutoAction, CatalogAutoAction.context_id == CatalogContext.id)
        .where(CatalogAutoAction.id == action_id, CatalogAutoAction.kind == "split")
    ).scalar_one_or_none()
    if bucket_id is not None:
        _lock_catalog_then_bucket(db, bucket_id)


@dataclass(frozen=True)
class _Entered:
    """Итог захвата замков и перечитывания: `outcome` — запись не нужна (исход готов), иначе
    задание, свежий план и то, что нужно записи."""

    outcome: AutoSplitOutcome | None
    job: SemanticJob | None = None
    prepared: _Prepared | None = None
    bucket_id: int | None = None
    schema_id: int | None = None
    family_id: int | None = None


def _closed(
    db: Session, job: SemanticJob, cancel: SemanticCancelReason, root_id: int, level: int | None,
    settings: Settings,
) -> _Entered:
    """Задание закрыто отменой: `input_changed` ставит корню задание нынешнего ключа,
    `not_applicable` — нет."""
    _close_job(job, SemanticJobStatus.cancelled, cancel)
    db.flush()
    if cancel == SemanticCancelReason.input_changed:
        _requeue_after_input_changed(db, root_id, settings, level)
    return _Entered(AutoSplitOutcome("input_changed", None, cancel.value))


def _enter(
    db: Session, *, root_id: int, level: int | None, guard: JobGuard, settings: Settings
) -> _Entered:
    """Замки и шаг 1 записи (спека §5.5, §5.4): строка каталога и корзина, домен корня, задание,
    записи родословной — в этом порядке; затем применимость, родословная, план и ключ
    перечитываются заново. Задание не наше — `lost_claim`; предмет неприменим — задание
    закрыто `not_applicable`; ключ другой — `input_changed`; ничего не пишется."""
    subject = db.execute(
        sa.select(
            CatalogContext.bucket_id,
            sa.func.coalesce(CatalogContext.pending_family_id, CatalogContext.work_family_id)
            .label("family_id"),
        ).where(CatalogContext.id == root_id)
    ).one()
    schema_id = db.execute(
        sa.select(FamilyParameterSchema.id).where(
            FamilyParameterSchema.family_id == subject.family_id,
            FamilyParameterSchema.status == SchemaStatus.frozen.value,
        )
    ).scalar_one_or_none()
    _lock_catalog_then_bucket(db, subject.bucket_id)
    if schema_id is None:
        job = db.execute(_lock_job_statement(guard.job_id)).scalar_one()
        if not _owns(job, guard):
            return _Entered(AutoSplitOutcome("lost_claim", None, None))
        return _closed(db, job, SemanticCancelReason.not_applicable, root_id, level, settings)

    locked = _acquire_domain_locks(
        db, context_id=root_id, schema_id=schema_id, job_id=guard.job_id
    )
    job = locked.job
    if not _owns(job, guard):  # type: ignore[arg-type]
        return _Entered(AutoSplitOutcome("lost_claim", None, None))
    if locked.stale or locked.context.pending_family_id is not None:
        return _closed(db, job, SemanticCancelReason.input_changed, root_id, level, settings)  # type: ignore[arg-type]
    if not _is_applicable(db, locked):
        return _closed(db, job, SemanticCancelReason.not_applicable, root_id, level, settings)  # type: ignore[arg-type]

    lineage = Lineage.single(root_id) if level is not None else lineage_of(db, root_id)
    _lock_lineage_actions(db, lineage)
    prepared = prepare_auto_split(db, root_id, level=level, settings=settings)
    if prepared is None or prepared.lineage.root_id != root_id:
        return _closed(db, job, SemanticCancelReason.not_applicable, root_id, level, settings)  # type: ignore[arg-type]
    if prepared.rendered.request_hash != guard.expected_request_hash:
        return _closed(db, job, SemanticCancelReason.input_changed, root_id, level, settings)  # type: ignore[arg-type]
    return _Entered(
        None, job=job, prepared=prepared, bucket_id=subject.bucket_id, schema_id=schema_id,  # type: ignore[arg-type]
        family_id=subject.family_id,
    )


def close_same_partition(
    db: Session, guard: JobGuard, *, settings: Settings | None = None
) -> AutoSplitOutcome:
    """Закрывает задание, у которого план совпал с нынешними частями родословной, без вызова
    модели (спека §5.3). Под теми же замками, что запись, совпадение перепроверяется: оно есть —
    задание выполнено, `not_split / same_partition`; уже нет — `input_changed` и задание
    нынешнего ключа. Ничего в домене не пишет. Коммит за вызывающим."""
    settings = settings if settings is not None else app_settings
    subject = db.execute(
        sa.select(SemanticJob.context_id, SemanticJob.split_level).where(
            SemanticJob.id == guard.job_id
        )
    ).one()
    entered = _enter(
        db, root_id=subject.context_id, level=subject.split_level, guard=guard, settings=settings
    )
    if entered.outcome is not None:
        return entered.outcome
    job = entered.job
    assert job is not None and entered.prepared is not None
    if entered.prepared.same_partition:
        _close_job(job, SemanticJobStatus.done)
        db.flush()
        return AutoSplitOutcome("not_split", None, "same_partition")
    return _closed(
        db, job, SemanticCancelReason.input_changed, subject.context_id, subject.split_level,
        settings,
    ).outcome  # type: ignore[return-value]


def _finish(db: Session, job: SemanticJob, reason: str) -> AutoSplitOutcome:
    """Ничего не записано: ключ задания обработан, задание выполнено, исход `not_split`."""
    _close_job(job, SemanticJobStatus.done)
    db.flush()
    return AutoSplitOutcome("not_split", None, reason)


def auto_split_context(
    db: Session, *, root_id: int, answers: Mapping[str, Mapping[int, ValueAnswer]],
    level: int | None, guard: JobGuard, settings: Settings | None = None,
) -> AutoSplitOutcome:
    """Применяет ответы модели по группам одной транзакцией; коммит за вызывающим (спека §5.5).
    После записи деления без уровня, если часть осталась в конфликте, корню ставится задание
    обычной постановкой (`schedule_auto_split`, спека §5.2); после «Поправить» (есть уровень) — нет.

    `root_id` — предмет задания: корень родословной, а с `level` («Поправить») — контекст
    записи; `answers[request_hash]` — ответ на запрос группы `{ordinal: ValueItem}` по всем
    активным параметрам. Под замками (каталог, корзина, домен корня, записи родословной) заново
    читаются применимость, родословная, план и ключ (`_enter`): запись идёт по нынешнему
    плану, а ответ каждой группы берётся по `request_hash` её запроса. Прежние записи
    родословной отменяются автоматикой после того, как новая запись написана, одним `UPDATE`.

    Raises:
        AnswerSchemaError: в ответе нет значения активного параметра — до любой записи.
    """
    settings = settings if settings is not None else app_settings
    entered = _enter(db, root_id=root_id, level=level, guard=guard, settings=settings)
    if entered.outcome is not None:
        return entered.outcome
    job, prepared = entered.job, entered.prepared
    bucket_id, schema_id, family_id = entered.bucket_id, entered.schema_id, entered.family_id
    assert job is not None and prepared is not None
    assert bucket_id is not None and schema_id is not None and family_id is not None
    plan, lineage = prepared.plan, prepared.lineage

    active = _active_ordinals(db, schema_id)
    by_group: list[Mapping[int, ValueAnswer]] = []
    for index, request in enumerate(prepared.requests):
        given = answers.get(request.request_hash)
        if given is None:
            raise ValueError(f"нет ответа на запрос группы {index}")
        missing = active - set(given)
        if missing:
            raise AnswerSchemaError(
                "bad_ordinal",
                f"в ответе по группе «{plan.groups[index].title}» нет параметров {sorted(missing)}",
            )
        by_group.append(given)

    # Пробное разрешение ответов (шаг 2): вид результата каждой группы по главным параметрам;
    # побочные записи пробы откатываются.
    main = sorted(active_main_ordinals(db, schema_id))
    kinds = _probe_answers(
        db, schema_id=schema_id, context_id=root_id,
        answers={
            request.request_hash: given for request, given in zip(prepared.requests, by_group, strict=True)
        },
        main=main,
    )
    group_kinds = [kinds[request.request_hash] for request in prepared.requests]

    # Группы с одинаковыми значениями главных параметров сливаются (первая остаётся первой).
    clusters: dict[tuple, list[int]] = {}
    for index in range(len(plan.groups)):
        key = tuple(_item_key(by_group[index][ordinal]) for ordinal in main)
        clusters.setdefault(key, []).append(index)
    merged = list(clusters.values())
    members = _members_by_context(db, lineage)
    several_contexts = len(lineage.context_ids) > 1

    # Защита принятых значений (спека §7), при любой причине запуска.
    protected = _protected_values(db, lineage, schema_id)
    if protected and _suspect_not_confirmed(protected, members, plan, group_kinds):
        if prepared.trigger == "suspect":
            _dismiss_suspect_hints(db, lineage)
        return _finish(db, job, "suspect_not_confirmed")

    if len(merged) == 1:
        if several_contexts:
            if any(group_kinds[0][ordinal] != "definite" for ordinal in main):
                return _finish(db, job, "conflict_persists")
            records = _lineage_records(db, lineage)
            action_id = _merge_back(
                db, root_id=root_id, family_id=family_id, schema_id=schema_id, plan=plan,
                records=records, answer=_answer_for(by_group[0], active), settings=settings,
            )
            job = db.execute(_lock_job_statement(guard.job_id)).scalar_one()
            _close_job(job, SemanticJobStatus.done)
            db.flush()
            return AutoSplitOutcome("resolved", action_id, None)
        _apply_group_values(
            db, context_id=root_id, schema_id=schema_id,
            answer=_answer_for(by_group[0], active), settings=settings,
        )
        if _in_path_conflict(db, [root_id], schema_id):
            # Одна группа с ответом «конфликт»: те же пути дали бы те же группы, повторное
            # задание было бы платным кругом.
            _set_hints(db, cleared=[], kept=[root_id])
            return _finish(db, job, "conflict_persists")
        _set_hints(db, cleared=[root_id], kept=[])
        _close_job(job, SemanticJobStatus.done)
        db.flush()
        return AutoSplitOutcome("resolved", None, None)

    if several_contexts:
        final = {
            frozenset(member for index in cluster for member in plan.groups[index].member_ids)
            for cluster in merged
        }
        if final == set(members.values()):
            return _finish(db, job, "same_partition")
        if any(
            group_kinds[index][ordinal] in ("off_list", "none")
            for cluster in merged for index in cluster for ordinal in main
        ):
            return _finish(db, job, "value_unresolved")

    records = _lineage_records(db, lineage)
    own_rule_ids = {rule_id for record in records for rule_id in record.payload.get("rule_ids", [])}
    rules = _choose_rules(
        db, bucket_id=bucket_id, plan=plan, merged=merged, own_rule_ids=own_rule_ids
    )
    if rules is None:
        logger.info("Родословная %s не делится: для группы нет правила маршрутизации", root_id)
        return _finish(db, job, "no_rule")

    # Очередь сверяется один раз, когда у каждой части уже есть семья и значения её группы:
    # сверка посреди деления увидела бы новую часть без семьи и поставила бы платное
    # предложение семьи тому, что семью уже наследует.
    with db.begin_nested(), deferred_reconcile(db):
        merged_away = _unwind_records(db, records)
        parts: list[tuple[int, list[int]]] = [(root_id, merged[0])]
        rule_ids: list[int] = []
        for cluster in merged[1:]:
            first = plan.groups[cluster[0]]
            result = split_context(
                db, context_id=root_id, position_item_ids=list(first.member_ids),
                rule=rules[cluster[0]], actor_id=None,
            )
            rule_ids.append(result.rule_id)
            _inherit_family(db, root_id, result.new_context_id)
            for extra in cluster[1:]:
                rule_ids.append(
                    _add_rule(
                        db, bucket_id=bucket_id, predicate=rules[extra],
                        context_id=result.new_context_id,
                        member_ids=plan.groups[extra].member_ids,
                    )
                )
            parts.append((result.new_context_id, cluster))
        for part_id, cluster in parts:
            _apply_group_values(
                db, context_id=part_id, schema_id=schema_id,
                answer=_answer_for(by_group[cluster[0]], active), settings=settings,
            )
        part_contexts = [part_id for part_id, _ in parts]
        conflicting = _in_path_conflict(db, part_contexts, schema_id)
        _set_hints(
            db, cleared=[p for p in part_contexts if p not in conflicting] + merged_away,
            kept=[p for p in part_contexts if p in conflicting],
        )
        groups = [
            {
                "context_id": part_id,
                "title": " + ".join(
                    plan.groups[index].title for index in cluster if plan.groups[index].title
                ),
                "value_ids": _value_ids(db, part_id),
                "members": sorted(
                    member_id for index in cluster for member_id in plan.groups[index].member_ids
                ),
            }
            for part_id, cluster in parts
        ]
        action_id = record_action(
            db, kind="split", family_id=family_id, context_id=root_id,
            payload={
                "level": plan.level, "groups": groups, "rule_ids": rule_ids,
                "level_basis": plan.basis, "replaces": sorted(record.id for record in records),
            },
        )
        _mark_undone_by_system(db, records, action_id)
    _cancel_part_suggestions(db, [part_id for part_id, _ in parts[1:]])
    job = db.execute(_lock_job_statement(guard.job_id)).scalar_one()
    _close_job(job, SemanticJobStatus.done)
    db.flush()
    if conflicting and level is None:
        # Часть, оставшаяся «к делению», ставит задание корню обычной постановкой (спека §5.2),
        # уже после закрытия этого задания: вход прежний — выполненное задание того же ключа не
        # оживает; список значений вырос (`new` другой группы) — ключ новый, и задание встаёт.
        # После «Поправить» (есть уровень) задание не ставится: уровень выбрал человек, а план от
        # ближайшего раздела перекроил бы его платным вызовом (решение плана 14).
        schedule_auto_split(db, context_id=root_id, settings=settings)
    return AutoSplitOutcome("split", action_id, None)


@dataclass(frozen=True)
class _Record:
    """Не отменённая запись родословной: снимок под замком, `id` по убыванию при обходе."""

    id: int
    context_id: int
    payload: dict


def _lineage_records(db: Session, lineage: Lineage) -> list[_Record]:
    """Записи родословной по убыванию `id` — порядок отмены: вложенные раньше охватывающих."""
    if not lineage.action_ids:
        return []
    rows = db.execute(
        sa.select(CatalogAutoAction.id, CatalogAutoAction.context_id, CatalogAutoAction.payload)
        .where(CatalogAutoAction.id.in_(list(lineage.action_ids)))
        .order_by(CatalogAutoAction.id.desc())
    ).all()
    return [_Record(row.id, row.context_id, copy.deepcopy(row.payload)) for row in rows]


def _unwind_records(db: Session, records: Sequence[_Record]) -> list[int]:
    """Прежние деления снимаются по убыванию `id` записи: части сливаются в контекст записи
    (`merge_contexts`, система), правила записи удаляются, их члены остаются на маршруте «по
    умолчанию». Возвращает контексты частей, ушедшие в архив при слиянии. Саму запись помечает
    `_mark_undone_by_system` — после того, как написана новая."""
    gone: list[int] = []
    for record in records:
        for part_id in part_ids(record.payload)[1:]:
            merge_contexts(
                db, source_context_id=part_id, target_context_id=record.context_id, actor_id=None
            )
            gone.append(part_id)
        rule_ids = list(record.payload.get("rule_ids", []))
        if rule_ids:
            db.execute(
                sa.update(ContextMember)
                .where(ContextMember.routing_rule_id.in_(rule_ids))
                .values(routed_by=RoutedBy.default.value, routing_rule_id=None)
            )
            db.execute(sa.delete(ContextRoutingRule).where(ContextRoutingRule.id.in_(rule_ids)))
        db.flush()
    return gone


def _mark_undone_by_system(db: Session, records: Sequence[_Record], new_action_id: int) -> None:
    """Отмена автоматикой одним `UPDATE` на запись: `undone_at`, `undone_by = NULL` и маркер в
    `payload.undo_decision` — CHECK журнала видит их в одной строке; новая запись к этому
    моменту уже есть (спека §5.5 шаг 8)."""
    now = datetime.now(UTC)
    decision = {"by": UNDO_BY_AUTO_RESPLIT, "action_id": new_action_id}
    for record in records:
        db.execute(
            sa.update(CatalogAutoAction)
            .where(CatalogAutoAction.id == record.id)
            .values(
                undone_at=now, undone_by=None,
                payload={**record.payload, "undo_decision": decision},
            )
        )
    db.flush()


def _merge_back(
    db: Session, *, root_id: int, family_id: int, schema_id: int, plan: SplitPlan,
    records: Sequence[_Record], answer: ValuesAnswer, settings: Settings,
) -> int:
    """Слияние родословной в корень (спека §5.5, шаги 4 и 8): деления нет, одна итоговая группа
    с определённым ответом по всем главным параметрам. Записи родословной отменяются по
    убыванию `id` (части сливаются в контексты записей, а значит, в корень), корню ставится
    значение группы, пишется запись `merge_back` (`replaces`, `value_ids`, `members`), и на неё
    ссылаются отменённые записи. Одна точка сохранения: исключение откатывает всё."""
    with db.begin_nested(), deferred_reconcile(db):
        merged_away = _unwind_records(db, records)
        _apply_group_values(
            db, context_id=root_id, schema_id=schema_id, answer=answer, settings=settings,
        )
        _set_hints(db, cleared=[root_id, *merged_away], kept=[])
        action_id = record_action(
            db, kind="merge_back", family_id=family_id, context_id=root_id,
            payload={
                "replaces": sorted(record.id for record in records),
                "value_ids": _value_ids(db, root_id),
                "members": sorted(
                    member_id for group in plan.groups for member_id in group.member_ids
                ),
            },
        )
        _mark_undone_by_system(db, records, action_id)
    return action_id


def _cancel_part_suggestions(db: Session, context_ids: Sequence[int]) -> None:
    """Новые части наследуют семью исходного контекста, решение уже принято: сверка очереди
    поставила бы им платное предложение семьи (применимость от семьи не зависит), и живые
    задания `family_suggestion` частей закрываются как неприменимые. Задания исходного
    контекста и чужих контекстов не трогаются."""
    job_ids = db.execute(
        sa.select(SemanticJob.id)
        .where(
            SemanticJob.kind == SemanticJobKind.family_suggestion.value,
            SemanticJob.context_id.in_(list(context_ids)),
            SemanticJob.status.in_(
                (SemanticJobStatus.pending.value, SemanticJobStatus.privacy_hold.value)
            ),
        )
        .order_by(SemanticJob.id)
        .with_for_update()
    ).scalars().all()
    if job_ids:
        db.execute(
            sa.update(SemanticJob)
            .where(SemanticJob.id.in_(job_ids))
            .values(
                status=SemanticJobStatus.cancelled.value,
                cancel_reason=SemanticCancelReason.not_applicable.value,
                claim_token=None,
            )
        )
        db.flush()


def _in_path_conflict(db: Session, context_ids: Sequence[int], schema_id: int) -> set[int]:
    """Контексты из `context_ids`, у которых хоть один главный параметр схемы остался со
    значением `path_conflict` (после применения ответа группы)."""
    main = list(active_main_ordinals(db, schema_id))
    if not main or not context_ids:
        return set()
    return set(
        db.execute(
            sa.select(ContextParameterValue.context_id)
            .join(FamilyParameter, FamilyParameter.id == ContextParameterValue.parameter_id)
            .where(
                ContextParameterValue.context_id.in_(list(context_ids)),
                ContextParameterValue.source == ValueSource.path_conflict.value,
                FamilyParameter.schema_id == schema_id,
                FamilyParameter.ordinal.in_(main),
            )
        ).scalars()
    )


def _set_hints(db: Session, *, cleared: Sequence[int], kept: Sequence[int]) -> None:
    """Подсказка «к делению» снимается с разрешённых частей и остаётся у тех, где конфликт
    путей сохранился."""
    if kept:
        db.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.id.in_(list(kept)))
            .values(variant_split_hint="path_conflict")
        )
    if cleared:
        _clear_hint(db, cleared)
    db.flush()
    db.expire_all()


def _clear_hint(db: Session, context_ids: Sequence[int]) -> None:
    db.execute(
        sa.update(CatalogContext)
        .where(CatalogContext.id.in_(list(context_ids)))
        .values(variant_split_hint=None)
    )
    db.flush()
    db.expire_all()


def _group_rules(
    db: Session, *, bucket_id: int, plan: SplitPlan, merged: list[list[int]],
    own_rule_ids: Collection[int] = (),
) -> dict[int, RulePredicate | None]:
    """Правило каждой группы частей (не первой кучи `merged[0]`: она остаётся в корне и правила
    не получает); `None` — правила у группы нет. Правила самой родословной (`own_rule_ids`) в
    «ранних» не учитываются: они снимаются записью. Один выбор и для записи (`_choose_rules`), и
    для печати разового разбора (`plan_rule_kinds`)."""
    earlier = [
        rule_predicate
        for rule_predicate in db.execute(
            sa.select(ContextRoutingRule.predicate)
            .where(
                ContextRoutingRule.bucket_id == bucket_id,
                ContextRoutingRule.id.not_in(list(own_rule_ids) or [-1]),
            )
            .order_by(ContextRoutingRule.ordinal)
        ).scalars()
    ]
    chains = {
        member_id: chapter_context(db, member_id)
        for group in plan.groups
        for member_id in group.member_ids
    }
    rules: dict[int, RulePredicate | None] = {}
    for cluster in merged[1:]:
        others = [plan.groups[i] for other in merged if other is not cluster for i in other]
        for index in cluster:
            rules[index] = choose_rule(
                plan.groups[index], others, chains, earlier, basis=plan.basis, level=plan.level,
            )
    return rules


def _choose_rules(
    db: Session, *, bucket_id: int, plan: SplitPlan, merged: list[list[int]],
    own_rule_ids: Collection[int] = (),
) -> dict[int, RulePredicate] | None:
    """Правило каждой группы частей (не первой кучи); `None` — хоть у одной его нет."""
    rules = _group_rules(
        db, bucket_id=bucket_id, plan=plan, merged=merged, own_rule_ids=own_rule_ids
    )
    if any(rule is None for rule in rules.values()):
        return None
    return rules  # type: ignore[return-value]


#: Вид «правила» первой группы в печати: она остаётся в корне, правила не получает.
ROOT_REMAINDER = "root"


def plan_rule_kinds(db: Session, prepared: _Prepared) -> tuple[str | None, ...]:
    """Вид правила маршрутизации каждой группы плана — тот, что выберет запись (`_group_rules`,
    каждая группа сама по себе: ответов модели, по которым группы сливаются, ещё нет).
    Первая группа остаётся в корне и правила не получает — вместо вида `ROOT_REMAINDER`; `None` —
    у группы правила нет. Только читает."""
    plan = prepared.plan
    bucket_id = db.execute(
        sa.select(CatalogContext.bucket_id).where(CatalogContext.id == prepared.lineage.root_id)
    ).scalar_one()
    own_rule_ids = {
        rule_id
        for record in _lineage_records(db, prepared.lineage)
        for rule_id in record.payload.get("rule_ids", [])
    }
    rules = _group_rules(
        db, bucket_id=bucket_id, plan=plan, merged=[[index] for index in range(len(plan.groups))],
        own_rule_ids=own_rule_ids,
    )
    return tuple(
        ROOT_REMAINDER if index == 0 else (rules[index]["kind"] if rules[index] else None)
        for index in range(len(plan.groups))
    )


# ---------------------------------------------------------------------------
#  Ветка воркера
# ---------------------------------------------------------------------------

def run_auto_split_job(
    db: Session, *, claim, prepared: _Prepared | None, ask: AskGroupValues,
    settings: Settings | None = None,
    finish: Callable[[Session, AutoSplitOutcome], None] | None = None,
) -> AutoSplitOutcome:
    """Выполняет захваченное задание: `prepared` — план, прочитанный воркером до захвата
    (`None` — предмет неприменим). Коммитит (модель вызывается вне транзакции), спрашивает
    запрос каждой группы через `ask`, записывает `auto_split_context` и коммитит; ответы
    ключуются `request_hash` запроса. План, совпавший с нынешними частями, закрывается без
    вызова `ask`. `finish` вызывается с исходом до коммита — в той же транзакции, что запись.
    Ошибки `ask` и схемные ошибки ответа идут наружу: транзакцию закрывает вызывающий."""
    settings = settings if settings is not None else app_settings
    job = db.execute(
        sa.select(SemanticJob.context_id, SemanticJob.split_level).where(
            SemanticJob.id == claim.job_id
        )
    ).one()
    guard = JobGuard(
        job_id=claim.job_id, claim_token=claim.claim_token,
        expected_request_hash=claim.rendered.request_hash,
    )
    db.commit()
    if prepared is None:
        outcome = _close_not_applicable(db, guard)
    elif prepared.same_partition:
        outcome = close_same_partition(db, guard, settings=settings)
    else:
        answers: dict[str, Mapping[int, ValueAnswer]] = {}
        for request in prepared.requests:
            if request.request_hash not in answers:
                answers[request.request_hash] = dict(ask(request))
        outcome = auto_split_context(
            db, root_id=job.context_id, answers=answers, level=job.split_level, guard=guard,
            settings=settings,
        )
    if finish is not None:
        finish(db, outcome)
    db.commit()
    return outcome


def close_auto_split_job(
    db: Session, guard: JobGuard,
    reason: SemanticCancelReason = SemanticCancelReason.not_applicable,
    *, settings: Settings | None = None,
) -> AutoSplitOutcome:
    """Закрывает своё задание отменой без записи в домен; чужое (`lost_claim`) не трогает.
    Отмена `input_changed` ставит новое задание, если контекст всё ещё применим
    (`_requeue_after_input_changed`, с уровнем отменённого задания); замки для этого берутся до
    строки задания, в порядке записи деления."""
    requeue = reason == SemanticCancelReason.input_changed
    if requeue:
        bucket_id = db.execute(
            sa.select(CatalogContext.bucket_id)
            .join(SemanticJob, SemanticJob.context_id == CatalogContext.id)
            .where(SemanticJob.id == guard.job_id)
        ).scalar_one()
        _lock_catalog_then_bucket(db, bucket_id)
    job = db.execute(_lock_job_statement(guard.job_id)).scalar_one()
    if not _owns(job, guard):
        return AutoSplitOutcome("lost_claim", None, None)
    _close_job(job, SemanticJobStatus.cancelled, reason)
    db.flush()
    if requeue:
        # Задание «Поправить» (есть уровень) ставится заново на тот же контекст с тем же уровнем.
        _requeue_after_input_changed(
            db, job.context_id, settings if settings is not None else app_settings,
            job.split_level,
        )
    return AutoSplitOutcome("input_changed", None, reason.value)


def _close_not_applicable(db: Session, guard: JobGuard) -> AutoSplitOutcome:
    return close_auto_split_job(db, guard)


# ---------------------------------------------------------------------------
#  Замок отмены и части записи
# ---------------------------------------------------------------------------

_part_ids = part_ids


def split_locks(
    db: Session, entries: Sequence[tuple[int, datetime, Sequence[int]]]
) -> dict[int, dict]:
    """Замки отмены нескольких записей одним набором запросов: `entries` — `(id записи,
    created_at, id частей)`. В ответе только записи с замком; значение — `{event_type,
    actor_email, at}`, у замка без события (ручной член, архивная часть) — с пустыми полями.

    Замок: у любой части после записи есть событие человека из `LOCK_EVENT_TYPES` (закрепление и
    ожидание семьи — только у частей, кроме корня записи), либо член
    части с `routed_by = 'manual'`, либо часть архивирована (спека §2.5)."""
    if not entries:
        return {}
    every_part = sorted({part for _id, _at, parts in entries for part in parts})
    earliest = min(created_at for _id, created_at, _parts in entries)
    events = db.execute(
        sa.select(
            SemanticEvent.context_id, SemanticEvent.event_type, SemanticEvent.created_at,
            User.email,
        )
        .join(User, User.id == SemanticEvent.actor_id)
        .where(
            SemanticEvent.context_id.in_(every_part),
            SemanticEvent.actor_id.is_not(None),
            SemanticEvent.event_type.in_(LOCK_EVENT_TYPES),
            SemanticEvent.created_at >= earliest,
        )
        .order_by(SemanticEvent.created_at, SemanticEvent.id)
    ).all()
    manual = set(
        db.execute(
            sa.select(ContextMember.context_id)
            .where(
                ContextMember.context_id.in_(every_part),
                ContextMember.routed_by == RoutedBy.manual.value,
            )
            .distinct()
        ).scalars()
    )
    archived = set(
        db.execute(
            sa.select(CatalogContext.id).where(
                CatalogContext.id.in_(every_part), CatalogContext.archived_at.is_not(None)
            )
        ).scalars()
    )
    locks: dict[int, dict] = {}
    for action_id, created_at, parts in entries:
        replaced = list(parts)[1:]
        found = next(
            (
                event for event in events
                if event.created_at >= created_at
                and event.context_id in (replaced if event.event_type in _REPLACED_PARTS_ONLY else parts)
            ),
            None,
        )
        if found is not None:
            locks[action_id] = {
                "event_type": found.event_type, "actor_email": found.email,
                "at": found.created_at.isoformat(),
            }
        elif manual.intersection(parts) or archived.intersection(parts):
            locks[action_id] = {"event_type": None, "actor_email": None, "at": None}
    return locks


def _action(db: Session, action_id: int) -> CatalogAutoAction:
    row = db.get(CatalogAutoAction, action_id)
    if row is None or row.kind != "split":
        raise ValueError(f"запись {action_id} не является делением")
    return row


def split_lock(db: Session, action_id: int) -> dict | None:
    """Замок отмены записи `split` (см. `split_locks`); `None` — отмена доступна."""
    row = _action(db, action_id)
    return split_locks(db, [(row.id, row.created_at, _part_ids(row.payload))]).get(row.id)


def split_parts(db: Session, payload: Mapping) -> list[dict]:
    """Части записи с нынешними числами: сколько членов в каждой сейчас и сколько станет у
    неё после отмены (все нынешние члены уходят в исходный контекст)."""
    groups = payload.get("groups", [])
    counts = dict(
        db.execute(
            sa.select(ContextMember.context_id, sa.func.count())
            .where(ContextMember.context_id.in_(_part_ids(payload)))
            .group_by(ContextMember.context_id)
        ).all()
    )
    total = sum(counts.values())
    return [
        {
            "context_id": group["context_id"],
            "title": group["title"],
            "members_now": counts.get(group["context_id"], 0),
            "members_after": total if index == 0 else 0,
        }
        for index, group in enumerate(groups)
    ]


def can_queue_after_undo(db: Session, action_id: int) -> bool:
    """Сможет ли исходный контекст записи принять новое задание после отмены: не архивирован,
    есть семья без ожидания и действующая схема, пути членов вычислимы."""
    row = _action(db, action_id)
    context = db.execute(
        sa.select(
            CatalogContext.archived_at, CatalogContext.work_family_id,
            CatalogContext.pending_family_id,
        ).where(CatalogContext.id == row.context_id)
    ).one()
    if (
        context.archived_at is not None
        or context.work_family_id is None
        or context.pending_family_id is not None
    ):
        return False
    has_schema = db.execute(
        sa.select(
            sa.exists().where(
                FamilyParameterSchema.family_id == context.work_family_id,
                FamilyParameterSchema.status == SchemaStatus.frozen.value,
            )
        )
    ).scalar_one()
    if not has_schema:
        return False
    try:
        for part_id in _part_ids(row.payload):
            load_member_paths(db, part_id)
    except RoutingError:
        return False
    return True


def resplit_has_groups(db: Session, action_id: int, level: int) -> bool:
    """Дал бы заданный уровень группы по нынешним членам всех частей записи."""
    row = _action(db, action_id)
    paths: dict[int, tuple[str, ...]] = {}
    for part_id in _part_ids(row.payload):
        paths.update(load_member_paths(db, part_id))
    return plan_groups(paths, level=level, basis="root") is not None


# ---------------------------------------------------------------------------
#  Отмена
# ---------------------------------------------------------------------------

class SplitUndoLocked(Exception):
    """Отмена недоступна: части правили вручную после деления."""

    def __init__(self, locked_by: dict) -> None:
        super().__init__("части правили вручную после деления")
        self.locked_by = locked_by


class SplitUndoNotApplicable(Exception):
    """Запись устарела: семьи или схемы контекста уже нет."""


def undo_split(
    db: Session, action_id: int, *, user_id: int, block: bool = True,
    settings: Settings | None = None,
) -> None:
    """Отменяет автоделение: нынешние члены всех частей сливаются в исходный контекст, снимаются
    только правила записи, контексту возвращается «конфликт путей» (значения главных
    параметров `path_conflict`, вариант по правилам вариантов, подсказка «к делению»), открытые
    задания автоделения снимаются. `block` ставит пометку «автоделение не трогает» от имени
    `user_id`; «поправить» её не ставит. Запись помечает отменённой вызывающий.

    Строка каталога и корзина берутся `FOR UPDATE` раньше проверки замка: ручной перенос не проскочит между
    проверкой и слиянием. Коммит за вызывающим; отказ откатывает вызывающий.

    Raises:
        SplitUndoLocked: замок отмены (`split_lock`).
        SplitUndoNotApplicable: у контекста нет семьи или действующей схемы.
    """
    settings = settings if settings is not None else app_settings
    row = _action(db, action_id)
    original_id = row.context_id
    bucket_id = db.execute(
        sa.select(CatalogContext.bucket_id).where(CatalogContext.id == original_id)
    ).scalar_one()
    _lock_catalog_then_bucket(db, bucket_id)
    locked_by = split_lock(db, action_id)
    if locked_by is not None:
        raise SplitUndoLocked(locked_by)

    family_id = db.execute(
        sa.select(CatalogContext.work_family_id).where(CatalogContext.id == original_id)
    ).scalar_one()
    schema_id = (
        db.execute(
            sa.select(FamilyParameterSchema.id).where(
                FamilyParameterSchema.family_id == family_id,
                FamilyParameterSchema.status == SchemaStatus.frozen.value,
            )
        ).scalar_one_or_none()
        if family_id is not None
        else None
    )
    if schema_id is None:
        raise SplitUndoNotApplicable(f"у контекста {original_id} нет семьи или действующей схемы")

    rule_ids = list(row.payload.get("rule_ids", []))
    for part_id in _part_ids(row.payload)[1:]:
        merge_contexts(
            db, source_context_id=part_id, target_context_id=original_id, actor_id=user_id
        )
    # Члены, шедшие по правилам записи, остаются без правила: маршрут «по умолчанию».
    db.execute(
        sa.update(ContextMember)
        .where(ContextMember.routing_rule_id.in_(rule_ids))
        .values(routed_by=RoutedBy.default.value, routing_rule_id=None)
    )
    db.execute(sa.delete(ContextRoutingRule).where(ContextRoutingRule.id.in_(rule_ids)))
    db.flush()

    if block:
        db.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.id == original_id)
            .values(auto_split_blocked_at=datetime.now(UTC), auto_split_blocked_by=user_id)
        )
        db.flush()
    cancel_live_auto_split_jobs(db, original_id)

    main = sorted(active_main_ordinals(db, schema_id))
    paths = load_values_material(db, [original_id])[original_id].paths
    outcome = apply_values(
        db, context_id=original_id, schema_id=schema_id,
        answer=ValuesAnswer(items=tuple(ValueItem(o, "conflict", None, None) for o in main)),
        requested_ordinals=tuple(main), paths_hash=paths_hash_of(paths), guard=None,
        settings=settings, queue_auto_split=False, split_suspect=False,
    )
    if not outcome.applied:
        raise SplitUndoNotApplicable(
            f"значения контекста {original_id} не применены: {outcome.unapplied_reason}"
        )
    db.execute(
        sa.update(CatalogContext)
        .where(CatalogContext.id == original_id, CatalogContext.work_variant_id.is_not(None))
        .values(variant_split_hint="path_conflict")
    )
    db.flush()
    db.expire_all()
