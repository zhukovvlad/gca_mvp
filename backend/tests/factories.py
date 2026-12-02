"""factory_boy фабрики для интеграционных тестов.

Использование: `user = UserFactory.create()` в тесте, который имеет
фикстуру `db_session`. Фабрики привязываются к session через `_register_session`.
"""
import datetime as dt
from decimal import Decimal
from functools import cache

import factory
from factory.alchemy import SQLAlchemyModelFactory

import storage
from models import (
    CatalogKind,
    CatalogPosition,
    CatalogStatus,
    Contract,
    Contractor,
    Estimate,
    FamilyCategory,
    ImportJob,
    ImportJobStatus,
    Lot,
    ObjectImage,
    ObjectModel,
    Offer,
    OfferPackage,
    PositionItem,
    Proposal,
    RateClass,
    RateStandard,
    Tender,
    TenderRound,
    UnitOfMeasure,
    User,
    UserRole,
    WorkType,
)
from security import hash_password

# Глобальный slot — устанавливается фикстурой db_session
_session_holder: dict = {"session": None}


@cache
def _default_password_hash() -> str:
    """Настоящий Argon2-хэш пароля "secret", один на процесс.

    Argon2 намеренно дорог — ~0,11 с на хэш (замер 05.10.2026), и пересчёт на
    каждого созданного пользователя давал пятую часть времени API-тестов.
    Соль в хэше одна на всех тестовых пользователей; ни один тест на
    различие хэшей не опирается, а логин по "secret" работает как раньше.
    """
    return hash_password("secret")


def _register_session(session) -> None:
    _session_holder["session"] = session


def _require_session():
    session = _session_holder["session"]
    if session is None:
        raise RuntimeError("Session не зарегистрирована. Используй фикстуру `factories`.")
    return session


def _unit_id(code: str) -> int:
    return _require_session().query(UnitOfMeasure).filter_by(code=code).one().id


def seed_category_id(db, seed_key: str = "work") -> int:
    """Id строки справочника категорий семей, заведённой миграцией, по её
    `seed_key` (читается из базы — id не литерал). Нужна и тестам с фикстурой
    `work_category_id`, и помощникам, у которых есть только сессия."""
    return db.query(FamilyCategory).filter_by(seed_key=seed_key).one().id


class _BaseFactory(SQLAlchemyModelFactory):
    class Meta:
        abstract = True
        sqlalchemy_session_persistence = "flush"

    @classmethod
    def _create(cls, model_class, *args, **kwargs):
        session = _session_holder["session"]
        if session is None:
            raise RuntimeError("Session не зарегистрирована. Используй фикстуру `factories`.")
        cls._meta.sqlalchemy_session = session
        return super()._create(model_class, *args, **kwargs)


class UserFactory(_BaseFactory):
    class Meta:
        model = User

    email = factory.Sequence(lambda n: f"user{n}@example.com")
    # Пароль по умолчанию — "secret"; хэш настоящий, чтобы тесты могли
    # проверять логин. Override password_hash через .create(password_hash=...).
    password_hash = factory.LazyFunction(_default_password_hash)
    role = UserRole.member
    is_active = True


# ---------------------------------------------------------------------------
#  Доменные фабрики (схема фазы 2)
# ---------------------------------------------------------------------------

class RateClassFactory(_BaseFactory):
    class Meta:
        model = RateClass

    title = factory.Sequence(lambda n: f"Класс {n}")


class WorkTypeFactory(_BaseFactory):
    class Meta:
        model = WorkType

    title = factory.Sequence(lambda n: f"Вид работ {n}")


class ObjectImageFactory(_BaseFactory):
    """Запись библиотеки картинок без файлов в хранилище: ключи — просто непрозрачные строки."""

    class Meta:
        model = ObjectImage

    title = factory.Sequence(lambda n: f"Картинка {n}")
    cover_key = factory.LazyFunction(storage.new_key)
    preview_key = factory.LazyFunction(storage.new_key)
    width = 1600
    height = 900
    cover_bytes = 120_000
    preview_bytes = 40_000
    source_sha256 = factory.Sequence(lambda n: f"{n:064x}")
    # Колонка — id пользователя, а не связь: SubFactory подставил бы объект.
    uploaded_by = factory.LazyFunction(lambda: UserFactory.create().id)


class ObjectFactory(_BaseFactory):
    class Meta:
        model = ObjectModel

    title = factory.Sequence(lambda n: f"Объект {n}")
    address = factory.Sequence(lambda n: f"ул. Тестовая, {n}")
    rate_class = factory.SubFactory(RateClassFactory)


class ContractorFactory(_BaseFactory):
    class Meta:
        model = Contractor

    title = factory.Sequence(lambda n: f"Подрядчик {n}")
    inn = factory.Sequence(lambda n: f"77{n:010d}")
    address = "г. Тест, ул. Подрядная, 1"
    accreditation = "да"


class ContractFactory(_BaseFactory):
    class Meta:
        model = Contract

    object = factory.SubFactory(ObjectFactory)
    contractor = factory.SubFactory(ContractorFactory)
    # до 0034: колонка договора жива, её значение — класс объекта
    rate_class = factory.LazyAttribute(lambda o: o.object.rate_class)
    contract_number = factory.Sequence(lambda n: f"ГП-{n:04d}")
    title = "Договор генподряда"
    signer = "Иванов И.И."
    signed_date = dt.date(2025, 3, 1)


