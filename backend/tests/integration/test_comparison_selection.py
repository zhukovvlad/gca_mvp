"""Разрешение выборки сравнения: `ids` либо фильтр (спека §2.6, DoD 1, DoD 22).

Резолвер живёт отдельным слоем и проверяется отдельно от эндпоинта потому, что им
пользуются ДВА эндпоинта — сравнение (задача 5) и выгрузка листа (задача 6). Одно
правило выборки на двоих: иначе экран и файл могли бы сравнивать разные множества
договоров, а это ровно тот класс дефектов, из-за которого спека §2.7 требует один
серверный агрегат.
"""
from __future__ import annotations

from decimal import Decimal

import pytest

from crud import comparison as cmp
from crud.common import DomainError
from tests import comparison_fixtures as fx

pytestmark = pytest.mark.integration


def _contract(db, factories, *, number: str, object_title: str):
    obj = factories.ObjectFactory.create(title=object_title)
    contract = factories.ContractFactory.create(contract_number=number, object=obj)
    estimate = factories.EstimateFactory.create(contract=contract)
    proposal = fx.make_proposal(factories, estimate=estimate)
    fx.seed_chapter_with_positions(db, factories, proposal=proposal, code="1", amounts=["100.00"])
    db.flush()
    return contract


def test_filter_form_selects_the_same_ids_as_the_contracts_list(db_session, factories):
    """Фильтр сравнения — РОВНО фильтр списка договоров (спека §2.6).

    Сверяется не с переписанным условием, а с ответом самого
    `crud.contracts.list_contracts`: только так «те же фильтры» остаётся фактом,
    а не совпадением двух реализаций.
    """
    from crud import contracts as crud_contracts

    _contract(db_session, factories, number="ГП-A-1", object_title="Башня")
    _contract(db_session, factories, number="ГП-B-2", object_title="Квартал")

    selected = cmp.resolve_selection(db_session, use_filter=True, q="Башня").contract_ids
    listed = crud_contracts.list_contracts(db_session, q="Башня", page=1, page_size=100)

    assert [item["id"] for item in listed["items"]] == selected
    assert len(selected) == 1, "предпосылка: фильтр обязан отсеять второй договор"


def test_ids_form_takes_exactly_what_was_asked(db_session, factories):
    a = _contract(db_session, factories, number="ГП-C-1", object_title="Объект C")
    b = _contract(db_session, factories, number="ГП-D-2", object_title="Объект D")
    _contract(db_session, factories, number="ГП-E-3", object_title="Объект E")

    selected = cmp.resolve_selection(db_session, ids=[a.id, b.id]).contract_ids
    assert sorted(selected) == sorted([a.id, b.id])


def test_unknown_id_is_named_not_silently_dropped(db_session, factories):
    """Несуществующий id — отказ с его номером, а не молчаливое выпадение.

    Молча уронив колонку, страница сравнила бы меньше договоров, чем просил
    человек, и не сказала бы об этом — хуже отказа.
    """
    a = _contract(db_session, factories, number="ГП-F-1", object_title="Объект F")
    missing = a.id + 10_000

    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, ids=[a.id, missing])

    assert raised.value.status_code == 404
    assert str(missing) in raised.value.detail, "отказ обязан называть отсутствующий id"


def test_both_forms_at_once_is_a_request_error(db_session, factories):
    """`ids` и `all=1` разом — двусмысленность, а не удобство."""
    a = _contract(db_session, factories, number="ГП-G-1", object_title="Объект G")

    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, ids=[a.id], use_filter=True)

    assert raised.value.status_code == 400


def test_no_form_at_all_is_a_request_error(db_session):
    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session)

    assert raised.value.status_code == 400


def test_ids_with_q_is_a_request_error(db_session, factories):
    """`ids` вместе с `q` — та же двусмысленность, что `ids` вместе с `all=1`:
    ссылка выглядит отфильтрованной, а ответ пришёл бы по полному перечислению."""
    a = _contract(db_session, factories, number="ГП-K-1", object_title="Объект K")

    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, ids=[a.id], q="Объект")

    assert raised.value.status_code == 400


def test_ids_with_object_id_is_a_request_error(db_session, factories):
    a = _contract(db_session, factories, number="ГП-L-1", object_title="Объект L")

    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, ids=[a.id], object_id=a.object_id)

    assert raised.value.status_code == 400


def test_ids_with_contractor_id_is_a_request_error(db_session, factories):
    a = _contract(db_session, factories, number="ГП-M-1", object_title="Объект M")

    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, ids=[a.id], contractor_id=a.contractor_id)

    assert raised.value.status_code == 400


