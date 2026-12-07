"""Закрепление назначения семьи контексту (спека пересмотра семей §2.1).

Закрепление относится к текущему назначению, а не к семье: пока у контекста есть закреплённая
семья, автоматика её не меняет. Здесь — правило закрепления по способу назначения (`pin_for`),
постановка и снятие (`set_pin`, `clear_pin`, «Закрепить» / «Открепить»), чтение и снятие запретов.
Модули `family_change` и `work_families` импортируют этот модуль, поэтому их имена берутся
внутри функций.
"""
from __future__ import annotations

from collections.abc import Collection
from datetime import UTC, datetime
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import Settings
from models import (
    CatalogContext,
    ContextFamilyBan,
    FamilySource,
    FamilySuggestion,
    SuggestionDecision,
    WorkFamily,
)
from services.semantic_events import record_event

PinReason = Literal["manual", "family_created", "undo", "button", "migration"]

#: Код отказа «Закрепить» у контекста без семьи.
REFUSE_PIN_NO_FAMILY = "pin_no_family"
#: Код отказа «Снять запрет», когда запрета нет.
REFUSE_BAN_NOT_FOUND = "family_ban_not_found"


def _now() -> datetime:
    return datetime.now(UTC)


def pin_for(
    source: FamilySource | str,
    decision: SuggestionDecision | str | None,
    pending_pin_action_id: int | None,
) -> tuple[PinReason, int | None] | None:
    """Закрепление по способу, которым семья стала текущей (спека §5.1): `manual` — закрепляет
    (`undo` с записью журнала, если ожидание поставила отмена); `suggestion` с решением
    `family_created` — закрепляет; «принять» и автоматика — нет. `None` — не закрепляется."""
    source = FamilySource(source)
    if source == FamilySource.manual:
        if pending_pin_action_id is not None:
            return "undo", pending_pin_action_id
        return "manual", None
    decision_value = decision.value if isinstance(decision, SuggestionDecision) else decision
    if (
        source == FamilySource.suggestion
        and decision_value == SuggestionDecision.family_created.value
    ):
        return "family_created", None
    return None


def set_pin(
    db: Session,
    context: CatalogContext,
    *,
    reason: PinReason,
    actor_id: int | None,
    action_id: int | None = None,
) -> None:
    """Ставит закрепление текущему назначению (прежнее заменяется). `commit` — за вызывающим."""
    context.family_pinned_at = _now()
    context.family_pinned_by = None if reason == "migration" else actor_id
    context.family_pin_reason = reason
    context.family_pin_action_id = action_id if reason == "undo" else None
    db.flush()


def pin_on_become_current(
    db: Session,
    context: CatalogContext,
    *,
    source: FamilySource | str,
    decision: SuggestionDecision | str | None,
    pending_pin_action_id: int | None,
    actor_id: int | None,
) -> None:
    """Семья только что стала текущей (под блокировками вызывающего): прежнее закрепление снято,
    новое — по `pin_for`. Ручное назначение снимает и запрет на эту семью."""
    clear_pin(db, context)
    found = pin_for(source, decision, pending_pin_action_id)
    if found is not None:
        reason, action_id = found
        set_pin(db, context, reason=reason, actor_id=actor_id, action_id=action_id)
    if FamilySource(source) == FamilySource.manual and context.work_family_id is not None:
        _delete_ban(db, context.id, context.work_family_id, actor_id=actor_id)


def suggestion_decision(db: Session, suggestion_id: int | None) -> str | None:
    """Решение предложения (для `pin_for`); `None` — нет предложения или решения."""
    if suggestion_id is None:
        return None
    return db.execute(
        sa.select(FamilySuggestion.decision).where(FamilySuggestion.id == suggestion_id)
    ).scalar_one_or_none()


def clear_pin(db: Session, context: CatalogContext) -> None:
    """Обнуляет четыре столбца закрепления контекста.

    Вызывать там же, где `work_family_id := NULL`: закрепление без семьи нарушает
    `CK_CONTEXT_FAMILY_PIN`. Запись в базу и `commit` — за вызывающим; `db` нужен только для
    единообразия с соседними `clear_*` и ради будущих правил, которым понадобится сессия.
    """
    context.family_pinned_at = None
    context.family_pinned_by = None
    context.family_pin_reason = None
    context.family_pin_action_id = None


def banned_families(
    db: Session, context_ids: Collection[int]
) -> dict[int, dict[int, datetime]]:
    """Запреты набора контекстов одним запросом: `{context_id: {family_id: created_at}}`.
    Контекста без запретов в результате нет."""
    ids = list(dict.fromkeys(context_ids))
    if not ids:
        return {}
    result: dict[int, dict[int, datetime]] = {}
    for context_id, family_id, created_at in db.execute(
        sa.select(
            ContextFamilyBan.context_id, ContextFamilyBan.family_id, ContextFamilyBan.created_at
        ).where(ContextFamilyBan.context_id.in_(ids))
    ):
        result.setdefault(context_id, {})[family_id] = created_at
    return result


