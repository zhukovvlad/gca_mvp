"""Помощники сцен «Строка в смете договора» (спека §9): ветка разделов сметы
договора, ДС, строка без базы НДС и строка сметы КП. Данные вымышленные."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from models import Contract, Estimate, PositionItem, Proposal, ProposalSummaryLine
from parser.constants import JSON_KEY_TOTAL_COST_INCLUDING_VAT

D = Decimal


@dataclass
class BranchScene:
    """Договор с базовой сметой и сметой ДС № 1.

    Базовая смета (ставка НДС предложения 20, итог с НДС 1200.00), один раздел
    «5» (корень) с подразделами «5.2» и «5.3». Записи «5.2» заведены так, что
    «10» вставлена РАНЬШЕ «9» (её `id` меньше): порядок файла — по
    `length(key), key`, а не по `id`. Рядом с найденной строкой — запись без
    цены (`item_null`) и запись с файловым нулём (`item_zero`), подраздел
    «5.2.1» с записью внутри. Смета ДС — одно предложение без заявленной
    ставки, в нём одна запись `no_base_item`.
    """

    contract: Contract
    base: Estimate
    amendment: Estimate
    proposal: Proposal
    amendment_proposal: Proposal
    ch5: PositionItem
    ch52: PositionItem
    item10: PositionItem
    item9: PositionItem
    item_null: PositionItem
    item_zero: PositionItem
    sub: PositionItem
    sub_item: PositionItem
    ch53: PositionItem
    item53: PositionItem
    ch5_own_item: PositionItem
    no_base_item: PositionItem

    @property
    def expected_rows_52(self) -> list[int]:
        """Порядок записей «5.2» в файле: «9», «10», без цены, ноль, подраздел."""
        return [
            self.item9.id,
            self.item10.id,
            self.item_null.id,
            self.item_zero.id,
            self.sub.id,
        ]


def add_chapter(
    factories, proposal: Proposal, key: str, number: str, *, parent: PositionItem | None = None,
    total: Decimal | None = D("1000.00"), title: str | None = None,
) -> PositionItem:
    return factories.PositionItemFactory.create(
        proposal=proposal,
        position_key_in_proposal=key,
        is_chapter=True,
        chapter_number_in_proposal=number,
        job_title_in_proposal=title or f"Раздел {number}",
        chapter_item_id=None if parent is None else parent.id,
        quantity=None,
        suggested_quantity=None,
        unit_cost_total=None,
        total_cost_total=total,
    )


def add_item(
    factories, proposal: Proposal, key: str, *, chapter: PositionItem | None, number: str | None = None,
    **fields,
) -> PositionItem:
    return factories.PositionItemFactory.create(
        proposal=proposal,
        position_key_in_proposal=key,
        item_number_in_proposal=number,
        chapter_item_id=None if chapter is None else chapter.id,
        **fields,
    )


def contract_proposal(
    db, factories, contract: Contract, *, amendment_no: int | None = None,
    vat_rate: Decimal | None = D("20"), total_with_vat: Decimal | None = None,
) -> tuple[Estimate, Proposal]:
    """Смета договора из одного лота и одного предложения."""
    estimate = factories.EstimateFactory.create(contract=contract, amendment_no=amendment_no)
    lot = factories.LotFactory.create(estimate=estimate)
    proposal = factories.ProposalFactory.create(lot=lot, vat_rate=vat_rate)
    if total_with_vat is not None:
        db.add(ProposalSummaryLine(
            proposal_id=proposal.id,
            summary_key=JSON_KEY_TOTAL_COST_INCLUDING_VAT,
            job_title="Итого по смете",
            total_cost=total_with_vat,
        ))
        db.flush()
    return estimate, proposal


def branch_scene(db, factories) -> BranchScene:
    contract = factories.ContractFactory.create()
    base, proposal = contract_proposal(db, factories, contract, total_with_vat=D("1200.00"))
    amendment, amendment_proposal = contract_proposal(
        db, factories, contract, amendment_no=1, vat_rate=None
    )

    ch5 = add_chapter(factories, proposal, "ch_5", "5", total=D("9000.00"))
    ch5_own_item = add_item(
        factories, proposal, "ch5_own", chapter=ch5, number="5.0",
        unit_cost_total=D("55.00"), total_cost_total=D("550.00"),
    )
    ch52 = add_chapter(factories, proposal, "ch_5_2", "5.2", parent=ch5, total=D("3000.00"))
    # «10» вставлена первой: её id меньше, чем у «9».
    item10 = add_item(
        factories, proposal, "10", chapter=ch52, number="10",
        quantity=D("1"), suggested_quantity=D("10"),
        unit_cost_materials=D("40.10"), unit_cost_works=D("59.90"),
        unit_cost_total=D("100.00"), total_cost_total=D("1000.00"),
    )
    item9 = add_item(
        factories, proposal, "9", chapter=ch52, number="9",
        quantity=D("7"), suggested_quantity=None,
        unit_cost_materials=D("1.5000"), unit_cost_works=D("2.2500"),
        unit_cost_total=D("123.4500"), total_cost_total=D("864.1500"),
    )
    item_null = add_item(
        factories, proposal, "n0", chapter=ch52, number="11",
        unit_cost_materials=None, unit_cost_works=None, unit_cost_total=None, total_cost_total=None,
    )
    item_zero = add_item(
        factories, proposal, "z0", chapter=ch52, number="12",
        unit_cost_materials=D("0.00"), unit_cost_works=D("0.00"),
        unit_cost_total=D("0.00"), total_cost_total=D("0.00"),
    )
    sub = add_chapter(factories, proposal, "sub_5_2_1", "5.2.1", parent=ch52, total=D("700.00"))
    sub_item = add_item(
        factories, proposal, "sub_item", chapter=sub, number="1",
        unit_cost_total=D("70.00"), total_cost_total=D("700.00"),
    )
    ch53 = add_chapter(factories, proposal, "ch_5_3", "5.3", parent=ch5, total=D("2000.00"))
    item53 = add_item(
        factories, proposal, "item_5_3", chapter=ch53, number="1",
        unit_cost_total=D("30.00"), total_cost_total=D("300.00"),
    )

    amendment_chapter = add_chapter(factories, amendment_proposal, "ch_a", "1", total=D("10.00"))
    no_base_item = add_item(
        factories, amendment_proposal, "a1", chapter=amendment_chapter, number="1",
        unit_cost_total=D("10.00"), total_cost_total=D("10.00"),
    )
    db.flush()
    return BranchScene(
        contract=contract, base=base, amendment=amendment, proposal=proposal,
        amendment_proposal=amendment_proposal, ch5=ch5, ch52=ch52, item10=item10, item9=item9,
        item_null=item_null, item_zero=item_zero, sub=sub, sub_item=sub_item, ch53=ch53,
        item53=item53, ch5_own_item=ch5_own_item, no_base_item=no_base_item,
    )


def kp_scene(db, factories, *, kp_vat_rate: Decimal | None = D("16.50")):
    """Строка сметы КП: тендер → этап → оффер → смета оффера → запись.
    Возвращает `(item, offer, round, tender)`."""
    tender = factories.TenderFactory.create()
    rnd = factories.TenderRoundFactory.create(tender=tender, stage_no=2)
    offer = factories.OfferFactory.create(round=rnd)
    estimate = factories.EstimateFactory.create(contract=None, offer=offer)
    lot = factories.LotFactory.create(estimate=estimate)
    proposal = factories.ProposalFactory.create(lot=lot, vat_rate=kp_vat_rate)
    item = add_item(
        factories, proposal, "kp1", chapter=None, number="1",
        job_title_in_proposal="Строка предложения", unit_cost_total=D("200.00"),
    )
    db.flush()
    return item, offer, rnd, tender


def bulk_scene(db, factories, chapters: int) -> tuple[Contract, PositionItem]:
    """Смета с `chapters` разделами верхнего уровня по три записи в каждом;
    возвращает договор и запись последнего раздела."""
    contract = factories.ContractFactory.create()
    _, proposal = contract_proposal(db, factories, contract)
    target = None
    for index in range(chapters):
        chapter = add_chapter(factories, proposal, f"c{index}", str(index + 1))
        for slot in range(3):
            target = add_item(
                factories, proposal, f"c{index}_i{slot}", chapter=chapter, number=str(slot + 1),
            )
    db.flush()
    assert target is not None
    return contract, target
