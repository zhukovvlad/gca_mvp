"""Виды работ на действующих поверхностях (спека `2026-12-20-work-prices-design.md` §2.2, §2.3; план,
задача 2). Класс «Подозрительные строки»: строка сравнивается только с договорами своего вида, другие
виды показываются рядом (`other_types`) и подозрения не ставят.

Сцена — как в `test_suspicious_api`; названия объектов и числа выдуманы.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest

import crud.suspicious_lines as crud_suspicious
from tests.integration.test_lump_sum_load import Scene
from tests.integration.test_suspicious_api import URL, _get, _item

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def scene(db_session, factories, admin_client):
    return Scene(db_session, factories, admin_client.user)


def _typed_contract(scene, work_type_id):
    """Договор с видом работ (или без: `None`) и его смета с КП."""
    contract = scene.f.ContractFactory.create(work_type_id=work_type_id)
    estimate = scene.f.EstimateFactory.create(contract=contract)
    lot = scene.f.LotFactory.create(estimate=estimate)
    proposal = scene.f.ProposalFactory.create(lot=lot, contractor=contract.contractor, vat_rate=D("0"))
    return SimpleNamespace(estimate=estimate, proposal=proposal, contract_id=contract.id)


def _strip_types(value):
    """Ответ без новых ключей `other_types` и `work_type` — для равенства прежнему."""
    if isinstance(value, dict):
        return {k: _strip_types(v) for k, v in value.items() if k not in ("other_types", "work_type")}
    if isinstance(value, list):
        return [_strip_types(v) for v in value]
    return value


def _without_work_types(monkeypatch):
    """Индекс как до фичи: карта видов не передаётся, все договоры — одна группа `None`."""
    real = crud_suspicious.build_suspicion_index
    monkeypatch.setattr(crud_suspicious, "build_suspicion_index", lambda lines, neighbors, **_: real(lines, neighbors))


def _three_with_outlier(scene, work_type_id):
    """Три договора «10, 100, 100» одного вида: дешёвая строка — выброс вниз."""
    contracts = [_typed_contract(scene, work_type_id) for _ in range(3)]
    cheap = _item(scene, contracts[0], D("10"))
    _item(scene, contracts[1], D("100"))
    _item(scene, contracts[2], D("100"))
    return SimpleNamespace(cheap=cheap, contracts=contracts)


class TestSuspiciousLinesByWorkType:
    @pytest.mark.parametrize("typed", [True, False], ids=["one_known_type", "all_without_type"])
    def test_single_group_equals_previous_answer(self, scene, admin_client, monkeypatch, typed):
        """Все договоры одного известного вида и все договоры без вида: ответ списка и панели равен
        прежнему после удаления `other_types` и `work_type`; «прежний» — индекс без карты видов."""
        wt = scene.f.WorkTypeFactory.create().id if typed else None
        fixture = _three_with_outlier(scene, wt)
        own = {fixture.cheap.id: fixture.contracts[0].contract_id}

        after_list = _get(admin_client, URL)
        after_panel = crud_suspicious.analog_suspicions(scene.db, own)
        _without_work_types(monkeypatch)
        before_list = _get(admin_client, URL)
        before_panel = crud_suspicious.analog_suspicions(scene.db, own)

        assert [row["position_item_id"] for row in after_list["unresolved"]] == [fixture.cheap.id]
        assert after_list["unresolved"][0]["prices"]["other_types"] == []
        assert after_panel[fixture.cheap.id]["suspicion"]["prices"]["other_types"] == []
        assert _strip_types(after_list) == _strip_types(before_list)
        assert _strip_types(after_panel) == _strip_types(before_panel)

    def _mixed(self, scene, finishing_prices):
        """3 генподряда по 100, отделки (`finishing_prices`, первая — строка-кандидат) и 1 без вида. Отделок
        пять, а не три: однородность группы требует `Q3 <= 2 * Q1` по ценам договоров, и выброс ×10 при
        трёх договорах группу сам же делает неоднородной."""
        general = scene.f.WorkTypeFactory.create(title="Генподряд")
        finishing = scene.f.WorkTypeFactory.create(title="Отделка")
        for _ in range(3):
            _item(scene, _typed_contract(scene, general.id), D("100"))
        finishing_contracts = [_typed_contract(scene, finishing.id) for _ in finishing_prices]
        items = [_item(scene, c, p) for c, p in zip(finishing_contracts, finishing_prices, strict=True)]
        _item(scene, _typed_contract(scene, None), D("55"))
        return SimpleNamespace(general=general, finishing=finishing, candidate=items[0])

    def test_price_ten_times_general_but_equal_to_finishing_is_not_suspicious(self, scene, admin_client):
        """Отделка по 1000 при генподряде по 100: ×10 к генподряду и ×1 к отделке."""
        self._mixed(scene, [D("1000")] * 5)

        response = _get(admin_client, URL)

        assert response["unresolved"] == []

    def test_price_ten_times_finishing_is_suspicious_and_shows_other_types(self, scene, admin_client):
        """Отделка 1000, 100 ×4: строка ×10 к отделке — выброс; генподряд (100) ей ×1, по нему
        подозрение не ставится, а группа есть в `other_types`; группа без вида — тоже, последней."""
        fx = self._mixed(scene, [D("1000")] + [D("100")] * 4)

        response = _get(admin_client, URL)

        assert [row["position_item_id"] for row in response["unresolved"]] == [fx.candidate.id]
        row = response["unresolved"][0]
        assert [f["direction"] for f in row["facts"]] == ["up"]
        assert row["facts"][0]["contracts"] == 5  # группа выброса — отделка, не генподряд
        other = row["prices"]["other_types"]
        assert [o["work_type"] for o in other] == [
            {"id": fx.general.id, "title": "Генподряд"},
            None,
        ]
        assert [len(o["contracts"]) for o in other] == [3, 1]
        assert other[0]["usual"] == "100"
        assert other[0]["homogeneous"] is True
        assert other[1]["usual"] is None
        assert {c["contract_id"] for o in other for c in o["contracts"]}.isdisjoint(
            {c["contract_id"] for c in row["prices"]["contracts"]}
        )

    def test_panel_matches_list_for_other_types(self, scene, admin_client):
        fx = self._mixed(scene, [D("1000")] + [D("100")] * 4)
        row = _get(admin_client, URL)["unresolved"][0]
        own_contract = row["contract"]["id"]

        panel = crud_suspicious.analog_suspicions(scene.db, {fx.candidate.id: own_contract})

        assert panel[fx.candidate.id]["suspicion"]["prices"] == row["prices"]

    def test_merged_group_would_be_homogeneous_but_types_are_split(self, scene, admin_client):
        """Против пустого прохождения: 16 генподрядов по 100 и 5 отделок по 1000 в одной группе были бы
        однородны (Q3 = 100) и дали бы выброс ×10 по отделке; по видам отделка равна себе — подозрения нет."""
        general = scene.f.WorkTypeFactory.create(title="Генподряд")
        finishing = scene.f.WorkTypeFactory.create(title="Отделка")
        for _ in range(16):
            _item(scene, _typed_contract(scene, general.id), D("100"))
        for _ in range(5):
            _item(scene, _typed_contract(scene, finishing.id), D("1000"))

        assert _get(admin_client, URL)["unresolved"] == []
