"""CRUD справочников: классы объектов, объекты, подрядчики (AGENTS.md §4, §7).

Три сущности, без которых нельзя завести договор. Роутер
(`routers/references.py`) остаётся тонким и делегирует сюда.

**Права (решение фазы 5 §6.2, согласовано с пользователем):** чтение — любому
аутентифицированному, изменение — только `admin`. Проверка живёт в роутере
зависимостью `require_admin`; здесь только домен.

**Удаление отказывается, а не каскадит.** У `contracts.object_id`,
`contracts.contractor_id` и `proposals.contractor_id` FK объявлены без каскада —
БД и сама не пустит. Но 500 из `IntegrityError` не объясняет человеку, что
произошло, поэтому зависимости проверяются заранее и отказ приходит как 409 с
числом мешающих записей. Класс объектов — свойство ОБЪЕКТА (спека «Класс —
свойство объекта»): `objects.rate_class_id` объявлен `ON DELETE RESTRICT`, класс,
заданный хоть одному объекту, не удаляется (§3.7).

**Порядок замков: договор → объект → класс** (§3.1). `lock_object` и
`hold_rate_class` ниже — единственные способы взять объект и класс под назначение.
"""
from __future__ import annotations

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from crud.common import (
    DomainError,
    clamp_page,
    iso,
    paginated,
    require_text,
    rollback_on_domain_error,
    translating_integrity,
)
from models import (
    Contract,
    Contractor,
    ObjectImage,
    ObjectModel,
    OfferPackage,
    Proposal,
    RateClass,
    RateStandard,
    Tender,
    WorkType,
)
from utils import canonicalize_inn

log = logging.getLogger(__name__)

_UNIQUE_MESSAGES = {
    "uq_rate_classes_title": "Класс объектов с таким названием уже есть.",
    "uq_work_types_title_ci": "Вид работ с таким названием уже есть.",
    "uq_objects_title": "Объект с таким названием уже есть.",
    "uq_contractors_inn": "Подрядчик с таким БИН/ИНН уже есть.",
}

#: Sentinel «поле не передано» — отличает PATCH без поля от PATCH с null.
UNSET = object()

#: Коды отказов инварианта «у объекта с договором или тендером есть класс» (спека §3.1).
OBJECT_CLASS_REQUIRED = "object_class_required"
OBJECT_CLASS_CONFLICT = "object_class_conflict"
OBJECT_CLASS_IN_USE = "object_class_in_use"
RATE_CLASS_IN_USE = "rate_class_in_use"

_OBJECT_CLASS_FKEY = "objects_rate_class_id_fkey"


def _count_of(column, parent_id_column) -> sa.ScalarSelect:
    """Коррелированный подзапрос «сколько строк ссылается на эту запись».

    Считается в том же SELECT, что и сама запись: иначе список из 50 объектов
    давал бы 50 дозапросов на счётчик договоров.

    Корреляция автоматическая: во внешнем SELECT таблица-родитель уже есть, и
    SQLAlchemy убирает её из FROM подзапроса, оставляя таблицу-потомка.
    """
    return sa.select(sa.func.count()).where(column == parent_id_column).scalar_subquery()


# ---------------------------------------------------------------------------
#  Замки класса объекта (спека «Класс — свойство объекта» §3.1, §3.7)
# ---------------------------------------------------------------------------

