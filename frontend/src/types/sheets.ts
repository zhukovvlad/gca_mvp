/** Ответы API «Ведомостей» (`backend/routers/sheets.py`). Количества и площади приходят строками. */

export type FindingKind = "article" | "typo" | "question";

export type SheetColumn =
  | "number"
  | "article"
  | "title"
  | "comment"
  | "unit"
  | "quantity"
  | "offered_quantity";

export interface SheetObjectRef {
  id: number;
  title: string;
  area: string | null;
}

/** Числа НЕРЕШЁННЫХ групп; сколько всего — длина `groups`. */
export interface SheetCounts {
  questions: number;
  typos: number;
  articles: number;
  open: number;
}

export interface SheetAmount {
  net: string;
  shown: string;
}

/** Вилка ориентира в строке списка. */
export interface SheetEstimateHead {
  reason: "no_work_type" | "no_series" | "no_area" | null;
  month: string;
  vat_rate: string;
  series: { id: number; name: string } | null;
  low: SheetAmount | null;
  high: SheetAmount | null;
  counted: number;
  total: number;
  sections_without_article: number;
  is_full: boolean;
}

export interface SheetHead {
  id: number;
  revision: number;
  filename: string;
  object: SheetObjectRef | null;
  area: string | null;
  uploaded_by: { id: number; email: string | null };
  uploaded_at: string;
  can_delete: boolean;
}

export interface SheetListItem extends SheetHead {
  counts: SheetCounts;
  estimate: SheetEstimateHead;
}

export interface SheetLine {
  row_no: number;
  kind: "section" | "work";
  number: string | null;
  article: string | null;
  title: string;
  unit: string | null;
  quantity: string | null;
  comment: string | null;
}

export interface SheetRowDecision {
  action: "accept" | "keep" | "answer";
  value: string | null;
  by: string | null;
  at: string;
}

export interface SheetFindingRow extends SheetLine {
  key: string;
  chain: string[];
  /** `row_no` раздела верхнего уровня и части. */
  section: number | null;
  part: number | null;
  /** Значение исправляемой ячейки. */
  text: string | null;
  editable: boolean;
  choices: { code: string; label: string }[];
  context: SheetLine[];
  decision: SheetRowDecision | null;
}

export interface SheetFindingGroup {
  id: string;
  kind: FindingKind;
  important: boolean;
  rule: string;
  column: SheetColumn;
  fragment: string | null;
  replacement: string | null;
  why: string | null;
  title: string;
  rows: SheetFindingRow[];
}

export interface SheetSection {
  row_no: number;
  number: string | null;
  title: string;
  part?: number | null;
}

export interface SheetSectionCount extends SheetSection {
  total: number;
  open: number;
}

export interface SheetModelState {
  total: number | null;
  done: number;
  running: number;
  queued: number;
  waiting_budget: number;
  budget_frees_at: string | null;
  needs_confirm: number | null;
  never_sent: boolean;
  failed: number;
  failed_hashes: string[];
  price_usd: string | null;
  retry_price_usd: string;
  worker_on: boolean;
}

export interface SheetCheck extends SheetHead {
  sheet_name: string;
  looks_like_offer: boolean;
  work_rows: number;
  parts: SheetSection[];
  sections: SheetSection[];
  counts: SheetCounts;
  groups: SheetFindingGroup[];
  model: SheetModelState;
}

export interface SheetReplaceReport {
  kept: number;
  dropped: number;
  revision: number;
}

export interface SheetTarget {
  object_id?: number;
  area?: string;
}
