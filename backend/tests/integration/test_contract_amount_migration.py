"""Миграция 0035 «Сумма договора из сметы»: существующие договоры приводятся к правилу
(спека §2.1, §7; критерий 13). Сцена — сырым SQL на схеме `0034`; оракул — `estimate_amount`
на том же движке после подъёма. Данные выдуманы."""
from __future__ import annotations

from decimal import Decimal

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud.contract_amount import estimate_amount
from tests.integration.test_work_variants_schema import _scratch_alembic

pytestmark = pytest.mark.integration

_KEY = "total_cost_including_vat"

# (id договора, номер, ручная сумма, смета или None)
# смета: dict(totals=[...], rates=[...], base=, target=, amendment=)
_SCENES = [
    (971, "Т-1", "99", dict(totals=["150"])),                                     # итог без поправки
    (972, "Т-2", "5", dict(totals=["1000"], base="20", target="22")),             # пересчёт 20 -> 22
    (973, "Т-3", "55", dict(totals=["100", "200"])),                              # разные итоги лотов
    (974, "Т-4", "70", dict(totals=["100", "100"])),                              # единогласие
    (975, "Т-5", "40", dict(totals=["-50"])),                                     # отрицательный итог
    (976, "Т-6", "30", None),                                                     # без сметы
    (977, "Т-7", "60", dict(totals=["500"], amendment=1)),                        # только ДС
    (978, "Т-8", "80", dict(totals=["80"])),                                      # итог = ручной сумме
    (979, "Т-9", None, dict(totals=["120", "120"], rates=["20", "20"], target="22")),  # заявленная ставка
    (980, "Т-10", "25", dict(totals=["100"], target="22")),                       # цель без базы
    (981, "Т-11", "35", dict(totals=["NaN"])),                                    # итог не число
    (982, "Т-12", "45", dict(totals=["100", None])),                              # у лота нет строки итога
    (983, "Т-13", "50.00", dict(totals=["50"])),                                  # равно с другим масштабом
]
# Что должно получиться (id -> сумма).
_EXPECTED = {
    971: Decimal("150"), 972: Decimal("1016.67"), 973: Decimal("55"), 974: Decimal("100"),
    975: Decimal("40"), 976: Decimal("30"), 977: Decimal("60"), 978: Decimal("80"),
    979: Decimal("122.00"), 980: Decimal("25"), 981: Decimal("35"), 982: Decimal("45"),
    983: Decimal("50.00"),
}
_STATES = {
    971: "estimate", 972: "estimate", 973: "no_total", 974: "estimate",
    975: "negative_total", 976: "none", 977: "none", 978: "estimate",
    979: "estimate", 980: "no_total", 981: "no_total", 982: "no_total", 983: "estimate",
}


def _num(value: str | None) -> str:
    return "NULL" if value is None else f"'{value}'::numeric"


def _seed(conn) -> None:
    conn.execute(sa.text("INSERT INTO objects (id, title, address) VALUES (971, 'Корпус', 'addr')"))
    conn.execute(sa.text(
        "INSERT INTO contractors (id, title, inn, address, accreditation) "
        "VALUES (971, 'scratch', '7700000971', 'addr', 'yes')"
    ))
    estimate_id = 0
    for cid, number, manual, estimate in _SCENES:
        conn.execute(sa.text(
            "INSERT INTO contracts (id, object_id, contractor_id, contract_number, signed_date, "
            f"total_amount) VALUES ({cid}, 971, 971, '{number}', '2026-01-01', {_num(manual)})"
        ))
        if estimate is None:
            continue
        estimate_id += 1
        amendment = estimate.get("amendment")
        conn.execute(sa.text(
            "INSERT INTO estimates (id, contract_id, amendment_no, vat_rate_base_override, "
            f"vat_rate_target) VALUES ({estimate_id}, {cid}, {amendment or 'NULL'}, "
            f"{_num(estimate.get('base'))}, {_num(estimate.get('target'))})"
        ))
        rates = estimate.get("rates", [])
        for index, total in enumerate(estimate["totals"]):
            row_id = cid * 10 + index
            rate = rates[index] if index < len(rates) else None
            conn.execute(sa.text(
                "INSERT INTO lots (id, estimate_id, lot_key, lot_title) "
                f"VALUES ({row_id}, {estimate_id}, 'k{row_id}', 'Лот')"
            ))
            conn.execute(sa.text(
                f"INSERT INTO proposals (id, lot_id, contractor_id, vat_rate) "
                f"VALUES ({row_id}, {row_id}, 971, {_num(rate)})"
            ))
            if total is not None:
                conn.execute(sa.text(
                    "INSERT INTO proposal_summary_lines (proposal_id, summary_key, job_title, "
                    f"total_cost) VALUES ({row_id}, '{_KEY}', 'Итого', {_num(total)})"
                ))


