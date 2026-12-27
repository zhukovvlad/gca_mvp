import type { Location } from "react-router-dom";

import type { AgreedBasis, Decimal } from "@/types/domain";

import { formatMoney } from "./money";

/** Несохранённое в открытой строке: набранное и то, с чем оно сравнивается. */
export interface LineDraft {
  positionItemId: number;
  /** Текст «Договорились» и база НДС, в которой он набран (фиксируется при первом изменении поля). */
  agreed: { text: string; basis: AgreedBasis } | null;
  comment: string | null;
  saved: SavedDecisions;
}

/**
 * Сохранённое, с чем сравнивается набранное. Сразу после записи известно только отправленное: у
 * «Договорились» — число в одной базе НДС, у комментария «К шаблону» — ничего (`null`).
 */
export interface SavedDecisions {
  agreed: { net: Decimal | null; shown: Decimal | null } | null;
  comment: string | null;
}

export type DraftField = "agreed" | "comment";

/** Порядок записи: «Договорились», затем комментарий. */
export const DRAFT_FIELDS: readonly DraftField[] = ["agreed", "comment"];

/** Ввод как есть, но без пробелов и с точкой: проверку числа делает сервер. */
export const normalizeInput = (text: string) => text.replace(/\s/g, "").replace(/,/g, ".");

/** Число для поля ввода: два знака, без разделителей разрядов. */
export const inputText = (value: Decimal) => normalizeInput(formatMoney(value, ""));

/** Поля с правкой. */
export function dirtyFields(draft: LineDraft | null): DraftField[] {
  if (draft === null) return [];
  const fields: DraftField[] = [];
  const { agreed, comment, saved } = draft;
  if (agreed !== null) {
    // Сравнение — в базе черновика, а не текущего режима: переключение режима черновик не трогает.
    const price = saved.agreed?.[agreed.basis] ?? null;
    const savedText = price === null ? "" : inputText(price);
    // Пустое поле у строки без решения — не правка: удалять нечего.
    if (agreed.text !== savedText && !(normalizeInput(agreed.text) === "" && saved.agreed === null)) {
      fields.push("agreed");
    }
  }
  if (comment !== null && comment !== saved.comment) fields.push("comment");
  return fields;
}

/** Уводит ли переход от открытой строки: другой экран или другая строка. */
export function leavesLine(from: Location, to: Location): boolean {
  // Сессия истекла: сохранить уже нельзя, спрашивать не о чем.
  if (to.pathname === "/login") return false;
  return (
    from.pathname !== to.pathname ||
    new URLSearchParams(from.search).get("line") !== new URLSearchParams(to.search).get("line")
  );
}
