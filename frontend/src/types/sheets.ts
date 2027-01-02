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

/** Числа НЕРЕШЁННЫХ групп; `total` — все группы вместе с решёнными. */
export interface SheetCounts {
  questions: number;
  typos: number;
  articles: number;
  open: number;
  total: number;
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
  /** Годы, которых нет в ряду: из-за них договоры выпали из расчёта. */
  missing_index_years: number[];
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
  /** Названия заказчика не заданы: ни отправить, ни повторить нельзя. */
  customer_names_missing: boolean;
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

// --- Окно «Что уйдёт модели» -------------------------------------------------

export type SheetPartState = "new" | "pending" | "running" | "done" | "failed" | "outdated";

export type SheetHeldReason = "mark" | "dictionary" | "skipped";

export interface SheetEntry {
  kind: string;
  text: string;
}

export interface SheetOutgoingRow {
  row_no: number;
  kind: "section" | "work";
  number: string | null;
  title: string;
  unit: string | null;
  quantity: string | null;
  comment: string | null;
  held: SheetHeldReason | null;
}

export interface SheetOutgoingPart {
  request_hash: string;
  header: string;
  /** Ровно то, что в теле запроса: «№|раздел N или работа|название|единица|количество|комментарий». */
  lines: string[];
  row_nos: number[];
  price_usd: string;
  reserve_usd: string;
  blocked: boolean;
  header_block: { marks: string[]; entries: SheetEntry[] } | null;
  state: SheetPartState;
}

/** `name` — похоже на имя или место, `plain` — обычное слово в начале фразы, `other` — прочие русские. */
export type SheetWordGroup = "name" | "latin" | "plain" | "other";

export interface WordItem {
  word: string;
  rows: number[];
  /** Все написания слова в этих строках, как в тексте. */
  spellings: string[];
  group: SheetWordGroup;
}

export interface SheetOutgoing {
  revision: number;
  customer_names_missing: boolean;
  rows: SheetOutgoingRow[];
  parts: SheetOutgoingPart[];
  unfamiliar: WordItem[];
  hidden: { word: string; mask: string; rows: number[]; manual: boolean }[];
  held: {
    row_no: number;
    reason: SheetHeldReason;
    detail: string;
    entry: SheetEntry | null;
    releasable: boolean;
  }[];
  releasable: (SheetEntry & { rows: number[]; rows_hash: string })[];
  blocked_rows: number[];
  totals: { rows: number; parts: number; price_usd: string };
}

export interface SheetOutgoingChange {
  revision: number;
  hide?: string[];
  show?: string[];
  skip?: number[];
  restore?: number[];
}

// --- Ориентир стоимости ------------------------------------------------------

export interface SheetRate {
  contract_id: number;
  label: string;
  per_sqm: SheetAmount;
}

export interface SheetArticleEstimate {
  code: string;
  title: string;
  reason: "excluded" | "few_contracts" | null;
  contracts: number;
  median: SheetAmount | null;
  total: SheetAmount | null;
  rates: SheetRate[];
}

export interface SheetPoint extends SheetRate {
  /** Коды посчитанных статей, которых у договора нет. */
  missing: string[];
}

export interface SheetAccuracy {
  limit: string;
  compared: number;
  within: number;
  contracts: { contract_id: number; label: string; error: string | null; coverage: string }[];
}

export type SheetSkipReason = "no_area" | "no_vat_base" | "no_date" | "no_index" | "no_estimate";

export interface SheetEstimate extends Omit<SheetEstimateHead, "series"> {
  area: string | null;
  series: { id: number; name: string; note: string | null } | null;
  series_options: { id: number; name: string }[];
  middle: SheetAmount | null;
  middle_per_sqm: SheetAmount | null;
  articles: SheetArticleEstimate[];
  points: SheetPoint[];
  accuracy: SheetAccuracy | null;
  skipped: { contract_id: number; label: string; reason: SheetSkipReason; years: number[] }[];
}
