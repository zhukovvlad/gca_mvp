"""Деньги карточки тендера: `crud/tender_card_money.py`, номер участника и поля ответа карточки.

Сцены строятся помощниками экрана этапа; все названия и числа выдуманы.
"""

from __future__ import annotations

from decimal import Decimal

import pytest
import sqlalchemy as sa

from crud import tenders as crud_tenders
from crud.tender_card_money import load_card_money
from crud.tender_participants import participant_no
from models import Estimate, Lot, Offer, OfferPackage, PositionItem, Proposal, ProposalSummaryLine, TenderRound
from parser.constants import JSON_KEY_TOTAL_COST_INCLUDING_VAT
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import _ok as _offer_ok
from tests.integration.test_our_price_round_api import Stage, count_statements
from tests.integration.test_our_price_round_api import _ok as _round_ok

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def file_total(db, part, total):
    db.add(ProposalSummaryLine(proposal_id=part.proposal.id, summary_key=JSON_KEY_TOTAL_COST_INCLUDING_VAT,
                               job_title="ИТОГО", total_cost=total))
    db.flush()


def priced(stage_, rnd, title, unit_cost="100", *, vat=D("22"), package=None):
    """Участник с одной строкой в статье `R`; сумма КП в деньгах файла — `10 × unit_cost`."""
    part = stage_.participant(rnd, title, vat=vat, package=package)
    stage_.kp(part, D(unit_cost))
    return part


def align(db, stage_):
    """Сметы этапа — проекции одного файла: общие ключи лота и разделов. Импорт это гарантирует,
    а счётчик разноса на карточке без этого отказывает."""
    db.flush()
    estimates = sa.select(Estimate.id).join(Offer, Offer.id == Estimate.offer_id).join(
        TenderRound, TenderRound.id == Offer.round_id).where(TenderRound.tender_id == stage_.tender.id)
    for lot in db.execute(sa.select(Lot).where(Lot.estimate_id.in_(estimates))).scalars():
        lot.lot_key = "lot_1"
        for chapter in db.execute(
            sa.select(PositionItem).join(Proposal, Proposal.id == PositionItem.proposal_id)
            .where(Proposal.lot_id == lot.id, PositionItem.is_chapter.is_(True))
        ).scalars():
            chapter.position_key_in_proposal = f"раздел-{chapter.work_category_id}"
    db.flush()


def card(db, stage_):
    align(db, stage_)
    return crud_tenders.get_tender_card(db, stage_.tender.id)


def card_cell(body, rnd, part):
    (found,) = (c for c in body["cells"] if c["round_id"] == rnd.id and c["package_id"] == part.offer.package_id)
    return found


def card_participant(body, part):
    (found,) = (p for p in body["participants"] if p["package_id"] == part.offer.package_id)
    return found