def test_ids_form_narrows_by_rate_class(db_session, factories):
    """Сужение по классу в форме `ids`: перечисление отсекается, а не отвергается.

    До ревизии §2.6 это сочетание было ошибкой 400 — класс был ФОРМОЙ выборки.
    Теперь он её сужение. Обратимость сужения (полная выборка остаётся в адресе,
    и снятый чип возвращает договор) — свойство КЛИЕНТА, здесь не проверяется:
    резолвер про адрес ничего не знает.
    """
    class_a = factories.RateClassFactory.create()
    class_b = factories.RateClassFactory.create()
    class_c = factories.RateClassFactory.create()
    a = _contract(db_session, factories, number="ГП-N-1", object_title="Объект N")
    a.object.rate_class = class_a
    b = _contract(db_session, factories, number="ГП-O-2", object_title="Объект O")
    b.object.rate_class = class_b
    c = _contract(db_session, factories, number="ГП-P-3", object_title="Объект P")
    c.object.rate_class = class_c
    db_session.flush()

    selected = cmp.resolve_selection(
        db_session, ids=[a.id, b.id, c.id], rate_class_id=class_a.id
    ).contract_ids

    assert selected == [a.id]


def test_all_form_narrows_by_rate_class(db_session, factories):
    """Форма `all=1` фильтрует по классу — регресс ДОФИЧЕВОГО поведения.

    Этот тест НЕ доказывает, что сужение делается «тем же шагом», что у `ids`:
    до фичи форма `all=1` уже фильтровала по классу, поэтому он остаётся зелёным
    и при вырезанном общем шаге. Проверено снятием. Сторож решения «сужение в
    одном месте» — соседний `test_both_forms_agree_on_multivalued_rate_class`,
    и падает именно он.
    """
    class_a = factories.RateClassFactory.create()
    class_b = factories.RateClassFactory.create()
    assert class_a.id != class_b.id, "предпосылка: фабрика выдаёт РАЗНЫЕ классы"
    a = _contract(db_session, factories, number="ГП-Q-1", object_title="Объект Q")
    a.object.rate_class = class_a
    b = _contract(db_session, factories, number="ГП-R-2", object_title="Объект R")
    b.object.rate_class = class_b
    db_session.flush()

    selected = cmp.resolve_selection(
        db_session, use_filter=True, rate_class_id=class_a.id
    ).contract_ids

    assert selected == [a.id]


def test_both_forms_agree_on_multivalued_rate_class(db_session, factories):
    """DoD 2: `all=1` и `ids` дают одно и то же множество при МНОГОЗНАЧНОМ классе.

    Сверяются множества, а не порядок: у форм разный естественный порядок."""
    class_a = factories.RateClassFactory.create()
    class_b = factories.RateClassFactory.create()
    class_c = factories.RateClassFactory.create()
    # Предпосылка: три РАЗНЫХ класса. Стань фабрика `get_or_create` по `title` —
    # объединение двух совпавших классов дало бы те же договоры, и тест прошёл бы
    # вакуумно (`docs/insights/false-test-premises.md`).
    assert len({class_a.id, class_b.id, class_c.id}) == 3
    a = _contract(db_session, factories, number="ГП-S-1", object_title="Объект S")
    a.object.rate_class = class_a
    b = _contract(db_session, factories, number="ГП-T-2", object_title="Объект T")
    b.object.rate_class = class_b
    c = _contract(db_session, factories, number="ГП-U-3", object_title="Объект U")
    c.object.rate_class = class_c
    db_session.flush()

    by_filter = cmp.resolve_selection(
        db_session, use_filter=True, rate_class_id=[class_a.id, class_b.id]
    ).contract_ids
    by_ids = cmp.resolve_selection(
        db_session, ids=[a.id, b.id, c.id], rate_class_id=[class_a.id, class_b.id]
    ).contract_ids

    assert set(by_filter) == {a.id, b.id}
    assert set(by_ids) == {a.id, b.id}


def test_rate_class_absent_from_selection_is_an_empty_selection_not_an_error(db_session, factories):
    """Класс, которого в выборке нет, — пустая выборка, не ошибка и не 404 (DoD 4)."""
    class_present = factories.RateClassFactory.create()
    class_absent = factories.RateClassFactory.create()
    a = _contract(db_session, factories, number="ГП-V-1", object_title="Объект V")
    a.object.rate_class = class_present
    db_session.flush()

    assert cmp.resolve_selection(
        db_session, ids=[a.id], rate_class_id=class_absent.id
    ).contract_ids == []


