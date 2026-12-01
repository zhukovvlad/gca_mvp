import { describe, expect, it } from "vitest";

import { sampleObjectCard } from "@/test/fixtures";
import type { ObjectCardContract, ObjectCardTender } from "@/types/domain";

import { groupObjectWorks, historyLine, tenderStateLabel } from "./objectWorks";

function tender(patch: Partial<ObjectCardTender> & { id: number }): ObjectCardTender {
  return {
    tender_number: `Т-${patch.id}`,
    title: `Тендер ${patch.id}`,
    work_type: null,
    rounds_count: 0,
    last_stage_no: null,
    state: "running",
    award: null,
    history: [],
    created_at: "2026-01-01T00:00:00Z",
    ...patch,
  };
}

function contract(patch: Partial<ObjectCardContract> & { id: number }): ObjectCardContract {
  return {
    contract_number: `Д-${patch.id}`,
    title: null,
    contractor_title: "ООО Подрядчик",
    total_amount: null,
    rate_class_title: "Жилые дома",
    signed_date: "2026-01-01",
    work_type: null,
    tender_id: null,
    award_id: null,
    estimates_count: 1,
    can_take_award_kp: false,
    import_job: null,
    ...patch,
  };
}

describe("groupObjectWorks", () => {
  it("группы идут по названию вида (ru), «без вида» — последней", () => {
    const card = sampleObjectCard();
    const groups = groupObjectWorks({
      ...card,
      tenders: [
        tender({ id: 1, work_type: { id: 3, title: "Ярославль" } }),
        tender({ id: 2, work_type: null }),
        tender({ id: 3, work_type: { id: 4, title: "Ёлки" } }),
        tender({ id: 4, work_type: { id: 5, title: "Абрикос" } }),
      ],
      contracts: [],
    });

    // «Ё» в русской сортировке стоит после «Е», но перед «Ж»: «Абрикос» < «Ёлки» < «Ярославль».
    expect(groups.map((g) => g.title)).toEqual(["Абрикос", "Ёлки", "Ярославль", null]);
    expect(groups.map((g) => g.key)).toEqual([5, 4, 3, null]);
  });

  it("договор с тендером лежит под своим тендером, даже если вид у него другой", () => {
    const groups = groupObjectWorks({
      ...sampleObjectCard(),
      tenders: [tender({ id: 1, work_type: { id: 1, title: "Генподряд" } })],
      contracts: [contract({ id: 10, tender_id: 1, work_type: { id: 2, title: "Фасады" } })],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe("Генподряд");
    expect(groups[0].tenders[0].contracts.map((c) => c.id)).toEqual([10]);
    expect(groups[0].contracts).toEqual([]);
  });

  it("договор без тендера идёт в группу своего вида, после тендеров, по дате подписания", () => {
    const groups = groupObjectWorks({
      ...sampleObjectCard(),
      tenders: [tender({ id: 1, work_type: { id: 2, title: "Фасады" } })],
      contracts: [
        contract({ id: 11, signed_date: "2026-05-01", work_type: { id: 2, title: "Фасады" } }),
        contract({ id: 12, signed_date: "2026-02-01", work_type: { id: 2, title: "Фасады" } }),
        contract({ id: 13, signed_date: "2026-03-01", work_type: null }),
      ],
    });

    expect(groups.map((g) => g.title)).toEqual(["Фасады", null]);
    expect(groups[0].tenders).toHaveLength(1);
    expect(groups[0].contracts.map((c) => c.id)).toEqual([12, 11]);
    expect(groups[1].tenders).toEqual([]);
    expect(groups[1].contracts.map((c) => c.id)).toEqual([13]);
  });

  it("тендеры в группе идут по created_at, договоры под тендером — по дате подписания", () => {
    const wt = { id: 1, title: "Генподряд" };
    const groups = groupObjectWorks({
      ...sampleObjectCard(),
      tenders: [
        tender({ id: 21, work_type: wt, created_at: "2026-03-01T00:00:00Z" }),
        tender({ id: 22, work_type: wt, created_at: "2026-01-01T00:00:00Z" }),
      ],
      contracts: [
        contract({ id: 31, tender_id: 22, signed_date: "2026-09-01" }),
        contract({ id: 32, tender_id: 22, signed_date: "2026-07-01" }),
      ],
    });

    expect(groups[0].tenders.map((t) => t.tender.id)).toEqual([22, 21]);
    expect(groups[0].tenders[0].contracts.map((c) => c.id)).toEqual([32, 31]);
  });

  it("пустой объект — ни одной группы", () => {
    expect(groupObjectWorks({ ...sampleObjectCard(), tenders: [], contracts: [] })).toEqual([]);
  });
});

describe("tenderStateLabel и historyLine (§5)", () => {
  it("идёт — с этапом и без", () => {
    expect(tenderStateLabel(tender({ id: 1, state: "running", last_stage_no: 2 }))).toBe(
      "идёт, этап 2"
    );
    expect(tenderStateLabel(tender({ id: 1, state: "running", last_stage_no: null }))).toBe("идёт");
  });

  it("победитель выбран и договор не заключён", () => {
    expect(tenderStateLabel(tender({ id: 1, state: "awarded" }))).toBe("победитель выбран");
    expect(tenderStateLabel(tender({ id: 1, state: "not_concluded" }))).toBe(
      "договор не заключён"
    );
  });

  it("строка истории — этап, победитель, дата", () => {
    expect(
      historyLine({ stage_no: 2, contractor_title: "ОСНОВА", not_concluded_on: "2026-11-12" })
    ).toBe("Этап 2: победитель ОСНОВА, договор не заключён 12.11.2026");
  });
});