class TestLoadCardMoney:
    def test_net_base_gross_and_file_total_of_each_estimate(self, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        stage.kp(part, D("12"))
        stage.kp(part, D("6"), cat="R2")
        stage.kp(part, D("3"), cat=None)
        file_total(db_session, part, D("252"))
        unknown = priced(stage, rnd, "Подрядчик Б", "7", vat=None)

        money = load_card_money(db_session, [part.estimate.id, unknown.estimate.id])

        own = money[part.estimate.id]
        assert (own.base, own.gross, own.file_total) == (D("20"), D("210"), D("252"))
        assert own.net.quantize(D("0.01")) == D("175.00")
        other = money[unknown.estimate.id]
        assert (other.net, other.base, other.gross, other.file_total) == (None, None, D("70"), None)

    def test_lots_with_different_file_totals_have_no_file_total(self, stage, db_session, factories):
        part = priced(stage, stage.round(), "Подрядчик А")
        second = factories.ProposalFactory.create(
            lot=factories.LotFactory.create(estimate=part.estimate), contractor=part.contractor, vat_rate=D("22"),
        )
        file_total(db_session, part, D("1220"))
        db_session.add(ProposalSummaryLine(proposal_id=second.id, summary_key=JSON_KEY_TOTAL_COST_INCLUDING_VAT,
                                           job_title="ИТОГО", total_cost=D("1300")))
        db_session.flush()

        assert load_card_money(db_session, [part.estimate.id])[part.estimate.id].file_total is None

    def test_no_estimates_no_queries(self, db_session):
        with count_statements(db_session) as seen:
            assert load_card_money(db_session, []) == {}

        assert seen == []

    def _estimates(self, stage_, db, rounds, participants):
        ids = []
        for _ in range(rounds):
            rnd = stage_.round()
            for index in range(participants):
                part = priced(stage_, rnd, f"Подрядчик {stage_._stage_no}-{index}")
                file_total(db, part, D("1220"))
                ids.append(part.estimate.id)
        return ids

    @pytest.mark.parametrize(("rounds", "participants"), [(1, 7), (4, 2), (4, 7)])
    def test_the_query_count_does_not_grow_with_participants_and_stages(
        self, stage, db_session, rounds, participants
    ):
        small = self._estimates(stage, db_session, 1, 2)
        big = self._estimates(stage, db_session, rounds, participants)
        with count_statements(db_session) as two:
            load_card_money(db_session, small)
        with count_statements(db_session) as many:
            found = load_card_money(db_session, big)

        assert len(found) == rounds * participants
        assert two and len(many) == len(two)

    def test_the_whole_card_asks_the_same_for_two_and_seven(self, stage, db_session):
        rnd = stage.round()
        for title in ("Подрядчик А", "Подрядчик Б"):
            file_total(db_session, priced(stage, rnd, title), D("1220"))
        align(db_session, stage)
        db_session.expire_all()
        with count_statements(db_session) as two:
            crud_tenders.get_tender_card(db_session, stage.tender.id)

        for index in range(5):
            file_total(db_session, priced(stage, rnd, f"Подрядчик {index}"), D("1220"))
        align(db_session, stage)
        db_session.expire_all()
        with count_statements(db_session) as seven:
            body = crud_tenders.get_tender_card(db_session, stage.tender.id)

        assert len(body["cells"]) == 7
        assert two and len(seven) == len(two)


class TestCardResponse:
    @pytest.mark.parametrize("vat", [D("22"), D("0")])
    def test_the_cell_sum_is_the_kp_total_of_the_stage_to_the_kopeck(self, member_client, stage, db_session, vat):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=vat)
        stage.kp(part, D("10.33"))
        stage.kp(part, D("7.77"), cat="R2")
        stage.kp(part, D("0.55"), cat=None)
        align(db_session, stage)

        response = member_client.get(f"/api/v1/tenders/{stage.tender.id}")
        assert response.status_code == 200, response.text
        on_card = card_cell(response.json(), rnd, part)
        on_stage = _round_ok(member_client, stage.tender, rnd)["participants"][0]

        assert on_card["kp_total"] == on_stage["totals"]["kp_total"]
        assert D(on_card["vat_rate"]) == vat

    def test_the_fields_of_the_card(self, stage, db_session, factories):
        r1, r2 = stage.round(), stage.round()
        a1 = priced(stage, r1, "Подрядчик А", "200")
        a2 = priced(stage, r2, "Подрядчик А", "150", package=a1.offer.package)
        b2 = priced(stage, r2, "Подрядчик Б", "100")
        file_total(db_session, a1, D("2000"))
        file_total(db_session, a2, D("1600"))
        baseline = factories.EstimateFactory.create(contract=None, round=r1)
        lot = factories.LotFactory.create(estimate=baseline)
        proposal = factories.ProposalFactory.create(lot=lot, contractor=None, vat_rate=D("20"), is_baseline=True)
        stage.line(proposal, "R", D("12"))
        db_session.add(ProposalSummaryLine(
            proposal_id=proposal.id, summary_key=JSON_KEY_TOTAL_COST_INCLUDING_VAT, job_title="ИТОГО",
            total_cost=D("121"),
        ))

        body = card(db_session, stage)

        first, last = body["rounds"]
        assert first["baseline_total"] == {"net": D("100.00"), "shown": D("120.00")}
        assert (first["baseline_total_including_vat"], last["baseline_total"]) == ("121", None)
        assert card_cell(body, r1, a1)["total_including_vat"] == "2000"
        assert card_cell(body, r2, b2)["total_including_vat"] is None
        assert card_cell(body, r1, a1)["file_check"]["state"] == "converged"
        assert card_cell(body, r2, a2)["file_check"] == {
            "state": "diverged", "delta": D("-100.00"), "reason": None,
        }
        assert card_cell(body, r2, b2)["file_check"]["state"] == "unavailable"
        assert card_cell(body, r2, a2)["change"]["from_round_id"] == r1.id
        assert card_cell(body, r2, a2)["change"]["pct"] == "-25.0"
        assert card_participant(body, a2)["bargain"]["to_round_id"] == r2.id
        assert card_participant(body, b2)["bargain"]["reason"] == "single_offer"
        assert card_participant(body, b2)["final"]["rank"] == 1
        assert body["verdict"]["kind"] == "lowest"
        assert (body["verdict"]["round_id"], body["verdict"]["package_id"]) == (r2.id, b2.offer.package_id)

    def test_a_tender_without_stages_and_a_stage_with_a_kp_without_an_estimate(self, stage, db_session):
        assert card(db_session, stage)["verdict"] is None
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", estimate=False)

        body = card(db_session, stage)

        assert body["verdict"] is None
        assert card_cell(body, rnd, part)["kp_total"] is None
        assert card_cell(body, rnd, part)["file_check"] is None
        assert card_participant(body, part) == {
            **card_participant(body, part), "no": 1, "bargain": None, "final": None,
        }


