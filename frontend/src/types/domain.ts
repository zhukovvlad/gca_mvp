/**
 * Типы домена фазы 5 (AGENTS.md §4, §7).
 *
 * **Деньги — строки, а не number.** Это не стилистика: §3 требует
 * `numeric ↔ Decimal ↔ строка в JSON`, и объявить их `number` значило бы
 * прогонять суммы через double на последнем шаге. Форматируются через
 * `formatDecimalMoney` / `MoneyCell`, в поля ввода уходят как есть.
 *
 * Даты — ISO-строки (`YYYY-MM-DD` для date, полный ISO для timestamptz).
 */

/** Точное десятичное значение: сумма, ставка, коэффициент. */
export type Decimal = string;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

// ---------------------------------------------------------------------------
//  Справочники
// ---------------------------------------------------------------------------

export interface RateClass {
  id: number;
  title: string;
  description: string | null;
  contracts_count: number;
  objects_count: number;
  standards_count: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface RateClassInput {
  title: string;
  description?: string | null;
}

export interface ObjectItem {
  id: number;
  title: string;
  address: string;
  rate_class_id: number | null;
  rate_class_title: string | null;
  /** ТЭП объекта (спека §2.2, §2.3): две вводимые площади, третья вычисляемая. */
  area_aboveground_sp: Decimal | null;
  area_underground_sp: Decimal | null;
  /** `null` — общая площадь не заведена; вычисляется в БД, напрямую не задаётся. */
  area_total_sp: Decimal | null;
  /**
   * Полезная площадь — ЧАСТЬ общей, а не третье слагаемое: в `area_total_sp`
   * не входит и ни в одном расчёте не участвует (спека 2026-08-15 §2.2, §4).
   * Парой с надземной и подземной не связана — может быть заведена одна (§2.4).
   */
  area_useful_sp: Decimal | null;
  contracts_count: number;
  /** Тендеры объекта (спека «Объект первым» §3.4). */
  tenders_count: number;
  /** Картинка из библиотеки; `null` — не задана. */
  image: ObjectImageRef | null;
  /** `contracts_count = 0 AND tenders_count = 0`: иначе удаление объекта отказывает 409. */
  can_delete: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export interface ObjectInput {
  title: string;
  address?: string | null;
  rate_class_id?: number | null;
  /** `null` в правке снимает картинку; в библиотеке она остаётся. */
  image_id?: number | null;
  area_aboveground_sp?: Decimal | null;
  area_underground_sp?: Decimal | null;
  area_useful_sp?: Decimal | null;
}

export interface Contractor {
  id: number;
  title: string;
  inn: string;
  address: string;
  accreditation: string;
  contracts_count: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface ContractorInput {
  title: string;
  inn: string;
  address?: string | null;
  accreditation?: string | null;
}

// ---------------------------------------------------------------------------
//  Договоры
// ---------------------------------------------------------------------------

export interface ContractRow {
  id: number;
  contract_number: string;
  title: string | null;
  object_id: number;
  object_title: string;
  contractor_id: number;
  contractor_title: string;
  /** Снимок класса на момент создания договора (§4) — не класс объекта сейчас. */
  rate_class_id: number;
  rate_class_title: string;
  /** Вид работ (спека «Объект первым» §3.3); `null` — у договора старой записи. */
  work_type: WorkTypeRef | null;
  signer: string | null;
  signed_date: string;
  total_amount: Decimal | null;
  estimates_count: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface EstimateRow {
  id: number;
  /** `null` — исходная смета, иначе номер допсоглашения (§4). */
  amendment_no: number | null;
  title: string | null;
  data_prepared_on_date: string | null;
  import_job_id: number | null;
  positions_count: number;
  /**
   * Число ручных решений о статьях, сделанных ПО ЭТОЙ смете (задача 6).
   * Посметный, не по договору: форма замены предупреждает об утрате решений
   * именно заменяемой пары (contract_id, amendment_no), а паспорт для этого
   * не годится — он всегда про смету с `amendment_no IS NULL`.
   */
  category_overrides_count: number;
  created_at: string | null;
}

/**
 * Коммерческие условия договора: три пары «процент + комментарий» (спека §2.5).
 *
 * Живут только в карточке, не в списке ({@link ContractRow}) — список это
 * выбор, а не карточка, и нести туда шесть ключей ради него незачем.
 */
export interface ContractCard extends ContractRow {
  notes: string | null;
  estimates: EstimateRow[];
  advance_pct: Decimal | null;
  advance_note: string | null;
  bank_guarantee_pct: Decimal | null;
  bank_guarantee_note: string | null;
  retention_pct: Decimal | null;
  retention_note: string | null;
  /** Основание «по тендеру» (спека Б2 §2.6); `null` — договор без основания. */
  tender_basis: TenderBasis | null;
  /** Происхождение основной сметы; `null` у договора без основания. */
  estimate_origin: EstimateOrigin | null;
  /** «Взять смету из КП победителя» доступно (спека «Объект первым» §3.5). */
  can_take_award_kp: boolean;
  /**
   * Откуда сумма договора (спека «Сумма договора из сметы» §4): `estimate` — сумма
   * берётся из сметы и вручную не правится; `no_total` / `negative_total` — смета не
   * дала итога, сумма правится; `none` — сметы нет. Ставки — строки Decimal как есть.
   */
  total_amount_source: {
    state: "none" | "estimate" | "no_total" | "negative_total";
    vat_base: Decimal | null;
    vat_target: Decimal | null;
  };
}

/** Поля карточки договора без объекта, подрядчика и класса: их берёт отметка (спека Б2 §2.5). */
export type ContractFromAwardInput = Omit<
  ContractInput,
  "object_id" | "contractor_id" | "object_rate_class_id" | "work_type_id"
> & {
  /**
   * Нужен только когда у тендера вида работ нет: выбранный вид ставится договору
   * и тендеру. При виде у тендера не передаётся (спека «Объект первым» §3.3).
   */
  work_type_id?: number;
};

/** Ответ `POST /tenders/{tid}/awards/{aid}/contract` (202). */
export interface ContractFromAwardResult {
  contract: ContractCard;
  job: ImportJob;
}

export interface ContractInput {
  object_id: number;
  contractor_id: number;
  /** Обязателен при создании; в правке — только если вид меняется. */
  work_type_id: number;
  contract_number: string;
  signed_date: string;
  /**
   * Только для объекта без класса: класс запишется объекту (спека «Класс — свойство
   * объекта» §3.2). Класс договора — класс объекта, своего поля у договора нет.
   */
  object_rate_class_id?: number;
  title?: string | null;
  signer?: string | null;
  total_amount?: Decimal | null;
  notes?: string | null;
  advance_pct?: Decimal | null;
  advance_note?: string | null;
  bank_guarantee_pct?: Decimal | null;
  bank_guarantee_note?: string | null;
  retention_pct?: Decimal | null;
  retention_note?: string | null;
}

// ---------------------------------------------------------------------------
//  Задания импорта (контракт фазы 4)
// ---------------------------------------------------------------------------

export type ImportJobStatus =
  | "pending"
  | "parsing"
  | "importing"
  | "matching"
  | "done"
  | "error";

/** Статусы, после которых поллинг обязан прекратиться (§7 брифинга фазы 5). */
export const TERMINAL_JOB_STATUSES: ImportJobStatus[] = ["done", "error"];

export interface ImportJobCounters {
  positions_total: number;
  matched_cache: number;
  matched_exact: number;
  matched_nonposition: number;
  to_review: number;
}

export interface ImportJob {
  id: number;
  /** Владелец задания (спека контура §2.13): договор либо раунд тендера. */
  owner_type: "contract" | "round";
  contract_id?: number;
  amendment_no?: number | null;
  tender_id?: number;
  round_id?: number;
  /** Сметы, созданные ЭТИМ заданием — только у раунда. */
  estimate_ids?: number[];
  filename: string;
  file_sha256: string;
  status: ImportJobStatus;
  error_text: string | null;
  warnings: string[];
  counters: ImportJobCounters;
  /** Смета ТЕКУЩЕЙ пары (contract_id, amendment_no), а не «этого задания». */
  estimate_id?: number | null;
  /**
   * 1 у договора, N(+1) у раунда; `null` у заданий до 0015 — И у задания,
   * которое ещё не завершилось (или завершилось `error`): счётчик появляется
   * вместе со сметами, на `done`, а не заранее.
   */
  estimates_created: number | null;
  /**
   * Задание — копия КП победителя: файл задания — весь этап, в смету взят только
   * блок этого участника. `null` у обычного задания и после удаления отметки.
   */
  kp_copy?: { participant: string; stage_no: number; tender_number: string } | null;
  created_at: string | null;
  started_at: string | null;
  finished_at: string | null;
}

/** Задание в истории договора: плюс признак «держит актуальную смету». */
export interface ContractImportJob extends ImportJob {
  is_current: boolean;
}

export interface UploadEstimateInput {
  file: File;
  contract_id: number;
  amendment_no?: number | null;
  replace?: boolean;
}

// ---------------------------------------------------------------------------
//  Тендерный контур (спека 2026-08-26-tenders-contour-design.md §2.13)
// ---------------------------------------------------------------------------

export interface TenderRow {
  id: number;
  tender_number: string;
  title: string;
  object_id: number;
  object_title: string;
  /** Снимок класса на момент торга (§4) — не класс объекта сейчас. */
  rate_class_id: number;
  rate_class_title: string;
  /** Вид работ (спека «Объект первым» §3.2); `null` — у тендера старой записи. */
  work_type: WorkTypeRef | null;
  rounds_count: number;
  participants_count: number;
  created_at: string | null;
}

export interface TenderRoundRow {
  id: number;
  stage_no: number;
  label: string | null;
  held_on: string | null;
  latest_job: { id: number; status: ImportJobStatus; filename: string; finished_at: string | null; created_at: string | null } | null;
  /** Текущий done-job с полным набором смет (§2.12); null — файла нет или состав изменён. */
  current_job_id: number | null;
  baseline_estimate_id: number | null;
  baseline_total_including_vat: Decimal | null;
  /** Расчётная стоимость без НДС и в своей ставке; `null` — сметы нет или ставка неизвестна. */
  baseline_total: MoneyPair | null;
  /** Разделов раунда в состояниях unassigned+partial+conflict (спека этапного
   *  разноса §2.6); null — у раунда нет offer-смет, триггер разноса не рисуется. */
  unallocated_pending_sections: number | null;
}

export interface TenderParticipant {
  package_id: number;
  contractor_id: number;
  title: string;
  inn: string;
  /** Порядок участника в тендере: ключ цвета, на экран не выходит. */
  no: number;
  /** Первое КП с известной ставкой против последнего; `null` — КП нет ни на одном этапе. */
  bargain: (MoneyChange & {
    from_round_id: number | null;
    to_round_id: number | null;
    reason: "single_offer" | "unknown_vat_base" | null;
  }) | null;
  /** Место на последнем этапе с КП; `null` — КП на нём нет или ставка неизвестна. */
  final: { rank: number; to_lowest: MoneyChange } | null;
}

/** Сверка суммы статей с итогом файла «с НДС»; `delta` — статьи минус файл. */
export interface FileCheck {
  state: "converged" | "diverged" | "unavailable";
  delta: Decimal | null;
  reason: "file_total_unavailable" | null;
}

/** Изменение между двумя КП; `amount.shown` пуст при разных ставках, `pct` — при неположительной прежней сумме. */
export interface MoneyChange {
  pct: string | null;
  amount: MoneyPair | null;
}

export interface TenderVerdict {
  kind: "winner" | "lowest" | "undetermined";
  /** Последний этап, где есть хотя бы одна смета. */
  round_id: number;
  package_id: number | null;
  ranked: number;
  unranked: number;
  second: (MoneyChange & { package_id: number; rank: number }) | null;
}

/** Ячейка решётки. Три состояния данными, не выводом клиента (§2.13):
 *  offer_id null — не участвовал; offer_id есть, estimate_id null — предложение
 *  было, сметы сейчас нет; оба есть — смета загружена. */
export interface TenderCell {
  round_id: number;
  package_id: number;
  offer_id: number | null;
  estimate_id: number | null;
  total_including_vat: Decimal | null;
  /** Сумма КП по статьям; `null` — сметы нет или ставка неизвестна. */
  kp_total: MoneyPair | null;
  vat_rate: Decimal | null;
  file_check: FileCheck | null;
  /** Место участника по цене на этапе; `null` - КП нет или ставка НДС неизвестна. */
  rank: number | null;
  /** Изменение к предыдущему КП участника с известной ставкой. */
  change: (MoneyChange & { from_round_id: number }) | null;
}

/** Почему у тендера нет «нашего договора класса»; `null` — числа есть. */
export type TenderOurClassReason = "by_volume" | "no_contracts" | "no_area";

/** `GET /v1/tenders/{id}/our-class`: медиана договоров класса; при причине `rounds` и `cells` пусты. */
export interface TenderOurClass {
  reason: TenderOurClassReason | null;
  contracts: number;
  area: Decimal | null;
  rounds: { round_id: number; whole: MoneyPair }[];
  cells: { offer_id: number; pct: string | null }[];
}

export interface TenderCard extends Omit<TenderRow, "rounds_count" | "participants_count"> {
  notes: string | null;
  object_address: string | null;
  rounds: TenderRoundRow[];
  participants: TenderParticipant[];
  cells: TenderCell[];
  /** Действующая отметка победителя; `null` — не отмечен (спека Б2 §2.6). */
  award: TenderAward | null;
  award_history: TenderAwardEvent[];
  /** `null` — КП нет ни на одном этапе. */
  verdict: TenderVerdict | null;
}

// ---------------------------------------------------------------------------
//  Победитель тендера и договор из КП (спека 2026-10-08-tender-award-design.md §2.6)
// ---------------------------------------------------------------------------

export interface TenderAward {
  id: number;
  offer_id: number;
  package_id: number;
  contractor_id: number;
  contractor_title: string;
  contractor_inn: string;
  round_id: number;
  stage_no: number;
  estimate_id: number;
  /** `null` — итог «с НДС» в файле не определён. */
  total_including_vat: Decimal | null;
  awarded_at: string;
  awarded_by_email: string;
  contract: { id: number; contract_number: string; signed_date: string } | null;
}

export interface TenderAwardEvent {
  award_id: number;
  kind: "awarded" | "not_concluded";
  package_id: number;
  contractor_title: string;
  round_id: number;
  stage_no: number;
  awarded_at: string | null;
  not_concluded_on: string | null;
  note: string | null;
  by_email: string;
  is_active: boolean;
}

/** Кандидат на привязку: договор того же объекта и подрядчика без основания. */
export interface ContractCandidate {
  id: number;
  contract_number: string;
  signed_date: string;
  object_title: string;
  contractor_title: string;
  /** `null` — сметы нет либо итог «с НДС» в файле не определён. */
  base_total_including_vat: Decimal | null;
}

/** Происхождение основной сметы связанного договора (дизайн Б2 §2.4). */
export type EstimateOrigin = "from_offer" | "uploaded_separately" | "no_estimate";

export interface TenderBasis {
  award_id: number;
  tender_id: number;
  tender_number: string;
  tender_title: string;
  round_id: number;
  stage_no: number;
  offer_id: number;
}

export interface TenderInput {
  object_id: number;
  /** Обязателен при создании; в правке — только если вид меняется (снять нельзя). */
  work_type_id: number;
  title: string;
  tender_number: string;
  /** Только для объекта без класса: класс запишется объекту (спека §3.2). */
  object_rate_class_id?: number;
  notes?: string | null;
}

export interface RoundInput {
  stage_no: number;
  label?: string | null;
  held_on?: string | null;
}

/** Замечания файла, разложенные сервером по группам; повторы собраны в один со счётчиком. */
export interface ImportWarningGroup {
  group: "money" | "vat" | "card" | "names" | "file" | "other";
  items: { text: string; count: number }[];
}

export interface RoundImportJob extends ImportJob {
  is_current: boolean;
  warning_groups: ImportWarningGroup[];
}

export interface UploadRoundInput {
  file: File;
  tender_id: number;
  round_id: number;
  replace?: boolean;
}

export interface ParticipantDeletionPreview {
  code: "confirmation_required";
  message: string;
  rounds_count: number;
  estimates_count: number;
  positions_count: number;
  overrides_count: number;
  confirmation_token: string;
}

// ---------------------------------------------------------------------------
//  Этапный разнос Нераспределённого (спека 2026-09-01-round-unallocated-design.md)
// ---------------------------------------------------------------------------

export type RoundSectionState = "unassigned" | "partial" | "conflict";
export type SectionKey = [lot_key: string, position_key_in_proposal: string];

export interface RoundSectionPartial {
  assigned: number;
  total: number;
  notes: (string | null)[];
}

export interface RoundSectionConflict {
  categories: { id: number; code: string; title: string }[];
  notes: (string | null)[];
  audit_differs: boolean;
}

interface RoundUnallocatedSectionBase {
  lot_key: string;
  position_key_in_proposal: string;
  parent_key: SectionKey | null;
  depth: number;
  number: string | null;
  title: string;
  smr_article_raw: string | null;
  rows: number;
}

export type RoundUnallocatedSection = RoundUnallocatedSectionBase & (
  | { state: "unassigned" }
  | { state: "partial"; partial: RoundSectionPartial }
  | { state: "conflict"; conflict: RoundSectionConflict }
);

export interface RoundManualAssignment {
  lot_key: string;
  position_key_in_proposal: string;
  number: string | null;
  title: string;
  rows: number;
  work_category_id: number;
  category_code: string;
  category_title: string;
  assigned_by_email: string;
  assigned_at: string;
  note: string | null;
}

export type RoundDiagnosticCode = "outside_structure" | "structure_disabled" | "unresolved_chapter_ref";

export interface RoundDiagnostic {
  code: RoundDiagnosticCode;
  contractor_title: string;
  title: string;
  rows: number;
}

export interface RoundUnallocated {
  round: { id: number; stage_no: number; label: string | null; held_on: string | null };
  offers_count: number;
  sections: RoundUnallocatedSection[];
  manual: RoundManualAssignment[];
  diagnostics: RoundDiagnostic[];
  category_options: ProjectPassportCategoryOption[];
}

export interface SetRoundCategoryOverrideInput {
  tenderId: number;
  roundId: number;
  lotKey: string;
  positionKey: string;
  workCategoryId: number;
  /** ВСЕГДА уходит в тело: null — явная очистка (§2.4). */
  note: string | null;
}

export interface ClearRoundCategoryOverrideInput {
  tenderId: number;
  roundId: number;
  lotKey: string;
  positionKey: string;
}

// ---------------------------------------------------------------------------
//  Каталог и ручной матчинг
// ---------------------------------------------------------------------------

export interface CatalogPositionRow {
  id: number;
  standard_job_title: string;
  unit_id: number | null;
  unit_code: string | null;
  unit_name: string | null;
}

export type ManualKind = "POSITION" | "HEADER" | "TRASH";

/**
 * Потолок пакетной разметки — зеркало `MAX_BATCH_SIZE` из `routers/review.py`.
 *
 * Нужен на клиенте, чтобы объяснить ограничение **до** отправки и по-русски:
 * иначе сервер отвечает 422 от Pydantic с текстом вида «List should have at most
 * 200 items», из которого не следует, что делать. Клиентская проверка называет и
 * число, и причину (пакет держит строки заблокированными до конца транзакции).
 *
 * Выделение при отказе **не теряется** — `applyBatch` снимает его только после
 * успеха. В первой редакции здесь было сказано обратное; ошибку нашло внешнее
 * ревью, и она стоила отдельного разбора: смысл клиентской проверки в понятности
 * сообщения, а не в спасении выделения.
 */
export const MAX_REVIEW_BATCH = 200;

export interface ReviewQueueItem {
  id: number;
  standard_job_title: string;
  normalized_job_title: string;
  unit_id: number | null;
  unit_code: string | null;
  unit_name: string | null;
  /** Сколько позиций смет ссылается на строку — вес работы в очереди (§6.5). */
  position_count: number;
  /** До трёх различных наименований из смет — чтобы понять, что за работа. */
  sample_titles: string[];
  created_at: string | null;
}

export type ReviewSort = "positions" | "title";

export interface ReviewQueueParams {
  q?: string;
  unit_id?: number;
  without_unit?: boolean;
  sort?: ReviewSort;
  page?: number;
  page_size?: number;
}

export interface MergeResult {
  to_review_id: number;
  target: CatalogPositionRow & { normalized_job_title: string; kind: string };
  moved_positions: number;
  /** Предупреждения о конфликте семантических решений при слиянии контекстов
   * (спека `2026-09-22-catalog-families-design.md` §2.8); пустой массив в
   * подавляющем большинстве слияний. */
  warnings: string[];
}

export interface BatchKindResult {
  kind: ManualKind;
  applied: number[];
  skipped: { id: number; reason: string }[];
}

// ---------------------------------------------------------------------------
//  Нормативы
// ---------------------------------------------------------------------------

export interface RateStandard {
  id: number;
  catalog_position_id: number;
  catalog_position_title: string;
  unit_code: string | null;
  rate_class_id: number;
  rate_class_title: string;
  standard_unit_rate: Decimal;
  valid_from: string;
  /** `null` — период открыт (бесконечная верхняя граница, §4). */
  valid_to: string | null;
  inflation_index: Decimal | null;
  approved_by: string | null;
  approved_at: string | null;
  note: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface RateStandardInput {
  catalog_position_id: number;
  rate_class_id: number;
  standard_unit_rate: Decimal;
  valid_from: string;
  valid_to?: string | null;
  inflation_index?: Decimal | null;
  approved_by?: string | null;
  note?: string | null;
}

export interface RateStandardParams {
  rate_class_id?: number;
  catalog_position_id?: number;
  q?: string;
  on_date?: string;
  page?: number;
  page_size?: number;
}

export interface ReapproveInput {
  valid_from: string;
  standard_unit_rate?: Decimal | null;
  inflation_index?: Decimal | null;
  approved_by?: string | null;
  note?: string | null;
}

/** Переутверждение возвращает обе строки: история продолжена, а не переписана. */
export interface ReapproveResult {
  previous: RateStandard;
  current: RateStandard;
}

// ---------------------------------------------------------------------------
//  Единицы измерения (эндпоинт фазы 1)
// ---------------------------------------------------------------------------

export interface Unit {
  id: number;
  code: string;
  name: string;
  symbol: string;
  dimension: string;
  base_unit_id: number | null;
}

// ---------------------------------------------------------------------------
//  Аналитика фазы 6: настройки, паспорт, матрица (AGENTS.md §6, §7.4, §7.5)
// ---------------------------------------------------------------------------

/**
 * Настройки приложения. Границы `passport_top_n` приходят **с сервера**, а не
 * зашиты здесь: они выражают `CHECK` в БД (миграция 0004), и вторая их копия во
 * фронтенде разъехалась бы с первой при первом же изменении.
 */
export interface AppSettings {
  passport_top_n: number;
  passport_top_n_min: number;
  passport_top_n_max: number;
  updated_at: string | null;
}

/** Колонка матрицы — договор выборки (§6, группировка по объекту). */
export interface MatrixColumn {
  contract_id: number;
  contract_number: string;
  object_id: number;
  object_title: string;
  contractor_title: string;
  rate_class_id: number;
  rate_class_title: string;
  estimate_id: number;
  amendment_no: number | null;
  comparison_date: string | null;
}

/**
 * Почему у ячейки нет ставки (правило цены, спека §2.5, задача 9 плана
 * 2026-09-09). Пять фактов о ПРИСУТСТВИИ входящих строк, разные и не сводимые
 * к одному прочерку:
 * - `unknown_vat_base` — база НДС хотя бы одной входящей строки неизвестна;
 * - `not_finite` — сегодняшний источник ЖИВОЙ: у ячейки нет ни одной входящей
 *   строки (предикат цены отсеял все), а среди позиций работы этого
 *   договора, исключённых из ставки, есть хотя бы одна с нефинитной ценой
 *   или весом (`_cell_without_ingesting` читает `any_not_finite` —
 *   `backend/crud/analytics.py`). Одноимённая ветка внутри `_fold_cell`
 *   (сумма/ставка сама стала `NaN`/`Infinity`) после предиката цены —
 *   практически недостижима: нефинитная цена или вес до свода уже не
 *   доезжают, ветка оставлена защитой на будущее, а не действующим путём;
 * - `no_weight` — ни одна входящая строка не несёт положительного веса
 *   (`_fold_cell`, `backend/crud/analytics.py`) — защитная ветка на случай
 *   потери единственной строки с положительным весом; на стороне
 *   `_cell_without_ingesting` (входящих строк нет вовсе) причина с тем же
 *   именем достижима уже сегодня;
 * - `negative_only` — среди позиций работы этого договора есть цены, но все
 *   отрицательные — входящих нет вовсе;
 * - `no_price` — фолбэк: ни одна позиция работы этого договора не несёт
 *   пригодной цены.
 *
 * Приоритет между причинами задаёт бэкенд (`_fold_cell`/
 * `_cell_without_ingesting`), фронт лишь показывает готовое значение.
 */
export type CellRateReason =
  | "unknown_vat_base"
  | "not_finite"
  | "no_weight"
  | "negative_only"
  | "no_price";

/**
 * `Record<CellRateReason, true>` — не публичный тип, только опора для
 * {@link CELL_RATE_REASONS} ниже: присвоение объектного литерала этому типу
 * требует РОВНО пяти ключей союза (лишний или забытый — ошибка `tsc`), тем же
 * механизмом, что и `Record<RateState, string | null>` в `rateLabels.ts`.
 */
const CELL_RATE_REASON_KEYS: Record<CellRateReason, true> = {
  unknown_vat_base: true,
  not_finite: true,
  no_weight: true,
  negative_only: true,
  no_price: true,
};

/**
 * Все значения {@link CellRateReason} одним массивом (ревью задачи 9: рукописный
 * список причин в тесте не заметил бы забытое или дублирующее значение —
 * `Object.keys` берёт их из объекта, чью полноту стережёт `tsc`, а не из
 * переписанного вручную литерала). Порядок — порядок объявления типа, не
 * значим для потребителей.
 */
export const CELL_RATE_REASONS = Object.keys(CELL_RATE_REASON_KEYS) as CellRateReason[];

/**
 * Ячейка: средневзвешенная ставка работы по договору (§6).
 *
 * Пересчёт НДС (спека пересчёта §2.4-2.5): хотя бы одна неизвестная база НДС
 * среди предложений, сложившихся в ячейку, гасит `rate`, `amount` и
 * `deviation_pct` ЦЕЛИКОМ — показать средневзвешенное по части строк значило
 * бы выдать неполную величину за полную. `standard_unit_rate` при этом НЕ
 * гаснет: норматив от НДС не зависит и есть нетто по определению (спека §2.5)
 * — на экране законно возможна строка, где ставка пуста, а норматив показан.
 *
 * **Две оси состояния (правило цены, спека §2.5, задача 9 плана
 * 2026-09-09).** `rate_reason` — почему нет ставки, `null` означает ровно
 * «ставка есть». `deviation_reason` — почему нет отклонения ЯЧЕЙКИ; когда
 * `rate_reason` не пуст, `deviation_reason` **всегда** равен `"no_rate"`
 * (сравнивать нечего вообще — другой факт, чем «сравнили и норматива не
 * нашли», который законен только при посчитанной ставке). До этой задачи обе
 * причины жили в одном поле `deviation_reason`, где `unknown_vat_base`/
 * `no_weight` означали «нет ставки», а `no_standard`/`not_finite` — «есть
 * ставка, нет отклонения»: два разных факта под одним именем. Задача 9 плана
 * разводит их по двум полям (`rate_reason`/{@link CellRateReason} и
 * `deviation_reason` ниже).
 */
export interface MatrixCell {
  contract_id: number;
  rate: Decimal | null;
  /** Нетто-вес ЭТОЙ ячейки (спека §2.6); `null` вместе с `rate`, когда `rate_reason` не пуст. */
  amount: Decimal | null;
  standard_unit_rate: Decimal | null;
  deviation_pct: Decimal | null;
  /** См. {@link CellRateReason}. `null` — ставка есть. */
  rate_reason: CellRateReason | null;
  /**
   * Почему отклонения нет: разные факты нельзя сводить к одному прочерку.
   * `no_standard` — норматива на дату сравнения вовсе нет, сравнивать не с
   * чем (ставка при этом есть — `rate_reason` пуст). `not_finite` — дефект 1,
   * круг 3 (ре-ревью Codex, PR #21): средневзвешенная ставка ячейки цела и
   * конечна (иначе сработал бы `rate_reason: "not_finite"`), а нефинитным
   * оказался сам норматив, участвующий в делении, — до этой правки утечка
   * была бы видна буквальным `"NaN"`. `no_rate` — ставки нет вовсе
   * (`rate_reason` не пуст): единственное значение, законное вместе с
   * непустым `rate_reason`.
   */
  deviation_reason: "no_standard" | "not_finite" | "no_rate" | null;
}

export interface MatrixRow {
  catalog_position_id: number;
  job_title: string;
  unit_code: string | null;
  /** Вес строки в деньгах — по нему строки упорядочены (§6.4 отчёта фазы 6). */
  row_amount: Decimal | null;
  /**
   * Вес строки посчитан НЕ по всему, что в строке есть. Причин ДВЕ, и вторую
   * завело правило цены (спека `docs/superpowers/specs/2026-09-09-price-
   * predicate-design.md` §2.6):
   * - в каком-то договоре база НДС неизвестна — такая ячейка гаснет целиком и
   *   в вес не входит;
   * - из ставки исключена позиция с НЕНУЛЕВЫМ вкладом (цена или вес
   *   отрицательны либо нефинитны) — её вклад в вес не попал.
   *
   * Вторая причина НЕ означает, что ячейка скрыта: при смешанном наборе ставка
   * считается по вошедшим позициям и показывается, а флаг всё равно поднят.
   * Поэтому «флаг поднят» не равно «что-то не показано» — прежняя редакция
   * этого комментария утверждала обратное и устарела вместе со своим
   * механизмом. Текст на экране — сноска под таблицей в `MatrixPage.tsx`,
   * держать их согласованными.
   *
   * Признак обязателен на экране — иначе частичная сумма выглядит полной.
   */
  row_amount_incomplete: boolean;
  /** Ячейки только тех договоров, где работа встречается: список, не объект. */
  cells: MatrixCell[];
}

export interface Matrix {
  columns: MatrixColumn[];
  rows: MatrixRow[];
  total: number;
  page: number;
  page_size: number;
  /** Расценённые позиции, чья работа ещё не утверждена в каталоге (TO_REVIEW) — по договорам выборки. */
  positions_pending_review: number;
  /** Расценённые позиции, чья каталожная строка помечена как НЕ-работа (`HEADER`/`TRASH`/`LOT_HEADER`) — по договорам выборки. */
  positions_non_work: number;
  /**
   * Позиции сметы (`is_chapter = false`), не несущие пригодной цены (пустая,
   * нулевая, отрицательная либо не число) — по договорам выборки (правило
   * цены, спека §2.9, задача 5 плана 2026-09-09). **Условие НЕ смотрит на
   * состояние каталожной строки вовсе** (`_without_price_condition`,
   * `backend/crud/analytics.py`): позиция считается здесь независимо от того,
   * ждёт ли она матчинга, размечена как не-работа или уже утверждена
   * работой, — предикат цены делит счётчики ПЕРВЫМ, раньше состояния
   * каталога. Поэтому этот счётчик, взятый один, **не доказывает и не
   * опровергает**, разобран ли каталог у стоящих за ним позиций: нулевое
   * пересечение с `positions_pending_review`/`positions_non_work` означает
   * лишь то, что предикат цены отнёс каждую позицию РОВНО в одну из трёх
   * причин, а не то, что позиции без цены обязательно уже размечены.
   */
  positions_without_price: number;
}

export interface MatrixParams {
  rate_class_id?: number;
  date_from?: string;
  date_to?: string;
  q?: string;
  page?: number;
  page_size?: number;
}

/**
 * Причина невхождения ОДНОЙ строки drill-down в ставку ячейки — четыре
 * значения (`_row_exclusion_reason`, `backend/crud/analytics.py`; правило
 * цены, спека §2.8, задача 3/9 плана 2026-09-09). См. {@link MatrixCellItem.
 * excluded_reason}.
 */
export type CellItemExcludedReason = "no_price" | "negative" | "not_finite" | "no_weight";

const CELL_ITEM_EXCLUDED_REASON_KEYS: Record<CellItemExcludedReason, true> = {
  no_price: true,
  negative: true,
  not_finite: true,
  no_weight: true,
};

/**
 * Все значения {@link CellItemExcludedReason} одним массивом — тот же приём,
 * что у {@link CELL_RATE_REASONS}, и по той же причине (ревью задачи 9).
 */
export const CELL_ITEM_EXCLUDED_REASONS = Object.keys(
  CELL_ITEM_EXCLUDED_REASON_KEYS
) as CellItemExcludedReason[];

/**
 * Drill-down по ячейке: ВСЕ позиции работы последней сметы договора, а не
 * только вошедшие в среднюю ставку (правило цены, спека §2.8, задача 3/9
 * плана 2026-09-09).
 *
 * До задачи 3 плана правила цены носителем был `weight > 0` поверх VIEW
 * отклонений — строка без пригодной цены или веса в списке попросту не
 * появлялась. Носитель сменился на `_all_positions_select`: список несёт и
 * невошедшие строки, а `included`/`excluded_reason` называют, вошла ли строка
 * и почему нет, — иначе утверждение экрана «работа есть, цены нет» нечем было
 * бы подтвердить (ячейка `rate_reason: "no_price"` обязана открыть непустой
 * список строк).
 *
 * Пересчёт НДС (спека §2.4-2.5): `unit_cost_total` — валовое ИЗ ФАЙЛА, без
 * изменений; `unit_cost_net` — выведенное нетто той же строки, `null`, когда
 * строка не вошла либо база строки неизвестна; `vat_rate_base` — база МЕЖДУ
 * ними. Три подписи рядом — обещание §2.5 «валовое, нетто и база рядом»
 * выполняется на экране, а не только в JSON.
 */
export interface MatrixCellItem {
  position_item_id: number;
  job_title: string;
  unit_code: string | null;
  weight: Decimal | null;
  /**
   * Валовое из файла. `null` достижим (замечание внешнего ревью Codex, №3):
   * носитель — `_all_positions_select`, отдающий ВСЕ позиции, включая те, у
   * которых `PositionItem.unit_cost_total` сохранён пустым (`excluded_
   * reason: "no_price"` несёт как ноль, так и настоящий `NULL`). `Decimal`
   * без `| null` был неверен — экран это уже переживал молча (`MoneyCell`/
   * `formatDecimalMoney` трактуют `null` как «нет значения», прочерк), но
   * тип обязан называть то, что реально приходит.
   */
  unit_cost_total: Decimal | null;
  /** Ставка без НДС — та, что вошла в ячейку; `null`, если строка не вошла или база неизвестна. */
  unit_cost_net: Decimal | null;
  vat_rate_base: Decimal | null;
  total_cost_total: Decimal | null;
  standard_unit_rate: Decimal | null;
  deviation_pct: Decimal | null;
  /**
   * Почему отклонения нет: разные факты нельзя сводить к одному прочерку.
   * `not_finite` — Дефект 1 ре-ревью Codex (PR #21): `unit_cost_total`
   * пришёл `NaN`/`Infinity` открытым хвостом Ф4 (§5.6) — норматив у строки
   * может БЫТЬ, база НДС может быть ИЗВЕСТНА, но сама величина не число, и
   * это не «нет норматива» и не «неизвестна база» (`backend/crud/
   * analytics.py::_net_deviation`). `no_rate` здесь не появляется никогда —
   * этот код придуман для ЯЧЕЙКИ (`MatrixCell`), а не для позиции (Global
   * Constraints плана правила цены).
   *
   * У невошедшей строки (`included` ложно) ОБА поля — `deviation_pct` и это
   * — пусты, но по ДРУГОЙ причине, чем «нет норматива»: причину невхождения
   * называет `excluded_reason`, а различитель, читаемый ПЕРВЫМ, —
   * `included` (`docs/insights/one-value-two-states.md`).
   */
  deviation_reason: "no_standard" | "unknown_vat_base" | "not_finite" | null;
  /** Вошла ли строка в среднюю ставку ячейки (спека §2.8, задача 9 плана правила цены). */
  included: boolean;
  /** Причина невхождения; не `null` тогда и только тогда, когда `included` ложно. */
  excluded_reason: CellItemExcludedReason | null;
}

export interface MatrixCellDetail {
  contract_id: number;
  catalog_position_id: number;
  estimate_id: number;
  amendment_no: number | null;
  items: MatrixCellItem[];
}

/**
 * Строка `key_rates[]` паспорта ФАЗЫ 6 (`GET /api/v1/analytics/passport/{id}`).
 *
 * Фронт этот эндпоинт не вызывает — паспорт объекта фазы 6 заменён паспортом
 * проекта фазы 7 (спека §1.3). Тип заведён, чтобы контракт не разошёлся молча:
 * пересчёт НДС провёл `unit_cost_net`/`vat_rate_base`/`deviation_reason` и сюда
 * тоже (тот же `_priced_positions_select`, что у drill-down, из соображения
 * симметрии), а роутер отдаёт `dict` через `decimal_json` без `response_model`
 * — несоответствие типов бэкенд не заметит, только фронт увидел бы «поле
 * пропало» задним числом.
 */
export interface PassportKeyRate {
  position_item_id: number;
  catalog_position_id: number;
  job_title: string;
  catalog_job_title: string;
  unit_code: string | null;
  weight: Decimal | null;
  unit_cost_total: Decimal;
  unit_cost_net: Decimal | null;
  vat_rate_base: Decimal | null;
  total_cost_total: Decimal | null;
  standard_unit_rate: Decimal | null;
  deviation_pct: Decimal | null;
  /** См. `MatrixCellItem.deviation_reason` — тот же `_net_deviation`. */
  deviation_reason: "no_standard" | "unknown_vat_base" | "not_finite" | null;
}

/**
 * Параметры отчёта «для банка» (§7.6).
 *
 * Те же, что у матрицы, и это намеренно: экран и файл обязаны показывать одно и то
 * же, иначе расхождение цифр придётся объяснять банку. Текстового поиска по работе
 * здесь нет — отчёт по подстроке названия банку не нужен.
 */
export interface BankComparisonParams {
  date_from?: string;
  date_to?: string;
  rate_class_id?: number;
}

// ---------------------------------------------------------------------------
//  Паспорт проекта по статьям классификатора (фаза 7, Ф6, спека §2.6)
// ---------------------------------------------------------------------------
//
//  Форма — зеркало `backend/crud/project_passport.py::get_project_passport`,
//  ключ в ключ: там сказано «форма ответа — решённый контракт, ключи и
//  вложенность менять нельзя». Старые `Passport*` (фаза 6) удалены задачей 11:
//  экран паспорта объекта переехал на этот тип.
//
//  Деньги — decimal-СТРОКИ (`Decimal`), а не `number`, и это касается КАЖДОГО
//  поля ниже, отмеченного этим типом: `share_pct`, `per_sqm`, `total`, `own`,
//  `amount`, `file_total_including_vat`, `delta_to_file_total`, обеих площадей
//  и `area_total_sp`, трёх `*_pct` условий договора, `vat_rate`. Приводить их
//  к `number` нельзя НИГДЕ — только форматировать на слое представления
//  (`formatDecimalMoney`/`MoneyCell`).

/** Реквизиты и коммерческие условия договора для паспорта проекта (спека §2.6). */
export interface ProjectPassportContract {
  id: number;
  contract_number: string;
  title: string | null;
  signer: string | null;
  signed_date: string;
  object_id: number;
  object_title: string;
  contractor_title: string;
  rate_class_title: string;
  advance_pct: Decimal | null;
  advance_note: string | null;
  bank_guarantee_pct: Decimal | null;
  bank_guarantee_note: string | null;
  retention_pct: Decimal | null;
  retention_note: string | null;
  /** Сколько договоров у объекта всего — для бейджа на экране (правило 7). */
  object_contracts_count: number;
}

/** ТЭП объекта для паспорта проекта — те же четыре величины, что у {@link ObjectItem}. */
export interface ProjectPassportObject {
  id: number;
  title: string;
  area_underground_sp: Decimal | null;
  area_aboveground_sp: Decimal | null;
  area_total_sp: Decimal | null;
  /** Показывается, но в ₽/м² не участвует: знаменатель — общая (спека §2.2). */
  area_useful_sp: Decimal | null;
}

/** Исходная смета договора (правило «исходная», не «последняя» — спека §2.4). */
export interface ProjectPassportEstimate {
  id: number;
  /** `null` — исходная смета не имеет допсоглашения. */
  amendment_no: number | null;
  title: string | null;
  data_prepared_on_date: string | null;
  /** Может законно отсутствовать (правило 9). */
  parser_version: string | null;
  /** `null` при разногласии ставок предложений или их отсутствии (правило 11). */
  vat_rate: Decimal | null;
  /** База, назначенная человеком; `null` — база берётся из файла (спека пересчёта §2.7). */
  vat_rate_base_override: Decimal | null;
  /** Ставка показа; `null` — показываем в базовой (спека пересчёта §2.7). */
  vat_rate_target: Decimal | null;
  /** Когда правили ставки; `null` — поправок нет. */
  vat_rate_updated_at: string | null;
  /**
   * Ставка, в которой ФАКТИЧЕСКИ показаны деньги паспорта (`totals.amount`,
   * `per_sqm`, суммы статей) — приоритет цель → назначенная база → единогласная
   * заявленная (спека пересчёта §5.1, `money.vat.effective_display_rate`,
   * `crud/project_passport.py:1321`). `null` — при разногласии заявленных
   * ставок предложений: единой ставки нет, пересчёт не применяется.
   *
   * Считается на сервере ОДИН раз и приходит уже готовым — фронт обязан читать
   * это поле, а не выводить эффективную ставку заново арифметикой из
   * `vat_rate`/`vat_rate_base_override`/`vat_rate_target`: правило приоритета
   * уже реализовано на сервере, и вторая копия того же правила разъедется
   * молча при первой же его правке (задача 10, приложение оркестратора п. 4).
   */
  vat_display_rate: Decimal | null;
}

/** Ответ `PATCH /v1/estimates/{id}/vat` (спека пересчёта §2.7) — новое состояние ставок сметы. */
export interface EstimateVatState {
  estimate_id: number;
  vat_rate_base_override: Decimal | null;
  vat_rate_target: Decimal | null;
  vat_rate_updated_at: string | null;
}

/** Строка допработы вне VIEW: гранулярность нужна поштучно (правило 13). */
export interface ProjectPassportExtra {
  id: number;
  ordinal: number;
  title: string;
  amount: Decimal;
}

/** Раздел сметы, давший узлу его собственные деньги (правило 14). */
export interface ProjectPassportSection {
  id: number;
  number: string | null;
  title: string;
  /** `'file'` — раздел получил статью из клетки «Статья СМР»; `'manual'` — статья назначена вручную (спека разноса). */
  source: "file" | "manual";
}

// ---------------------------------------------------------------------------
//  Объём и ставка ₽/ед. в таблице статей (спека 2026-08-24, §2.5, §2.10)
// ---------------------------------------------------------------------------
//
//  Состояние вычисляется на сервере и приходит полем — клиент НЕ выводит его
//  из комбинации `null`-ов: правило одно, носитель один (§2.5). Проверки идут
//  строго сверху вниз, первое совпадение выигрывает — у узла ровно одно
//  состояние. Порядок здесь — порядок таблицы §2.5, не алфавит.

/**
 * Состояние ставки узла свода — ровно одно из одиннадцати, на КАЖДОМ узле,
 * включая корни классификатора и статьи ручного разноса (спека §2.5, §2.10).
 * Клиент читает готовое значение, а не пересчитывает его из `unit`/`volume`/
 * `unit_rate`.
 *
 * `amount_zero` (правило цены, задача 6 плана 2026-09-09) стоит в автомате
 * бэкенда девятой проверкой — ПОСЛЕ `volume_nonpositive`, ДО
 * `volume_inconsistent` (`backend/services/article_rates.py::RateState`):
 * строки-носители есть, сумма свёртки конечна и равна нулю, единица
 * масштабируема, объём конечен и положителен. Отличается от `amount_missing`
 * (сумма не прочитана вовсе) тем, что величина ИЗВЕСТНА и равна нулю — тот же
 * принцип, что у `total`/`share_pct` узла (`null` ≠ ноль, оба отличимы).
 */
export type RateState =
  | "no_carrier"
  | "additional_works"
  | "amount_missing"
  | "unit_missing"
  | "unit_conflict"
  | "unit_not_scalable"
  | "volume_missing"
  | "volume_nonpositive"
  | "amount_zero"
  | "volume_inconsistent"
  | "rate";

/**
 * Уточнение состояния `volume_inconsistent` — ТРИ причины одного гашения
 * ставки (спека §2.10, ревизия гейта 3): смешанные единицы детей, перебор
 * объёма родителя, либо сходимость, которую нечем проверить (ребёнок сам
 * несёт `unit_missing`/`unit_conflict`). `null` вне этого состояния.
 */
export type RateNote = "overshoot" | "mixed_units" | "unverifiable";

/** Узел дерева статей — элемент ПЛОСКОГО списка `categories` (правило 2). */
export interface ProjectPassportCategory {
  id: number;
  code: string;
  title: string;
  parent_id: number | null;
  is_bucket: boolean;
  sort_order: number;
  /** `null` — статья отсутствует в смете, а не «ноль»; ноль тоже возможен и отличим. */
  total: Decimal | null;
  rows: number;
  rows_priced: number;
  rows_not_finite: number;
  /** Доля от `totals.amount` — единый знаменатель для ВСЕХ строк (правило 5). */
  share_pct: Decimal | null;
  per_sqm: Decimal | null;
  /** Собственные деньги узла (без детей) — НЕ «родитель минус дети» (см. crud). */
  own: Decimal | null;
  own_rows: number;
  own_rows_priced: number;
  own_rows_not_finite: number;
  extras: ProjectPassportExtra[];
  own_sections: ProjectPassportSection[];
  /** СИМВОЛ единицы (`units_of_measure.symbol`): «м²», «м³», «шт»; `null` при `unit_missing` — не имя (спека §2.10, ревизия гейта 3). */
  unit: string | null;
  /** Объём с носителя статьи — строки, несущей код узла. `null` во всех состояниях, КРОМЕ `rate` (спека §2.5, §2.10). */
  volume: Decimal | null;
  /** Приведённая сумма / объём (§2.2). `null` во всех состояниях, КРОМЕ `rate`. */
  unit_rate: Decimal | null;
  /** См. {@link RateState}. */
  rate_state: RateState;
  /** См. {@link RateNote} — не `null` ровно при `rate_state === "volume_inconsistent"`. */
  rate_note: RateNote | null;
}

/**
 * Пять исходов охвата ставками (§2.8) — состояние ОТДЕЛЬНОЕ от `money_share`,
 * а не перегруженный `null`: «итог паспорта неизвестен» и «суммы требуют
 * проверки» — разные факты с разными действиями (`docs/insights/
 * one-value-two-states.md`). Проверки — строго сверху вниз, первое совпадение
 * выигрывает.
 */
export type MoneyShareState = "complete" | "partial" | "no_articles" | "total_unavailable" | "out_of_range";

/**
 * Охват ставками — строка §2.8 под таблицей статей («покрыто K % цены
 * договора: ставка есть у N статей из M в неперекрывающемся наборе»). Печать
 * самой строки — задача 7, не эта: здесь только контракт поля.
 */
export interface ProjectPassportRateCoverage {
  /** N — статьи неперекрывающегося набора §2.3 со состоянием `rate`. */
  articles_with_rate: number;
  /** M — размер неперекрывающегося набора §2.3 (не справочник и не все видимые строки дерева). */
  articles_total: number;
  /** K — decimal-строка `0..100`; `null` при `money_share_state !== "complete" | "partial"`. */
  money_share: Decimal | null;
  /** См. {@link MoneyShareState}. */
  money_share_state: MoneyShareState;
}

/** Раздел сметы без статьи — узел ДЕРЕВА разносимого (спека разноса §2.6). */
export interface ProjectPassportUnallocatedSection {
  position_item_id: number;
  /** `null` — узел верхнего уровня внутри нераспределённой части. */
  parent_position_item_id: number | null;
  number: string | null;
  title: string;
  depth: number;
  /**
   * Свои прямые позиции (`SUM` только по расценённым). `null` — нет ни одной
   * своей расценённой суммы, а это ДВА разных случая, а не один: своих строк
   * нет вовсе (`rows: 0`) — и своих строк ЕСТЬ, но ни одна не расценена
   * (`rows > 0`, `rows_priced === 0`). Различает их именно пара `rows`/
   * `rows_priced` рядом, а не сам `amount`.
   */
  amount: Decimal | null;
  /** Итог поддерева — именно он показывает цену решения на этой вершине. */
  subtree_amount: Decimal | null;
  rows: number;
  rows_priced: number;
  rows_not_finite: number;
  /**
   * Что стояло в клетке «Статья СМР»; `null` — файл молчал. Различие причин
   * выражается ровно этим полем, отдельного `reason` нет намеренно.
   */
  smr_article_raw: string | null;
}

/**
 * Действующее ручное решение о статье раздела (спека разноса).
 *
 * **`subtree_amount`/`rows`/`rows_priced`/`rows_not_finite` здесь значат
 * ДРУГОЕ, чем в {@link ProjectPassportUnallocated.sections}, хотя поля
 * называются одинаково.** Там — обрезанная свёртка ТОЛЬКО наследуемой (ещё
 * нераспределённой) части поддерева. Здесь — ПОЛНАЯ файловая свёртка по всей
 * структуре под решённым разделом, без разбора статей внутренних узлов, и она
 * НЕ обрезана намеренно: если внутри поддерева решённого раздела есть своё
 * вложенное решение (или свой валидный файловый код), его деньги всё равно
 * входят в файловую свёртку внешнего решения. Эти числа НЕ складываются между
 * вложенными решениями и не сравнимы с числами `unallocated.sections[]`
 * напрямую — это учётная запись «сколько денег лежит под этим решением по
 * факту файла», а не «сколько денег это решение продолжает двигать сейчас».
 */
export interface ProjectPassportManualAssignment extends ProjectPassportUnallocatedSection {
  work_category_id: number;
  category_code: string;
  category_title: string;
  assigned_by_email: string;
  assigned_at: string;
  note: string | null;
}

/**
 * Вариант выбора статьи при ручном разносе. Источник — `category_options`, а
 * НЕ `categories`: `build_tree` прячет вложенные узлы дерева без строк, а
 * разносить надо в том числе в статьи, которых в смете ещё нет вовсе.
 */
export interface ProjectPassportCategoryOption {
  id: number;
  code: string;
  title: string;
  is_bucket: boolean;
}

/** «Нераспределённое»: деньги без статьи, с двумя РАЗНЫМИ причинами (правило спеки §2.6). */
export interface ProjectPassportUnallocated {
  amount: Decimal | null;
  rows: number;
  rows_priced: number;
  rows_not_finite: number;
  share_pct: Decimal | null;
  per_sqm: Decimal | null;
  /** Разделы без статьи, под которыми есть хотя бы одна позиция. */
  chapters: number;
  /** Позиции вовсе без ссылки на раздел — другая причина, считается отдельно. */
  rows_outside_structure: number;
  extras: ProjectPassportExtra[];
  /** Дерево разделов без статьи (спека разноса §2.6) — экран разноса показывает иерархию, не плоский список. */
  sections: ProjectPassportUnallocatedSection[];
}

/** Вердикт сверки выведенного нетто с файловым (спека пересчёта §2.10). */
export type NetReconciliationStatus = "ok" | "mismatch" | "unknown_base" | "not_applicable";

/** Сверка выведенного нетто с заявленным в файле, по предложениям сметы (§2.10). */
export interface NetReconciliation {
  status: NetReconciliationStatus;
  /** Decimal-строка; `null` — сравнимых предложений нет. */
  delta: Decimal | null;
  mismatched_proposal_ids: number[];
}

export interface ProjectPassportTotals {
  /** Сумма ТОЛЬКО известных слагаемых (корни дерева + `unallocated`, правило 3). */
  amount: Decimal | null;
  per_sqm: Decimal | null;
  positions_rows: number;
  positions_rows_priced: number;
  positions_rows_not_finite: number;
  additional_works_rows: number;
  /** Файловое «Итого включая НДС» по всем предложениям сметы (спека §2.5). */
  file_total_including_vat: Decimal | null;
  /** Требует ДВА известных операнда — `null`, если хотя бы один неизвестен (правило 12). */
  delta_to_file_total: Decimal | null;
  /** Расхождение выведенного нетто с файловым, по предложениям (спека пересчёта §2.10). */
  net_reconciliation: NetReconciliation;
}

/** Паспорт проекта по статьям классификатора (Ф6 фазы 7, спека §2.6). */
export interface ProjectPassport {
  contract: ProjectPassportContract;
  object: ProjectPassportObject;
  /** `null` — у договора ещё нет сметы; дерево статей — пустой скелет (правило 8). */
  estimate: ProjectPassportEstimate | null;
  totals: ProjectPassportTotals;
  categories: ProjectPassportCategory[];
  unallocated: ProjectPassportUnallocated;
  /** Действующие ручные решения о статьях — по всем разделам сметы (спека разноса). Допработы следуют производно от разделов. */
  manual_assignments: ProjectPassportManualAssignment[];
  /** Варианты для выбора статьи при разносе — см. {@link ProjectPassportCategoryOption}. */
  category_options: ProjectPassportCategoryOption[];
  /** Охват ставками (спека объёма и ставки §2.8, §2.10) — см. {@link ProjectPassportRateCoverage}. */
  rate_coverage: ProjectPassportRateCoverage;
}

// ---------------------------------------------------------------------------
//  Ручной разнос разделов по статьям (спека разноса)
// ---------------------------------------------------------------------------

/**
 * Сводка изменений после разноса — НЕ паспорт целиком: форма паспорта
 * объявлена ровно один раз (см. {@link ProjectPassport} выше), и вторая её
 * копия здесь разошлась бы с первой при первом же изменении.
 */
export interface CategoryOverrideChangeSummary {
  chapters_updated: number;
  additional_works_updated: number;
  /**
   * Строк (не решений!), чья ДЕЙСТВУЮЩАЯ статья ручная — свои и унаследованные
   * от родителя вместе. Число решений может быть меньше: одно решение на
   * вершине дерева накрывает статьёй все строки поддерева.
   */
  chapters_manual: number;
}

/**
 * Назначить статью разделу (`PUT .../category-overrides/{id}`).
 *
 * `contractId` эндпоинту не нужен — но нужен инвалидации: запрос паспорта
 * ключуется договором, а не сметой (см. `useSetCategoryOverride`).
 */
export interface SetCategoryOverrideInput {
  contractId: number;
  estimateId: number;
  positionItemId: number;
  workCategoryId: number;
  note?: string | null;
}

/** Снять ручное решение (`DELETE .../category-overrides/{id}`) — см. {@link SetCategoryOverrideInput}. */
export interface ClearCategoryOverrideInput {
  contractId: number;
  estimateId: number;
  positionItemId: number;
}

// ---------------------------------------------------------------------------
//  Стартовый дашборд (спека 2026-08-16)
// ---------------------------------------------------------------------------

/**
 * ОХВАТОВ ДВА, и типы это сохраняют. Договорный охват защищает деньги,
 * объектный — рейтинг и диаграмму; у каждого свой набор причин, поэтому
 * `reasons` типизирован раздельно, а не общим `Record<string, number>`:
 * общая запись позволила бы сложить счётчики разных сущностей, чего решение 9
 * макета прямо запрещает («5 договоров» и «1 объект» — разные вещи).
 */
export type DashboardContractReason =
  | "no_estimate"
  | "amendment"
  | "no_rate"
  | "incomplete";

/**
 * «Нет договоров вовсе» и «договоры есть, но ни один не учтён» — РАЗНЫЕ причины
 * (находка ревью Codex). Вторую объясняет договорная половина охвата, первую не
 * объясняет никто, и слитые в одну они прятали объект без договоров.
 */
export type DashboardObjectReason =
  | "many_contracts"
  | "no_contracts"
  | "no_counted_contract";

export interface DashboardCoverage {
  total: number;
  counted: number;
}

export interface DashboardContractCoverage extends DashboardCoverage {
  reasons: Record<DashboardContractReason, number>;
}

export interface DashboardObjectCoverage extends DashboardCoverage {
  reasons: Record<DashboardObjectReason, number>;
}

/** Слагаемое площади со СВОИМ охватом (решение 4 макета). */
export interface DashboardAreaBlock {
  value: Decimal | null;
  coverage: DashboardCoverage;
}

export interface DashboardNamedArea {
  object_id: number;
  title: string;
  area_total_sp: Decimal | null;
}

export interface DashboardAreas {
  total: DashboardAreaBlock;
  aboveground: DashboardAreaBlock;
  underground: DashboardAreaBlock;
  useful: DashboardAreaBlock;
  largest: DashboardNamedArea | null;
  smallest: DashboardNamedArea | null;
}

export interface DashboardCounters {
  objects: number;
  classes: number;
  contracts: number;
  contracts_with_estimate: number;
}

export interface DashboardPerSqmPoint {
  object_id: number;
  title: string;
  per_sqm: Decimal | null;
  area_total_sp: Decimal | null;
  rate_class_title: string | null;
}

export interface DashboardPerSqmExtremes {
  max: DashboardPerSqmPoint | null;
  min: DashboardPerSqmPoint | null;
  coverage: DashboardCoverage;
}

export interface DashboardRankingCard {
  object_id: number;
  title: string;
  rate_class_id: number | null;
  rate_class_title: string | null;
  area_total_sp: Decimal | null;
  amount: Decimal | null;
  per_sqm: Decimal | null;
  display_rate: Decimal | null;
  contract: {
    id: number | null;
    contract_number: string | null;
    signed_date: string | null;
    contractor_title: string | null;
  };
}

export interface DashboardChartPoint {
  object_id: number;
  title: string;
  per_sqm: Decimal;
  amount: Decimal | null;
  area_total_sp: Decimal | null;
}

export interface DashboardChartLane {
  rate_class_id: number;
  rate_class_title: string | null;
  points: DashboardChartPoint[];
  /** `null` у класса с ОДНИМ объектом: размаха не существует (решение 11). */
  spread: { min: Decimal; max: Decimal } | null;
}

export interface DashboardChart {
  classes: DashboardChartLane[];
  coverage: DashboardCoverage;
}

export interface Dashboard {
  money: { amount: Decimal; coverage: DashboardContractCoverage };
  areas: DashboardAreas;
  counters: DashboardCounters;
  per_sqm: DashboardPerSqmExtremes;
  ranking: DashboardRankingCard[];
  ranking_coverage: DashboardObjectCoverage;
  chart: DashboardChart;
}

/**
 * Пять счётчиков решения 12 — БЕЗ списков затронутых сущностей: списки нужны
 * были бы действиям, а действия отложены решением гейта 3.
 */
export interface DashboardAttention {
  estimates_without_vat_rate: number;
  objects_with_several_contracts: number;
  contracts_without_estimate: number;
  objects_without_area: number;
  failed_imports_30d: number;
}

// ---------------------------------------------------------------------------
//  Свод по этапам (спека 2026-08-27-stage-summary-design.md §2.16)
// ---------------------------------------------------------------------------

/**
 * Состояние ячейки свода: конкретное значение, снято, не оценено, отсутствует в смете.
 */
export type CellState = "amount" | "removed" | "not_evaluated" | "absent";

/**
 * Вид изменения: процент, только сумма, появление/исчезновение, отсутствие изменения.
 */
export type ChangeKind = "percent" | "abs_only" | "appeared" | "reappeared" | "removed" | "disappeared" | "none";

/**
 * Направление изменения: рост, снижение, без изменения.
 */
export type Direction = "up" | "down" | "flat";

/**
 * Причина, по которой `Change.reason` называет отсутствие числа (спека
 * §2.16, `Change.reason`): закрытое множество, а не открытая строка — иначе
 * компилятор не поймает код, который сервер перестал присылать (находка
 * ревью PR: словарь подписей `cellCopy.REASON_LABEL` держался открытым только
 * из-за этого поля).
 */
export type StageSummaryChangeReason = "first_column" | "unknown_vat_base" | "no_amounts" | "unallocated";

/**
 * Изменение между этапами: вид, процент, деньги, направление, причина отсутствия.
 * `pct` — только у `percent` (считается по нетто); `amount` — у `percent` и `abs_only`.
 */
export interface StageSummaryChange {
  kind: ChangeKind;
  pct: Decimal | null;
  amount: MoneyPair | null;
  direction: Direction | null;
  reason: StageSummaryChangeReason | null;
}

/**
 * Ячейка таблицы свода — ячейка СТАТЬИ (спека §2.16: инварианты про `state`
 * относятся только к ней). Строка «Итого» несёт другой тип — {@link StageSummaryTotalCell}.
 */
export interface StageSummaryCell {
  state: CellState;
  amount: MoneyPair | null;
  amount_unavailable_reason: "unknown_vat_base" | null;
  additional_works_amount: MoneyPair | null;
  rows: { row_count: number; rows_with_amount: number; rows_not_finite: number };
  change: StageSummaryChange;
}

/**
 * Ячейка строки «Итого» (спека §2.16, ревизия 28.08.2026 по внешнему ревью
 * PR #34) — АГРЕГАТ, а не статья, и структурно другой тип, а не {@link StageSummaryCell}
 * с той же формой: у него нет поля `state` (состояния «снято»/«не оценивалась»/
 * «нет в файле» к сумме неприменимы по смыслу — сумма нулей равна нулю, а не
 * «неизвестна») и нет `additional_works_amount` (спека прямо перечисляет обе
 * дырки в наборе полей). При известной ставке `amount` — ВСЕГДА число, включая
 * `"0.00"` и колонку без единой строки; `null` возможен единственно при
 * `amount_unavailable_reason = "unknown_vat_base"`. Прежняя редакция
 * типизировала итог как `StageSummaryCell` и на нулевом итоге с живыми
 * строками рисовала пилюлю «снято» вместе с суммой «0.00» — нарушение
 * инвариантов контракта; правка структурная, а не патч одного поля.
 */
export interface StageSummaryTotalCell {
  amount: MoneyPair | null;
  amount_unavailable_reason: "unknown_vat_base" | null;
  rows: { row_count: number; rows_with_amount: number; rows_not_finite: number };
  change: StageSummaryChange;
}

/**
 * Причина, по которой у статьи нет числового вклада в итог (спека §2.16,
 * `Row.contribution.reason`) — закрытое множество, зеркало
 * {@link StageSummaryChangeReason} по тому же основанию.
 */
export type StageSummaryContributionReason = "absent_endpoint" | "unknown_vat_base";

/**
 * Строка свода: статья, ячейки по этапам, изменение всей статьи, дети статьи.
 */
export interface StageSummaryRow {
  work_category_id: number | null;
  code: string | null;
  title: string;
  is_unallocated: boolean;
  /**
   * Есть ли у статьи попозиционное разложение (спека 2026-08-30-position-
   * drilldown-design.md §2.12): единственная правка контракта фичи 3.
   * Считается по ОБЕИМ ветвям и по всему поддереву — статья с одними
   * допработами или без своих строк, но со строками потомков, тоже получает
   * `true`. У «Нераспределённого» — всегда `false`: разложение адресуется
   * `work_category_id`, которого у этой строки нет (`crud/stage_summary.py`).
   */
  has_drilldown_rows: boolean;
  /**
   * Число ГРУПП попозиционного разложения в поддереве статьи (спека
   * 2026-08-30-position-drilldown-design.md §2.1, §2.2; ветка
   * `feat/drilldown-polish`) — единственный источник N для кнопки
   * «Работы · N»: до этой правки число приходило только ПОСЛЕ первой загрузки
   * самого блока разложения (`PositionDrilldown` сообщал его вызовом
   * `onCount`), и до клика кнопка не несла числа вовсе. Сервер считает то же
   * значение НЕЗАВИСИМО от `has_drilldown_rows` (другим запросом, сверёткой
   * ключей `load_groups`) и проверяет тестом, что они не могут разойтись:
   * поле равно 0 ТОГДА И ТОЛЬКО ТОГДА, когда `has_drilldown_rows` ложно. У
   * «Нераспределённого» — всегда 0 (`crud/stage_summary.py`), по той же
   * причине, что и у `has_drilldown_rows`: адресовать разложение нечем.
   */
  drilldown_group_count: number;
  cells: StageSummaryCell[];
  bargain: StageSummaryChange;
  contribution: { value: MoneyPair | null; direction: Direction | null; reason: StageSummaryContributionReason | null };
  children: StageSummaryRow[];
}

/**
 * Колонка таблицы свода: метаданные раунда, ставки НДС, итог, сходимость.
 */
export interface StageSummaryColumn {
  kind: "round";
  offer_id: number;
  estimate_id: number;
  round_id: number;
  stage_no: number;
  label: string | null;
  held_on: string | null;
  vat_rate_base: Decimal | null;
  vat_state: "known" | "unknown_vat_base";
  total: MoneyPair | null;
  total_change: StageSummaryChange;
  manual_overrides: { count: number; last_at: string | null };
  convergence: {
    categories_sum: Decimal;
    file_total: Decimal | null;
    converged: boolean | null;
    delta: Decimal | null;
    reason: "file_total_unavailable" | null;
  };
}

/** Какие виды сумм есть у ответа и по каким ставкам; общий у свода и раскрытия статьи. */
export interface StageSummaryDisplay {
  shown_available: boolean;
  reason: "single_rate" | "mixed_rates" | "no_known_rates";
  rates_by_column: (Decimal | null)[];
  price_level: "nominal";
}

/**
 * Свод по этапам одного участника: строки и колонки таблицы, КПИ.
 */
export interface StageSummary {
  tender: { id: number; tender_number: string; title: string; object_title: string };
  participant: {
    package_id: number;
    no: number;
    contractor_id: number;
    title: string;
    inn: string;
    rounds_with_estimate: number;
    stages: { stage_no: number; label: string | null; offer_id: number; selected: boolean }[];
  };
  columns: StageSummaryColumn[];
  rows: StageSummaryRow[];
  unallocated: StageSummaryRow;
  total: { cells: StageSummaryTotalCell[] };
  display: StageSummaryDisplay;
  kpi: {
    stages_selected: number;
    stages_loaded: number;
    last_stage_positions: number;
    categories_with_amount: number;
    categories_total: number;
    first_to_last: StageSummaryChange;
  };
  /** Изменение статей, которых нет на одном из концов; `null` — итог на конце неизвестен. */
  remainder: { amount: MoneyPair; unallocated: MoneyPair | null } | null;
}

/**
 * Код ошибки отказа свода.
 */
export type StageSummaryErrorCode =
  | "tender_not_found"
  | "offer_not_found"
  | "too_few_offers"
  | "one_offer_per_round"
  | "single_participant"
  | "offer_has_no_estimate";

/**
 * Деталь ошибки отказа свода.
 */
export interface StageSummaryErrorDetail {
  code: StageSummaryErrorCode;
  message: string;
  offers: number[];
}

// ---------------------------------------------------------------------------
//  Попозиционное раскрытие статьи (спека 2026-08-30-position-drilldown-
//  design.md §2.11, §2.12): третий уровень свода по этапам — GET
//  /v1/tenders/{tender_id}/stage-summary/{work_category_id}?offers=…
// ---------------------------------------------------------------------------

export type StagePositionsRowKind =
  | "position"
  | "additional_works"
  | "unmatched"
  | "collapsed_appeared_disappeared"
  | "rest";

export interface StagePositionsCell {
  state: CellState;
  amount: MoneyPair | null;
  amount_unavailable_reason: "unknown_vat_base" | null;
  /** Сырые значения через "+" (несколько строк сметы) — формат берёт на себя клиент. */
  quantity: string | null;
  quantity_unit: string | null;
  quantity_changed: boolean;
  estimate_rows: number;
  change: StageSummaryChange;
}

export interface StagePositionsRow {
  kind: StagePositionsRowKind;
  /**
   * Устойчивая идентичность строки в ответе (§2.11) — ключ React берётся
   * ОТСЮДА, а не собирается из `kind` + `chapter_ref_raw`: две строки
   * `additional_works` разных лотов делят одну и ту же ссылку раздела и под
   * собранным ключом схлопнулись бы в одну (третий круг ревью плана
   * 31.08.2026). У свёрнутых строк здесь `"collapsed"`/`"rest"`.
   */
  row_key: string;
  catalog_position_id: number | null;
  chapter_ref_raw: string | null;
  /**
   * Лот из ключа группировки; заполнен ТОЛЬКО у `kind === "additional_works"`.
   * В пилюлю экран выносит его лишь когда в ответе больше одного лота (§2.7) —
   * иначе одинаковые ссылки одного лота получили бы лишнее слово в подписи.
   */
  lot_key: string | null;
  title: string;
  ambiguous: boolean;
  /** У свёрнутых строк — сколько групп внутри; иначе `null`. */
  group_count: number | null;
  cells: StagePositionsCell[];
  bargain: StageSummaryChange;
  contribution: { value: MoneyPair | null; direction: Direction | null; reason: null };
}

export interface StagePositions {
  work_category: { id: number; code: string; title: string };
  columns: {
    offer_id: number;
    estimate_id: number;
    round_id: number;
    stage_no: number;
    label: string | null;
    held_on: string | null;
  }[];
  display: StageSummaryDisplay;
  rows: StagePositionsRow[];
  /** Обещание §2.13, проверяемое тестом, а не глазами — сумма строк равна показанному итогу статьи. */
  convergence: {
    stage_no: number;
    article_amount: MoneyPair | null;
    shown_sum: MoneyPair | null;
    converged: boolean | null;
    reason: "unknown_vat_base" | null;
  }[];
  /** Статья без строк в поддереве ни в одной колонке — не ошибка (§2.11). */
  reason: "no_rows_in_subtree" | "unknown_vat_base" | null;
}

// ---------------------------------------------------------------------------
//  Сравнение договоров (спека 2026-08-17, задача 8)
// ---------------------------------------------------------------------------
//
// Форма — зеркало `backend/crud/comparison.py::build_comparison` (см. также
// `_cell_entry`, `_bucket_cell_dict`, `_median_dict`, `_load_columns`): ключи
// и вложенность как в ответе сервера, менять нельзя.
//
// Деньги — decimal-СТРОКИ (`Decimal`), НЕ `number` (§3): `net`, `shown`,
// `net_per_sqm`, `shown_per_sqm`, `deviation_pct`, `value` медианы,
// `area_total_sp`, три `*_pct` условия договора, `single_rate`,
// `rate_options`, `rate_preselected`. Приводить их к `number` нельзя нигде —
// только на слое показа (`MoneyCell`/`roundDecimalPercent`).

// ---------------------------------------------------------------------------
//  Поправка на инфляцию (спека 2026-08-18 §2.6, §2.11, §2.12)
// ---------------------------------------------------------------------------
//
//  `coefficient` — decimal-СТРОКА (`Decimal`), как все numeric проекта (§3
//  AGENTS.md). Приводить его к `number` нельзя нигде: в JS `number` это
//  IEEE-754 double, а коэффициент участвует в расчёте, который защищают перед
//  банком. Расшифровка уровня считается точной арифметикой строк
//  (`lib/inflation.ts`), а не через `Number()`.

/** Ряд индексов инфляции — именованный показатель, а не «официальный» (§2.6). */
export interface InflationSeries {
  id: number;
  name: string;
  /** Примечание ряда. Именно ЕГО показывает полоса уровней на `/compare` (§2.12). */
  note: string | null;
  is_active: boolean;
  /** Охват годов: `null` у ряда без значений — он законен, годы вводят вразнобой. */
  year_from: number | null;
  year_to: number | null;
  value_count: number;
  created_at: string;
  updated_at: string;
}

/** Значение ряда за один год: `k(y)` — декабрь года `y` к декабрю `y−1` (§2.3). */
export interface InflationSeriesValue {
  year: number;
  coefficient: Decimal;
  /** Источник ГОДА. Печатается на листе выгрузки, на экране сравнения НЕ показывается. */
  source: string;
  is_forecast: boolean;
  created_at: string;
  updated_at: string;
}

/** Год в теле запроса — ВСЕ ТРИ поля обязательны: это описание года целиком (§2.12). */
export interface InflationSeriesValueInput {
  year: number;
  coefficient: Decimal;
  source: string;
  is_forecast: boolean;
}

export interface InflationSeriesInput {
  name: string;
  note?: string | null;
  values: InflationSeriesValueInput[];
}

/**
 * Тело `PATCH`. Годы, не перечисленные в `values`, ОСТАЮТСЯ — это `PATCH`, а
 * `DELETE` запрещён (§2.10).
 *
 * `{ is_active: true }` в ОДИНОЧКУ размораживает архивный ряд; вместе с полями
 * либо с `values` (даже пустым массивом) сервер отвечает `409`. Поэтому кнопки
 * «Вернуть в активные» и «Изменить» — два разных запроса, а не один.
 */
export interface InflationSeriesPatch {
  name?: string;
  note?: string | null;
  is_active?: boolean;
  values?: InflationSeriesValueInput[];
}

/** Использованный год приведения: пять фактов, из которых лист печатает все (§2.10). */
export interface ComparisonInflationYear {
  year: number;
  coefficient: Decimal;
  source: string;
  is_forecast: boolean;
  updated_at: string | null;
}

/**
 * Метаданные сосчитанного приведения. Приходят ТОЛЬКО когда приведение
 * посчитано: `"inflation": null` в номинальном ответе был бы нарушением
 * инварианта «без приведения ответ не меняется ни одним ключом» (DoD 1).
 *
 * `series_note` и `series_updated_at` обязаны приходить ЗДЕСЬ, а не вторым
 * запросом к списку рядов: по прямой ссылке ряд может оказаться архивным, а в
 * списке для выбора архивных нет — второй запрос их бы не нашёл, и полоса
 * уровней осталась бы без примечания и без даты правки (§2.12).
 */
export interface ComparisonInflation {
  series_id: number;
  series_name: string;
  series_note: string | null;
  series_updated_at: string | null;
  /** `YYYY-MM`. Разрешает СЕРВЕР в названной таймзоне; клиент пишет его в URL (§2.7). */
  target_month: string;
  has_forecast: boolean;
  /** Пустой массив — законное состояние: цель совпала с месяцем сметы (DoD 5). */
  used_years: ComparisonInflationYear[];
}

/** Множитель одной сметы договора — для чипа «разные» и его подсказки (решение плана №1). */
export interface ComparisonInflationFactor {
  /** «ДГП» либо «ДС №1» — тот же словарь, которым говорит `composition_caption`. */
  label: string;
  coefficient: Decimal;
}

/**
 * Контекст отказов приведения (спека §2.12). Ключи лежат РЯДОМ с `code` и
 * `message`, а не вложенным узлом, поэтому тип описывает именно их.
 */
export interface MissingInflationYearsContext {
  missing_years: number[];
}

export interface AmendmentDateMissingContext {
  /** МАШИННЫЙ контекст: человеку не показывается. Формулировку собрал сервер. */
  estimate_ids: number[];
}

export type ComparisonVatMode = "own" | "single" | "net";

/** Три корзины спеки §2.2: базовый договор, допсоглашения, итог. */
export type ComparisonBucket = "base" | "amendments" | "total";

/**
 * Фасет классов ставки в выборке — спека ДИАГРАММЫ СТОИМОСТИ §2.7 (в проекте две
 * спеки сравнения с одинаковой нумерацией разделов, поэтому она названа по имени).
 *
 * Приходит ВСЕГДА: и без сужения, и при пустой выборке. Считается по выборке ДО
 * сужения КЛАССАМИ, но ПОСЛЕ остальных фильтров (`q`, `object_id`,
 * `contractor_id`) — DoD 9. Именно поэтому сужение обратимо: снятый чип есть чем
 * вернуть, тогда как после сужения в ответе остались бы только уцелевшие
 * договоры и экран забыл бы о существовании остальных классов.
 */
export interface ComparisonRateClassFacet {
  id: number;
  title: string;
  /**
   * Число договоров этого класса в выборке ДО сужения классами, но ПОСЛЕ
   * остальных фильтров. Не «до любого сужения»: `q`/`object_id`/`contractor_id`
   * фасет уже сузили.
   */
  count: number;
}

export type ComparisonRowKind = "category" | "own" | "unallocated";

/**
 * Состояние ячейки (спека §2.1.2): `absent` — статьи нет ни в одной смете
 * договора (прочерк); `zero` — статья есть и расценена в ноль (число «0»);
 * `value` — статья есть. `value` НЕ означает «число показано»: при непустых
 * `incomplete_reasons` та же ячейка несёт `shown: null` — состояние отвечает
 * за НЕТТО (`net`), а не за то, что видит человек в выбранном режиме показа
 * (`backend/crud/comparison.py::_build_bucket_cell` — `state=axis.state`
 * берётся до применения режима).
 */
export type ComparisonCellState = "absent" | "zero" | "value";

/**
 * Причины неполноты ячейки (спека §2.1.3, §2.3.2). Совмещаются — ячейка
 * может нести несколько сразу, сервер отдаёт список отсортированным
 * (`sorted()`, `_bucket_cell_dict`). `display_rate_undefined` возникает
 * только в режиме «своя ставка».
 */
export type ComparisonIncompleteReason =
  | "unpriced_rows"
  | "not_finite_rows"
  | "vat_base_unknown"
  | "display_rate_undefined";

/**
 * Ячейка ОДНОЙ корзины ОДНОГО договора над ОДНОЙ строкой (спека §2.2, §2.3).
 *
 * ДВЕ удельные величины: `net_per_sqm` — вход медианы, не зависит от режима
 * показа; `shown_per_sqm` — то, что видит человек, следует режиму. Путать их
 * нельзя (план, задача 4): показ обязан читать `shown_per_sqm`, медиана и
 * подсветка всегда считаются по `net_per_sqm` на сервере (спека §2.5 правило
 * 2) — на клиенте `net_per_sqm` не участвует ни в чём, кроме диагностики.
 */
export interface ComparisonBucketCell {
  net: Decimal | null;
  shown: Decimal | null;
  net_per_sqm: Decimal | null;
  shown_per_sqm: Decimal | null;
  state: ComparisonCellState;
  /** `null`, если строка не входит в медиану ЭТОЙ корзины (§2.5 правила 3-5). */
  deviation_pct: Decimal | null;
  incomplete_reasons: ComparisonIncompleteReason[];
  /**
   * Денежное подмножество ячейки при сосчитанном приведении — спека диаграммы
   * стоимости §2.10 и §2.8:
   * РОВНО четыре денежные величины БЕЗ `state` и `deviation_pct` (они у
   * номинала не нужны — экран берёт их у приведённой ячейки того же бакета).
   * Приходит ТОЛЬКО при приведении: в номинальном ответе ключа нет ВОВСЕ, а не
   * `null` (DoD 13). Тип общий со строками дерева, но сервер посылает `nominal`
   * только у «Итого» — строки его не получают (DoD 17).
   */
  nominal?: {
    net: Decimal | null;
    shown: Decimal | null;
    net_per_sqm: Decimal | null;
    shown_per_sqm: Decimal | null;
  };
}

/** Ячейка договора над строкой — ВСЕ ТРИ корзины сразу (спека §2.2, §2.7). */
export interface ComparisonCell {
  contract_id: number;
  base: ComparisonBucketCell;
  amendments: ComparisonBucketCell;
  total: ComparisonBucketCell;
}

/**
 * Медиана строки/корзины (спека §2.5). `value: null` — сопоставимых меньше
 * трёх (правило 5, DoD 11); `comparable_count` и `contract_ids` приходят
 * ВСЕГДА, даже тогда — экрану нужно число, чтобы сказать «сопоставимых
 * меньше трёх», а не просто молчать.
 *
 * `shown_per_sqm` — ставка показа медианы (спека диаграммы стоимости §2.10,
 * только у «Итого»):
 * присутствие поля говорит, допускает ли режим НДС единую ось (`net`/`single`,
 * но НЕ `own`). Значение `null` — медианы нет (сопоставимых меньше трёх).
 * Поле НЕ приходит у строк дерева (`rows[].medians`), только у «Итого»
 * (`totals_medians`).
 */
export interface ComparisonMedian {
  value: Decimal | null;
  comparable_count: number;
  contract_ids: number[];
  shown_per_sqm?: Decimal | null;
  /**
   * Медиана НОМИНАЛА — приходит только при сосчитанном приведении (спека
   * диаграммы стоимости §2.10),
   * и только у «Итого». Диаграмма рисует её второй, точечной линией с подписью
   * «номинал» (DoD 23): приведение двигает и суммы, и медиану, поэтому без второй
   * линии движение столбцов читалось бы как движение отклонений.
   *
   * Форма — ПОДМНОЖЕСТВО самой медианы, а не второй `ComparisonMedian`:
   * `comparable_count` и `contract_ids` остаются общими на обе величины, потому
   * что множество сопоставимых договоров приведение не меняет (коэффициент
   * строго положителен, а умножение на положительное не делает ненулевое нулевым).
   * Второй счётчик был бы вторым источником истины об одном множестве.
   *
   * `shown_per_sqm` внутри подчиняется ТОМУ ЖЕ правилу присутствия, что снаружи:
   * есть при `net`/`single`, отсутствует при `own`.
   */
  nominal?: {
    value: Decimal | null;
    shown_per_sqm?: Decimal | null;
  };
}

/** Шапка колонки — договор выборки, отсортированные `signed_date DESC, id DESC` (спека §2.1). */
export interface ComparisonColumn {
  contract_id: number;
  contract_number: string;
  object_title: string;
  contractor_title: string;
  rate_class_id: number;
  rate_class_title: string;
  signed_date: string;
  /** `null` — ТЭП объекта не заведены; ₽/м² договора — прочерк (спека §2.4). */
  area_total_sp: Decimal | null;
  advance_pct: Decimal | null;
  bank_guarantee_pct: Decimal | null;
  retention_pct: Decimal | null;
  /**
   * Подпись состава колонки — например «20 %», «ДГП 20 % · ДС 20 %» либо
   * «ДГП 20 % · ДС №1 20 %, №2 22 %».
   *
   * Сервер отдаёт её ВСЕГДА, но печатается она ТОЛЬКО в режиме «своя ставка» —
   * и на экране, и на листе. Причина в §2.3.2: состав по договору нужен там, где
   * показ смешивает разные ставки; в режимах «единая» и «нетто» у выборки одна
   * общая ось, и состав объявляет `caption` страницы (AGENTS.md §10 v6.8 требует
   * объявить состав на поверхности, а не печатать его в каждом режиме).
   *
   * Прежняя редакция этой докстроки утверждала «печатается ВСЕГДА, а не только в
   * режиме „своя ставка“» — прямо противоположное поведению обеих поверхностей и
   * тесту, который утверждает её ОТСУТСТВИЕ в режиме «нетто». Ложное обоснование
   * в этом проекте считается самостоятельным дефектом: оно расходится
   * копированием и дороже отсутствующего.
   */
  composition_caption: string;
  /**
   * Множитель приведения колонки — УРОВНЕМ его показывает чип, множитель уезжает
   * в подсказку (§2.12, DoD 33).
   *
   * Приходит только при сосчитанном приведении. `null` означает «сметы договора
   * приведены РАЗНЫМИ множителями» — тогда рядом приходит `inflation_factors` с
   * разбивкой, и чип показывает «разные». Без разбивки арифметика колонки
   * перестала бы быть проверяемой: корзины множителей не показывают.
   */
  inflation_coefficient?: Decimal | null;
  /** Приходит ТОЛЬКО когда коэффициенты смет расходятся (решение плана №1). */
  inflation_factors?: ComparisonInflationFactor[];
}

/**
 * Строка сравнения — статья классификатора либо синтетическая строка
 * (спека §2.1, §2.1.1, §2.1.4). Список ПЛОСКИЙ, уже в порядке чтения дерева:
 * статья, все её потомки, затем её строка «Без подстатьи» (`kind: "own"`)
 * последней; «Нераспределённое» (`kind: "unallocated"`) — последняя строка
 * всей таблицы. `level`/`parent_code` восстанавливают иерархию на клиенте —
 * тем же способом, что `CategoryTable.tsx` паспорта восстанавливает дерево
 * из `parent_id`, только по коду вместо числового id (own-строка кода не
 * несёт своего числового узла классификатора).
 */
export interface ComparisonRow {
  kind: ComparisonRowKind;
  category_id: number | null;
  code: string;
  title: string;
  /** Глубина+1: корни статей — уровень 1 (та же единица, что у паспорта). */
  level: number;
  /** Код родителя; `null` у корня и у «Нераспределённого». */
  parent_code: string | null;
  /** В ТОМ ЖЕ порядке, что `columns`; `contract_id` на каждой ячейке — для сверки без опоры на порядок. */
  cells: ComparisonCell[];
  medians: Record<ComparisonBucket, ComparisonMedian>;
}

/**
 * Ответ `GET /v1/analytics/comparison` (спека 2026-08-17, план — задача 5).
 *
 * Один агрегат на экран и Excel-лист (спека §2.7) — тип общий для обоих
 * потребителей на бэкенде, но фронт вызывает только экранный путь.
 */
export interface Comparison {
  vat_mode: ComparisonVatMode;
  /**
   * Ставка, в которой ФАКТИЧЕСКИ показаны числа режима «единая» — предвыбор
   * сервера, если запрос его не задал (DoD 8ж). Читать нужно ЭТО поле, а не
   * то, что ушло в запросе: ссылка без ставки обязана открыться с числами.
   */
  single_rate: Decimal | null;
  rate_options: Decimal[];
  rate_preselected: Decimal | null;
  /**
   * Подпись налогового состава денег (AGENTS.md §10 v6.8) — печатается на
   * поверхности всегда, а не только в подсказке (тултип объясняет расчёт, а
   * не заменяет объявление состава).
   */
  caption: string;
  columns: ComparisonColumn[];
  available_rate_classes: ComparisonRateClassFacet[];
  rows: ComparisonRow[];
  totals: ComparisonCell[];
  totals_medians: Record<ComparisonBucket, ComparisonMedian>;
  /** Есть ТОЛЬКО при сосчитанном приведении (спека инфляции §2.12, DoD 1). */
  inflation?: ComparisonInflation;
}

/**
 * Параметры запроса (спека §2.3, §2.6). Выборка передаётся СТРОКАМИ как в
 * URL — `ids` через запятую либо `all` вместе с фильтрами списка договоров
 * (тот же контракт, что `routers.contracts.list_contracts`): страница
 * сравнения лишь ПЕРЕДАЁТ то, что уже собрал `ContractsPage` в адресе, не
 * разбирая числа туда и обратно. `page`/`page_size` намеренно отсутствуют —
 * сравнение берёт выборку целиком (§2.6).
 */
export interface ComparisonParams {
  ids?: string;
  all?: string;
  q?: string;
  object_id?: string;
  contractor_id?: string;
  /**
   * Сужение выборки по классам ставки: список id через запятую (`2,3`), а не
   * одиночное значение — ревизия §2.6 спеки диаграммы стоимости: класс перестал
   * быть ФОРМОЙ выборки
   * и стал её сужением, поэтому законно сочетается с `ids` и принимает список.
   */
  rate_class_id?: string;
  vat_mode?: ComparisonVatMode;
  /** Действует только в режиме `single`; без него сервер подставляет `rate_preselected`. */
  single_rate?: string;
  /**
   * Ряд индексов инфляции. Без него приведения нет вовсе; `target_month` без
   * него — `400` (умолчательного ряда не существует, §2.12).
   */
  inflation_series_id?: string;
  /**
   * Целевой ценовой уровень, `YYYY-MM`. Пустой при выбранном ряде читается как
   * «текущий месяц, разрешит сервер»: клиент `Date.now()` не использует — это
   * часы читателя, и два человека получили бы два ответа (§2.7).
   */
  target_month?: string;
}

// ---------------------------------------------------------------------------
//  Семьи и контексты (спека 2026-09-22-catalog-families-design.md §2.10;
//  API — `backend/routers/semantic.py`, `backend/crud/semantic.py`)
// ---------------------------------------------------------------------------

/**
 * Рантайм-массив значений {@link WorkFamilyStatus} — тем же приёмом, что
 * `SEMANTIC_KIND_VALUES` и соседи ниже (§2.2): `labels.ts::FAMILY_STATUS_LABEL`
 * перебирается тестом по НЕМУ, а не угадывается литералом.
 */
export const WORK_FAMILY_STATUS_VALUES = ["draft", "active", "archived"] as const;
export type WorkFamilyStatus = (typeof WORK_FAMILY_STATUS_VALUES)[number];

/** Строка `GET /v1/semantic/families` (`crud/semantic.py::list_families`). */
export interface WorkFamily {
  id: number;
  title: string;
  unit_id: number | null;
  unit_code: string | null;
  /** Символ единицы (`units_of_measure.symbol`, спека §2.8, уточнение 27.09.2026) — экран печатает ЕГО, не `unit_code`. */
  unit_symbol: string | null;
  definition: string | null;
  status: WorkFamilyStatus;
  seed_key: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  activated_by: number | null;
  activated_at: string | null;
  archived_at: string | null;
  /** Число привязанных контекстов — держит отказы правки единицы/архивирования. */
  context_count: number;
  /** Категория семьи из справочника (спека 3б §2.9); `null` у семьи, ещё не размеченной. */
  family_category_id: number | null;
  family_category_title: string | null;
  /**
   * Сколько заданий предложений единицы семьи ещё не выполнены (`pending`/`running` и
   * удержанная пачка) — число, по которому открытие семей отказывает `discovery_unit_busy`.
   */
  unit_busy_jobs: number;
  /** Флажок «зона обязательна» (спека зоны как предпочтения §4): подбор аналогов не выходит за зону. */
  zone_required: boolean;
  /** Когда флажок менялся в последний раз; `null` — записи нет. */
  zone_required_changed_at: string | null;
  /** Кто менял; `null` при стартовом списке миграции (или без записи). */
  zone_required_changed_by: { id: number; email: string } | null;
}

/**
 * Единица по введённому имени (как её разрешит правка семьи) и число живых заданий
 * предложений этой единицы (`GET /v1/semantic/unit-busy-jobs`). `resolved: false` — справочник
 * имя не знает; пустое имя — «единицы нет» (`unit_id: null`).
 */
export interface UnitBusyLookup {
  resolved: boolean;
  unit_id: number | null;
  unit_code: string | null;
  unit_symbol: string | null;
  busy_jobs: number;
}

/** Строка справочника категорий семей (`GET /v1/semantic/family-categories`, спека 3б §2.9). */
export interface FamilyCategory {
  id: number;
  title: string;
  /** Определение видит модель, когда предлагает категорию черновику. */
  definition: string;
  /** Ключ стартовой категории; у заведённой человеком — `null`. */
  seed_key: string | null;
  /** Число семей с этой категорией — удалить можно только пустую. */
  family_count: number;
}

export interface FamilyCategoryInput {
  title: string;
  definition: string;
}

/** Фильтр семей по категории: id категории или `"none"` — семьи без категории. */
export type FamilyCategoryFilter = number | "none";

export interface WorkFamilyInput {
  title: string;
  unit_name?: string | null;
  definition?: string | null;
  family_category_id?: number | null;
}

/**
 * `PATCH /v1/semantic/families/:id` (`UpdateFamilyRequest`). `unit_name`
 * отсутствует в теле и `unit_name: null` — РАЗНЫЕ входы («не трогать» vs
 * «снять единицу»); транспорт различает их присутствием ключа, поэтому
 * поле опционально, а не жёстко типизировано `string | null`.
 */
export interface WorkFamilyPatch {
  title?: string;
  definition?: string | null;
  unit_name?: string | null;
  /** Категорию можно сменить, но у активной семьи не снять (`clear_category_active`). */
  family_category_id?: number | null;
}

/**
 * Значения закрытых множеств домена — рядом с типами, которые из них
 * выведены (`(typeof X_VALUES)[number]`), а не отдельным литералом типа.
 * Причина: спека §2.2 экрана «Семьи и контексты» требует подписи на КАЖДОЕ
 * значение каждого типа (`frontend/src/pages/families/labels.ts` и его
 * тест), а до этой правки у типов не было рантайм-массива значений — тест
 * не мог перебрать значения типа, только угадать их литералом и разойтись с
 * типом молча. Забытое здесь значение теперь не компилируется в
 * `labels.ts` (`Record<T, string>` требует всех ключей `(typeof
 * X_VALUES)[number]`) — тип и массив исключают рассинхронизацию по
 * построению, а не соглашением.
 */
export const SEMANTIC_KIND_VALUES = ["WORK", "SYSTEM", "UNKNOWN"] as const;
export type SemanticKind = (typeof SEMANTIC_KIND_VALUES)[number];

export const DECISION_SOURCE_VALUES = ["rule", "manual"] as const;
export type DecisionSource = (typeof DECISION_SOURCE_VALUES)[number];

export const NAME_ROLE_VALUES = ["WORK", "LOCATION_ONLY", "GENERIC_WORK"] as const;
export type NameRole = (typeof NAME_ROLE_VALUES)[number];

export const SEMANTIC_STATE_VALUES = ["SUGGESTED", "CONFIRMED", "NOT_APPLICABLE"] as const;
export type SemanticState = (typeof SEMANTIC_STATE_VALUES)[number];

export const COMPARABILITY_REASON_VALUES = ["insufficient_description"] as const;
export type ComparabilityReason = (typeof COMPARABILITY_REASON_VALUES)[number];

export const FAMILY_SOURCE_VALUES = ["manual", "suggestion", "auto_suggestion"] as const;
export type FamilySource = (typeof FAMILY_SOURCE_VALUES)[number];

/**
 * Одна статья пути классификатора строки списка контекстов (спека
 * `2026-09-25-families-screen-design.md` §2.4, §2.8 п. 1) — код и название,
 * без уровня: уровень читается из позиции в списке `work_category_path`
 * (тот же контракт, что `WorkCategoryRef` бэкенда, `backend/crud/semantic.py`).
 */
export interface WorkCategoryPathEntry {
  code: string;
  title: string;
}

/** Строка `GET /v1/semantic/contexts` (`crud/semantic.py::list_contexts`). */
export interface ContextRow {
  id: number;
  bucket_id: number;
  is_default: boolean;
  semantic_kind: SemanticKind;
  semantic_kind_source: DecisionSource;
  name_role: NameRole;
  name_role_source: DecisionSource;
  semantic_state: SemanticState;
  comparability_reason: ComparabilityReason | null;
  work_family_id: number | null;
  family_title: string | null;
  work_category_id: number | null;
  work_category_code: string | null;
  work_category_title: string | null;
  catalog_position_id: number;
  standard_job_title: string;
  unit_code: string | null;
  /** Символ единицы (спека §2.8, уточнение 27.09.2026) — экран печатает ЕГО, не `unit_code`. */
  unit_symbol: string | null;
  archived_at: string | null;
  /** Число членств контекста — спека §2.4 «число позиций». */
  member_count: number;
  /** Есть ли у контекста устаревшие членства — предикат фильтра и точки внимания строки. */
  has_stale_members: boolean;
  /** Есть ли у контекста конфликтные членства — предикат фильтра и точки внимания строки. */
  has_conflicting_members: boolean;
  /**
   * Путь классификатора статьи контекста — родители СВЕРХУ ВНИЗ, от корня,
   * БЕЗ самой статьи (спека §2.4: «полный путь классификатора — во
   * всплывающей подсказке»); сама статья — отдельные поля
   * `work_category_code`/`work_category_title` выше.
   */
  work_category_path: WorkCategoryPathEntry[];
}

export interface ContextsPage {
  items: ContextRow[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * Фильтры очереди контекстов (`ContextFilters` бэкенда). Три булевых
 * признака — независимые оси: `true`/`false` фильтруют обе стороны,
 * отсутствие поля фильтр не применяет вовсе (три отдельных контрола на
 * экране, план задачи 12, «Утверждения»).
 */
export interface ContextsParams {
  catalog_query?: string;
  work_category_id?: number;
  /** Назначенная семья контекста (не ожидающая); неизвестный id — пустая выдача. */
  work_family_id?: number;
  semantic_kind?: SemanticKind;
  name_role?: NameRole;
  semantic_state?: SemanticState;
  has_stale_members?: boolean;
  has_conflicting_members?: boolean;
  has_no_members?: boolean;
  /** Контексты с вариантом / без него: фильтр уходит в запрос, страницу не режет экран. */
  variant_state?: VariantState;
  /** Контексты с ожидающим назначением семьи. */
  pending?: boolean;
  /** Контексты с пометкой «к делению: разделы расходятся». */
  split_hint?: boolean;
  limit?: number;
  offset?: number;
}

export type VariantState = "with" | "without";

/** По чему поставлено значение контекста по параметру схемы (`context_parameter_values.source`). */
export type ContextValueSource = "name" | "path" | "manual" | "path_conflict" | "none" | "off_list";

/**
 * Значение параметра в варианте контекста; `value: null` — «не уточнено», расхождение путей
 * или текст не из списка (`off_list_text`). Главные идут раньше второстепенных.
 */
export interface ContextValue {
  parameter_id: number;
  ordinal: number;
  name: string;
  value_id: number | null;
  value: string | null;
  source: ContextValueSource;
  role: ParameterRole;
  /** Значение ждёт перезапроса: «уточняется». */
  refreshing: boolean;
  /** Текст не из списка (у строки `off_list`). */
  off_list_text: string | null;
}

/** Ожидающее назначение семьи: контекст с вариантом меняет семью только после значений по схеме цели. */
export interface PendingFamily {
  family_id: number;
  family_title: string;
  source: FamilySource;
  /** Кто поставил (`null` — автоматическое принятие). */
  by: number | null;
  at: string;
  /** Порог автопринятия, строкой; только у `auto_suggestion`. */
  threshold: string | null;
  suggestion_id: number | null;
}

/** Блок `variant` карточки контекста (`crud/work_variants.py::ContextVariantOut`). */
export interface ContextVariantData {
  variant_id: number | null;
  values: ContextValue[];
  split_hint: boolean;
  pending: PendingFamily | null;
  /** Статус живого задания значений контекста (`pending`/`running`/`privacy_hold`/`error`); `null` — задания нет. */
  values_job_status: ValuesJobStatus | null;
}

export type ValuesJobStatus = "pending" | "running" | "privacy_hold" | "error";

/** Исход `POST /contexts/:id/family` (`family_change.request_family_change`). */
export type FamilyChangeKind = "assigned" | "pending" | "unchanged";

export interface FamilyChangeResult {
  outcome: FamilyChangeKind;
  context_id: number;
  family_id: number | null;
  superseded_suggestion_id: number | null;
  /** Время постановки ожидания, строка ISO как в ответе (`outcome = pending`), иначе `null`. */
  pending_at: string | null;
}

/** Тело `POST /semantic/contexts/:id/new-family`: перенос в новую семью (единица — единица контекста). */
export interface NewFamilyMoveInput {
  title: string;
  definition: string;
  family_category_id: number;
}

export interface NewFamilyMoveResult {
  family_id: number;
  outcome: FamilyChangeKind;
  pending_at: string | null;
}

/** Отпечаток ожидания для отмены: семья-цель и время постановки как в ответе переноса. */
export interface PendingFingerprint {
  expected_family_id: number;
  expected_at: string;
}

/** Тело `409 pending_changed`: текущее ожидание контекста; `null` — ожидания уже нет. */
export interface PendingChangedContext {
  pending: { family_id: number; at: string } | null;
}

/** Допустимые значения глобальной пометки строки каталога (`POST /positions/:id/kind`). */
export type PositionMarkKind = "HEADER" | "TRASH";

/** Норматив строки каталога из отказа `409 position_has_standards`. */
export interface PositionStandard {
  id: number;
  rate_class_id: number;
  rate_class_title: string;
  valid_from: string;
  valid_to: string | null;
}

export interface PositionKindResult {
  position_id: number;
  kind: PositionMarkKind;
}

export interface SemanticEventEntry {
  id: number;
  event_type: string;
  payload: unknown;
  actor_id: number | null;
  created_at: string;
}

/**
 * Одна группа членств карточки, по ТЕКСТУ ближайшего пути (спека
 * `2026-09-25-families-screen-design.md` §2.5, §2.8 п. 2, редакция 3 —
 * «сверка с макетом» 27.09.2026): одинаковый путь-текст у разделов РАЗНЫХ
 * смет — ОДНА группа экрана, а не строка на каждый раздел.
 * `chapter_item_ids` — все разделы, чей путь совпал с этой группой, по
 * возрастанию id; `chapter_item_ids: []` — группа «без раздела» (`path:
 * []`), всегда последняя. Путь — СВЕРХУ ВНИЗ, без листа (сам раздел не
 * входит отдельным полем — он последний элемент `path`, тем же контрактом,
 * что `WorkCategoryPathEntry` строит для статьи, но здесь названия
 * разделов, не коды классификатора).
 */
export interface MemberPath {
  chapter_item_ids: number[];
  path: string[];
  member_count: number;
  stale_count: number;
  conflict_count: number;
}

/**
 * Устаревшая группа под цель переноса (спека §2.6, §2.8 п. 2, редакция 3) —
 * `ContextCardData.stale_groups`. Один элемент на пару «текст пути →
 * целевая статья» — источник текста строки внимания и входа пакетного
 * переноса (`transferStaleGroup`, `chapter_item_ids`/`expected_category_id`).
 * `chapter_item_ids: []` — «без раздела» (цели у неё нет вовсе).
 */
export interface StaleGroup {
  chapter_item_ids: number[];
  path: string[];
  count: number;
  target_category_id: number | null;
  target_category_code: string | null;
  target_category_title: string | null;
}

/** Причина закрепления (`services/family_pins.py::PinReason`). */
export type FamilyPinReason = "manual" | "family_created" | "undo" | "button" | "migration";

export interface FamilyPin {
  pinned_at: string;
  pinned_by: number | null;
  reason: FamilyPinReason | null;
}

/** Запрет ИИ назначать семью контексту; `action_id` — запись журнала, поставившая запрет. */
export interface FamilyBan {
  family_id: number;
  family_title: string;
  created_at: string;
  action_id: number | null;
}

/** Событие «Истории семьи»: `payload` — как у события журнала контекста. */
export interface FamilyHistoryEvent {
  event_type: string;
  created_at: string;
  actor_id: number | null;
  payload: Record<string, unknown>;
}

/** `GET /v1/semantic/contexts/:id` (`crud/semantic.py::context_card`). */
export interface ContextCardData {
  id: number;
  bucket_id: number;
  is_default: boolean;
  archived_at: string | null;
  catalog_position_id: number;
  standard_job_title: string;
  unit_id: number | null;
  unit_code: string | null;
  /** Символ единицы (спека §2.8, уточнение 27.09.2026) — экран печатает ЕГО, не `unit_code`. */
  unit_symbol: string | null;
  work_category_id: number | null;
  work_category_code: string | null;
  work_category_title: string | null;
  /** Источник разноса статьи у представительного членства (`file`/`manual`). */
  work_category_source: string | null;
  semantic_kind: SemanticKind;
  semantic_kind_source: DecisionSource;
  semantic_kind_by: number | null;
  semantic_kind_at: string | null;
  name_role: NameRole;
  name_role_source: DecisionSource;
  name_role_by: number | null;
  name_role_at: string | null;
  place_dictionary_version: number;
  comparability_reason: ComparabilityReason | null;
  semantic_state: SemanticState;
  /** Вид строки каталога контекста (`POSITION`, `HEADER`, `LOT_HEADER`, `TRASH`): неприменимость по разметке в Review. */
  catalog_kind: string;
  /** «Вернуть в разбор» применимо: не в архиве, `NOT_APPLICABLE` и строка не размечена в Review (спека 3б §2.8). */
  reopenable: boolean;
  work_family_id: number | null;
  family_title: string | null;
  family_source: FamilySource | null;
  family_by: number | null;
  family_at: string | null;
  /** Закрепление назначения (спека пересмотра семей §5.2); `null` — не закреплено. */
  family_pin: FamilyPin | null;
  /** Запреты ИИ назначать семьи этому контексту (спека §5.4). */
  family_bans: FamilyBan[];
  /** «История семьи»: до пяти последних событий назначения, закрепления и запретов, новые первыми. */
  family_history: FamilyHistoryEvent[];
  /** Вариант контекста, ожидание и пометка «к делению» (спека вариантов §2.12). */
  variant: ContextVariantData;
  member_count: number;
  /**
   * Путь классификатора статьи контекста — родители СВЕРХУ ВНИЗ, без самой
   * статьи (то же значение, что несёт строка списка,
   * {@link ContextRow.work_category_path}, спека
   * `2026-09-25-families-screen-design.md` §2.8 п. 2).
   */
  work_category_path: WorkCategoryPathEntry[];
  /**
   * Работа по разделу представительной позиции — только при СОХРАНЁННОЙ роли
   * `LOCATION_ONLY` (спека §2.5, §2.8 п. 2): ручная смена роли не
   * пересчитывает классификатор, поэтому подпись следует роли, записанной
   * на контексте, а не повторной классификацией. `null` при любой другой
   * роли и у контекста без представителя (пустой контекст, представитель
   * без раздела, цепочка сплошь из мест).
   */
  representative_work_title: string | null;
  /**
   * Группы членств по ТЕКСТУ ближайшего пути позиции (спека §2.5, §2.8
   * п. 2, редакция 3) — порядок ответа: по убыванию `member_count`, группа
   * `chapter_item_ids: []` («без раздела») — последней при любом её
   * размере. Сумма `member_count` групп равна {@link
   * ContextCardData.member_count} по построению.
   */
  member_paths: MemberPath[];
  /** Устаревшие членства по парам «текст пути → целевая статья» (спека §2.6, §2.8 п. 2, редакция 3) — источник строк внимания и пакетного переноса. */
  stale_groups: StaleGroup[];
  /**
   * Соседи по корзине (той же `bucket_id`) — живые И архивные, упорядочены
   * по id (`backend/crud/semantic.py::context_card`). Цель слияния/переноса
   * выбирается из них (живых, кроме текущего контекста), а не вводится id
   * вручную — решение оркестратора, план задачи 13.
   */
  bucket_contexts: BucketContextOption[];
  events: SemanticEventEntry[];
}

/** Один сосед по корзине — `ContextCardData.bucket_contexts`. */
export interface BucketContextOption {
  id: number;
  is_default: boolean;
  archived_at: string | null;
  member_count: number;
}

export type MembershipState = "CURRENT" | "STALE";
export type RoutedBy = "default" | "rule" | "manual";

/**
 * Одна строка `GroupMembersPage.items` — членство позиции в контексте
 * (спека §2.8 п. 3). До удаления `ContextCardData.members` (§2.8 п. 5) это
 * была строка карточки поштучно; форма не изменилась, изменился только
 * носитель — запрос группы (`GET .../members`), не карточка.
 */
export interface ContextMemberRow {
  position_item_id: number;
  /** Название работы ПО СМЕТЕ (`job_title_in_proposal`) — может расходиться с каталожным. */
  job_title: string;
  estimate_id: number;
  membership_state: MembershipState;
  /** Не `null` — членство в конфликте решений при слиянии Review (§2.5). */
  conflict_at: string | null;
  conflict_from_context_id: number | null;
  routed_by: RoutedBy;
}

/** Состояние-фильтр запроса группы членств (спека §2.8 п. 3). */
export type GroupState = "all" | "stale" | "conflict";

/**
 * Группа членств контекста, по ТЕКСТУ ближайшего пути позиции (спека §2.8
 * п. 3, редакция 3) — вход `groupMembers`/`groupMemberIds`. Группа экрана —
 * текст пути, поэтому `chapter_item_ids` несёт ВСЕ разделы группы
 * (`member_paths.chapter_item_ids`), не один — отбираются позиции ЛЮБОГО из
 * них. `chapter_item_ids: []` вместе с `no_chapter: true` — группа «без
 * раздела»; оба ложны/пусты — ВЕСЬ контекст (тем же путём экран берёт id
 * всех конфликтных членств для «Принять решение цели», спека §2.6);
 * непустой `chapter_item_ids` вместе с `no_chapter: true` — противоречие,
 * сервер отвечает `422`.
 */
export interface GroupSelector {
  chapter_item_ids: number[];
  no_chapter: boolean;
}

/** `GET /contexts/:id/members` (спека §2.8 п. 3) — та же строка, что раньше несла карточка. */
export interface GroupMembersPage {
  items: ContextMemberRow[];
  total: number;
  limit: number;
  offset: number;
}

/** `GET /contexts/:id/member-ids` (спека §2.8 п. 3) — полный список, без обрезки. */
export interface GroupMemberIdsResult {
  position_item_ids: number[];
  total: number;
}

/**
 * Вход `POST /contexts/:id/stale-groups/transfer` (спека §2.6, §2.8 п. 4,
 * редакция 3). `chapter_item_ids` — разделы группы (`StaleGroup.
 * chapter_item_ids`), `null` — группа «без раздела»; пустой список
 * структурно бессмысленен и отвергается сервером `422`.
 */
export interface StaleGroupTransferInput {
  chapter_item_ids: number[] | null;
  expected_category_id: number | null;
}

/** Результат ОДНОЙ позиции пакетного переноса — спека §2.8 п. 4. */
export interface StaleGroupTransferItem {
  position_item_id: number;
  outcome: "moved" | "refused";
  target_context_id: number | null;
  error_code: string | null;
  message: string | null;
}

/**
 * Ответ пакетного переноса устаревшей группы (спека §2.6, §2.8 п. 4) —
 * пачка НЕ атомарна: частичный успех («перенесено N из M») — законный
 * ответ, не ошибка.
 */
export interface StaleGroupTransferResult {
  results: StaleGroupTransferItem[];
  moved: number;
  refused: number;
}

export interface ConfirmKindInput {
  kind?: SemanticKind | null;
  /** Обратный переход `CONFIRMED → SUGGESTED` — тем же маршрутом, что и
   * подтверждение (спека §2.5, таблица переходов). `kind` при этом не
   * передаётся. */
  unconfirm?: boolean;
}

export interface SetNameRoleInput {
  role: NameRole;
}

export interface AssignFamilyInput {
  family_id: number | null;
}

export interface SplitRulePredicate {
  kind: string;
  value: string;
  level?: number | null;
}

export interface SplitContextInput {
  position_item_ids: number[];
  rule?: SplitRulePredicate | null;
}

export interface SplitContextResult {
  new_context_id: number;
  moved_members: number;
  rule_id: number | null;
  default_replaced: boolean;
}

export interface MergeContextsResult {
  source_context_id: number;
  target_context_id: number;
  moved_members: number;
}

export interface ArchiveContextInput {
  new_default_context_id?: number | null;
}

export interface MoveMembersInput {
  position_item_ids: number[];
  target_context_id: number;
  reason: string;
}

export interface MoveMembersResult {
  target_context_id: number;
  moved_members: number;
}

/** `GET /v1/semantic/members/:id/transfer-proposal` (`proposal: null`, если членство `CURRENT`). */
export interface TransferProposal {
  position_item_id: number;
  current_context_id: number;
  proposed_bucket_id: number;
  proposed_context_id: number | null;
  effective_category_id: number;
}

export interface TransferProposalResponse {
  position_item_id: number;
  proposal: TransferProposal | null;
}

export interface AcceptTransferInput {
  expected_category_id?: number | null;
}

export interface AcceptTransferResult {
  position_item_id: number;
  moved_members: number;
}

export interface AcceptTargetDecisionInput {
  position_item_ids: number[];
}

export interface AcceptTargetDecisionResult {
  updated_members: number;
}

// ---------------------------------------------------------------------------
//  Экран «Предложения» (спека 2026-09-28-semantic-suggestions-design.md §2.12,
//  `backend/routers/semantic.py`, `backend/crud/semantic_queue.py`). Деньги и
//  уверенность приходят СТРОКАМИ — на экране они форматируются строковыми
//  функциями, без `Number`/`parseFloat` (AGENTS.md §3).
// ---------------------------------------------------------------------------

export type SuggestionBand = "high" | "mid" | "low";

/** Состояние ответа ИИ относительно нынешних входов (`services/family_change.py::AnswerState`). */
export type AnswerState = "current" | "family_list" | "config" | "input" | "not_applicable";

export interface RejectedMark {
  family_id: number;
  family_title: string;
  decided_at: string;
}

export interface SuggestionRow {
  suggestion_id: number;
  context_id: number;
  title: string;
  unit_code: string | null;
  article: string | null;
  path: string[];
  confidence: string;
  reason: string;
  multi_owner: boolean;
  previously_rejected: RejectedMark | null;
  /** Вид контекста строки: у системы экран ставит метку «система» (спека 3б §2.6). */
  semantic_kind: SemanticKind;
  /** Состояние ответа (спека пересмотра семей §3): у `family_list` и `config` строка несёт пометку. */
  answer_state: AnswerState;
  /** Контекст закреплён с этого момента (ISO), иначе `null`. */
  pinned_at: string | null;
  /** Семью предложения запретили этому контексту с этого момента (ISO), иначе `null`. */
  banned_at: string | null;
}

/** Группа очереди «Семья из списка»: пара «семья + полоса», у группы ровно одна полоса. */
export interface SuggestionGroup {
  family_id: number;
  family_title: string;
  unit_code: string | null;
  band: SuggestionBand;
  rows: SuggestionRow[];
  total: number;
  /** Число строк группы с видом `SYSTEM`; у очереди «Смена семьи» ключа нет. */
  system_count?: number;
  /** Только у очереди «Смена семьи»: семья контекстов сейчас (`family_id` — предложенная). */
  from_family_id?: number;
  from_family_title?: string;
}

/** Группа очереди «Смена семьи»: «семья сейчас → предложенная семья + полоса». */
export interface ChangeGroup extends SuggestionGroup {
  from_family_id: number;
  from_family_title: string;
}

/**
 * Строка очереди «Новая» (`crud/semantic_queue.py::NewRow`): `suggestion_id: null` —
 * контекст единицы без активных семей, модель не спрашивали.
 */
export interface NewRow {
  suggestion_id: number | null;
  context_id: number;
  title: string;
  unit_code: string | null;
  article: string | null;
  path: string[];
  new_family_name: string | null;
  is_system: boolean;
  confidence: string | null;
  reason: string | null;
  multi_owner: boolean;
  answer_state: AnswerState;
  pinned_at: string | null;
  banned_at: string | null;
}

export interface SuggestionQueue {
  queue: "list" | "new" | "change";
  groups: SuggestionGroup[];
  items: NewRow[];
}

/** Фильтр единицы очереди: `undefined` — все, `"none"` — контексты без единицы, иначе id единицы. */
export type SuggestionUnitFilter = number | "none";

export interface SuggestionsParams {
  queue: "list" | "new" | "change";
  unit?: SuggestionUnitFilter;
  band?: SuggestionBand;
  multi_owner?: boolean;
}

export interface PausedInfo {
  reason: string;
  attempt_id: number;
  paused_at: string;
}

/** Откуда взялась удержанная пачка (`ReconcileBatchSource`, спека semantic-suggestions §2.4). */
export type BatchSource = "import" | "operation" | "mass" | "unit_reask" | "config_reask";

export interface HeldBatchInfo {
  batch_id: number;
  source: BatchSource;
  import_job_id: number | null;
  unit_id: number | null;
  contexts_count: number;
  reserve_usd: string;
  expected_cached_usd: string;
  created_at: string;
}

/** Состояние волны пересмотра семей в статусе (спека пересмотра семей §6.4). */
export type WaveState = "waiting" | "running" | "budget" | "done";

/**
 * Разбивка сводки волны (`family_waves.WaveCounts`, спека §6.5): целые числа, кроме `cost_usd`
 * (десятичная строка).
 */
export interface WaveCounts {
  requests: number;
  cost_usd: string;
  checked: number;
  pinned: number;
  assigned: number;
  changed: number;
  pending: number;
  queued: number;
  queued_no_family: number;
  queued_objection: number;
  doubt: number;
  yielded: number;
  unfit: number;
  confirmed: number;
  unapplied: number;
  stale: number;
  asked: number;
  attached: number;
  skipped_answered: number;
  skipped_error: number;
  skipped_declined: number;
  sending: number;
  budget_wait: number;
  held: number;
}

/** Последняя волна единицы (`WaveInfo`); времена — ISO-строки, `answered` = `counts.checked`. */
export interface WaveInfo {
  wave_id: number;
  unit_id: number | null;
  unit_code: string | null;
  kind: "auto" | "revision";
  state: WaveState;
  last_edit_at: string;
  due_at: string;
  started_at: string | null;
  finished_at: string | null;
  planned: number | null;
  answered: number;
  counts: WaveCounts;
  /** Охват волны; `null` у ждущей, пока план не собран. */
  scope: WaveScope | null;
  /** Почему волна сразу полная; не `null` только у `scope = "full"`. */
  scope_reason: WaveScopeReason | null;
  /** Состав волны по ролям строк; `null` только у ждущей. */
  composition: WaveComposition | null;
  /** Расширение до полной; не `null` только у `scope = "expanded"`. */
  expansion: WaveExpansion | null;
  /** Сколько строк волна отдала другой волне. */
  released: number;
}

export type WaveScope = "narrow" | "full" | "expanded";
export type WaveScopeReason = "revision" | "share" | "unit_change" | "forced" | "policy1";

export interface WaveComposition {
  touched: number;
  search: number;
  control: number;
  full: number;
  expanded: number;
  kept: number;
}

/** `inherited`: остаток расширенной волны принят — `family_*` пусты. */
export interface WaveExpansion {
  reason: "control" | "inherited";
  at: string;
  family_id: number | null;
  family_title: string | null;
  source_wave_id: number | null;
}

/** Правка справочника, давшая повод волне (`edit_event_ids` по порядку). */
export interface WaveEdit {
  event_id: number;
  event_type: string;
  family_id: number | null;
  family_title: string | null;
  created_at: string;
}

/** Почему откат недопустим: `not_done` — волна не закончена, `running` — есть работа, `held` — задания ждут решения по приватности, `unapplied` — есть неприменённые ответы. */
export type WaveRollbackReason = "not_done" | "running" | "held" | "unapplied";

/** `GET /waves/{id}` и ответ `POST /waves/{id}/start-now`. */
export interface WaveSummary extends WaveInfo {
  edits: WaveEdit[];
  rollback: { allowed: boolean; reason: WaveRollbackReason | null; count: number };
  /** Сколько записей откат отменил бы сейчас. */
  undoable: number;
}

/** `POST /waves/{id}/rollback/preview`; `POST /waves/{id}/rollback` отвечает теми же числами без хэша. */
export interface WaveRollbackResult {
  undone: number;
  locked_human: number;
  locked_later_ai: number;
  locked_state_changed: number;
}

export interface WaveRollbackPreview extends WaveRollbackResult {
  preview_hash: string;
}

/** Единица, у которой есть контексты без ответа на текущий список семей (окно «Ревизия единицы…»). */
export interface RevisionUnitInfo {
  unit_id: number | null;
  unit_code: string | null;
  unanswered: number;
  /** Контексты, оставленные суженными волнами по охвату. */
  kept: number;
  /** Контексты без ответа модели (задание упало или отклонено). */
  no_model_answer: number;
  /** ISO с поясом; `null` — полного прохода не было. */
  last_full_pass_at: string | null;
  /** Единица занята открытой волной. */
  wave_open: boolean;
}

export interface ConfigStaleInfo {
  stale_count: number;
  prompt_version_current: number;
}

/**
 * Пауза по времени после отказа провайдера по деньгам (спека provider-budget-pause §2.4):
 * `until` — ISO с поясом; `source` — `limit_source` ответа (`openrouter_in_flight_budget` для 402,
 * `openrouter_key_limit`/`openrouter_guardrail_budget`/`openrouter_workspace_budget` для 403);
 * суммы — строками, `null`, если провайдер их не назвал.
 */
export interface BudgetPause {
  until: string;
  source: string | null;
  limit_usd: string | null;
  spend_usd: string | null;
  attempt_id: number;
}

export interface QueueStatus {
  spent_24h_usd: string;
  daily_budget_usd: string;
  claim_paused: PausedInfo | null;
  /** Пауза по времени; `null` — паузы нет или её срок прошёл. */
  budget_pause: BudgetPause | null;
  held_batches: HeldBatchInfo[];
  /** Последняя волна единицы; пусто — блок «Пересмотр семей» не показывается. */
  waves: WaveInfo[];
  /** Единицы для окна «Ревизия единицы…», по коду единицы. */
  revision_units: RevisionUnitInfo[];
  config_stale: ConfigStaleInfo | null;
  /** Строки каталога `TO_REVIEW` (ждут решения). */
  catalog_to_review: number;
  /** Строки каталога `POSITION` (признанные работами). */
  catalog_position: number;
  contexts_with_variant: number;
  contexts_pending: number;
  families_without_schema: number;
  /** Цепочки разделов с предложением зоны, но без зоны (очередь «Зоны», «спорные»). */
  zones_disputed: number;
  /** Действующие предложения «можно отпустить» (очередь «Можно отпустить»). */
  releasable_open: number;
}

export interface ConfirmSuggestionsResult {
  confirmed: number[];
  skipped: number[];
}

/** `POST …/preview` (перезапрос единицы, по конфигурации, удержанная пачка). */
export interface ReaskPreview {
  context_count: number;
  reserve_usd: string;
  expected_cached_usd: string;
  preview_hash: string;
  /**
   * Только у пересборки схемы: оценка включает задания значений. `false` — у семьи
   * нет текущей схемы, оценка неполна (только задание схемы).
   */
  values_included?: boolean;
  /**
   * Только у пересборки схемы: стоимость значений посчитана по нынешним параметрам модели,
   * а не по параметрам новой схемы, которых до ответа модели нет.
   */
  values_approximate?: boolean;
  /** Только у ревизии единицы: контексты предпросмотра, оставленные волнами по охвату. */
  kept?: number;
}

/** Происхождение значения параметра схемы (`family_parameter_values.origin`). */
export type SchemaValueOrigin = "schema" | "extension" | "manual";

/** Статус варианта семьи (`work_variants.status`). */
export type FamilyVariantStatus = "active" | "archived";

/** Роль параметра: вариант строится только из главных (спека 3в §2.3). */
export type ParameterRole = "main" | "secondary";

/** Вид значений параметра: точные значения или диапазоны с границами и шагом. */
export type ParameterValueKind = "exact" | "range";

/** Чей параметр для пересборки схемы: построен моделью или добавлен/правлен человеком. */
export type ParameterOrigin = "model" | "human";

/** Значение параметра схемы; слитое несёт `merged_into_id` цели (экран показывает его синонимом). */
export interface FamilySchemaValue {
  id: number;
  value: string;
  origin: SchemaValueOrigin;
  merged_into_id: number | null;
  /** Границы значения диапазона, строками; `null` — «до …» и «… и более», а у точного значения обе. */
  range_lo: string | null;
  range_hi: string | null;
  /**
   * Составное значение (спека упрощения каталога §2.3): вид (`all` — «+», `any` — «или») и id
   * частей, значений того же параметра; `null` — простое значение. Текст составного собирает
   * сервер из частей, править его нельзя.
   */
  composite: SchemaComposite | null;
  /** Выведенные значения в схеме не отдаются, поэтому у отданных всегда `false`. */
  retired: boolean;
  /** Живые контексты со значением и их строки каталога. */
  contexts: number;
  rows: number;
}

/** Границы диапазона параметра: числа — строками (`Decimal` сервера). */
export interface SchemaRange {
  start: string;
  stop: string;
  step: string;
}

/** Значение не из списка параметра: `text` — написание у большего числа контекстов. */
export interface SchemaOffListEntry {
  text_norm: string;
  text: string;
  contexts: number;
  rows: number;
}

export interface FamilySchemaParameter {
  id: number;
  ordinal: number;
  name: string;
  values: FamilySchemaValue[];
  role: ParameterRole;
  value_kind: ParameterValueKind;
  /** «Только из списка»: у диапазонов всегда `true`. */
  closed: boolean;
  range: SchemaRange | null;
  origin: ParameterOrigin;
  off_list: SchemaOffListEntry[];
  /** Живые контексты, у которых значение параметра помечено «уточняется». */
  refreshing: number;
  /** «Можно отпустить» (лестница аналогов §2.6): `null` — не размечен, `false` — обязателен. */
  releasable: boolean | null;
  /** Действующее предложение модели по параметру; `null` — предложения нет. */
  releasable_proposal: ReleasableProposal | null;
  /** Шкала значений (А14): значения параметра упорядочены, можно взять ближайшее. */
  scale: boolean;
}

/** Предложение модели «можно отпустить» (уверенность — строка Decimal). */
export interface ReleasableProposal {
  releasable: boolean;
  confidence: string;
  reason: string;
}

export interface BuildWaitBatch {
  batch_id: number;
  source: BatchSource;
  import_job_id: number | null;
}

export interface BuildWait {
  held_batches: BuildWaitBatch[];
  live_jobs: number;
}

/**
 * `GET /families/:id/schema`. `status`/`version` — у текущей (замороженной) версии,
 * `null` — текущей нет. `building` — идёт пересборка, показанная версия остаётся прежней;
 * `ready_to_build` — схему можно строить сейчас (перезапрос единицы окончен).
 */
export interface FamilySchema {
  family_id: number;
  status: string | null;
  version: number | null;
  ready_to_build: boolean;
  /**
   * Что держит схему: удержанные пачки предложений и живые задания единицы семьи; `null` —
   * ничто (`ready_to_build === (build_wait === null)`).
   */
  build_wait: BuildWait | null;
  building: boolean;
  /** Заданий значений в `pending`/`running` по текущей версии: пока не ноль, счётчики вариантов меняются. */
  values_jobs_live: number;
  parameters: FamilySchemaParameter[];
  /** Счётчик правок действующей версии на месте (у семьи без версии — 0). */
  revision: number;
}

/** Строка `GET /families/:id/variants`: `values` по порядку параметров, `null` — «не уточнено». */
export interface FamilyVariant {
  id: number;
  values: Array<string | null>;
  contexts: number;
  status: FamilyVariantStatus;
}

/**
 * Параметр в теле правки схемы (`POST …/schema/edit-preview`, `PATCH …/schema`): полное
 * желаемое состояние активного параметра. `ordinal: null` — новый; у точного `range: null`,
 * у диапазонов `values` пуст (подписи строит сервер).
 */
export interface SchemaEditDraft {
  ordinal: number | null;
  name: string;
  role: ParameterRole;
  value_kind: ParameterValueKind;
  closed: boolean;
  values: string[];
  range: SchemaRange | null;
  /**
   * «Можно отпустить»: ключа нет — пользователь признака не трогал и сервер сохраняет текущий;
   * `null` — снять признак; `true`/`false` — решение. Ключ ставится только касанием флажка.
   */
  releasable?: boolean | null;
}

/** Число контекстов, у которых модель запросит параметр. */
export interface SchemaEditAsked {
  ordinal: number;
  name: string;
  contexts: number;
}

/** Перенос значения параметра при перестройке диапазонов. */
export interface SchemaEditValueMove {
  parameter: string;
  from_value: string;
  to_value: string;
  contexts: number;
}

/** Значение, выведенное из списка в историю. */
export interface SchemaEditRetired {
  parameter: string;
  value: string;
  contexts: number;
}

/** Ответ `POST /families/:id/schema/edit-preview` (`crud/work_variants.py::EditSummaryOut`); деньги — строками. */
export interface SchemaEditSummary {
  variants_before: number;
  variants_after_now: number;
  variants_pending_answers: boolean;
  asked_by_parameter: SchemaEditAsked[];
  reserve_usd: string;
  expected_cached_usd: string;
  value_moves: SchemaEditValueMove[];
  retired: SchemaEditRetired[];
  refreshing_contexts: number;
  repriced_pending_jobs: number;
  preview_hash: string;
}

/** Тело `POST /families/:id/schema/off-list/resolve`. */
export interface ResolveOffListInput {
  parameter_id: number;
  text_norm: string;
  target_value_id: number;
}

export interface MergeValuesInput {
  parameter_id: number;
  source_value_id: number;
  target_value_id: number;
}

export interface MergeValuesResult {
  merged_variants: Array<{ source_variant_id: number; target_variant_id: number }>;
}

/** Ответ `POST /families/:id/schema/rebuild`. */
export interface RebuildSchemaResult {
  family_id: number;
  schema_id: number;
  version: number;
  status: string;
}

/** Отчёт сверки заданий (`dataclasses.asdict(ReconcileReport)`) — экран показывает только успех. */
export type ReconcileResult = Record<string, unknown>;

/** Что подтверждает {@link ReaskPreview}: три разных действия над одним диалогом. */
export type PreviewTarget =
  | { kind: "unit"; unitId: number | null; unitCode: string | null }
  | { kind: "config" }
  | { kind: "batch"; batchId: number; source: BatchSource }
  | { kind: "schema"; familyId: number };

// ---- Открытие семей и черновики (спека 3б §2.3–§2.5, §2.12; `crud/discovery.py`) ----

/** Состав охвата единицы по контекстам (`ScopeCounts`): системы, «новая семья», «голые», имена, семьи без категории. */
export interface DiscoveryScopeCounts {
  systems: number;
  new_family: number;
  bare: number;
  names: number;
  uncategorized_families: number;
}

/** Последнее открытие единицы: статус задания и число открытых черновиков новых семей. */
export interface DiscoveryRunInfo {
  job_id: number;
  status: string;
  at: string;
  open_drafts: number;
  /**
   * Id последнего ВЫПОЛНЕННОГО открытия (`null`, если выполненных нет): черновики экрана
   * принадлежат ему, а его смена — повод перечитать их, не размонтируя экран.
   */
  drafts_job_id: number | null;
  /** На экране черновиков ещё есть что решать (черновик, возврат, категории, «Не работа») — экран показывается. */
  actionable: boolean;
}

/** Строка блока «Открыть семьи» (`GET /discovery/units`): числа плоско, как у сервера. */
export interface DiscoveryUnitRow extends DiscoveryScopeCounts {
  unit_id: number | null;
  unit_code: string | null;
  active_families: number;
  reserve_usd: string;
  expected_cached_usd: string;
  last_discovery: DiscoveryRunInfo | null;
}

/** `POST /discovery/preview`: числа окна запуска и `preview_hash` для запуска. */
export interface DiscoveryPreview {
  unit_id: number | null;
  counts: DiscoveryScopeCounts;
  active_families: number;
  reserve_usd: string;
  expected_cached_usd: string;
  preview_hash: string;
}

/** Статус семьи в ссылках черновика: на экране ссылка показывает его, если семья уже не активна. */
export type DraftFamilyStatus = WorkFamilyStatus | null;

/** Открытый, слитый, отброшенный или активированный черновик новой семьи. */
export interface DraftView {
  id: number;
  ordinal: number;
  status: "open" | "activated" | "merged" | "discarded" | "superseded";
  title: string;
  definition: string;
  family_category_id: number | null;
  family_category_title: string | null;
  similar_family_id: number | null;
  similar_family_title: string | null;
  similar_family_status: DraftFamilyStatus;
  merged_into_draft_id: number | null;
  merged_into_family_id: number | null;
  merged_into_family_title: string | null;
  merged_into_family_status: DraftFamilyStatus;
  activated_family_id: number | null;
  rows: number;
  examples: string[];
  edited_at: string | null;
}

/** Группа «в активную семью»: строки придут предложениями при перезапросе. */
export interface ExistingGroupView {
  id: number;
  family_id: number | null;
  family_title: string | null;
  family_status: DraftFamilyStatus;
  rows: number;
}

/** Наименование группы «Не работа»: число контекстов и их id (все контексты наименования уходят в активацию). */
export interface NotWorkRow {
  title: string;
  contexts: number;
  context_ids: number[];
}

export interface NotWorkView {
  id: number;
  names: NotWorkRow[];
}

/** Предложение категории активной семье открытия. */
export interface CategoryProposalView {
  family_id: number;
  family_title: string;
  family_category_id: number;
  family_category_title: string | null;
  /** Определение семьи: по нему человек проверяет предложенную категорию. */
  family_definition: string | null;
}

/** Черновики последнего выполненного открытия единицы. */
export interface DiscoveryDraftsView {
  job_id: number;
  unit_id: number | null;
  opened_at: string;
  drafts: DraftView[];
  folded: DraftView[];
  activated: DraftView[];
  existing: ExistingGroupView[];
  not_work: NotWorkView | null;
  rest: number;
  category_proposals: CategoryProposalView[];
  /** Тот же признак, что у строки блока: есть что решать. */
  actionable: boolean;
}

/** Ответ действия над черновиком (`_serialize_draft`): без строк, примеров и подписей — экран перечитывает вид. */
export interface DraftActionResult {
  id: number;
  job_id: number;
  unit_id: number | null;
  grp: "new";
  status: DraftView["status"];
  title: string;
  definition: string;
  family_category_id: number | null;
  merged_into_draft_id: number | null;
  merged_into_family_id: number | null;
}

/** `GET /discovery/drafts`: `drafts: null` — выполненных открытий у единицы нет. */
export interface DiscoveryDraftsResponse {
  unit_id: number | null;
  drafts: DiscoveryDraftsView | null;
}

/** Правка черновика: переданные поля меняются, непереданные нет. */
export interface DraftEditInput {
  title?: string;
  definition?: string;
  family_category_id?: number;
}

/** Цель слияния: черновик того же открытия или активная семья той же единицы — ровно одна. */
export type DraftMergeTarget = { target_draft_id: number } | { target_family_id: number };

/** Тело `POST /discovery/:job_id/activate`: то, что отмечено на экране. */
export interface ActivateDiscoveryInput {
  draft_ids: number[];
  not_work_context_ids: number[];
  family_categories: Array<{ family_id: number; family_category_id: number }>;
}

/** Ответ активации (`ActivationOutcome`): пропущенное названо ключами `*_skipped`. */
export interface ActivationOutcome {
  created_family_ids: number[];
  categories_applied: number[];
  categories_skipped: number[];
  not_work_applied: number[];
  not_work_skipped: number[];
}

/** Тело `POST /suggestions/:id/create-family`; единицу сервер берёт у контекста предложения. */
export interface CreateFamilyFromSuggestionInput {
  title: string;
  definition: string;
  /** Категория обязательна: без неё сервер отвечает `422` (спека 3б §2.9). */
  family_category_id: number;
}

/** Тело `409 family_exists`: `family_id` существующей семьи, может быть `null`. */
export interface FamilyExistsContext {
  family_id: number | null;
}

export type JobsStatus = "error" | "privacy_hold";

/**
 * Совпадение проверки приватности. `where` — место: `context` (строка контекста),
 * `family:<id>` (строка семьи в списке кандидатов), `prompt` (текст промпта).
 */
export interface PrivacyMatch {
  text: string;
  kind: string;
  where: string;
}

/** Вид задания очереди (`models.py::SemanticJobKind`). */
export const SEMANTIC_JOB_KIND_VALUES = [
  "family_suggestion",
  "family_schema",
  "context_values",
  "family_discovery",
] as const;
export type SemanticJobKind = (typeof SEMANTIC_JOB_KIND_VALUES)[number];

/**
 * Задание очереди в `error` или `privacy_hold` (`crud/semantic_queue.py::JobRow`).
 * У задания открытия семей (`family_discovery`) предмет — единица: `context_id`
 * пуст, `title` — подпись задания, `names_count` — число различных имён в
 * отправленном теле (`null`, когда охват единицы уже изменился).
 */
export interface JobRow {
  job_id: number;
  kind: SemanticJobKind;
  context_id: number | null;
  names_count: number | null;
  title: string;
  unit_id: number | null;
  unit_code: string | null;
  article: string | null;
  path: string[];
  status: string;
  last_error_class: string | null;
  error_text: string | null;
  retry_generation: number;
  attempts_in_generation: number;
  matches: PrivacyMatch[] | null;
  updated_at: string;
}

/** Задержанные одним набором совпадений в списке семей или в промпте единицы. */
export interface UnitHoldGroup {
  unit_id: number | null;
  unit_code: string | null;
  place: "family" | "prompt" | "mixed";
  family_id: number | null;
  family_title: string | null;
  matches: PrivacyMatch[];
  jobs_count: number;
}

export interface JobsResponse {
  status: JobsStatus;
  items: JobRow[];
  unit_groups: UnitHoldGroup[];
}

// ---------------------------------------------------------------------------
//  «Против нашей цены» (спека 4а 2026-10-23-our-price-design.md §2.12)
//  Имена полей — как в JSON ответа. Деньги — строки `Decimal`, арифметики над
//  ними на клиенте нет: `net` и `shown` считает сервер.
// ---------------------------------------------------------------------------

/** Сумма или ставка в двух видах: нетто и в ставке КП (`null`, пока ставка неизвестна). */
export interface MoneyPair {
  net: Decimal;
  shown: Decimal | null;
}

export type OurPriceLineState =
  | "in_progress"
  | "unknown_vat_base"
  | "no_price"
  | "no_area"
  | "not_by_area"
  | "no_variant"
  | "no_zone"
  | "no_history"
  | "unit_mismatch"
  | "lump_sum"
  | "comparable";

export type RungLevel = "v" | "p" | "f";
export type RungScope = "cls" | "all";

export type OurPriceParticipantState = "ok" | "no_estimate" | "unknown_vat_base";

export interface OurPriceProgress {
  lines_total: number;
  in_progress: number;
  waiting_admin: number;
}

/** Основание цены вида работ тендера: на м² здания (`area`) или по объёмам работ (`volume`). */
export type PriceBasis = "area" | "volume";

/** Вывод по объёмам работ: сравнимые работы КП против медианы наших договоров на те же объёмы. */
export interface VolumeVerdict {
  status: "ok" | "low" | "none";
  amount: MoneyPair | null;
  ours: MoneyPair | null;
  difference: MoneyPair | null;
  /** Корректировки со знаком минус: в сравнение и в долю не входят. */
  negative: MoneyPair;
  pct: string | null;
  /** Доли строками, округлены вниз до одного знака; `null` — работ с положительной стоимостью нет. */
  coverage_pct: string | null;
  single_contract_pct: string | null;
}

/** Часть разницы: сравнённый раздел либо «остальные работы» (`kind_id = null`). */
export interface VolumePart {
  kind_id: number | null;
  title: string;
  lines: number;
  contracts: number | null;
  amount: MoneyPair | null;
  ours: MoneyPair | null;
  difference: MoneyPair | null;
  pct: string | null;
  coverage_pct: string | null;
}

export interface OurPriceTender {
  id: number;
  title: string;
  object: { id: number; title: string; area_total_sp: Decimal | null };
  rate_class: { id: number; title: string };
  /** Нет поля (старый сервер) — как `area`. */
  price_basis?: PriceBasis;
}

export interface OurPriceRoundHead {
  id: number;
  stage_no: number;
  label: string | null;
  held_on: string | null;
  /** Месяц этапа `ГГГГ-ММ` — цель приведения; `null`, если её нет. Клиент месяц не вычисляет. */
  target_month: string | null;
}

/**
 * Варианты «Единой ставки» этапа (спека tender-controls §2.3): базы НДС КП всех участников по возрастанию,
 * самая частая (`preselected`) и ставка, по которой посчитан ответ (`single_rate`, эхо запроса как пришло:
 * `"20"`, а не `"20.00"`; `null` без единой ставки). Ставки сравниваются числом, не строкой.
 */
export interface OurPriceVatOptions {
  rates: Decimal[];
  preselected: Decimal | null;
  single_rate: Decimal | null;
}

export interface OurPriceHistoryContract {
  id: number;
  number: string;
  object_title: string;
  year: number;
  rate_class: { id: number; title: string };
  contractor_id: number;
  area: Decimal | null;
}

export interface OurPriceHistory {
  contracts: OurPriceHistoryContract[];
  /** Одна ставка всех участников с известной базой, иначе `null` (спека §2.9). */
  shown_rate: Decimal | null;
  per_sqm: Array<
    { contract_id: number } & MoneyPair & {
        /** Только в ответе одного КП: цена договора на площадь объекта; `null` — площади или цены нет. */
        whole?: MoneyPair | null;
        /** Только в ответе одного КП: процент КП к цене договора; `null` — сравнить нечего. */
        kp_pct?: string | null;
      }
  >;
}

/** Метаданные приведения плюс подпись ряда и месяца; ключа нет без ряда в запросе. */
export interface OurPriceInflation extends ComparisonInflation {
  sentence: string;
}

export interface OurPriceNotComparable {
  total: MoneyPair | null;
  by_state: Partial<Record<OurPriceLineState, { lines: number; amount: MoneyPair | null }>> & {
    /** Разбивка корзины «нет истории» по причинам (спека А13 §2.2); ключ `none` - строки без причины. */
    no_history?: {
      lines: number;
      amount: MoneyPair | null;
      by_reason?: Partial<Record<NoHistoryReason | "none", { lines: number; amount: MoneyPair | null }>>;
    };
  };
}

export interface OurPriceTotals {
  /** «КП выше самых низких расценок» (спека лестницы аналогов §2.12). */
  over_lowest: MoneyPair | null;
  /** «КП выше самых свежих расценок»; `null` при пустом покрытии (`freshest_lines = 0`), не ноль. */
  over_freshest: MoneyPair | null;
  /** Сравнимых строк (`comparable`) в сумме. */
  comparable_lines: number;
  /** Из них строк с самой свежей расценкой. */
  freshest_lines: number;
  below: MoneyPair | null;
  below_lines: number;
  unit_mismatch_lines: number;
  unit_mismatch_amount: MoneyPair | null;
  not_comparable: OurPriceNotComparable;
  /** Сумма сравнимых строк (спека А13 §2.2). */
  comparable_amount: MoneyPair | null;
  /** Сумма КП участника; `null` - корень сметы неизвестен или итоги статьи. */
  kp_total: MoneyPair | null;
  /** Доп. работы подрядчика вне строк разбора; знак не ограничен; `null` без `kp_total`. */
  outside_lines: MoneyPair | null;
  /** Разделов, сравнённых целиком, и строк в них; ключей нет без действующих видов разделов. */
  compared_sections?: number;
  compared_section_lines?: number;
  /** Строки и деньги из «не с чем», лежащие в сравнённых разделах «сумма строк»; только в разборе. */
  covered_by_sections?: { lines: number; amount: MoneyPair | null };
}

export interface OurPriceParticipant {
  offer_id: number;
  /** Порядок участника в тендере: ключ цвета, на экран не выходит. */
  no: number;
  /** Место по цене на этапе; `null` - КП нет или ставка НДС неизвестна. */
  rank: number | null;
  estimate_id: number | null;
  contractor: { id: number; title: string };
  vat_rate: Decimal | null;
  state: OurPriceParticipantState;
  per_sqm: MoneyPair | null;
  per_sqm_reason: "no_area" | "unknown_vat_base" | null;
  class_median_pct: string | null;
  /**
   * Медиана ₽/м² договоров класса объекта числом (чётный пул - среднее двух средних); есть при любом `state`,
   * в ставке показа участника (`shown` пуст при неизвестной базе без единой ставки); `null` - у класса нет договоров.
   */
  class_median_per_sqm: MoneyPair | null;
  /** Та же медиана на площадь объекта; `null` - нет договоров класса или площади. */
  class_median_whole: MoneyPair | null;
  /** (₽/м² КП − медиана класса) × площадь; `null` ещё и у участника не в состоянии `ok`. */
  to_class_median: MoneyPair | null;
  ours_with_contractor: number;
  /** Сколько файлов подрядчику уже отправлено по офферу. */
  sent_files_count: number;
  totals: OurPriceTotals | null;
  /** Только у вида работ с оценкой по объёмам; `null` — участник не посчитан. */
  volume_verdict?: VolumeVerdict | null;
  /** Только в разборе участника. */
  volume_parts?: VolumePart[];
}

export interface OurPriceFork {
  min: MoneyPair;
  max: MoneyPair;
}

export interface OurPriceCell {
  per_sqm: MoneyPair | null;
  whole: MoneyPair | null;
  /** Сумма статьи КП, у «Итого» - сумма сметы; от площади не зависит. */
  amount: MoneyPair | null;
  /** Процент к нижней границе вилки класса; `null` - нет вилки или ₽/м², граница или ₽/м² КП не положительны. */
  whole_pct: string | null;
  unit_mismatch_lines: number;
  ours_class_per_sqm: OurPriceFork | null;
  volume_verdict?: VolumeVerdict | null;
}

export interface OurPriceArticleHead {
  work_category_id: number | null;
  code: string | null;
  title: string;
  sort_order: number | null;
}

/** Статья экрана этапа: ячейка на каждого участника. Строка «Итого» — той же формы. */
export interface OurPriceRoundArticle extends OurPriceArticleHead {
  ours_class_per_sqm: OurPriceFork | null;
  /** Та же вилка на площадь объекта. */
  ours_class_whole: OurPriceFork | null;
  cells: Array<{ offer_id: number } & OurPriceCell>;
}

/** Статья разбора участника: поля ячейки этапа для него самого и суммы по строкам. */
export interface OurPriceOfferArticle extends OurPriceArticleHead, OurPriceCell {
  lines_totals: OurPriceTotals | null;
  ours_class_median?: MoneyPair | null;
  ours_class_contracts?: number | null;
  ours_class_median_pct?: string | null;
}

/** Состояние главного объёма раздела. */
export type SectionVolumeState = "confirmed_by_admin" | "pending" | "none" | "confirmed" | "check";
export type SectionVolumeReason = "mismatch" | "no_check" | "not_assembled" | "unclear_section" | "no_volume" | "model_failed" | "lump" | "empty" | "other_rows";
export type SectionPriceState = "none" | "check" | "ok" | "inside";
/** Первая причина, по которой раздел не сравнён целиком. */
export type SectionReason =
  | "unknown_vat_base"
  | "volume_pending"
  | "volume_failed"
  | "volume_none"
  | "volume_check"
  | "price_none"
  | "price_check"
  | "no_history";

export interface SectionUnpriced {
  position_item_id: number;
  title: string;
  reason: "no_total" | "no_rate";
  excluded: boolean;
  comment: string | null;
  /** Недостающие кубы строки; только у раздела «сумма строк», у потерянной суммы — `null`. */
  missing_volume?: Decimal | null;
  /** Вид конструкции строки; только в разборе участника у раздела «сумма строк». */
  structure?: string;
}

/** Строка сводки раздела «сумма строк» по видам конструкций. */
export interface SectionStructureView {
  title: string;
  /** У «Остального» — виды, которые в него свёрнуты; у прочих пусто. */
  titles: string[];
  volume: Decimal | null;
  share: string | null;
  /** `null` — раздел не делится на сумму кубов или у части строк вида кубов нет. */
  unit_price: MoneyPair | null;
  contracts_median: MoneyPair | null;
  contracts: number;
  median_pct: string | null;
}

/** Поля, которые есть только у раздела «сумма строк». */
export interface RowsVolumeFields {
  volume_method?: "rows";
  /** Что подтвердил администратор: сумму строк или своё число. */
  volume_source?: "check" | "manual" | null;
  missing_volume?: Decimal | null;
  peers_median_volume?: Decimal | null;
  /** Доли — проценты строкой; `null` — строк раздела в смете нет. */
  volume_facts?: { lump_share: string; no_volume_share: string; other_volume: Decimal } | null;
  rows_count?: number;
  /** Только в разборе участника. */
  structures?: SectionStructureView[];
}

export interface SectionBasisRow {
  position_item_id: number;
  title: string;
  unit_code: string | null;
  volume: Decimal | null;
  thickness_mm: number | null;
  thickness_from: "chapter" | "row" | null;
}

/** Строка объёма в окне проверки: толщина из параметров строки бывает дробной и приходит строкой. */
export type SectionEstimateBasisRow = Omit<SectionBasisRow, "thickness_mm"> & { thickness_mm: number | string | null };

export interface SectionHistoryContract {
  contract_id: number;
  number: string;
  object_title: string;
  year: number;
  rate_class: { id: number; title: string };
  contractor_id: number;
  contractor_title: string;
  rate: MoneyPair;
  volume: Decimal | null;
}

export interface SectionHistoryView {
  /** `any` — класс не учитывается. */
  scope: "class" | "other_class" | "any";
  contracts: SectionHistoryContract[];
  min: MoneyPair;
  max: MoneyPair;
  median: MoneyPair;
  /** Разных объектов среди договоров. */
  objects: number;
}

export interface SectionPartSide {
  amount: MoneyPair | null;
  /** Проценты строкой; `null` — стороны нет. */
  share: string | null;
}

export interface SectionPartView {
  family_id: number | null;
  title: string;
  volume: Decimal | null;
  unit_code: string | null;
  volume_reason: "mixed_units" | "no_unit" | null;
  unit_price: MoneyPair | null;
  /** «Нет части»: у КП 0, а у участников или договоров часть есть. */
  missing: boolean;
  missing_titles: string[];
  kp: SectionPartSide;
  peers: SectionPartSide;
  contracts: SectionPartSide;
}

/** Общее у строк второго уровня под корневой статьёй. */
export interface SectionRowBase {
  key: string;
  root_id: number;
  work_category_id: number;
  code: string | null;
  title: string;
  net_total: MoneyPair | null;
  lines_totals: OurPriceTotals | null;
  line_ids: number[];
  volume_verdict?: VolumeVerdict | null;
}

export interface SectionKindView extends SectionRowBase, RowsVolumeFields {
  type: "kind";
  kind_id: number;
  unit_label: string;
  volume: Decimal | null;
  volume_state: SectionVolumeState;
  volume_reasons: SectionVolumeReason[];
  model_volume: Decimal | null;
  check_volume: Decimal | null;
  basis: SectionBasisRow[];
  price_state: SectionPriceState;
  price_place: "inside" | "elsewhere" | null;
  unpriced: SectionUnpriced[];
  unit_price: MoneyPair | null;
  compared: boolean;
  reason: SectionReason | null;
  history: SectionHistoryView | null;
  median_pct: string | null;
  over_lowest: MoneyPair | null;
  over_freshest: MoneyPair | null;
  below: MoneyPair | null;
  peers_median_volume: Decimal | null;
  with_excluded_unit_price: MoneyPair | null;
  excluded: {
    net_total: MoneyPair;
    families: Array<{ family_id: number | null; title: string | null; net_total: MoneyPair }>;
  } | null;
  parts: SectionPartView[] | null;
}

export interface SectionRestView extends SectionRowBase {
  type: "rest";
}

export interface SectionArticleView extends SectionRowBase {
  type: "article";
  request_status: "pending" | "privacy_hold" | "failed" | null;
  request_id: number | null;
}

export type SectionRowView = SectionKindView | SectionRestView | SectionArticleView;

/** Запросы главного объёма участников этапа и договоров истории. */
export interface SectionRequests {
  waiting: number;
  held: number;
  failed: number;
  worker_on: boolean;
}

/** Ступень лестницы аналогов работы: номер 1-4, отпущенные параметры и признак другого класса. */
export interface WorkRung {
  no: 1 | 2 | 3 | 4;
  released: string[];
  /** Параметры шкалы, по которым взято ближайшее значение (А14). */
  nearest: NearestParam[];
  other_class: boolean;
  /** Из каких зон взяты аналоги ступени (спека зоны как предпочтения §3): своя, другие, любые. */
  zone_scope: ZoneScope;
}

/** Параметр шкалы, по которому аналоги взяты по ближайшему значению (А14 §3). */
export interface NearestParam {
  name: string;
  kp_value: string;
  values: string[];
  kp_contracts: number;
  direction: "up" | "down" | "both" | null;
  without_value: boolean;
  after: string[];
}

/** Область подбора аналогов по зоне: `own` - зона строки КП, `other` - остальные зоны и строки без зоны, `any` - все. */
export type ZoneScope = "own" | "other" | "any";

export type NoHistoryReason =
  | "no_family"
  | "path_conflict"
  | "composite"
  | "no_params"
  | "no_zone_match"
  | "excluded";

export interface LowestFigure {
  value: MoneyPair;
  /** `position_item_id` строки договора-аналога; у системы `null`. */
  analog_id: number | null;
  contract_id: number | null;
  from_all_classes: boolean;
}

export interface FreshestFigure {
  value: MoneyPair;
  analog_id: number | null;
  contract_id: number | null;
  /** `ГГГГ-ММ`. */
  period: string | null;
}

export type TargetKind = "agreed" | "lowest" | "freshest" | "analog" | "contractor" | "reference";

/** Почему выбор цели перестал действовать (спека лестницы аналогов §2.14, упрощения каталога §2.9). */
export type TargetResetReason =
  | "kind_changed"
  | "not_comparable"
  | "analog_unavailable"
  | "no_freshest"
  | "no_contractor"
  | "reference_unavailable"
  | "lump_sum"
  | "excluded";

/** Подсказки карточки справочной цели (спека справочных аналогов §2.14): на цифры не влияют. */
export interface ReferenceHints {
  /** Связь действует и сегодня даёт другой `N`: показываем новый множитель, цифра цели прежняя. */
  link_now: { factor: Decimal; factor_shown: string; basis: string } | null;
  /** Связь удалена или не действует: цифра - по снимку. */
  link_gone: boolean;
  /** У строки появились свои аналоги. */
  own_analogs: boolean;
}

export interface TargetChoice {
  kind: "freshest" | "analog" | "contractor" | "reference";
  analog_id: number | null;
  /** Справочная цель (спека справочных аналогов §2.16): откуда выбрана, снимок пересчёта, строка договора. */
  origin?: ReferenceOrigin;
  conversion?: RefConversion;
  reference?: RefRow | null;
  hints?: ReferenceHints;
  /** `false` - выбор сохранён, но не действует (см. `reset_reason`). */
  active: boolean;
  reset_reason: TargetResetReason | null;
  set_by: UserRef;
  set_at: string;
}

/** Строка справки панели: аналог выбранной ступени (спека лестницы аналогов §2.17). */
export interface OurPriceAnalog {
  analog_id: number;
  contract_id: number;
  object_title: string;
  number: string;
  year: number;
  /** `ГГГГ-ММ`; `null` - даты цены нет. */
  period: string | null;
  rate_class: { id: number; title: string };
  contractor_id: number;
  contractor_title: string;
  section_titles: string[];
  title: string;
  unit: string | null;
  price: MoneyPair;
  nominal: MoneyPair;
  is_lowest: boolean;
  is_freshest: boolean;
  /** Кратность к остальным аналогам: задана только у выброса. */
  outlier_ratio: Decimal | null;
  with_this_contractor: boolean;
  place_match: number;
  /** Аналог остатка (не выброс): его можно сделать целью. */
  selectable: boolean;
  /** Статья раздела строки ДОГОВОРА (не статья строки КП); `null` - раздел без статьи. */
  article: OurPriceArticleRef | null;
  /** Путь по смете договора от её корня; может быть пустым. */
  chapter_path: OurPriceChapterStep[];
  /** Зона строки ДОГОВОРА; `null` - зона раздела не определена. */
  zone: SectionZone | null;
  /** Значения отпущенных параметров в порядке `analog_columns` панели (спека параметров варианта §2.5). */
  released_values: Array<{
    value: string | null;
    conflict: boolean;
    differs: boolean;
    /** Сторона относительно значения КП у ближайшего значения (А14); `null` - не ближайшее. */
    side: "up" | "down" | null;
  }>;
  /** Подсказка «подозрительная цена» (спека подозрительных строк §4 п. 3): только факты без решения; `null` - подозрения нет. */
  suspicion: AnalogSuspicion | null;
  /** Решения «не ошибка» по строке, новые сверху (приходят и когда `suspicion` равен `null`). */
  not_error: NotErrorDecision[];
}

/** Подсказка аналога: номинальное нетто без НДС и индексации, не зависит от режима панели. */
export interface AnalogSuspicion {
  facts: FactView[];
  net: Decimal | null;
  prices: GroupPricesView | null;
}

/** Вид отметки строки договора (спека «Не аналог» §7 п. 1): «ошибка в цене» или тендерная. */
export type MarkKind = "price_error" | "tender";

export interface MarkView {
  kind: MarkKind;
  reason: string;
  set_by: UserRef;
  set_at: string;
}

/**
 * Исключённая из аналогов строка договора панели (спека «Не аналог» §7 п. 2): поля аналога без
 * меток цели, пара «ступень, область», где она стояла бы, и её отметки («ошибка в цене» первой).
 */
export interface ExcludedAnalog
  extends Omit<
    OurPriceAnalog,
    "outlier_ratio" | "is_lowest" | "is_freshest" | "selectable" | "suspicion" | "not_error"
  > {
  step: { rung: 1 | 2 | 3 | 4; zone_scope: ZoneScope };
  marks: MarkView[];
}

/** Идентификаторы строки КП: от неё берётся ключ формы для тендерной отметки. */
export interface LineIds {
  tenderId: number;
  roundId: number;
  offerId: number;
  kpItemId: number;
}

/** Откуда значение параметра строки (спека параметров варианта §2.2). */
export type ParamSource =
  | "name"
  | "path"
  | "manual"
  | "path_conflict"
  | "none"
  | "off_list"
  | "missing"
  | "old_schema"
  | "stale";

/** Как параметр учитывается при подборе аналогов (спека параметров варианта §2.3). */
export type ParamMatch = "required" | "ignored" | "same_set" | "nearest" | "matched";

/** Основание правил подбора: фактическая ступень или настройка каталога. */
export type ParamsBasis = "rung" | "catalog";

/** Параметр строки с названием, значением и источником (спека параметров варианта §2.4). */
export interface LineParam {
  /** Id параметра схемы: по нему переключатель «при подборе» шлёт правило (спека А12 §4.1). */
  parameter_id: number;
  name: string;
  role: "main" | "secondary";
  value: string | null;
  off_list: string | null;
  composite: boolean;
  source: ParamSource;
  refreshing: boolean;
  catalog_value: string | null;
  match: ParamMatch | null;
  /** Ближайшие значения при `match = nearest` (А14); иначе `null`. */
  nearest: { values: string[]; without_value: boolean } | null;
  /** Главный параметр работы, который схема семьи отпускает на ступенях 2 и 4 (спека параметров варианта, ред. 4). */
  releasable: boolean;
}

/** Просмотр правила пользователя: кто снял параметр и что пользователь пометил «должен совпасть» (спека А12 §4.2). */
export interface LineRulePreview {
  ignored: Array<{ parameter_id: number; name: string; by: "user" | "catalog" }>;
  required_by_user: Array<{ parameter_id: number; name: string }>;
}

/** Правило подбора строки: правило каталога и, в просмотре, разбор правила пользователя (спека А12 §4.1). */
export interface LineRule {
  catalog_ignored: number[];
  preview: LineRulePreview | null;
}

/** Статья со своей цепочкой от корня классификатора; `chain` кончается самой статьёй. */
export interface OurPriceArticleRef {
  id: number;
  code: string | null;
  title: string;
  chain: Array<{ id: number; code: string | null; title: string }>;
}

/** Часть составного значения в справке «по частям» (спека упрощения каталога §2.8). */
export interface OurPricePartReference {
  value_id: number;
  value: string;
  /** Все кандидаты части выбранного класса, включая выбросы. */
  analogs: number;
  contracts: number;
  /** Вилка остатка без выбросов; `null` - остатка нет. */
  min: MoneyPair | null;
  max: MoneyPair | null;
  lowest: {
    value: MoneyPair;
    analog_id: number;
    object_title: string;
    contract_number: string;
    period: string | null;
  } | null;
  /** Кандидатов класса тендера нет, взяты из другого класса. */
  other_class: boolean;
  /** Область подбора части; `null` - у части нет ступени. */
  zone_scope: ZoneScope | null;
}

export interface OurPricePartsGroup {
  parameter_id: number;
  parameter_name: string;
  kind: string;
  parts: OurPricePartReference[];
}

/** Раздел на пути строки: ключ, название и номер раздела в файле участника. */
export interface OurPriceChapterStep {
  chapter_item_id: number;
  title: string;
  number: string | null;
}

/** Статья классификатора на пути строк участника (корень, промежуточные, конечная). */
export interface OurPriceCategory {
  id: number;
  parent_id: number | null;
  code: string | null;
  title: string;
  sort_order: number | null;
}

/**
 * Итог узла дерева: все строки узла и его потомков. `kp_total` считает сервер
 * (`null` - база НДС КП неизвестна), клиент деньги не складывает.
 */
export interface OurPriceNodeTotals {
  lines: number;
  no_price: number;
  kp_total: MoneyPair | null;
}

/**
 * Итоги узлов: ключ статьи - её id, «Нераспределённое» - строка `"null"`. Итог раздела считается
 * в разрезе статьи: `chapters[<статья строки>][<chapter_item_id>]`, только строки этой статьи в поддереве раздела.
 */
export interface OurPriceNodeTotalsMap {
  categories: Record<string, OurPriceNodeTotals>;
  chapters: Record<string, Record<string, OurPriceNodeTotals>>;
}

/** Поправка администратора к правилу «похоже на комплект» (спека комплектов §3). */
export type LumpVerdict = "lump" | "rate";

/** Правило «похоже на комплект» у строки: ответ правила, обычная ставка семьи и поправка (спека комплектов §7 п. 1). */
export interface LumpView {
  /** Ответ правила без учёта поправки. */
  rule: boolean;
  /** Итог с учётом поправки: `true` — строка комплект. */
  is_lump: boolean;
  /** Единица семьи мерная (м, м², м³, т, кг). */
  measure: boolean;
  unit_price: MoneyPair;
  /** Обычная ставка семьи в ставке показа участника; `null` — ставки нет. */
  typical: MoneyPair | null;
  /** Строк в пуле обычной ставки; 0 — ставки нет. */
  typical_lines: number;
  /** `unit_price.net / typical.net` без округления; `null` — ставки нет. */
  ratio: Decimal | null;
  threshold: string;
  family: string;
  unit: string;
  override: { verdict: LumpVerdict; set_by: UserRef; set_at: string } | null;
}

export interface OurPriceLine {
  position_item_id: number;
  /** Контекст членства строки; `null` у строки без членства. */
  context_id: number | null;
  /** Единица каталожной строки контекста; `null` без членства или без единицы. */
  unit_id: number | null;
  article_id: number | null;
  /** Статья раздела строки (`chapter.work_category_id`); `null` - «Нераспределённое». */
  category_id: number | null;
  /** Цепочка разделов сметы сверху вниз: корень сметы первым, раздел строки последним. */
  chapter_path: OurPriceChapterStep[];
  title: string;
  unit: string | null;
  quantity: Decimal | null;
  section_ref: string | null;
  family: string | null;
  /** Семья строки КП: сторона `a` связи при «Запомнить для семей» (спека справочных аналогов §2.16). */
  family_id: number | null;
  /** Семья узла списка «по семьям» (спека А13 §2.3); `null` - «семья не назначена». */
  breakdown_family: { id: number; title: string } | null;
  /** Вариант строки; `null` - у строки нет варианта. */
  variant_id: number | null;
  variant_label: string | null;
  params_basis: ParamsBasis | null;
  params: LineParam[];
  state: OurPriceLineState;
  waiting_admin: boolean;
  /** Очередь «Предложения» с открытым предложением, из-за которого строка ждёт; иначе `null`. */
  suggestion_queue: "list" | "new" | null;
  kind: "work" | "system";
  kp: { unit_price: MoneyPair | null; total: MoneyPair | null };
  /** Ступень лестницы аналогов у работы (спека лестницы аналогов §2.8); у системы `null`. */
  work_rung: WorkRung | null;
  /** Ступень семьи у системы; у работы `null`. */
  rung: { level: RungLevel; scope: RungScope; auto: boolean; threshold_met: boolean } | null;
  /** `selectable` - ступень можно выбрать руками: на ней у строки есть что сравнивать. У работы пусто. */
  rungs: Array<{ level: RungLevel; scope: RungScope; contracts: number; selectable: boolean }>;
  /** Зона цепочки разделов строки-работы; `null` - зона не определена или строка - система. */
  zone: SectionZone | null;
  section_chain_id: number | null;
  range: { min: MoneyPair; max: MoneyPair; median: MoneyPair } | null;
  /** Самая низкая расценка (у системы - расценка действующей ступени). */
  lowest: LowestFigure | null;
  /** Самая свежая расценка; `null` - её нет (нет аналогов с датой цены или строка - система). */
  freshest: FreshestFigure | null;
  /** Самая свежая расценка среди аналогов остатка с этим подрядчиком; `null` - таких нет. */
  contractor: FreshestFigure | null;
  position: "above" | "in" | "below" | null;
  to_lowest: MoneyPair | null;
  to_freshest: MoneyPair | null;
  /** Разница цены КП за единицу к самой низкой / свежей (₽ за единицу строки, без округления). */
  to_lowest_unit: MoneyPair | null;
  /**
   * Процент к самой низкой расценке ступени (`pct_str`, один знак, без знака плюс; `"-0.0"` не нормализуется);
   * `null` - строка не `comparable`, самой низкой нет или она не положительна. От ставки показа не зависит.
   */
  to_lowest_pct: string | null;
  /** То же к самой свежей расценке и к расценке с этим подрядчиком; есть только в ответе панели. */
  to_freshest_pct?: string | null;
  to_contractor_pct?: string | null;
  to_freshest_unit: MoneyPair | null;
  /** То же к цифре подрядчика участника (`contractor`); `null` - цифры подрядчика нет. */
  to_contractor: MoneyPair | null;
  to_contractor_unit: MoneyPair | null;
  over_lowest: MoneyPair | null;
  over_freshest: MoneyPair | null;
  below: MoneyPair | null;
  /** Аналогов на ступени, с выбросами; у системы 0. */
  analogs_count: number;
  /** Договоров среди аналогов ступени (А14); 0 без ступени. */
  contracts_count: number;
  no_history_reason: NoHistoryReason | null;
  /** Первый главный параметр строки с составным значением; `null` - строка не сборная. */
  composite_parameter: { id: number; name: string } | null;
  group: { lines: number; share: Decimal; kp_per_sqm: MoneyPair | null } | null;
  unit_mismatch: {
    kp_ratio: Decimal | null;
    all_outliers: boolean;
    /** Выбросы среди аналогов работы. */
    analogs: Array<{ analog_id: number; ratio: Decimal }>;
    /** Расходящиеся договоры системы. */
    contracts: Array<{ contract_id: number; ratio: Decimal }>;
  } | null;
  /** Чем сейчас считается цель строки; `null` - цели нет (строка не сравнима). */
  target_kind: TargetKind | null;
  /** Сохранённый выбор цели работы (§2.14), в том числе недействующий; `null` - выбора нет. */
  choice: TargetChoice | null;
  /** «Договорились» по строке (спека 4б §2.3); `null` - решения нет. */
  agreed: AgreedValue | null;
  /**
   * То же решение парой в ставке КП (спека tender-controls §2.4): блок выгрузки и «Договорились» берут его,
   * а не `agreed`, который идёт в ставке показа. `null` - решения нет.
   */
  export_agreed: MoneyPair | null;
  /** Чей комментарий у строки: свой, шаблонный или никакого. Текст отдаёт только панель. */
  comment_kind: CommentKind | null;
  /** Ручная ступень (спека 4б §2.5); `null` - ступень автоматическая. */
  manual_rung: ManualRung | null;
  /** Цена за единицу строки КП, как её поставит файл без договорённости; `null` - цены в файле не будет. */
  file_ours: MoneyPair | null;
  /** Статья раздела строки со своей цепочкой; есть только в ответе панели, `null` - «Нераспределённое». */
  article?: OurPriceArticleRef | null;
  /** Блок А: зоны, где аналоги есть (спека справочных аналогов §2.5); поля нет, когда групп нет. */
  other_zones?: OtherZone[];
  /** Правило «похоже на комплект»; `null` — к строке неприменимо (спека комплектов §7 п. 1). */
  lump: LumpView | null;
  /** Раздел, в котором лежит строка; ключа нет без действующих видов разделов. */
  section?: { kind_id: number; compared: boolean } | null;
}

// ---------------------------------------------------------------------------
//  Справочные аналоги (спека справочных аналогов §2.16). Деньги и `factor` — строки.
// ---------------------------------------------------------------------------

/** Зона строки договора; имя типа — как в спеке. */
export type Zone = SectionZone;

/** Одна запись подписи строки: зона блока А и размер её группы до свёртки. */
export interface OtherZone {
  zone: Zone;
  lines: number;
  contracts: number;
}

/**
 * Пересчёт строки договора в единицу строки КП: `factor` — точная десятичная запись `N`, как пришла;
 * `factor_shown` — её печатная форма с сервера («0,1», «≈ 3,3333»), клиент `N` сам не форматирует.
 */
export type RefConversion =
  | { method: "link"; link_id: number; factor: Decimal; factor_shown: string; basis: string }
  | { method: "manual"; factor: Decimal; factor_shown: string; basis: string }
  | null;

export interface RefContract {
  id: number;
  object_title: string;
  number: string;
  year: number;
  rate_class: { id: number; title: string };
  contractor_id: number;
  contractor_title: string;
}

/** Строка справочного блока или выдачи поиска. */
export interface RefRow {
  analog_id: number;
  /** Свёрнутые строки договора; у несвёрнутой — одна, она сама. */
  ids: number[];
  title: string;
  unit: string | null;
  zone: Zone | null;
  contract: RefContract;
  period: string | null;
  /** Различающиеся пути разделов свёрнутых строк. */
  chapter_paths: OurPriceChapterStep[][];
  price: MoneyPair;
  nominal: MoneyPair;
  /** Нужен ли пересчёт: единицы строки договора и строки КП не равны по id каталога (предикат сервера). */
  needs_conversion: boolean;
  conversion: RefConversion;
  /** Номинал в единице КП: номинал ÷ точное `N` (как в файле); `null` - пересчёта нет. */
  kp_unit_nominal: MoneyPair | null;
  /** Номинал и номинал в единице КП в ставке КП: источник числа блока выгрузки (не зависят от единой ставки). */
  export_nominal: MoneyPair;
  export_kp_unit_nominal: MoneyPair | null;
  no_conversion_reason: string | null;
  kp_unit_price: MoneyPair | null;
  deviation_pct: Decimal | null;
  outlier_ratio: Decimal | null;
  with_this_contractor: boolean;
  param_value: string | null;
  /** Семья строки договора: сторона `b` связи при «Запомнить для семей». */
  family_id: number | null;
  /** Правило «похоже на комплект» для строки договора (спека комплектов §7 п. 3); `null` — правило неприменимо. */
  lump: LumpView | null;
  /** Отметки «не аналог» строки договора (спека «Не аналог» §7 п. 4): пусто — отметок нет; в справочных блоках всегда пусто. */
  marks: MarkView[];
}

export type LinkKind = "thickness" | "width" | "density" | "constant";

export interface ReferenceZoneGroup {
  zone: Zone;
  rung_no: number;
  released: string[];
  nearest: NearestParam[];
  other_class: boolean;
  rows: RefRow[];
}

export interface ReferenceLinkGroup {
  link_id: number;
  family: { id: number; title: string; unit: string | null };
  kind: LinkKind;
  other_class: boolean;
  rows: RefRow[];
}

export type ReferenceOrigin = "zone" | "link" | "search";

// ---------------------------------------------------------------------------
//  Связи семей (спека справочных аналогов §2.6, §2.16)
// ---------------------------------------------------------------------------

export type LinkInactiveReason = "family_inactive" | "units_changed" | "no_live_side";

/** Причины отказа `422 link_invalid` (поле `reason`). */
export type LinkInvalidReason =
  | "same_family"
  | "family_inactive"
  | "units_mismatch"
  | "param_invalid"
  | "params_missing"
  | "constant_invalid"
  | "pair_changed";

export interface FamilyRef {
  id: number;
  title: string;
  unit: string | null;
}

export interface ParamRef {
  id: number;
  name: string;
}

/**
 * Связь, развёрнутая от карточки семьи. `factor` и `factor_from_family_id` - как хранятся, форма правки
 * берёт их, а не `shown`; `shown` - то же равенство от этой семьи, только для показа («≈» в начале - округление).
 */
export interface FamilyLinkView {
  id: number;
  other_family: FamilyRef;
  kind: LinkKind;
  this_param: ParamRef | null;
  other_param: ParamRef | null;
  factor_from_family_id: number | null;
  factor: Decimal | null;
  basis: string | null;
  shown: { from_family_id: number; factor: string } | null;
  state: "active" | "inactive";
  inactive_reason: LinkInactiveReason | null;
  /** Стороны, у которых параметр задан, но не жив. */
  stale_sides: Array<"this" | "other">;
  created_by: { id: number; email: string | null };
  created_at: string;
  updated_by: { id: number; email: string | null } | null;
  updated_at: string | null;
}

/** Тело `POST /family-links` и `PUT /family-links/{id}`: `a` - эта семья, `b` - другая. */
export interface FamilyLinkBody {
  family_a_id: number;
  family_b_id: number;
  kind: LinkKind;
  param_a_id: number | null;
  param_b_id: number | null;
  factor_from_family_id: number | null;
  factor: Decimal | null;
  basis: string | null;
}

/** Строка выдачи поиска: форма строки блока и вид пересчёта (спека §2.12). */
export interface ReferenceSearchRow extends RefRow {
  conversion_kind: "none" | "link" | "manual_needed";
  /** Вид работ договора строки; `null` — без вида. */
  work_type: WorkTypeRef | null;
}

/** Группа выдачи по подключённому виду; при `refused` строк нет. */
export interface ReferenceSearchTypeGroup {
  work_type: WorkTypeRef | null;
  refused: { code: string; message: string } | null;
  rows: ReferenceSearchRow[];
  total_lines: number;
  truncated: boolean;
}

export interface ReferenceSearchResult {
  rows: ReferenceSearchRow[];
  total_lines: number;
  truncated: boolean;
  /** Единая ставка запроса, как пришла; `null` без параметра. */
  single_rate: Decimal | null;
  /** Группы подключённых видов (`extra_work_types`); без параметра пусто. */
  other_types: ReferenceSearchTypeGroup[];
}

export type ReferenceUnits = "all" | "kp";

/** Пересчёт в теле `PUT …/target`: `link` — ровно то, что видел человек; `manual` — ввод. */
export type ReferenceConversionBody =
  | { method: "link"; link_id: number; expected_factor: Decimal; expected_basis: string }
  | { method: "manual"; factor: Decimal; basis: string }
  | null;

export interface ReferenceTargetBody {
  kind: "reference";
  analog_id: number;
  origin: ReferenceOrigin;
  conversion: ReferenceConversionBody;
  confirm_outlier: boolean;
}

/** Автор решения: `id` и почта пользователя. */
export interface UserRef {
  id: number;
  email: string;
}

export type CommentKind = "template" | "custom";

/** Почему сохранённая ручная ступень перестала действовать (спека 4б §2.5). */
export type ResetReason = "kind_changed" | "key_changed" | "rung_unavailable" | "rung_empty";

export interface ManualRung {
  level: RungLevel;
  scope: RungScope;
  /** `false` - решение сохранено, но не действует (см. `reset_reason`). */
  active: boolean;
  reset_reason: ResetReason | null;
  /** Решение стоит на самой строке или на семье её варианта. */
  target: "line" | "family";
  set_by: UserRef;
  /** ISO с часовым поясом. */
  set_at: string;
}

/** Цена «Договорились»: `net` и `shown` считает сервер, клиент их не пересчитывает. */
export interface AgreedValue extends MoneyPair {
  set_by: UserRef;
  set_at: string;
}

/** Вид истории, кроме вида тендера, с числом договоров — для переключателя «Другие виды договоров». `work_type: null` — договоры без вида. */
export interface AvailableWorkType {
  work_type: WorkTypeRef | null;
  contracts: number;
}

/** Строка КП на истории подключённого вида (спека «Цены работ» §2.1); при `refused` цен нет. */
export interface OtherTypeLadder {
  work_type: WorkTypeRef | null;
  /** Ступень работы, как `line.work_rung`; `null` — ступени нет (система, нет аналогов, отказ). */
  rung: WorkRung | null;
  contracts: number;
  analogs: number;
  range: { min: MoneyPair; max: MoneyPair; median: MoneyPair } | null;
  refused: { code: string; message: string } | null;
}

/** Ответ экрана этапа (`GET .../rounds/:id/our-price`). */
export interface OurPriceRound {
  tender: OurPriceTender;
  round: OurPriceRoundHead;
  progress: OurPriceProgress;
  vat_options: OurPriceVatOptions;
  history: OurPriceHistory;
  inflation?: OurPriceInflation;
  participants: OurPriceParticipant[];
  /** Медиана ₽/м² договоров класса по смете, она же на площадь и число договоров; в ставке общей колонки
   *  истории. `null` - у класса нет договоров. */
  ours_class: { per_sqm: MoneyPair; whole: MoneyPair | null; contracts: number } | null;
  articles: OurPriceRoundArticle[];
  total: OurPriceRoundArticle;
  /** Вид тендера; `null` — не указан. Сравнение идёт по договорам этого вида. */
  tender_work_type: WorkTypeRef | null;
  available_work_types: AvailableWorkType[];
  section_requests?: SectionRequests;
}

/** Участник этапа в разборе одного КП: цвет и место те же, что на экране этапа. */
export interface RoundOffer {
  offer_id: number;
  no: number;
  /** Место по цене на этапе; `null` - КП нет или ставка НДС неизвестна. */
  rank: number | null;
  contractor: { id: number; title: string };
  state: OurPriceParticipantState;
  vat_rate: Decimal | null;
  /** Сумма КП в ставке показа этого участника; `null` - нет сметы или неизвестна база НДС. */
  kp_total: MoneyPair | null;
}

/** Ответ разбора участника (`GET .../our-price/offers/:id`). */
export interface OurPriceOffer {
  tender: OurPriceTender;
  round: OurPriceRoundHead;
  progress: OurPriceProgress;
  vat_options: OurPriceVatOptions;
  history: OurPriceHistory;
  inflation?: OurPriceInflation;
  /** Один элемент: сам участник. */
  participants: OurPriceParticipant[];
  /** Все участники этапа в порядке экрана этапа. */
  round_offers: RoundOffer[];
  articles: OurPriceOfferArticle[];
  total: OurPriceArticleHead &
    OurPriceCell &
    Pick<OurPriceOfferArticle, "ours_class_median" | "ours_class_contracts" | "ours_class_median_pct">;
  section_rows?: SectionRowView[];
  section_requests?: SectionRequests;
  /** Статьи на путях строк участника, включая промежуточные. */
  categories: OurPriceCategory[];
  node_totals: OurPriceNodeTotalsMap;
  lines: OurPriceLine[];
  tender_work_type: WorkTypeRef | null;
  available_work_types: AvailableWorkType[];
}

export interface OurPriceRungContract {
  contract_id: number;
  object_title: string;
  number: string;
  year: number;
  rate_class: { id: number; title: string };
  contractor_id: number;
  contractor_title: string;
  rate: MoneyPair;
  is_lower_bound: boolean;
  with_this_contractor: boolean;
  ratio: Decimal | null;
}

export interface OurPriceVatDropped {
  contract_id: number;
  object_title: string;
  number: string;
  year: number;
}

/**
 * Вывод панели к действующей цели. У работы `unit` - рубли за единицу строки, у системы - ₽/м² здания
 * (подпись берётся по `line.kind`).
 */
export interface ToTarget {
  kind: "lowest" | "freshest" | "contractor" | "analog" | "reference";
  pct: string;
  unit: MoneyPair;
  total: MoneyPair | null;
}

/** Панель строки и предпросмотр ступени (`GET .../offers/:id/lines/:pid`). */
export interface OurPriceLineView {
  /** Приведение по ИПЦ, как у страницы участника; нет ключа - номинал. */
  inflation?: OurPriceInflation;
  line: OurPriceLine;
  /** `null` - цели нет, база НДС неизвестна или это просмотр своего правила подбора. */
  to_target: ToTarget | null;
  group_lines: OurPriceLine[];
  contracts: OurPriceRungContract[];
  /** Справка работы в порядке §2.11; у системы пусто. */
  analogs: OurPriceAnalog[];
  /** Исключённые отметками строки договоров в порядке следа подбора (спека «Не аналог» §7 п. 2); пусто — нет. */
  excluded: ExcludedAnalog[];
  /** Колонки отпущенных параметров таблицы аналогов; пусто вне ступеней 2 и 4. */
  analog_columns: Array<{ name: string }>;
  /** Справка «по частям» сборной строки; пусто у остальных. На цель и итоги не влияет. */
  parts_reference: OurPricePartsGroup[];
  /** Блок А: та же работа в другой зоне; пусто, когда блока нет (спека справочных аналогов §2.4). */
  reference_zones: ReferenceZoneGroup[];
  /** Блок Г: семьи по связи (спека §2.9). */
  reference_links: ReferenceLinkGroup[];
  vat_dropped: OurPriceVatDropped[];
  /** Зона цепочки разделов строки; `null` у системы и у строки без цепочки (спека зоны в панели строки §1). */
  zone_chain: ZoneChainInfo | null;
  /**
   * Комментарий строки: `text` - свой, если задан, иначе шаблонный; `template_text` -
   * шаблонный всегда (`null` у КП с неизвестной базой НДС).
   */
  comment: { kind: CommentKind | null; text: string | null; template_text: string | null };
  /** `null` — переключателей нет (системная строка, комплект, строка без лестницы); спека А12 §4.1. */
  rule: LineRule | null;
  /** Единая ставка запроса, как пришла (эхо: `"20"`); `null` без параметра. */
  single_rate: Decimal | null;
  tender_work_type: WorkTypeRef | null;
  available_work_types: AvailableWorkType[];
  /** По элементу на подключённый вид с договорами (`extra_work_types`); без параметра пусто. */
  other_types: OtherTypeLadder[];
}

// ---------------------------------------------------------------------------
//  Файл подрядчику (спека 4б §2.9-§2.11). Деньги и проценты - строки `Decimal`.
// ---------------------------------------------------------------------------

export type AgreedBasis = "net" | "shown";

export interface KpFileHeader {
  tender: string;
  object: string;
  round: string;
  contractor: string;
  vat_label: string;
  source_label: string;
  level_label: string;
  in_progress_lines: number;
  /** Годы коэффициентов приведения; `null` - приведения нет. */
  inflation_years: ComparisonInflationYear[] | null;
  filename: string;
  /** `ДД.ММ.ГГГГ`. */
  exported_on: string;
  inflation_series: string | null;
  /** `ГГГГ-ММ`. */
  inflation_target_month: string | null;
  /** Месяц этапа `ГГГГ-ММ` независимо от ряда (поле «В ценах»); `null` - у этапа нет цели. */
  target_month: string | null;
  /** Номер этапа тендера. */
  stage_no: number;
  /** База НДС КП и сумма КП в ней; `null` — итог сметы неизвестен. */
  vat_rate: Decimal;
  kp_total: Decimal | null;
}

/** Столбец листа: `key` - поле строки файла, `title` - подпись. */
export interface KpFileColumn {
  key: string;
  title: string;
}

export interface KpFileSectionRow {
  kind: "section";
  number: string | null;
  title: string;
  position_item_id: number;
  /** Раздел над этим разделом; `null` — верхний. */
  chapter_item_id: number | null;
}

export interface KpFileLineRow {
  kind: "line";
  position_item_id: number;
  /** Раздел, в котором лежит строка; `null` — вне разделов. */
  chapter_item_id: number | null;
  number: string | null;
  title: string;
  unit: string;
  quantity: Decimal | null;
  kp_unit_price: Decimal | null;
  kp_total: Decimal | null;
  ours: Decimal | null;
  /** Один знак после запятой. */
  deviation_pct: Decimal | null;
  source: string | null;
  inflation: string | null;
  comment: string | null;
  comment_kind: CommentKind | null;
  state: OurPriceLineState;
}

export type KpFileRow = KpFileSectionRow | KpFileLineRow;

/** Ответ `GET .../offers/:id/export-preview`: то, что ляжет в ячейки книги. */
export interface KpFilePreview {
  header: KpFileHeader;
  columns: KpFileColumn[];
  rows: KpFileRow[];
}

/** Элемент `GET .../offers/:id/sent-files`: новые сверху. */
export interface KpSentFileItem {
  id: number;
  filename: string;
  created_at: string;
  created_by: UserRef;
  /** База НДС КП на момент выгрузки. */
  vat_rate: Decimal;
  level_label: string;
  size_bytes: number;
}


// ========== Лестница аналогов: очереди «Зоны» и «Можно отпустить» (спека §2.17) ==========

/** Зона цепочки разделов (`backend/services/section_zone.py::ZONES`). */
export type SectionZone = "underground" | "aboveground" | "territory" | "whole";

/** Фильтр очереди «Зоны» (`GET /section-chains?filter=`). */
export type SectionChainFilter = "disputed" | "undetermined" | "rule" | "model" | "human" | "all";

/** Строка очереди «Зоны» (`crud/section_chains.py::list_chains`). */
export interface SectionChainRow {
  id: number;
  titles: string[];
  zone: SectionZone | null;
  zone_source: "rule" | "model" | "human" | null;
  /** `unknown` — модель ответила «не знаю» (цепочка спорная, спека §2.18); `null` — ответа нет. */
  proposed_zone: SectionZone | "unknown" | null;
  /** Строка Decimal; `null` — предложения нет. */
  proposed_confidence: string | null;
  proposed_reason: string | null;
  job_status: string | null;
  rows_kp: number;
  rows_contracts: number;
  sample_titles: string[];
}

/**
 * Состояние модели у цепочки без зоны (`crud/section_chains.py::zone_chain_info`): первое
 * подходящее сверху. `null` у цепочки с зоной.
 */
export type ZoneModelState = "stopped" | "paused" | "running" | "unknown" | "proposed" | "failed" | "none";

/** Блок «Зона места» панели строки КП (спека зоны в панели строки §1). */
export interface ZoneChainInfo {
  id: number;
  titles: string[];
  zone: SectionZone | null;
  zone_source: "rule" | "model" | "human" | null;
  /** Момент решения человека (ISO); не `null` только при `zone_source = "human"`. */
  decided_at: string | null;
  rows_kp: number;
  rows_contracts: number;
  model_state: ZoneModelState | null;
  /** `zone` — код зоны или `unknown`; `confidence` — строка Decimal. */
  model_answer: { zone: SectionZone | "unknown"; confidence: string; reason: string } | null;
  /** Порог автопринятия зоны моделью — строка Decimal. */
  threshold: string;
}

export interface SectionChainList {
  items: SectionChainRow[];
  total: number;
  /** Спорные цепочки с конкретным ответом модели (без «не знаю») — их примет «Принять все». */
  acceptable_total: number;
}

/** `POST /section-chains/accept-all`. */
export interface AcceptAllZonesResult {
  accepted: number;
  skipped: number;
}

/** `POST /releasable-proposals/accept-all`. */
export interface AcceptAllReleasableResult {
  accepted: number;
  stale: number;
  failed: number;
}

export interface SectionChainsParams {
  filter: SectionChainFilter;
  q: string;
  page: number;
}

/** Строка очереди «Можно отпустить»: плоский список, группировку по семьям делает экран. */
export interface ReleasableProposalRow {
  family: { id: number; title: string };
  parameter: { id: number; name: string };
  values: string[];
  releasable: boolean;
  confidence: string;
  reason: string;
  request_hash: string;
}

export interface ReleasableProposalList {
  items: ReleasableProposalRow[];
  total: number;
}

/** Состав составного значения схемы: вид и id частей (значения того же параметра). */
export interface SchemaComposite {
  kind: "all" | "any";
  part_ids: number[];
}

// ---------------------------------------------------------------------------
//  «Журнал ИИ» (спека упрощения каталога §2.7; `backend/crud/ai_journal.py`)
// ---------------------------------------------------------------------------

/**
 * Вид записи журнала: деление контекста, новое значение, склейка в составное, приравнивание,
 * назначение и смена семьи, слияние частей обратно в корень (`merge_back`, спека разбиения по
 * разделам §10).
 */
export type JournalKind =
  | "split"
  | "value_added"
  | "composite"
  | "equated"
  | "family_assigned"
  | "family_changed"
  | "merge_back";

/** Состояние записи: действует, отменена, отмена недоступна (`locked` — только у деления). */
export type JournalState = "active" | "undone" | "locked";

/**
 * Почему отмена деления недоступна: событие человека после записи. У замка без события (член
 * перенесён вручную, часть архивирована) все три поля `null`.
 */
export interface JournalLockedBy {
  event_type: string | null;
  actor_email: string | null;
  at: string | null;
}

/** Почему отмена семейной записи заперта: человек после неё, более поздний ответ ИИ, состояние контекста изменилось. */
export type JournalFamilyLock = "human" | "later_ai" | "state_changed";

/** «Было → стало» записи вида `family_assigned` / `family_changed` (`crud/ai_journal.py::_change`). */
export interface JournalChange {
  from_family: { id: number; title: string | null } | null;
  to_family: { id: number; title: string | null };
  suggestion_id: number | null;
  confidence: string | null;
  threshold: string | null;
  wave_id: number | null;
  via_pending: boolean;
  undo_decision: { pinned_family_id?: number; ban_family_id?: number; via_pending?: boolean } | null;
}

/**
 * Кто и когда отменил запись (`crud/ai_journal.py::JournalUndone`): человек (`by = "user"`, адрес
 * в `by_email`) либо автоматика переделения (`by = "auto_resplit"`, адреса нет, `action_id` —
 * новая запись `split` или `merge_back`, которая действует вместо отменённой).
 */
export interface JournalUndone {
  at: string;
  by_email: string | null;
  by: "user" | "auto_resplit";
  action_id: number | null;
}

export interface JournalItem {
  id: number;
  kind: JournalKind;
  created_at: string;
  family: { id: number; title: string };
  context: { id: number; title: string } | null;
  parameter: { id: number; name: string } | null;
  /** Значение записи (id и текст сейчас); `null` — у деления и когда значения уже нет. */
  value: { id: number; text: string } | null;
  text: string | null;
  /** Значения записи: части деления, части склейки, «текст, значение» приравнивания, текст нового значения. */
  summary_values: string[];
  state: JournalState;
  /** `locked_by`: у деления — событие человека, у семейных видов — строка причины. */
  undo: { available: boolean; locked_by: JournalLockedBy | JournalFamilyLock | null };
  undone: JournalUndone | null;
  restored_at: string | null;
  /** Только у `family_assigned` / `family_changed`. */
  change?: JournalChange;
  /** Волна записи (`null` — записи без волны); только у семейных видов. */
  wave?: { wave_id: number; unit_code: string | null } | null;
}

/** Часть деления с нынешним числом строк и числом после отмены. */
export interface JournalSplitPart {
  context_id: number;
  title: string;
  members_now: number;
  members_after: number;
}

/** Контекст записи склейки или приравнивания и значение параметра на нём сейчас. */
export interface JournalContextDetail {
  id: number;
  title: string;
  parameter_value: string | null;
}

/** От чего считан уровень деления: от ближайшего раздела члена (`nearest`) либо от корня цепочки (`root`; записи без поля). */
export type JournalLevelBasis = "nearest" | "root";

/** Подробности записи слияния в корень: заменённые деления, значения корня, сколько строк слито. */
export interface JournalMergeBackDetails {
  replaces: number[];
  value_ids: number[];
  members_count: number;
}

export type JournalDetails =
  | { level: number | null; level_basis: JournalLevelBasis; parts: JournalSplitPart[] }
  | JournalMergeBackDetails
  | {
      contexts: JournalContextDetail[];
      undo_text: string;
      /** Вид составного (`all` — «+», `any` — «или»); только у склейки. */
      composite_kind?: "all" | "any" | null;
    };

/** `GET /semantic/journal/:id`: запись с подробностями (у нового значения их нет). */
export interface JournalItemDetail extends JournalItem {
  details?: JournalDetails;
}

export interface JournalPage {
  items: JournalItem[];
  total: number;
  /** Числа по видам при всех отборах, кроме вида. */
  counts: Record<JournalKind, number>;
}

export interface JournalParams {
  /** Список видов уходит повторяющимся `kind=` (отбор «Семья» — два вида). */
  kind?: JournalKind | JournalKind[];
  family_id?: number;
  state?: JournalState;
  q?: string;
  /** Записи одной волны пересмотра семей. */
  wave_id?: number;
  limit?: number;
  offset?: number;
}

/** Элемент отбора «ИИ сомневается» (`crud/ai_journal.py::list_doubts`, спека пересмотра семей §7.3). */
export interface JournalDoubt {
  suggestion_id: number;
  context: { id: number; title: string; article: string | null; path: string[] };
  current_family: { id: number; title: string };
  /** `null` — ИИ предлагает новую семью (`new_family_name`). */
  suggested_family: { id: number; title: string } | null;
  new_family_name: string | null;
  confidence: string;
  threshold: string | null;
  reason: string;
  wave_id: number | null;
  answer_state: AnswerState;
  created_at: string;
}

export interface JournalDoubtsPage {
  items: JournalDoubt[];
  total: number;
}

export interface JournalDoubtsParams {
  unit_id?: number;
  family_id?: number;
  q?: string;
  limit?: number;
  offset?: number;
}

// ---------------------------------------------------------------------------
//  Подозрительные строки договоров (спека 2026-11-24-suspicious-lines-design.md, разделы 3-4)
// ---------------------------------------------------------------------------

/** Основание факта или решения «не ошибка»: что именно проверил администратор (спека, раздел 1 п. 2). */
export type BasisKey =
  | { kind: "outlier"; family_id: number; unit_id: number; direction: "up" | "down" }
  | { kind: "twin"; neighbor_item_id: number };

export type BasisView = BasisKey &
  (
    | { kind: "outlier"; family_title: string | null; unit: string | null }
    | { kind: "twin"; neighbor: { item_number: string | null; title: string | null } }
  );

/** Решение «не ошибка» по одному основанию строки (спека, раздел 4 п. 1). */
export interface NotErrorDecision {
  basis: BasisView;
  reason: string;
  set_by: UserRef;
  set_at: string;
}

/**
 * Строка сметы рядом с подозрительной. Деньги — десятичные строки без округления: нетто по базе
 * сметы, а при неизвестной базе (`gross`) — как в смете; нечисловое значение приходит как хранится.
 */
export interface NeighborRow {
  position_item_id: number;
  item_number: string | null;
  title: string;
  unit: string | null;
  quantity: Decimal | null;
  unit_price: Decimal | null;
  materials: Decimal | null;
  works: Decimal | null;
  total: Decimal | null;
  /** Деньги строки как в смете: база НДС сметы неизвестна. */
  gross: boolean;
  is_self: boolean;
  is_twin: boolean;
}

export type FactView = { basis: BasisKey } & (
  | {
      kind: "outlier";
      direction: "up" | "down";
      ratio: Decimal;
      usual: Decimal;
      family_title: string | null;
      unit: string | null;
      contracts: number;
    }
  | { kind: "twin"; neighbor: NeighborRow }
);

export interface GroupPriceContract {
  contract_id: number;
  object_title: string;
  lines: number;
  price: Decimal;
  low: Decimal;
  high: Decimal;
  is_own: boolean;
}

/** Цены договоров группы «семья, единица»: откуда обычная цена (спека, раздел 4 п. 2). */
export interface GroupPricesView {
  family_title: string | null;
  unit: string | null;
  usual: Decimal;
  contracts: GroupPriceContract[];
  /** Группы той же семьи и единицы других видов работ: только для сравнения, подозрений не ставят. */
  other_types: OtherTypeGroup[];
}

/** Группа другого вида работ рядом с группой строки («Показать другие виды»). */
export interface OtherTypeGroup {
  /** `null` — договоры без вида. */
  work_type: { id: number; title: string | null } | null;
  /** `null` — договоров меньше трёх, обычной цены нет. */
  usual: Decimal | null;
  homogeneous: boolean;
  contracts: GroupPriceContract[];
}

/** Почему у отмеченной строки нет нетто (спека, раздел 4 п. 2, таблица `price_note`). */
export type PriceNote = "no_price" | "negative" | "not_finite" | "vat_unknown";

export interface SuspiciousLineHead {
  position_item_id: number;
  contract: { id: number; number: string; object_title: string };
  item_number: string | null;
  title: string;
  unit: string | null;
  /** Строка последней сметы договора. */
  latest: boolean;
  net: Decimal | null;
  gross: Decimal | null;
  raw: string | null;
  price_note: PriceNote | null;
}

export interface SuspectView extends SuspiciousLineHead {
  facts: FactView[];
  /** Решения на другие основания; пусто — решений не было. */
  previous: NotErrorDecision[];
  neighbors: NeighborRow[];
  where: { article: OurPriceArticleRef | null; chapter_path: OurPriceChapterStep[] };
  prices: GroupPricesView | null;
}

export interface ResolvedView extends SuspiciousLineHead {
  price_error: MarkView | null;
  not_error: NotErrorDecision[];
  /** Пусто — «правило сейчас её не ловит». */
  facts: FactView[];
}

export interface SuspiciousContractOption {
  contract_id: number;
  number: string;
  object_title: string;
  unresolved: number;
}

export interface SuspiciousLinesResponse {
  unresolved: SuspectView[];
  resolved: ResolvedView[];
  contracts: SuspiciousContractOption[];
}

export interface SuspiciousCounts {
  total: number;
  by_contract: Record<string, number>;
}


// ---------------------------------------------------------------------------
//  «Объект первым» (спека 2026-12-01-object-first-design.md §3)
// ---------------------------------------------------------------------------

export interface WorkTypeRef {
  id: number;
  title: string;
}

/** Вид работ из справочника: счётчики тендеров и договоров нужны удалению. */
export interface WorkType extends WorkTypeRef {
  tenders_count: number;
  contracts_count: number;
  created_at: string;
  updated_at: string;
}

export interface ObjectImageRef {
  id: number;
  title: string;
  width: number;
  height: number;
}

/** Запись библиотеки картинок объектов (спека §3.6). */
export interface ObjectImage extends ObjectImageRef {
  cover_bytes: number;
  uploaded_by_email: string;
  created_at: string;
  /** Объекты, которые используют картинку. */
  objects: Array<{ id: number; title: string }>;
}

/** `201` — новая картинка, `200` с `existing: true` — такой файл в библиотеке уже был. */
export interface ObjectImageUploadResult {
  image: ObjectImage;
  existing: boolean;
}

export type TenderState = "awarded" | "not_concluded" | "running";

/** Отметка, определившая состояние тендера на карточке объекта (спека §3.4). */
export interface ObjectCardTenderAward {
  id: number;
  stage_no: number;
  contractor_title: string;
  awarded_at: string;
  not_concluded_on: string | null;
  contract_id: number | null;
}

/** Прочая закрытая отметка тендера — строка истории. */
export interface ObjectCardTenderHistoryItem {
  stage_no: number;
  contractor_title: string;
  not_concluded_on: string | null;
}

export interface ObjectCardTender {
  id: number;
  tender_number: string;
  title: string;
  work_type: WorkTypeRef | null;
  rounds_count: number;
  /** `null` — этапов нет. */
  last_stage_no: number | null;
  state: TenderState;
  /** `null` при `running`. */
  award: ObjectCardTenderAward | null;
  history: ObjectCardTenderHistoryItem[];
  created_at: string;
}

export interface ObjectCardContract {
  id: number;
  contract_number: string;
  title: string | null;
  contractor_title: string;
  total_amount: Decimal | null;
  signed_date: string;
  work_type: WorkTypeRef | null;
  /** Тендер через отметку; `null` — договор без основания. */
  tender_id: number | null;
  award_id: number | null;
  /** Включая допсоглашения. */
  estimates_count: number;
  can_take_award_kp: boolean;
  /** Последнее задание импорта договора без смет; иначе `null`. */
  import_job: { id: number; status: ImportJobStatus; error_text: string | null } | null;
}

/** `GET /api/v1/objects/{id}/card` (спека §3.4). */
export interface ObjectCard {
  object: ObjectItem;
  tenders: ObjectCardTender[];
  contracts: ObjectCardContract[];
}

// ---------------------------------------------------------------------------
//  Строка в смете договора (спека 2026-12-04-contract-estimate-line §2.3)
// ---------------------------------------------------------------------------
//
//  Форма — зеркало `backend/crud/contract_line.py::build_contract_line`. Деньги,
//  объём и коэффициент — decimal-СТРОКИ (`decimal_json`), в `number` не переводятся.

/** Раздел сметы: строка пути или подраздел среди записей раздела строки. */
export interface ContractLineChapterRow {
  position_item_id: number;
  kind: "chapter";
  number: string | null;
  title: string;
  total: Decimal | null;
}

/** Запись раздела строки; `is_target` — ровно у одной. */
export interface ContractLineItemRow {
  position_item_id: number;
  kind: "item";
  number: string | null;
  title: string;
  unit: string | null;
  quantity: Decimal | null;
  unit_materials: Decimal | null;
  unit_works: Decimal | null;
  unit_total: Decimal | null;
  total: Decimal | null;
  is_target: boolean;
}

/** Строка КП, из панели которой пришли (`kp_line`). */
export interface ContractLineOrigin {
  kp_line_id: number;
  title: string;
  unit: string | null;
  /** Цена за единицу в режиме НДС ответа; по инфляции не приводится. */
  price: Decimal | null;
  contractor_title: string | null;
  /** `object` — объект тендера (ссылка в полосе «откуда пришли»). */
  tender: {
    id: number;
    tender_number: string | null;
    title: string;
    object: { id: number; title: string };
  };
  round: { id: number; stage_no: number };
  offer_id: number;
  /** Ставка участника (как `participant.vat_rate` экрана участника). */
  kp_rate: Decimal | null;
  /** Месяц этапа `ГГГГ-ММ`. */
  target_month: string | null;
}

export interface ContractLine {
  contract: {
    id: number;
    number: string;
    object_id: number;
    object_title: string;
    contractor_title: string;
    rate_class_title: string | null;
    signed_date: string | null;
  };
  estimate: {
    id: number;
    amendment_no: number | null;
    loaded_on: string | null;
    total_with_vat: Decimal | null;
    vat_rate: Decimal | null;
    latest: boolean;
    latest_estimate: { amendment_no: number | null; loaded_on: string | null } | null;
    /** Исходный файл сметы, в которой стоит строка; `null` — у сметы нет задания импорта. */
    file: { import_job_id: number; filename: string; from_kp: boolean } | null;
  };
  line_id: number;
  path: ContractLineChapterRow[];
  rows: Array<ContractLineChapterRow | ContractLineItemRow>;
  prices: {
    vat_mode: ComparisonVatMode;
    single_rate: Decimal | null;
    base_rate: Decimal | null;
    rate_options: Decimal[];
    own_only: boolean;
  };
  inflation: {
    series_id: number;
    series_name: string;
    target_month: string;
    factor: Decimal;
  } | null;
  inflation_refusal: { code: string; detail: string } | null;
  origin: ContractLineOrigin | null;
}

/** Параметры адреса запроса ветки строки (спека §2.1). */
export interface ContractLineParams {
  vat_mode?: ComparisonVatMode;
  single_rate?: string;
  inflation_series_id?: number;
  target_month?: string;
  kp_line?: number;
}

/** Контекст возврата в отказе `line_not_found` и т. п. (спека §2.2). */
export interface ReturnTo {
  tender_id: number;
  round_id: number;
  offer_id: number;
  kp_line_id: number;
}

// ---------------------------------------------------------------------------
//  «Цены работ» (спека work-prices §6; формы — по backend/routers/work_prices.py)
// ---------------------------------------------------------------------------

/** Вид договора в ответах «Цен работ»: номер вида или `"none"` («вид не указан»). */
export type WorkPriceTypeKey = number | "none";

/** Месяц `YYYY-MM`. */
export type WorkPriceMonth = string;

/** Показ цен и приведение, которыми посчитан ответ (шапка каждого ответа раздела). */
export interface WorkPricesEnvelope {
  /** Метка версии пула данных; карточка по ней узнаёт, что данные сменились. */
  pool_version: string;
  /** Подписи цен целиком с сервера; `inflation` — `null`, когда приведения нет. */
  caption: { vat: string; inflation: string | null };
  /** План приведения (как у «Против нашей цены») или `null`. */
  inflation: {
    series_id: number;
    series_name: string;
    series_note: string | null;
    series_updated_at: string | null;
    target_month: string;
    has_forecast: boolean;
    used_years: { year: number; is_forecast: boolean }[];
    sentence: string;
  } | null;
  /** Месяц приведения ответа (`YYYY-MM`); `null` — без приведения. */
  target_month: WorkPriceMonth | null;
  /** Единая ставка ответа: заданная или выбранная сервером (самая частая у договоров выборки). */
  single_rate: Decimal | null;
  /** Ставки договоров выборки, из которых выбирается единая. */
  rate_options: Decimal[];
}

export interface WorkPriceDominant {
  contractor_id: number;
  contractor_title: string;
  contracts: number;
}

export interface WorkPriceContractPrice {
  contract_id: number;
  lines: number;
  price: Decimal;
  low: Decimal;
  high: Decimal;
  /** Ступень выброса: 0 — нет, 1 — в 2–3 раза от обычной цены вида, 2 — в 3 раза и больше. */
  outlier: 0 | 1 | 2;
  /** Выше ли обычной цены вида (по нетто); `null` при ступени 0. */
  outlier_above: boolean | null;
}

/** Блок одного вида договора. `usual`/`q1`/`q3` — `null` при договорах меньше трёх. */
export interface WorkPriceTypeStats {
  work_type_id: WorkPriceTypeKey;
  title: string;
  contracts: number;
  lines: number;
  objects: number;
  contractors: number;
  usual: Decimal | null;
  q1: Decimal | null;
  q3: Decimal | null;
  homogeneous: boolean;
  low: Decimal;
  high: Decimal;
  dominant: WorkPriceDominant | null;
  contract_prices: WorkPriceContractPrice[];
  /** Вилка цен договоров (медианы договоров); `null`, пока обычной цены нет. */
  contract_low: Decimal | null;
  contract_high: Decimal | null;
}

export interface WorkPriceFamilyRow {
  family_id: number;
  title: string;
  category_id: number | null;
  unit_id: number | null;
  types: WorkPriceTypeStats[];
  contracts: number;
  lines: number;
  period: { from: WorkPriceMonth | null; to: WorkPriceMonth | null };
  /** По видам с обычной ценой: отношения цен договоров к ней (нетто после приведения). */
  dots: {
    work_type_id: WorkPriceTypeKey;
    ratios: Decimal[];
    /** Ступень выброса каждой точки (0, 1, 2) и «выше ли обычной цены» — с сервера, по точному нетто. */
    outliers: (0 | 1 | 2)[];
    outliers_above: (boolean | null)[];
  }[];
  /** Наибольший `q3 / q1` среди видов с обычной ценой; `null` — обычной цены нет. */
  spread: Decimal | null;
  /** Только при поиске: `line` — совпала строка сметы, `family` — название семьи. */
  match: { kind: "line" | "family"; title: string } | null;
}

export interface WorkPricesSummary {
  families_total: number;
  families_with_usual: number;
  lines_total: number;
  lines_under_usual: number;
  contracts_by_type: { work_type_id: WorkPriceTypeKey; title: string; contracts: number }[];
  dominant: WorkPriceDominant | null;
}

export interface WorkPricesUnitOption {
  /** Номер единицы строкой, символ основной единицы без записи в справочнике или `other`. */
  key: string;
  /** Номер единицы для запроса; `null` у `other` и у основной единицы без записи в справочнике. */
  unit_id: number | null;
  title: string;
  families: number;
}

export interface WorkPricesCategoryOption {
  category_id: number | null;
  title: string;
  families: number;
}

export interface WorkPricesListResponse extends WorkPricesEnvelope {
  summary: WorkPricesSummary;
  units: WorkPricesUnitOption[];
  categories: WorkPricesCategoryOption[];
  families: WorkPriceFamilyRow[];
}

/** Параметры запроса списка семей. Единица — номер единицы или `other`, не символ. */
export interface WorkPricesListParams {
  q?: string;
  category_id?: number;
  unit_id?: string;
  work_types?: string;
  sort?: "title" | "contracts" | "lines" | "usual" | "spread" | "period";
  dir?: "asc" | "desc";
  vat_mode?: ComparisonVatMode;
  single_rate?: string;
  inflation_series_id?: number;
  target_month?: string;
}

// ---------------------------------------------------------------------------
//  «Цены работ»: карточка семьи и её части (спека work-prices §6; формы — по routers/work_prices.py)
// ---------------------------------------------------------------------------

/** Договор в ответах карточки: карта `contract_refs` и вложенный `contract` раскрытий, строк и вкладки. */
export interface WorkPriceContractRef {
  id: number;
  number: string | null;
  object_id: number | null;
  object_title: string | null;
  contractor_id: number | null;
  contractor_title: string | null;
  month: WorkPriceMonth | null;
  work_type_id: WorkPriceTypeKey;
  work_type_title: string;
}

/** Вариант фильтра с числом договоров (виды) или строк (зоны, классы); счёт — без самого фильтра. */
export interface WorkPriceFilterOption<K = string | number | null> {
  key: K;
  title: string;
  count: number;
}

/** Значение фасета: `key` — номер значения строкой, `none` («не уточнено») или `conflict`. */
export interface WorkPriceFacetValue {
  key: string;
  value_id: number | null;
  text: string | null;
  lines: number;
}

export interface WorkPriceFacet {
  parameter_id: number;
  /** Название параметра; единица — после запятой («Толщина, мм»). */
  name: string;
  values: WorkPriceFacetValue[];
}

export interface WorkPriceCardFilters {
  work_types: WorkPriceFilterOption<WorkPriceTypeKey>[];
  zones: WorkPriceFilterOption<string>[];
  rate_classes: WorkPriceFilterOption<number>[];
  period: { from: WorkPriceMonth | null; to: WorkPriceMonth | null };
  facets: WorkPriceFacet[];
}

export interface WorkPriceCloudPoint {
  context_id: number;
  contract_id: number;
  variant_id: number;
  work_type_id: WorkPriceTypeKey;
  price: Decimal;
  lines: number;
  /** Нетто пары к обычной цене её вида; `null` — обычной цены у вида нет. */
  ratio: Decimal | null;
  /** Ступень выброса (0, 1, 2) и «выше ли обычной цены» — с сервера, по точному нетто, как у варианта и списка. */
  outlier: 0 | 1 | 2;
  outlier_above: boolean | null;
  /** Строка точки проходит фильтр состава (фасеты); `false` — точка гаснет, но остаётся на шкале. */
  in_filter: boolean;
}

export interface WorkPriceVariantValue {
  parameter_id: number;
  name: string;
  value_id: number | null;
  text: string | null;
}

export interface WorkPriceVariant {
  variant_id: number;
  label: string;
  values: WorkPriceVariantValue[];
  contracts: number;
  lines: number;
  types: WorkPriceTypeStats[];
  single_contract: boolean;
  unspecified: boolean;
}

export interface WorkPriceFamilyHead {
  id: number;
  title: string;
  unit_id: number | null;
  /** Символ единицы. */
  unit: string | null;
  category_id: number | null;
  category: string | null;
  can_edit: boolean;
}

export interface WorkPriceExcluded {
  total: number;
  /** Причина → число строк; причины — коды §5 спеки. */
  by_reason: Record<string, number>;
}

export interface WorkPriceFamilyResponse extends WorkPricesEnvelope {
  family: WorkPriceFamilyHead;
  filters: WorkPriceCardFilters;
  types: WorkPriceTypeStats[];
  cloud: WorkPriceCloudPoint[];
  variants: WorkPriceVariant[];
  excluded: WorkPriceExcluded;
  /** Сервер оставил поиск `q` в выборке (спека §4.6): семья, найденная лишь названием, открывается без него. */
  query_applied: boolean;
  /** Карта «id договора строкой → договор». */
  contract_refs: Record<string, WorkPriceContractRef>;
}

export interface WorkPriceContextContract {
  contract_id: number;
  contract: WorkPriceContractRef;
  price: Decimal;
  lines: number;
  ratio: Decimal | null;
}

export interface WorkPriceContext {
  context_id: number;
  title: string;
  section: string | null;
  zone: SectionZone | null;
  contracts: WorkPriceContextContract[];
}

export interface WorkPriceContextsResponse extends WorkPricesEnvelope {
  contexts: WorkPriceContext[];
}

export interface WorkPriceLine {
  position_item_id: number;
  title: string;
  contract: WorkPriceContractRef;
  section: string | null;
  quantity: Decimal;
  unit: string | null;
  price: Decimal;
  ratio: Decimal | null;
}

export interface WorkPriceLinesResponse extends WorkPricesEnvelope {
  lines: WorkPriceLine[];
}

export interface WorkPriceContractDeviation {
  contract_id: number;
  contract: WorkPriceContractRef;
  work_type_id: WorkPriceTypeKey;
  /** Медиана отношений минус 1; `null` — общих вариантов с договорами того же вида нет. */
  deviation: Decimal | null;
  shared: number;
}

export interface WorkPriceContractsResponse extends WorkPricesEnvelope {
  contracts: WorkPriceContractDeviation[];
  early: WorkPriceContractDeviation[];
}

/** Выбор карточки и её частей (спека §4.3); показ цен — отдельные ключи конверта запроса. */
export interface WorkPriceSelectionParams {
  work_types?: string;
  zone?: string;
  rate_class_id?: number;
  period_from?: string;
  period_to?: string;
  values?: string;
  q?: string;
}

export type WorkPriceCardParams = WorkPriceSelectionParams &
  Pick<WorkPricesListParams, "vat_mode" | "single_rate" | "inflation_series_id" | "target_month">;

/** Семья в виде раздела (`GET /v1/section-kinds`). */
export interface SectionKindFamilyRef {
  id: number;
  title: string;
  unit_code: string | null;
}

/** Вид раздела: статья, единица, описание главного объёма и семьи. */
export interface SectionKindDef {
  id: number;
  work_category_id: number;
  code: string | null;
  article_title: string;
  work_type_id: number;
  work_type_title: string;
  title: string;
  unit_id: number;
  unit_code: string;
  unit_label: string;
  description: string;
  divisor: "none" | "thickness";
  /** Только у вида, объём которого складывается из строк. */
  volume_method?: "rows";
  check_mode: "sum" | "max";
  min_objects: number;
  sort_order: number;
  version: number;
  check_families: SectionKindFamilyRef[];
  excluded_families: SectionKindFamilyRef[];
}

/** Правка вида: не переданное поле не меняется. */
export interface SectionKindChanges {
  description?: string;
  unit_id?: number;
  unit_label?: string;
  check_families?: number[];
  excluded_families?: number[];
}

export interface SectionKindPreview {
  requests: number;
  reserve_usd: Decimal;
}

export type SectionConfirmSubject = "volume" | "price";

export interface SectionConfirmationView {
  subject: SectionConfirmSubject;
  active: boolean;
  volume: Decimal | null;
  volume_source: "model" | "check" | "manual" | null;
  price_place: "inside" | "elsewhere" | null;
  confirmed_at: string;
  confirmed_by: { id: number; email: string };
  /** Что изменилось в охвате у снятого подтверждения. */
  changed: string[];
}

/** Смета в окне вида: участник этапа или договор истории. */
export interface SectionEstimateView extends RowsVolumeFields {
  estimate_id: number;
  offer_id: number | null;
  contract_id: number | null;
  title: string;
  number: string | null;
  has_rows: boolean;
  request_status: "pending" | "privacy_hold" | "failed" | null;
  request_id: number | null;
  volume: Decimal | null;
  volume_state: SectionVolumeState | null;
  volume_reasons: SectionVolumeReason[];
  model_volume: Decimal | null;
  check_volume: Decimal | null;
  /** Сумма раздела в ставке показа; `null` — суммы или раздела нет. */
  net_total: MoneyPair | null;
  /** Строки, из которых сложены объёмы модели и сверки. */
  model_basis: SectionEstimateBasisRow[];
  check_basis: SectionEstimateBasisRow[];
  /** Сумма раздела, делённая на свой объём; `null` — объёма или суммы нет. */
  model_unit_price: MoneyPair | null;
  check_unit_price: MoneyPair | null;
  price_state: SectionPriceState | null;
  unpriced: SectionUnpriced[];
  /** `null`, пока ответа модели нет: подтверждать нечего. */
  fingerprint: Record<SectionConfirmSubject, string> | null;
  confirmations: SectionConfirmationView[];
}

export interface SectionKindWindow {
  kind: SectionKindDef;
  worker_on: boolean;
  estimates: SectionEstimateView[];
}

/** Запрос главного объёма для администратора. */
export interface SectionRequestView {
  id: number;
  status: "pending" | "running" | "done" | "failed" | "privacy_hold";
  attempts: number;
  work_category_id: number;
  privacy_matches: Array<{ text: string; kind: string; where: string }>;
  privacy_released_at: string | null;
  error: string | null;
  text: string;
}
