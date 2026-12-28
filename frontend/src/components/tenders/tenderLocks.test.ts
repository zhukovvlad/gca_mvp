import { describe, expect, it } from "vitest";

import { lockReason } from "./tenderLocks";
import { sampleTenderAward, sampleTenderCard } from "@/test/fixtures";
import type { TenderAward, TenderAwardEvent, TenderCard } from "@/types/domain";

/** Этапы 3001 (первый) и 3002 (последний); участники 501 и 502, в финале КП со сметой у обоих. */
const base: TenderCard = {
  ...sampleTenderCard,
  cells: sampleTenderCard.cells.map((c) => {
    if (c.round_id !== 3002) return c;
    return { ...c, offer_id: c.package_id === 501 ? 7003 : 7002, estimate_id: c.package_id === 501 ? 8003 : 8002 };
  }),
};

const event = (over: Partial<TenderAwardEvent>): TenderAwardEvent => ({
  award_id: 6,
  kind: "awarded",
  package_id: 501,
  contractor_title: "ООО Альфа",
  round_id: 3002,
  stage_no: 2,
  awarded_at: "2025-12-22T10:00:00Z",
  not_concluded_on: null,
  note: null,
  by_email: "a@example.com",
  is_active: false,
  ...over,
});

/** Отметка на пакете 501 этапа 3002 закрыта записью «договор не заключён». */
const closedHistory = [
  event({}),
  event({ kind: "not_concluded", awarded_at: null, not_concluded_on: "2026-01-15" }),
];

const active: TenderAward = { ...sampleTenderAward, package_id: 502, round_id: 3002 };
const withContract: TenderAward = { ...active, contract: { id: 1, contract_number: "1", signed_date: "2026-01-01" } };

const card = (over: Partial<TenderCard>): TenderCard => ({ ...base, ...over });
const marked = card({ award: active });
const signed = card({ award: withContract });
const closed = card({ award_history: closedHistory });
const both = card({ award: active, award_history: closedHistory });

const NEW_ROUND = "Отмечен победитель. Снимите отметку или запишите, что договор не заключён";
const HISTORY = "В истории тендера есть отметка победителя, она удаляется только вместе с тендером";

describe("lockReason: новый этап", () => {
  it("закрыт только действующей отметкой", () => {
    expect(lockReason(base, "add_round")).toBeNull();
    expect(lockReason(marked, "add_round")).toBe(NEW_ROUND);
    expect(lockReason(signed, "add_round")).toBe("По отметке победителя есть договор: новый этап добавить нельзя.");
    expect(lockReason(closed, "add_round")).toBeNull();
    expect(lockReason(both, "add_round")).toBe(NEW_ROUND);
  });
});

describe("lockReason: замена файла", () => {
  const at = { roundId: 3002 };

  it("отмеченный этап закрыт при обеих отметках, чужой — открыт", () => {
    expect(lockReason(base, "replace_file", at)).toBeNull();
    expect(lockReason(marked, "replace_file", at)).toBe("По этому файлу выбран победитель");
    expect(lockReason(signed, "replace_file", at)).toBe("По этому файлу выбран победитель");
    expect(lockReason(closed, "replace_file", at)).toBe(
      "По этому файлу выбирали победителя. Для переторжки добавьте новый этап",
    );
    expect(lockReason(both, "replace_file", at)).toBe("По этому файлу выбран победитель");
    for (const state of [marked, closed, both]) {
      expect(lockReason(state, "replace_file", { roundId: 3001 })).toBeNull();
    }
  });
});

describe("lockReason: удаление этапа", () => {
  const at = { roundId: 3002 };

  it("действующая отметка советует снять её, договор — нет; закрытая важнее действующей", () => {
    expect(lockReason(base, "delete_round", at)).toBeNull();
    expect(lockReason(marked, "delete_round", at)).toBe("По этапу отмечен победитель: сначала снимите отметку");
    expect(lockReason(signed, "delete_round", at)).toBe("По этапу отмечен победитель, есть договор");
    expect(lockReason(closed, "delete_round", at)).toBe(HISTORY);
    expect(lockReason(both, "delete_round", at)).toBe(HISTORY);
    expect(lockReason(both, "delete_round", { roundId: 3001 })).toBeNull();
  });
});

describe("lockReason: удаление участника", () => {
  it("по отметкам именно этого участника", () => {
    expect(lockReason(base, "delete_participant", { packageId: 502 })).toBeNull();
    expect(lockReason(marked, "delete_participant", { packageId: 502 })).toBe(
      "Это победитель: сначала снимите отметку",
    );
    expect(lockReason(signed, "delete_participant", { packageId: 502 })).toBe("Это победитель, по нему есть договор");
    expect(lockReason(marked, "delete_participant", { packageId: 501 })).toBeNull();
    expect(lockReason(closed, "delete_participant", { packageId: 501 })).toBe(HISTORY);
    expect(lockReason(closed, "delete_participant", { packageId: 502 })).toBeNull();
    expect(lockReason(both, "delete_participant", { packageId: 501 })).toBe(HISTORY);
    expect(lockReason(both, "delete_participant", { packageId: 502 })).toBe("Это победитель: сначала снимите отметку");
  });

  it("закрытая отметка того же участника важнее действующей и совета снять её не даёт", () => {
    const again = card({ award: { ...active, package_id: 501 }, award_history: closedHistory });
    expect(lockReason(again, "delete_participant", { packageId: 501 })).toBe(HISTORY);
  });
});

describe("lockReason: удаление тендера", () => {
  it("запрещён только договором по отметке", () => {
    for (const state of [base, marked, closed, both]) expect(lockReason(state, "delete_tender")).toBeNull();
    expect(lockReason(signed, "delete_tender")).toBe("По тендеру есть договор");
  });
});

describe("lockReason: отметка победителя", () => {
  const target = { packageId: 501 };

  it("при действующей отметке запрещена, после закрытой — разрешена по КП последнего этапа", () => {
    expect(lockReason(base, "award", target)).toBeNull();
    expect(lockReason(marked, "award", target)).toBe("Победитель уже отмечен");
    expect(lockReason(closed, "award", target)).toBeNull();
    expect(lockReason(both, "award", target)).toBe("Победитель уже отмечен");
  });

  it("без сметы на последнем этапе отмечать нечего", () => {
    // Исходная фикстура: у 501 финал пуст, у 502 — предложение без сметы.
    for (const packageId of [501, 502]) {
      expect(lockReason(sampleTenderCard, "award", { packageId })).toBe("Отмечают по КП последнего этапа");
    }
  });

  it("новый этап без файла тоже финальный", () => {
    const fresh = card({ rounds: [...base.rounds, { ...base.rounds[1], id: 3003, stage_no: 3 }] });
    expect(lockReason(fresh, "award", target)).toBe("Отмечают по КП последнего этапа");
  });
});