class TestPriceRanks:
    def test_one_place_on_the_card_the_stage_and_the_offer(self, member_client, stage):
        rnd = stage.round()
        # одна сумма без НДС при разных ставках
        cheap = priced(stage, rnd, "Подрядчик Г", "120", vat=D("20"))
        dear = priced(stage, rnd, "Подрядчик А", "300")
        same = priced(stage, rnd, "Подрядчик Б", "122")
        unknown = priced(stage, rnd, "Подрядчик В", "1", vat=None)
        empty = stage.participant(rnd, "Подрядчик Д", estimate=False)
        parts = (cheap, dear, same, unknown, empty)
        expected = dict(zip((p.offer.id for p in parts), (1, 3, 1, None, None), strict=True))
        align(stage.db, stage)

        response = member_client.get(f"/api/v1/tenders/{stage.tender.id}")
        assert response.status_code == 200, response.text
        on_card = {p.offer.id: card_cell(response.json(), rnd, p)["rank"] for p in parts}
        on_stage = {p["offer_id"]: p["rank"] for p in _round_ok(member_client, stage.tender, rnd)["participants"]}
        on_offer = _offer_ok(member_client, stage.tender, rnd, dear)

        assert on_card == expected
        assert on_stage == expected
        assert {n["offer_id"]: n["rank"] for n in on_offer["round_offers"]} == expected
        assert on_offer["participants"][0]["rank"] == 3