def test_empty_rate_class_list_is_a_request_error_even_on_empty_selection(db_session):
    """`rate_class_id=[]` — отказ 400, даже когда сама выборка пуста.

    Свойство неочевидное и легко теряемое: ранний выход по пустой выборке перед
    шагом сужения — правка, которая просится сама («сужать нечего»), и она молча
    проглотила бы испорченный параметр вместо отказа. Проверено снятием: с таким
    выходом падает ровно этот тест и никакой другой.

    **Пустота выборки — предпосылка, и она измеряется здесь же.** Без замера тест
    остался бы зелёным, перестав проверять то, что обещает: `rate_class_id=[]`
    роняет 400 при ЛЮБОЙ выборке, поэтому засеянный кем-то договор превратил бы
    этот тест в дубль соседнего, ничего об этом не сказав
    (`docs/insights/false-test-premises.md`).
    """
    assert cmp.resolve_selection(db_session, use_filter=True).contract_ids == []

    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, use_filter=True, rate_class_id=[])

    assert raised.value.status_code == 400


def test_filter_matching_nothing_is_an_empty_selection_not_an_error(db_session, factories):
    """Пустой результат фильтра — законный ответ, а не ошибка: договоров под
    фильтр может не быть, и сказать об этом надо пустой таблицей."""
    _contract(db_session, factories, number="ГП-H-1", object_title="Объект H")

    assert cmp.resolve_selection(
        db_session, use_filter=True, q="такого объекта нет"
    ).contract_ids == []


def test_empty_selection_builds_an_empty_aggregate(db_session):
    """Агрегат на пустой выборке собирается и не падает: ни колонок, ни строк."""
    agg = cmp.build_comparison(db_session, [], vat_mode="net")

    assert agg["columns"] == []
    assert agg["rows"] == []
    assert agg["totals"] == []
    assert agg["rate_options"] == []
    assert agg["rate_preselected"] is None
    # Фасет присутствует ВСЕГДА (DoD 7), и пустая выборка — единственный случай,
    # где «всегда» неочевидно: `_load_columns` тут выходит рано.
    assert agg["available_rate_classes"] == []


def test_duplicate_ids_do_not_duplicate_columns(db_session, factories):
    """Повторённый id не даёт вторую колонку того же договора."""
    a = _contract(db_session, factories, number="ГП-I-1", object_title="Объект I")

    selected = cmp.resolve_selection(db_session, ids=[a.id, a.id]).contract_ids
    agg = cmp.build_comparison(db_session, selected, vat_mode="net")

    assert selected == [a.id]
    assert [column["contract_id"] for column in agg["columns"]] == [a.id]


def test_single_rate_survives_as_exact_decimal(db_session, factories):
    """Ставка показа доезжает до агрегата точным `Decimal`, без float-посредника."""
    a = _contract(db_session, factories, number="ГП-J-1", object_title="Объект J")

    agg = cmp.build_comparison(db_session, [a.id], vat_mode="single", single_rate=Decimal("20.5"))

    assert agg["single_rate"] == Decimal("20.5")
    assert isinstance(agg["single_rate"], Decimal)


def test_blank_filters_do_not_count_as_a_second_form(db_session, factories):
    """Пробельный `q` вместе с `ids` — НЕ двусмысленность (заведено ревью).

    Признак «фильтр задан» обязан совпадать с признаком «фильтр применяется».
    До правки они расходились: здесь заданным считалось всё, что
    `not in (None, "")`, а применялось только непробельное — поэтому
    `?ids=1,2&q=%20` отвечал 400 «выборка задана дважды», тогда как
    `?all=1&q=%20` спокойно отдавал полную выборку. Пробел в адресе остаётся
    после того, как человек стёр запрос, и отказывать на нём — врать про то, что
    выборка задана дважды.
    """
    a = _contract(db_session, factories, number="ГП-W-1", object_title="Объект W")

    assert cmp.resolve_selection(db_session, ids=[a.id], q="   ").contract_ids == [a.id]
    assert cmp.resolve_selection(db_session, ids=[a.id], q="").contract_ids == [a.id]

    # А непробельный `q` с `ids` — по-прежнему 400: правило сузилось, не исчезло.
    with pytest.raises(DomainError) as raised:
        cmp.resolve_selection(db_session, ids=[a.id], q="Объект")
    assert raised.value.status_code == 400