def _delete_ban(
    db: Session, context_id: int, family_id: int | None, *, actor_id: int | None,
    only_action_id: int | None = None,
) -> bool:
    """Удаляет запрет и пишет событие; блокировок не берёт. `only_action_id` - снять, только если
    запрет поставила эта запись журнала: тогда запрет ищется по (контекст, запись) без условия на
    семью, потому что слияние семей переносит строку запрета на другую семью, сохраняя запись."""
    stmt = sa.select(ContextFamilyBan).where(ContextFamilyBan.context_id == context_id)
    if only_action_id is None:
        stmt = stmt.where(ContextFamilyBan.family_id == family_id)
    else:
        stmt = stmt.where(ContextFamilyBan.action_id == only_action_id)
    ban = db.execute(stmt.with_for_update()).scalar_one_or_none()
    if ban is None:
        return False
    action_id = ban.action_id
    removed_family_id = ban.family_id
    db.delete(ban)
    db.flush()
    record_event(
        db, event_type="context_family_ban_removed", context_id=context_id, actor_id=actor_id,
        payload={"family_id": removed_family_id, "action_id": action_id},
    )
    return True


def _lock(db: Session, context_id: int, family_ids: Collection[int] = ()) -> CatalogContext:
    """Блокировки как у смены семьи (`acquire_family_locks`) и контекст из базы."""
    from services.family_change import FamilyLockMismatch, acquire_family_locks
    from services.work_families import REFUSE_CONTEXT_NOT_FOUND, WorkFamilyError

    items = [(context_id, family_id) for family_id in family_ids] or [(context_id, None)]
    unstable = acquire_family_locks(db, items, release_on_failure=True)
    if unstable:
        raise FamilyLockMismatch(sorted(unstable))
    context = db.execute(
        sa.select(CatalogContext)
        .where(CatalogContext.id == context_id)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )
    return context


def lock_context(db: Session, context_id: int, family_ids: Collection[int] = ()) -> CatalogContext:
    """Блокировки как у смены семьи и контекст из базы (для «Журнала ИИ»)."""
    return _lock(db, context_id, family_ids)


def set_ban(db: Session, context_id: int, family_id: int, *, actor_id: int, action_id: int) -> None:
    """Ставит запрет семьи контексту отменой записи журнала `action_id` и пишет событие; запрет
    уже есть - им теперь владеет эта запись. Блокировок не берёт."""
    ban = db.execute(
        sa.select(ContextFamilyBan)
        .where(ContextFamilyBan.context_id == context_id, ContextFamilyBan.family_id == family_id)
        .with_for_update()
    ).scalar_one_or_none()
    if ban is None:
        db.add(
            ContextFamilyBan(
                context_id=context_id, family_id=family_id, created_by=actor_id,
                action_id=action_id,
            )
        )
    else:
        ban.action_id = action_id
    db.flush()
    record_event(
        db, event_type="context_family_ban_set", context_id=context_id, actor_id=actor_id,
        payload={"family_id": family_id, "action_id": action_id},
    )


def remove_ban(
    db: Session, *, context_id: int, family_id: int, actor_id: int,
    only_action_id: int | None = None,
) -> bool:
    """«Снять запрет» (спека §5.4). `False` - запрета нет (или его поставила другая запись
    журнала, а не `only_action_id`)."""
    _lock(db, context_id)
    return _delete_ban(
        db, context_id, family_id, actor_id=actor_id, only_action_id=only_action_id
    )


def remove_bans_of_action(
    db: Session, action_id: int, *, actor_id: int, extra_context_ids: Collection[int] = ()
) -> int:
    """«Вернуть автоматику» записи журнала: снимает все запреты с этим `action_id` (спека §5.4) -
    у контекста записи и у частей его деления, получивших копию. Запрет той же семьи, которым
    после `set_ban` владеет другая запись, не трогается. Возвращает число снятых запретов.

    Контексты запретов берутся одним `acquire_family_locks` по возрастанию `id`; после захвата
    набор перечитывается: деление, закоммитившее новую часть до наших замков, добавило запрет,
    которого первое чтение не видело. Новые контексты берутся следующим вызовом, и так до тех
    пор, пока набор не перестанет расти (он конечен: деление взятого контекста ждёт снятия).
    Удаляет только устоявшийся набор. `extra_context_ids` (контекст записи) берутся в тот же первый
    захват, чтобы порядок «семьи -> контексты по возрастанию id» не нарушался."""
    from services.family_change import FamilyLockMismatch, acquire_family_locks

    locked: set[int] = set()
    extra = set(extra_context_ids)
    while True:
        found = set(
            db.execute(
                sa.select(ContextFamilyBan.context_id).where(ContextFamilyBan.action_id == action_id)
            ).scalars()
        )
        fresh = sorted((found | extra) - locked)
        if not fresh:
            break
        unstable = acquire_family_locks(
            db, [(context_id, None) for context_id in fresh], release_on_failure=True
        )
        if unstable:
            raise FamilyLockMismatch(sorted(unstable))
        locked |= set(fresh)
        extra = set()
    removed = 0
    for context_id in sorted(locked):
        # Семья не нужна: запрет ищется по (контекст, запись).
        if _delete_ban(db, context_id, None, actor_id=actor_id, only_action_id=action_id):
            removed += 1
    return removed