class TestParticipantNumbers:
    def _scene(self, stage_):
        """Номера по порядку заведения: Я — 1, Б — 2, А — 3; Б пропустил второй этап."""
        r1, r2 = stage_.round(), stage_.round()
        ya1 = priced(stage_, r1, "Подрядчик Я")
        priced(stage_, r1, "Подрядчик Б")
        a1 = priced(stage_, r1, "Подрядчик А")
        ya2 = priced(stage_, r2, "Подрядчик Я", package=ya1.offer.package)
        a2 = priced(stage_, r2, "Подрядчик А", package=a1.offer.package)
        stage_.db.flush()
        return (r1, r2), (ya1, ya2), (a1, a2)

    def test_the_number_is_the_order_of_the_packages(self, stage, db_session, factories):
        _, (ya1, _), (a1, _) = self._scene(stage)
        foreign = factories.OfferPackageFactory.create(tender=factories.TenderFactory.create())
        db_session.flush()

        numbers = dict(db_session.execute(
            sa.select(OfferPackage.id, participant_no()).where(OfferPackage.tender_id == stage.tender.id)
        ).all())

        assert numbers[ya1.offer.package_id] == 1
        assert numbers[a1.offer.package_id] == 3
        assert sorted(numbers.values()) == [1, 2, 3]
        assert foreign.id not in numbers

    def test_participant_removed_after_the_list_was_read_does_not_break_the_card(self, stage, db_session, monkeypatch):
        """Удаление ложится сразу за чтением участников: карточка отвечает тем набором, который прочла."""
        self._scene(stage)
        align(db_session, stage)
        gone = db_session.execute(
            sa.select(OfferPackage.id).where(OfferPackage.tender_id == stage.tender.id).order_by(OfferPackage.id)
        ).scalars().first()
        removed = []

        def remove(state):
            if removed or "offer_packages" not in str(state.statement):
                return None
            result = state.invoke_statement().freeze()
            removed.append(gone)
            db_session.execute(sa.delete(Offer).where(Offer.package_id == gone).execution_options(
                synchronize_session=False))
            db_session.execute(sa.delete(OfferPackage).where(OfferPackage.id == gone).execution_options(
                synchronize_session=False))
            return result()

        sa.event.listen(db_session, "do_orm_execute", remove)
        try:
            body = crud_tenders.get_tender_card(db_session, stage.tender.id)
        finally:
            sa.event.remove(db_session, "do_orm_execute", remove)

        assert removed == [gone]
        assert {p["title"]: p["no"] for p in body["participants"]} == {
            "Подрядчик А": 3, "Подрядчик Б": 2, "Подрядчик Я": 1,
        }

    def test_one_number_on_the_card_the_stage_the_offer_and_the_summary(self, member_client, stage):
        (_, r2), (ya1, ya2), (a1, a2) = self._scene(stage)
        align(stage.db, stage)

        response = member_client.get(f"/api/v1/tenders/{stage.tender.id}")
        assert response.status_code == 200, response.text
        on_card = {p["title"]: p["no"] for p in response.json()["participants"]}
        on_stage = _round_ok(member_client, stage.tender, r2)["participants"]
        on_offer = _offer_ok(member_client, stage.tender, r2, a2)
        summary = member_client.get(
            f"/api/v1/tenders/{stage.tender.id}/stage-summary",
            params={"offers": [a1.offer.id, a2.offer.id]},
        )
        assert summary.status_code == 200, summary.text

        assert on_card == {"Подрядчик А": 3, "Подрядчик Б": 2, "Подрядчик Я": 1}
        # на этапе номера идут с пропуском, порядок строк — по названию
        assert [(p["contractor"]["title"], p["no"]) for p in on_stage] == [("Подрядчик А", 3), ("Подрядчик Я", 1)]
        assert [(n["contractor"]["title"], n["no"]) for n in on_offer["round_offers"]] == [
            ("Подрядчик А", 3), ("Подрядчик Я", 1),
        ]
        assert on_offer["participants"][0]["no"] == 3
        assert summary.json()["participant"]["no"] == 3


class TestConvergenceAgreesWithTheSummary:
    @pytest.mark.parametrize("total", [D("1220"), D("1000"), None], ids=["converged", "diverged", "unavailable"])
    def test_the_same_state_and_delta_on_the_same_estimates(self, member_client, stage, db_session, total):
        r1, r2 = stage.round(), stage.round()
        first = priced(stage, r1, "Подрядчик А", "122")
        second = priced(stage, r2, "Подрядчик А", "122", package=first.offer.package, vat=None)
        for part in (first, second):
            if total is not None:
                file_total(db_session, part, total)
        align(db_session, stage)

        body = member_client.get(f"/api/v1/tenders/{stage.tender.id}").json()
        summary = member_client.get(
            f"/api/v1/tenders/{stage.tender.id}/stage-summary",
            params={"offers": [first.offer.id, second.offer.id]},
        ).json()

        for rnd, column in zip((r1, r2), summary["columns"], strict=True):
            check = card_cell(body, rnd, first)["file_check"]
            conv = column["convergence"]
            state = {True: "converged", False: "diverged", None: "unavailable"}[conv["converged"]]
            assert (check["state"], check["delta"], check["reason"]) == (state, conv["delta"], conv["reason"])
