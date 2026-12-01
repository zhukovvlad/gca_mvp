import { formatDate } from "@/lib/format";
import type { ObjectCard, ObjectCardContract, ObjectCardTender } from "@/types/domain";

/** Группа «Работ на объекте»: один вид работ (`key = null` — вид не указан). */
export interface WorkGroup {
  key: number | null;
  title: string | null;
  /** Тендеры группы по `created_at`; договоры тендера — по `signed_date`. */
  tenders: Array<{ tender: ObjectCardTender; contracts: ObjectCardContract[] }>;
  /** Договоры без тендера — после тендеров, по `signed_date`. */
  contracts: ObjectCardContract[];
}

function byCreatedAt(a: ObjectCardTender, b: ObjectCardTender): number {
  return a.created_at.localeCompare(b.created_at) || a.id - b.id;
}

function bySignedDate(a: ObjectCardContract, b: ObjectCardContract): number {
  return a.signed_date.localeCompare(b.signed_date) || a.id - b.id;
}

/**
 * Группирует тендеры и договоры объекта по виду работ (спека «Объект первым» §4.3).
 *
 * Договор с тендером лежит под своим тендером — в группе тендера, даже если вид договора и
 * тендера по старым данным разошёлся. Договор без тендера (или с тендером, которого в ответе нет)
 * идёт в группу своего вида. Группы — по названию вида (`ru`), группа без вида — последней.
 */
export function groupObjectWorks(card: ObjectCard): WorkGroup[] {
  const groups = new Map<number | null, WorkGroup>();
  const groupOf = (type: { id: number; title: string } | null): WorkGroup => {
    const key = type?.id ?? null;
    let group = groups.get(key);
    if (!group) {
      group = { key, title: type?.title ?? null, tenders: [], contracts: [] };
      groups.set(key, group);
    }
    return group;
  };

  const known = new Set(card.tenders.map((t) => t.id));
  const underTender = new Map<number, ObjectCardContract[]>();
  const free: ObjectCardContract[] = [];
  for (const contract of card.contracts) {
    if (contract.tender_id !== null && known.has(contract.tender_id)) {
      const list = underTender.get(contract.tender_id) ?? [];
      list.push(contract);
      underTender.set(contract.tender_id, list);
    } else {
      free.push(contract);
    }
  }

  for (const tender of [...card.tenders].sort(byCreatedAt)) {
    groupOf(tender.work_type).tenders.push({
      tender,
      contracts: [...(underTender.get(tender.id) ?? [])].sort(bySignedDate),
    });
  }
  for (const contract of [...free].sort(bySignedDate)) {
    groupOf(contract.work_type).contracts.push(contract);
  }

  return [...groups.values()].sort((a, b) => {
    if (a.title === null) return b.title === null ? 0 : 1;
    if (b.title === null) return -1;
    return a.title.localeCompare(b.title, "ru");
  });
}

/** Состояние тендера (§5): «идёт, этап N» / «идёт» / «победитель выбран» / «договор не заключён». */
export function tenderStateLabel(t: ObjectCardTender): string {
  if (t.state === "awarded") return "победитель выбран";
  if (t.state === "not_concluded") return "договор не заключён";
  return t.last_stage_no === null ? "идёт" : `идёт, этап ${t.last_stage_no}`;
}

/** Строка истории (§5): «Этап K: победитель …, договор не заключён дд.мм.гггг». */
export function historyLine(h: ObjectCardTender["history"][number]): string {
  const base = `Этап ${h.stage_no}: победитель ${h.contractor_title}, договор не заключён`;
  return h.not_concluded_on ? `${base} ${formatDate(h.not_concluded_on)}` : base;
}