_AMOUNTS = "SELECT id, total_amount FROM contracts ORDER BY id"
_UPDATED = "SELECT id, updated_at FROM contracts ORDER BY id"
_VERSION = "SELECT version_num FROM alembic_version"


def _warnings(capfd) -> list[str]:
    # Журнал alembic выводит `fileConfig` из env.py на stderr (см. test_object_class_migration):
    # перехват — по дескриптору, а не `caplog`.
    return [ln for ln in capfd.readouterr().err.splitlines() if ln.startswith("WARNI")]


@pytest.mark.migration_roundtrip
class TestContractAmountMigration0035:
    def test_contracts_follow_the_rule_and_changes_are_logged(self, capfd):
        with _scratch_alembic("0035 scene") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0034")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _seed(conn)
                    before = dict(conn.execute(sa.text(_AMOUNTS)).all())
                    stamps = dict(conn.execute(sa.text(_UPDATED)).all())
                capfd.readouterr()
                command.upgrade(cfg, "0035")
                with engine.connect() as conn:
                    after = dict(conn.execute(sa.text(_AMOUNTS)).all())
                    stamps_after = dict(conn.execute(sa.text(_UPDATED)).all())
                with Session(engine) as session:
                    oracle = {cid: estimate_amount(session, cid) for cid, *_ in _SCENES}
            finally:
                engine.dispose()
        warnings = _warnings(capfd)

        assert after == _EXPECTED
        assert stamps_after == stamps          # служебная отметка не трогается
        assert {cid: r.state for cid, r in oracle.items()} == _STATES
        for cid, result in oracle.items():
            want = result.amount if result.state == "estimate" else before[cid]
            assert after[cid] == want, cid

        # По строке на изменённый договор и на отрицательный итог; совпавшие (978, 983) — без строк.
        assert len(warnings) == 5
        text = "\n".join(warnings)
        assert "договор 971 «Т-1»: сумма 99 → 150" in text
        assert "договор 972 «Т-2»: сумма 5 → 1016.67" in text
        assert "договор 974 «Т-4»: сумма 70 → 100" in text
        assert "договор 979 «Т-9»: сумма None → 122.00" in text
        negative = [w for w in warnings if "отрицательный" in w]
        assert len(negative) == 1 and "договор 975 «Т-5»" in negative[0]
        changed = "\n".join(w for w in warnings if "отрицательный" not in w)
        for untouched in ("«Т-3»", "«Т-6»", "«Т-7»", "«Т-8»", "«Т-10»", "«Т-11»", "«Т-12»", "«Т-13»"):
            assert untouched not in changed

    def test_downgrade_keeps_the_amounts_and_version_steps_back(self):
        with _scratch_alembic("0035 downgrade") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0034")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _seed(conn)
                command.upgrade(cfg, "0035")
                with engine.connect() as conn:
                    upgraded = conn.execute(sa.text(_AMOUNTS)).all()
                command.downgrade(cfg, "0034")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_AMOUNTS)).all() == upgraded
                    assert conn.execute(sa.text(_VERSION)).scalar_one() == "0034"
            finally:
                engine.dispose()

    def test_second_upgrade_after_downgrade_passes_and_is_quiet(self, capfd):
        with _scratch_alembic("0035 roundtrip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0034")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _seed(conn)
                command.upgrade(cfg, "0035")
                with engine.connect() as conn:
                    upgraded = conn.execute(sa.text(_AMOUNTS)).all()
                command.downgrade(cfg, "0034")
                capfd.readouterr()
                command.upgrade(cfg, "0035")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_AMOUNTS)).all() == upgraded
                    assert conn.execute(sa.text(_VERSION)).scalar_one() == "0035"
            finally:
                engine.dispose()
        # Суммы уже по правилу: повторный подъём пишет только про отрицательный итог.
        warnings = _warnings(capfd)
        assert len(warnings) == 1 and "отрицательный" in warnings[0]

    def test_empty_database_upgrades_silently(self, capfd):
        with _scratch_alembic("0035 empty") as (command, cfg, _url):
            command.upgrade(cfg, "0034")
            capfd.readouterr()
            command.upgrade(cfg, "0035")
        assert _warnings(capfd) == []