def lock_object(db: Session, object_id: int) -> ObjectModel:
    """Объект `FOR UPDATE` с перечитыванием: identity map отдал бы строку, загруженную
    ДО замка, и «есть ли у объекта класс» решалось бы по устаревшему.

    Берут все команды, которые могут оставить договор или тендер на объекте без класса.
    Порядок замков — договор → объект → класс, ни одна команда не берёт их в обратном."""
    obj = db.execute(
        sa.select(ObjectModel).where(ObjectModel.id == object_id)
        .with_for_update().execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if obj is None:
        raise DomainError(404, f"Объект {object_id} не найден.")
    return obj


def hold_rate_class(db: Session, rate_class_id: int) -> RateClass:
    """Класс `FOR KEY SHARE`: держит строку до коммита назначающей команды.

    `read=True, key_share=True` — это именно `FOR KEY SHARE`: совместим сам с собой
    (назначения одного класса разным объектам друг друга не ждут), несовместим с
    `FOR UPDATE` удаления класса. Одно `key_share=True` дало бы `FOR NO KEY UPDATE`,
    несовместимый сам с собой (`docs/pitfalls/db.md`)."""
    rc = db.execute(
        sa.select(RateClass).where(RateClass.id == rate_class_id)
        .with_for_update(read=True, key_share=True).execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if rc is None:
        raise DomainError(404, f"Класс объектов {rate_class_id} не найден.")
    return rc


def object_class_required_error(obj: ObjectModel) -> DomainError:
    """Отказ «у объекта нет класса» при создании договора или тендера (спека §3.1)."""
    return DomainError(
        409, f"У объекта «{obj.title}» не задан класс — задайте его.", code=OBJECT_CLASS_REQUIRED
    )


def assign_object_class(db: Session, obj: ObjectModel, object_rate_class_id: int | None) -> None:
    """Правила поля `object_rate_class_id` при создании договора и тендера (спека §3.2).

    `obj` уже взят `lock_object`. Класса нет и поле есть — `hold_rate_class` (404 для
    несуществующего) и присвоение; класса нет и поля нет — `object_class_required`;
    класс есть и поле совпадает — ничего; расходится — `object_class_conflict`.
    Откат при отказе — на вызывающем."""
    if obj.rate_class_id is None:
        if object_rate_class_id is None:
            raise object_class_required_error(obj)
        hold_rate_class(db, object_rate_class_id)
        obj.rate_class_id = object_rate_class_id
        return
    if object_rate_class_id is not None and object_rate_class_id != obj.rate_class_id:
        current = db.get(RateClass, obj.rate_class_id)
        raise DomainError(
            409,
            f"Класс объекта «{obj.title}» уже задан: «{current.title}». Обновите форму.",
            code=OBJECT_CLASS_CONFLICT,
        )


@contextmanager
def translating_class_fk(db: Session, rate_class_id: int | None) -> Iterator[None]:
    """Нарушение `objects_rate_class_id_fkey` (класс удалён параллельно) → 404
    «Класс объектов {id} не найден.»; чужой `IntegrityError` пропускается.

    Область перевода должна охватывать и сброс (autoflush) до коммита, и сам коммит."""
    try:
        yield
    except IntegrityError as exc:
        if _OBJECT_CLASS_FKEY not in str(exc.orig):
            raise
        db.rollback()
        raise DomainError(404, f"Класс объектов {rate_class_id} не найден.") from exc


# ---------------------------------------------------------------------------
#  Классы объектов
# ---------------------------------------------------------------------------

def _contracts_of_class_count() -> sa.ScalarSelect:
    """Число договоров ОБЪЕКТОВ этого класса: у договора своего класса нет.

    Коррелируется с `RateClass` внешнего SELECT.
    """
    return (
        sa.select(sa.func.count())
        .select_from(Contract)
        .join(ObjectModel, ObjectModel.id == Contract.object_id)
        .where(ObjectModel.rate_class_id == RateClass.id)
        .scalar_subquery()
    )


def _rate_class_dict(rc: RateClass, contracts: int, objects: int, standards: int) -> dict:
    return {
        "id": rc.id,
        "title": rc.title,
        "description": rc.description,
        "contracts_count": contracts,
        "objects_count": objects,
        "standards_count": standards,
        "created_at": iso(rc.created_at),
        "updated_at": iso(rc.updated_at),
    }


def list_rate_classes(db: Session) -> list[dict]:
    """Все классы объектов со счётчиками использования.

    Без пагинации намеренно: классов единицы, а UI нужен полный список для
    выпадающих списков в форме договора и нормативов.
    """
    rows = db.execute(
        sa.select(
            RateClass,
            _contracts_of_class_count(),
            _count_of(ObjectModel.rate_class_id, RateClass.id),
            _count_of(RateStandard.rate_class_id, RateClass.id),
        ).order_by(RateClass.title)
    ).all()
    return [_rate_class_dict(*row) for row in rows]


def get_rate_class(db: Session, rate_class_id: int) -> RateClass:
    rc = db.get(RateClass, rate_class_id)
    if rc is None:
        raise DomainError(404, f"Класс объектов {rate_class_id} не найден.")
    return rc


def create_rate_class(db: Session, *, title: str, description: str | None = None) -> dict:
    title = require_text(title, "Название")
    if db.query(RateClass).filter(RateClass.title == title).first():
        raise DomainError(409, _UNIQUE_MESSAGES["uq_rate_classes_title"])

    rc = RateClass(title=title, description=(description or None))
    db.add(rc)
    with translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    db.refresh(rc)
    log.info("rate_class_created id=%s title=%s", rc.id, rc.title)
    return get_rate_class_dict(db, rc.id)


def update_rate_class(db: Session, rate_class_id: int, *, title=UNSET, description=UNSET) -> dict:
    rc = get_rate_class(db, rate_class_id)
    if title is not UNSET:
        rc.title = require_text(title, "Название")
    if description is not UNSET:
        rc.description = (description or "").strip() or None
    with translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    db.refresh(rc)
    log.info("rate_class_updated id=%s", rc.id)
    return get_rate_class_dict(db, rc.id)


def get_rate_class_dict(db: Session, rate_class_id: int) -> dict:
    """Один класс со счётчиками — тем же выражением, что и список."""
    row = db.execute(
        sa.select(
            RateClass,
            _contracts_of_class_count(),
            _count_of(ObjectModel.rate_class_id, RateClass.id),
            _count_of(RateStandard.rate_class_id, RateClass.id),
        ).where(RateClass.id == rate_class_id)
    ).first()
    if row is None:
        raise DomainError(404, f"Класс объектов {rate_class_id} не найден.")
    return _rate_class_dict(*row)


def _rate_class_usage(db: Session, rate_class_id: int) -> tuple[int, int]:
    """Сколько объектов и нормативов ссылаются на класс."""
    objects = db.execute(
        sa.select(sa.func.count()).select_from(ObjectModel)
        .where(ObjectModel.rate_class_id == rate_class_id)
    ).scalar_one()
    standards = db.execute(
        sa.select(sa.func.count()).select_from(RateStandard)
        .where(RateStandard.rate_class_id == rate_class_id)
    ).scalar_one()
    return objects, standards


def _rate_class_in_use_error(objects: int, standards: int) -> DomainError:
    return DomainError(
        409,
        f"Класс задан у объектов ({objects}) и нормативов ({standards}) — удалить нельзя.",
        code=RATE_CLASS_IN_USE,
    )


def delete_rate_class(db: Session, rate_class_id: int) -> None:
    """Удалить класс. Строка класса берётся `FOR UPDATE` (спека §3.7): назначение,
    державшее `FOR KEY SHARE`, уже закоммитилось и видно подсчёту, а следующее
    ждёт в `hold_rate_class` и после удаления отвечает 404. Отказ, если класс задан
    объектам или нормативам."""
    rc = db.execute(
        sa.select(RateClass).where(RateClass.id == rate_class_id)
        .with_for_update().execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if rc is None:
        raise DomainError(404, f"Класс объектов {rate_class_id} не найден.")
    objects, standards = _rate_class_usage(db, rate_class_id)
    if objects or standards:
        raise _rate_class_in_use_error(objects, standards)
    db.delete(rc)
    # Последняя страховка пути, забывшего замок: ключ объекта `RESTRICT`.
    try:
        with translating_integrity(db, {_OBJECT_CLASS_FKEY: (RATE_CLASS_IN_USE, "")}):
            db.commit()
    except DomainError as exc:
        if exc.code != RATE_CLASS_IN_USE:
            raise
        raise _rate_class_in_use_error(*_rate_class_usage(db, rate_class_id)) from exc
    log.info("rate_class_deleted id=%s", rate_class_id)


# ---------------------------------------------------------------------------
#  Виды работ (спека «Объект первым» §3.1)
# ---------------------------------------------------------------------------

def _work_type_dict(wt: WorkType, tenders: int, contracts: int) -> dict:
    return {
        "id": wt.id,
        "title": wt.title,
        "tenders_count": tenders,
        "contracts_count": contracts,
        "created_at": iso(wt.created_at),
        "updated_at": iso(wt.updated_at),
    }


def work_type_ref(wt: WorkType | None) -> dict | None:
    """Короткая ссылка на вид для чужих ответов: `{id, title}` либо `None`."""
    return None if wt is None else {"id": wt.id, "title": wt.title}


def _work_types_with_counts() -> sa.Select:
    return sa.select(
        WorkType,
        _count_of(Tender.work_type_id, WorkType.id),
        _count_of(Contract.work_type_id, WorkType.id),
    )


def list_work_types(db: Session) -> list[dict]:
    """Все виды работ по названию без учёта регистра, со счётчиками использования."""
    rows = db.execute(
        _work_types_with_counts().order_by(sa.func.lower(WorkType.title), WorkType.id)
    ).all()
    return [_work_type_dict(*row) for row in rows]


def get_work_type(db: Session, work_type_id: int) -> WorkType:
    wt = db.get(WorkType, work_type_id)
    if wt is None:
        raise DomainError(404, f"Вид работ {work_type_id} не найден.")
    return wt


def _get_work_type_dict(db: Session, work_type_id: int) -> dict:
    row = db.execute(_work_types_with_counts().where(WorkType.id == work_type_id)).one_or_none()
    if row is None:
        raise DomainError(404, f"Вид работ {work_type_id} не найден.")
    return _work_type_dict(*row)


def _check_work_type_title_free(db: Session, title: str, *, own_id: int | None = None) -> None:
    """Предпроверка дубля по `lower(btrim)`; страховка от гонки — индекс."""
    query = sa.select(WorkType.id).where(
        sa.func.lower(sa.func.btrim(WorkType.title)) == sa.func.lower(title)
    )
    if own_id is not None:
        query = query.where(WorkType.id != own_id)
    if db.execute(query.limit(1)).first() is not None:
        raise DomainError(409, _UNIQUE_MESSAGES["uq_work_types_title_ci"])


def create_work_type(db: Session, *, title: str) -> dict:
    title = require_text(title, "Название")
    _check_work_type_title_free(db, title)
    wt = WorkType(title=title)
    db.add(wt)
    with translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    log.info("work_type_created id=%s title=%s", wt.id, wt.title)
    return _get_work_type_dict(db, wt.id)


def update_work_type(db: Session, work_type_id: int, *, title: str) -> dict:
    wt = get_work_type(db, work_type_id)
    title = require_text(title, "Название")
    _check_work_type_title_free(db, title, own_id=wt.id)
    wt.title = title
    with translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    log.info("work_type_updated id=%s", work_type_id)
    return _get_work_type_dict(db, work_type_id)


def delete_work_type(db: Session, work_type_id: int) -> None:
    """Удалить вид. Отказ, если на него ссылаются тендеры или договоры."""
    wt = get_work_type(db, work_type_id)
    tenders = db.query(Tender).filter(Tender.work_type_id == wt.id).count()
    contracts = db.query(Contract).filter(Contract.work_type_id == wt.id).count()
    if tenders or contracts:
        raise DomainError(
            409,
            f"Вид работ «{wt.title}» удалить нельзя: на него ссылаются тендеры ({tenders}) "
            f"и договоры ({contracts}).",
        )
    title = wt.title
    db.delete(wt)
    # Страховка от гонки: ссылку, появившуюся между проверкой и DELETE, держит FK RESTRICT.
    with translating_integrity(db, {
        "fk_tenders_work_type": f"Вид работ «{title}» удалить нельзя: на него уже ссылаются.",
        "fk_contracts_work_type": f"Вид работ «{title}» удалить нельзя: на него уже ссылаются.",
    }):
        db.commit()
    log.info("work_type_deleted id=%s", work_type_id)


# ---------------------------------------------------------------------------
#  Объекты
# ---------------------------------------------------------------------------

def _object_dict(
    obj: ObjectModel,
    contracts: int,
    tenders: int,
    rate_class_title: str | None,
    image_id: int | None,
    image_title: str | None,
    image_width: int | None,
    image_height: int | None,
) -> dict:
    return {
        "id": obj.id,
        "title": obj.title,
        "address": obj.address,
        "rate_class_id": obj.rate_class_id,
        "rate_class_title": rate_class_title,
        "area_aboveground_sp": obj.area_aboveground_sp,
        "area_underground_sp": obj.area_underground_sp,
        "area_total_sp": obj.area_total_sp,
        "area_useful_sp": obj.area_useful_sp,
        "contracts_count": contracts,
        "tenders_count": tenders,
        "image": None if image_id is None else {
            "id": image_id, "title": image_title, "width": image_width, "height": image_height,
        },
        # Объект с договорами или тендерами не удаляется (спека «Объект первым» §3.4).
        "can_delete": contracts == 0 and tenders == 0,
        "created_at": iso(obj.created_at),
        "updated_at": iso(obj.updated_at),
    }


def _objects_select():
    return sa.select(
        ObjectModel,
        _count_of(Contract.object_id, ObjectModel.id),
        _count_of(Tender.object_id, ObjectModel.id),
        RateClass.title,
        ObjectImage.id,
        ObjectImage.title,
        ObjectImage.width,
        ObjectImage.height,
    ).outerjoin(RateClass, RateClass.id == ObjectModel.rate_class_id
    ).outerjoin(ObjectImage, ObjectImage.id == ObjectModel.image_id)


def list_objects(db: Session, *, q: str | None = None, page: int = 1, page_size: int = 20) -> dict:
    """Объекты с пагинацией. `q` — подстрока названия или адреса."""
    page, page_size = clamp_page(page, page_size)
    stmt = _objects_select()
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(
            sa.or_(ObjectModel.title.ilike(pattern), ObjectModel.address.ilike(pattern))
        )

    rows, total = paginated(
        db, stmt, order_by=(ObjectModel.title,), page=page, page_size=page_size
    )
    return {
        "items": [_object_dict(*row) for row in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


def get_object_dict(db: Session, object_id: int) -> dict:
    row = db.execute(_objects_select().where(ObjectModel.id == object_id)).first()
    if row is None:
        raise DomainError(404, f"Объект {object_id} не найден.")
    return _object_dict(*row)


def _resolve_image(db: Session, image_id: int | None) -> int | None:
    """Картинка библиотеки по id: `None` снимает, несуществующая — 404."""
    if image_id is None:
        return None
    if db.get(ObjectImage, image_id) is None:
        raise DomainError(404, f"Картинка {image_id} не найдена.")
    return image_id


def validate_area_pair(above: Decimal | None, under: Decimal | None) -> None:
    """Судит ИТОГОВОЕ состояние пары площадей, а не переданную дельту (§2.4).

    Вызывается и из `create_object`, и из `update_object`: у создания «итоговое
    состояние» — это просто вход. Одна функция на оба пути, иначе правило жило
    бы в двух местах и разъехалось бы при первой правке.

    `CHECK` в схеме говорит то же самое и остаётся последним рубежом; здесь
    отказ человекочитаемый, потому что `translating_integrity` переводит только
    нарушения уникальности и только в 409.
    """
    if (above is None) != (under is None):
        raise DomainError(
            422,
            "Площади задаются парой: укажите наземную и подземную вместе либо "
            "не указывайте ни одной.",
        )
    if above is None:
        return
    if above + under <= 0:
        raise DomainError(
            422,
            "Общая площадь получилась нулевой, а по ней считается руб/м². "
            "Хотя бы одна из частей должна быть больше нуля.",
        )


def validate_useful_area(
    above: Decimal | None, under: Decimal | None, useful: Decimal | None
) -> None:
    """Судит ИТОГОВОЕ состояние трёх площадей, а не переданную дельту (§2.5).

    Отдельная функция, а не расширение `validate_area_pair`: правило пары —
    про надземную и подземную, и полезная в него не входит (§2.4). Общая у них
    только форма — обе судят состояние ПОСЛЕ применения дельты и обе зовутся с
    обоих путей, создания и правки.

    Нарушение вносит любая из трёх колонок: `PATCH`, уменьшающий СЛАГАЕМОЕ,
    роняет общую под уже заведённую полезную ровно так же, как `PATCH`,
    поднимающий саму полезную. Проверять «своё» поле здесь недостаточно.

    Сравнение — через СЛАГАЕМЫЕ, тем же выражением, что `CHECK` в схеме (§2.3),
    и с той же границей §2.4: при незаведённой паре сравнивать не с чем, и
    полезная проходит без сравнения. `CHECK` остаётся последним рубежом; здесь
    отказ человекочитаемый, потому что `translating_integrity` переводит только
    нарушения уникальности и только в 409.
    """
    if useful is None or above is None or under is None:
        return
    total = above + under
    if useful > total:
        raise DomainError(
            422,
            f"Полезная площадь ({useful}) больше общей ({total}). Полезная — "
            "часть общей, а не третье слагаемое: уменьшите её либо увеличьте "
            "наземную или подземную площадь.",
        )


def create_object(
    db: Session,
    *,
    title: str,
    address: str | None = None,
    rate_class_id: int | None = None,
    area_aboveground_sp: Decimal | None = None,
    area_underground_sp: Decimal | None = None,
    area_useful_sp: Decimal | None = None,
    image_id: int | None = None,
) -> dict:
    title = require_text(title, "Название")
    validate_area_pair(area_aboveground_sp, area_underground_sp)
    validate_useful_area(area_aboveground_sp, area_underground_sp, area_useful_sp)
    image_id = _resolve_image(db, image_id)
    if db.query(ObjectModel).filter(ObjectModel.title == title).first():
        raise DomainError(409, _UNIQUE_MESSAGES["uq_objects_title"])
    if rate_class_id is not None:
        # Замок класса до вставки: параллельно удалённый класс даёт 404, а не ключ (§3.5).
        with rollback_on_domain_error(db):
            hold_rate_class(db, rate_class_id)

    # address NOT NULL без дефолта в схеме; пустая строка допустима — адрес
    # уточняют позже, а объект нужен уже сейчас, чтобы завести договор.
    obj = ObjectModel(
        title=title,
        address=(address or "").strip(),
        rate_class_id=rate_class_id,
        image_id=image_id,
        area_aboveground_sp=area_aboveground_sp,
        area_underground_sp=area_underground_sp,
        area_useful_sp=area_useful_sp,
    )
    db.add(obj)
    with translating_class_fk(db, rate_class_id), translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    db.refresh(obj)
    log.info("object_created id=%s title=%s", obj.id, obj.title)
    return get_object_dict(db, obj.id)


def _refuse_to_clear_class(db: Session, obj: ObjectModel) -> None:
    """Класс можно сменить, но не убрать, пока у объекта есть тендеры или договоры
    (спека §3.5). Счёт — под замком объекта, замков не берёт."""
    tenders = db.execute(
        sa.select(sa.func.count()).select_from(Tender).where(Tender.object_id == obj.id)
    ).scalar_one()
    contracts = db.execute(
        sa.select(sa.func.count()).select_from(Contract).where(Contract.object_id == obj.id)
    ).scalar_one()
    if tenders or contracts:
        raise DomainError(
            409,
            f"У объекта есть тендеры ({tenders}) и договоры ({contracts}) — класс можно "
            "сменить, но не убрать.",
            code=OBJECT_CLASS_IN_USE,
        )


def update_object(
    db: Session,
    object_id: int,
    *,
    title=UNSET,
    address=UNSET,
    rate_class_id=UNSET,
    area_aboveground_sp=UNSET,
    area_underground_sp=UNSET,
    area_useful_sp=UNSET,
    image_id=UNSET,
) -> dict:
    # Замок объекта вместо `db.get` (спека §3.5): решение «есть ли тендеры и договоры»
    # принимается под замком, а создание договора и тендера ждёт на нём же.
    obj = lock_object(db, object_id)
    # Откат обязателен: `hold_rate_class` отвергает неизвестный класс уже
    # после того, как название и адрес присвоены, и без отката следующее чтение в
    # этой же сессии увидело бы отвергнутую правку. Проверка пары площадей живёт
    # в этом же блоке и по той же причине: она судит СЛИТОЕ состояние `obj`.
    with rollback_on_domain_error(db):
        if title is not UNSET:
            obj.title = require_text(title, "Название")
        if address is not UNSET:
            obj.address = (address or "").strip()
        if rate_class_id is not UNSET:
            if rate_class_id is None:
                _refuse_to_clear_class(db, obj)
            else:
                hold_rate_class(db, rate_class_id)
            obj.rate_class_id = rate_class_id
        if image_id is not UNSET:
            obj.image_id = _resolve_image(db, image_id)
        if area_aboveground_sp is not UNSET:
            obj.area_aboveground_sp = area_aboveground_sp
        if area_underground_sp is not UNSET:
            obj.area_underground_sp = area_underground_sp
        if area_useful_sp is not UNSET:
            obj.area_useful_sp = area_useful_sp
        validate_area_pair(obj.area_aboveground_sp, obj.area_underground_sp)
        validate_useful_area(
            obj.area_aboveground_sp, obj.area_underground_sp, obj.area_useful_sp
        )
    with (
        translating_class_fk(db, None if rate_class_id is UNSET else rate_class_id),
        translating_integrity(db, _UNIQUE_MESSAGES),
    ):
        db.commit()
    log.info("object_updated id=%s", object_id)
    return get_object_dict(db, object_id)


def delete_object(db: Session, object_id: int) -> None:
    obj = db.get(ObjectModel, object_id)
    if obj is None:
        raise DomainError(404, f"Объект {object_id} не найден.")
    contracts = db.query(Contract).filter(Contract.object_id == obj.id).count()
    tenders = db.query(Tender).filter(Tender.object_id == obj.id).count()
    if contracts or tenders:
        raise DomainError(
            409,
            f"Объект «{obj.title}» удалить нельзя: на него ссылаются договоры ({contracts}) "
            f"и тендеры ({tenders}).",
        )
    db.delete(obj)
    # Страховка от гонки: договор или тендер, появившийся между проверкой и DELETE,
    # держит FK RESTRICT; картинка библиотеки объектом не удаляется.
    with translating_integrity(db, {
        "contracts_object_id_fkey": f"Объект «{obj.title}» удалить нельзя: на него уже ссылаются.",
        "tenders_object_id_fkey": f"Объект «{obj.title}» удалить нельзя: на него уже ссылаются.",
    }):
        db.commit()
    log.info("object_deleted id=%s", object_id)


# ---------------------------------------------------------------------------
#  Подрядчики
# ---------------------------------------------------------------------------

def _contractor_dict(c: Contractor, contracts: int) -> dict:
    return {
        "id": c.id,
        "title": c.title,
        "inn": c.inn,
        "address": c.address,
        "accreditation": c.accreditation,
        "contracts_count": contracts,
        "created_at": iso(c.created_at),
        "updated_at": iso(c.updated_at),
    }


def _contractors_select():
    return sa.select(Contractor, _count_of(Contract.contractor_id, Contractor.id))


def list_contractors(
    db: Session, *, q: str | None = None, page: int = 1, page_size: int = 20
) -> dict:
    """Подрядчики с пагинацией. `q` — подстрока названия или БИН/ИНН."""
    page, page_size = clamp_page(page, page_size)
    stmt = _contractors_select()
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        conditions = [Contractor.title.ilike(pattern)]
        # ИНН хранится каноном (только цифры), а человек вводит его с
        # разделителями — ищем по канону запроса, иначе «77 00 12» не нашёл
        # бы сохранённое «7700123456» (спека контура §2.7).
        inn_digits = canonicalize_inn(q)
        if inn_digits:
            conditions.append(Contractor.inn.like(f"%{inn_digits}%"))
        stmt = stmt.where(sa.or_(*conditions))

    rows, total = paginated(
        db, stmt, order_by=(Contractor.title,), page=page, page_size=page_size
    )
    return {
        "items": [_contractor_dict(*row) for row in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


def get_contractor_dict(db: Session, contractor_id: int) -> dict:
    row = db.execute(_contractors_select().where(Contractor.id == contractor_id)).first()
    if row is None:
        raise DomainError(404, f"Подрядчик {contractor_id} не найден.")
    return _contractor_dict(*row)


def create_contractor(
    db: Session,
    *,
    title: str,
    inn: str,
    address: str | None = None,
    accreditation: str | None = None,
) -> dict:
    title = require_text(title, "Название")
    inn = canonicalize_inn(require_text(inn, "БИН/ИНН"))
    if not inn:
        raise DomainError(422, "Поле «БИН/ИНН» не содержит ни одной цифры.")
    if db.query(Contractor).filter(Contractor.inn == inn).first():
        raise DomainError(409, _UNIQUE_MESSAGES["uq_contractors_inn"])

    # Формат БИН/ИНН не валидируется: разрядность отличается по юрисдикции
    # (10/12 в РФ, 12 в РК), и придумывать правило за пользователя — не задача
    # MVP. Требуется только непустота и уникальность (uq_contractors_inn).
    contractor = Contractor(
        title=title,
        inn=inn,
        address=(address or "").strip(),
        accreditation=(accreditation or "").strip(),
    )
    db.add(contractor)
    with translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    db.refresh(contractor)
    log.info("contractor_created id=%s inn=%s", contractor.id, contractor.inn)
    return get_contractor_dict(db, contractor.id)


def update_contractor(
    db: Session,
    contractor_id: int,
    *,
    title=UNSET,
    inn=UNSET,
    address=UNSET,
    accreditation=UNSET,
) -> dict:
    contractor = db.get(Contractor, contractor_id)
    if contractor is None:
        raise DomainError(404, f"Подрядчик {contractor_id} не найден.")
    # Пустой БИН/ИНН отвергается после того, как название уже присвоено.
    with rollback_on_domain_error(db):
        if title is not UNSET:
            contractor.title = require_text(title, "Название")
        if inn is not UNSET:
            canonical = canonicalize_inn(require_text(inn, "БИН/ИНН"))
            if not canonical:
                raise DomainError(422, "Поле «БИН/ИНН» не содержит ни одной цифры.")
            contractor.inn = canonical
        if address is not UNSET:
            contractor.address = (address or "").strip()
        if accreditation is not UNSET:
            contractor.accreditation = (accreditation or "").strip()
    with translating_integrity(db, _UNIQUE_MESSAGES):
        db.commit()
    log.info("contractor_updated id=%s", contractor_id)
    return get_contractor_dict(db, contractor_id)


def delete_contractor(db: Session, contractor_id: int) -> None:
    """Удалить подрядчика. Отказ, если он в договоре или в предложении сметы."""
    contractor = db.get(Contractor, contractor_id)
    if contractor is None:
        raise DomainError(404, f"Подрядчик {contractor_id} не найден.")
    contracts = db.query(Contract).filter(Contract.contractor_id == contractor.id).count()
    # proposals.contractor_id — тоже FK без каскада: подрядчик остаётся в уже
    # импортированных сметах даже если его договор удалён.
    proposals = db.query(Proposal).filter(Proposal.contractor_id == contractor.id).count()
    # offer_packages.contractor_id RESTRICT (спека контура §2.13): участник
    # тендера без материализованных предложений — третий потребитель, и без
    # этого счётчика удаление упало бы сырым IntegrityError.
    tenders = db.query(OfferPackage).filter(OfferPackage.contractor_id == contractor.id).count()
    if contracts or proposals or tenders:
        raise DomainError(
            409,
            f"Подрядчика «{contractor.title}» удалить нельзя: договоров ({contracts}), "
            f"предложений в сметах ({proposals}), участий в тендерах ({tenders}).",
        )
    db.delete(contractor)
    db.commit()
    log.info("contractor_deleted id=%s", contractor_id)