def pin_context(db: Session, *, context_id: int, actor_id: int) -> CatalogContext:
    """«Закрепить» (спека §5.2): закрепляет текущее назначение причиной `button` и снимает
    автоматическое ожидание смены (ожидание человека не трогает). Уже закреплено - без изменений.

    Raises:
        WorkFamilyError: `pin_no_family` - у контекста нет семьи; контекст не найден."""
    from services.family_change import PendingState, clear_pending
    from services.semantic_reconcile import reconcile_or_defer
    from services.work_families import WorkFamilyError

    context = _lock(db, context_id)
    if context.work_family_id is None:
        raise WorkFamilyError(
            REFUSE_PIN_NO_FAMILY, f"у контекста {context_id} нет семьи: закреплять нечего",
            context_id=context_id,
        )
    if context.family_pinned_at is not None:
        return context
    set_pin(db, context, reason="button", actor_id=actor_id)
    pending = PendingState.of(context)
    if pending is not None and pending.source == FamilySource.auto_suggestion.value:
        clear_pending(db, context, outcome="cancelled", actor_id=actor_id)
        reconcile_or_defer(db, [context_id])
    record_event(
        db, event_type="context_family_pinned", context_id=context_id, actor_id=actor_id,
        payload={
            "pinned": True, "reason": "button", "family_id": context.work_family_id,
            "action_id": None,
        },
    )
    return context


def unpin_context(
    db: Session, *, context_id: int, actor_id: int, settings: Settings
) -> CatalogContext:
    """«Открепить» (спека §5.2): снимает закрепление и в той же транзакции применяет правило
    публикации к текущему точному опубликованному ответу контекста - если ИИ уверенно предлагал
    другую семью, она назначается сразу (или ставится ожидание).

    Raises:
        WorkFamilyError: контекст не найден."""
    from services.family_change import apply_rules_to_current_answer, thresholds_from

    def current_answer():
        return db.execute(
            sa.select(FamilySuggestion.id, FamilySuggestion.family_id)
            .where(
                FamilySuggestion.context_id == context_id,
                FamilySuggestion.is_published.is_(True),
                FamilySuggestion.decision.is_(None),
                FamilySuggestion.family_id.is_not(None),
            )
            .order_by(FamilySuggestion.id.desc())
            .limit(1)
        ).one_or_none()

    # Семью ответа надо знать, чтобы взять её замок раньше контекста; сам ответ для правила
    # выбирается заново под замками, иначе его могли сменить между чтением и замком.
    guess = current_answer()
    context = _lock(db, context_id, [guess.family_id] if guess is not None else ())
    answer = current_answer()
    if answer is not None and (guess is None or answer.family_id != guess.family_id):
        from services.family_change import FamilyLockMismatch

        raise FamilyLockMismatch([context_id])
    if context.work_family_id is None or context.family_pinned_at is None:
        return context
    reason = context.family_pin_reason
    family_id = context.work_family_id
    clear_pin(db, context)
    db.flush()
    record_event(
        db, event_type="context_family_pinned", context_id=context_id, actor_id=actor_id,
        payload={"pinned": False, "reason": reason, "family_id": family_id, "action_id": None},
    )
    if answer is not None:
        apply_rules_to_current_answer(db, answer.id, thresholds_from(settings))
    return context


def context_bans(db: Session, context_id: int) -> list[dict[str, object]]:
    """Запреты контекста для карточки: семья с названием, когда и какая запись журнала."""
    rows = db.execute(
        sa.select(
            ContextFamilyBan.family_id, WorkFamily.title, ContextFamilyBan.created_at,
            ContextFamilyBan.action_id,
        )
        .join(WorkFamily, WorkFamily.id == ContextFamilyBan.family_id)
        .where(ContextFamilyBan.context_id == context_id)
        .order_by(ContextFamilyBan.created_at, ContextFamilyBan.family_id)
    ).all()
    return [
        {
            "family_id": row.family_id, "family_title": row.title, "created_at": row.created_at,
            "action_id": row.action_id,
        }
        for row in rows
    ]


def move_bans(db: Session, source_family_id: int, target_family_id: int) -> None:
    """Слияние семей: запреты источника переходят на цель; где на цели запрет уже есть, строка
    источника удаляется."""
    db.execute(
        sa.delete(ContextFamilyBan).where(
            ContextFamilyBan.family_id == source_family_id,
            ContextFamilyBan.context_id.in_(
                sa.select(ContextFamilyBan.context_id).where(
                    ContextFamilyBan.family_id == target_family_id
                )
            ),
        )
    )
    db.execute(
        sa.update(ContextFamilyBan)
        .where(ContextFamilyBan.family_id == source_family_id)
        .values(family_id=target_family_id)
    )
    db.flush()