class TenderFactory(_BaseFactory):
    class Meta:
        model = Tender

    object = factory.SubFactory(ObjectFactory)
    # до 0034: колонка тендера жива, её значение — класс объекта
    rate_class = factory.LazyAttribute(lambda o: o.object.rate_class)
    title = "Генподряд на строительство"
    # "АВТО" — не косметика, а разделение пространств имён: `tender_number`
    # несёт `uq_tenders_tender_number`, и это ГЛОБАЛЬНЫЙ счётчик
    # `factory.Sequence` (общий на весь процесс pytest, продолжает считать
    # через файлы и воркеры xdist). Пока фабрика минтит голое "Т-{n:04d}",
    # она рано или поздно попадает в то же значение, что тест прибил руками
    # литералом (было ровно так: `tests/integration/test_tenders_api.py`
    # держит "Т-0001", и когда счётчик доходил до n=1, INSERT падал
    # `duplicate key value violates unique constraint
    # "uq_tenders_tender_number"`, `Key (tender_number)=(Т-0001)` — плавающий
    # по составу и порядку тестов, а под pytest-xdist ещё и по раскладке по
    # воркерам). Префикс "АВТО" — это ЗАБРОНИРОВАННОЕ подпространство для
    # машинных номеров: ни один человек не пишет "Т-АВТО-0001" руками, поэтому
    # он никогда не встретится с рукописным литералом. НЕ убирай его ради
    # краткости — тогда защита снова ничего не защищает.
    tender_number = factory.Sequence(lambda n: f"Т-АВТО-{n:04d}")


class TenderRoundFactory(_BaseFactory):
    class Meta:
        model = TenderRound

    tender = factory.SubFactory(TenderFactory)
    stage_no = factory.Sequence(lambda n: n + 1)
    label = None


class OfferPackageFactory(_BaseFactory):
    class Meta:
        model = OfferPackage

    tender = factory.SubFactory(TenderFactory)
    contractor = factory.SubFactory(ContractorFactory)


class OfferFactory(_BaseFactory):
    """Ячейка решётки. `tender_id` выводится из раунда — фабрика не даёт
    собрать ячейку из раунда и пакета разных тендеров случайно; тест на
    скрещивание строит Offer руками."""
    class Meta:
        model = Offer

    round = factory.SubFactory(TenderRoundFactory)
    package = factory.LazyAttribute(
        lambda o: OfferPackageFactory.create(tender=o.round.tender)
    )
    tender_id = factory.LazyAttribute(lambda o: o.round.tender_id)


class ImportJobFactory(_BaseFactory):
    class Meta:
        model = ImportJob

    contract = factory.SubFactory(ContractFactory)
    amendment_no = None
    filename = "estimate.xlsx"
    file_key = factory.Sequence(lambda n: f"key-{n:08d}")
    file_sha256 = factory.Sequence(lambda n: f"{n:064x}")
    status = ImportJobStatus.pending.value


class EstimateFactory(_BaseFactory):
    class Meta:
        model = Estimate

    contract = factory.SubFactory(ContractFactory)
    amendment_no = None
    title = "Смета"
    data_prepared_on_date = dt.date(2025, 4, 1)


class LotFactory(_BaseFactory):
    class Meta:
        model = Lot

    estimate = factory.SubFactory(EstimateFactory)
    lot_key = factory.Sequence(lambda n: f"lot_{n}")
    lot_title = "Лот №1"


class ProposalFactory(_BaseFactory):
    class Meta:
        model = Proposal

    lot = factory.SubFactory(LotFactory)
    contractor = factory.SubFactory(ContractorFactory)


class CatalogPositionFactory(_BaseFactory):
    class Meta:
        model = CatalogPosition

    standard_job_title = factory.Sequence(lambda n: f"Работа {n}")
    # Настоящая нормализация приезжает с парсером (фаза 3); в тестах схемы
    # достаточно детерминированной заглушки — важна лишь идентичность пары.
    normalized_job_title = factory.LazyAttribute(lambda o: o.standard_job_title.strip().lower())
    kind = CatalogKind.POSITION.value
    status = CatalogStatus.na.value


class PositionItemFactory(_BaseFactory):
    class Meta:
        model = PositionItem

    proposal = factory.SubFactory(ProposalFactory)
    position_key_in_proposal = factory.Sequence(lambda n: f"pos_{n}")
    job_title_in_proposal = factory.Sequence(lambda n: f"Работа {n}")
    is_chapter = False
    quantity = Decimal("1")
    suggested_quantity = Decimal("10")
    unit_cost_total = Decimal("100.00")
    total_cost_total = Decimal("1000.00")


class RateStandardFactory(_BaseFactory):
    class Meta:
        model = RateStandard

    catalog_position = factory.SubFactory(CatalogPositionFactory)
    rate_class = factory.SubFactory(RateClassFactory)
    standard_unit_rate = Decimal("100.00")
    valid_from = dt.date(2025, 1, 1)
    valid_to = None


def estimate_with_proposals(vat_rates: list) -> Estimate:
    """Смета с N предложениями, по одному на СВОЙ лот — своя ставка НДС на
    каждое (спека пересчёта §2.7, тесты `test_estimate_vat_api.py`).

    Один лот не может нести больше одного предложения (`uq_proposals_lot_id`,
    models.py) — отсюда отдельный `Lot` под КАЖДЫМ элементом `vat_rates`, а не
    один лот с несколькими предложениями.
    """
    estimate = EstimateFactory.create()
    for rate in vat_rates:
        lot = LotFactory.create(estimate=estimate)
        ProposalFactory.create(lot=lot, vat_rate=rate)
    return estimate
