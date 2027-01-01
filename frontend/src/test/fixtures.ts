import type { AdminUser } from "@/types/admin";
import type {
  AppSettings,
  AvailableWorkType,
  OtherTypeLadder,
  WorkTypeRef,
  ContractLine,
  GroupPricesView,
  NeighborRow,
  NotErrorDecision,
  ResolvedView,
  SuspectView,
  SuspiciousCounts,
  SuspiciousLinesResponse,
  ExcludedAnalog,
  WaveCounts,
  RevisionUnitInfo,
  WaveInfo,
  WaveSummary,
  MarkView,
  InflationSeries,
  InflationSeriesValue,
  Comparison,
  ComparisonBucketCell,
  ComparisonCell,
  ComparisonIncompleteReason,
  ComparisonRow,
  ContractCard,
  EstimateOrigin,
  ContractCandidate,
  TenderAward,
  TenderAwardEvent,
  TenderBasis,
  Dashboard,
  DashboardAttention,
  ContractImportJob,
  ContractRow,
  Contractor,
  ObjectCard,
  ObjectImage,
  ObjectItem,
  RateClass,
  RateStandard,
  Matrix,
  MatrixCellDetail,
  MatrixColumn,
  MatrixRow,
  ProjectPassport,
  ReviewQueueItem,
  RoundUnallocated,
  StagePositions,
  StagePositionsRow,
  MoneyPair,
  KpFilePreview,
  KpSentFileItem,
  AnalogSuspicion,
  OurPriceAnalog,
  OtherZone,
  FamilyLinkView,
  RefRow,
  ReferenceLinkGroup,
  ReferenceSearchResult,
  ReferenceSearchRow,
  ReferenceZoneGroup,
  TargetChoice,
  OurPriceArticleRef,
  OurPriceCategory,
  OurPriceCell,
  OurPriceChapterStep,
  OurPriceFork,
  OurPriceInflation,
  LineParam,
  OurPriceLine,
  LumpView,
  OurPriceLineState,
  OurPriceLineView,
  OurPriceNodeTotals,
  OurPriceOffer,
  OurPriceProgress,
  OurPriceRound,
  SectionArticleView,
  SectionEstimateView,
  SectionKindDef,
  SectionKindWindow,
  SectionHistoryView,
  SectionKindView,
  SectionPartView,
  SectionRequests,
  SectionRowView,
  OurPriceTotals,
  VolumePart,
  VolumeVerdict,
  RungLevel,
  RungScope,
  StageSummary,
  StageSummaryCell,
  StageSummaryChange,
  StageSummaryChangeReason,
  StageSummaryColumn,
  StageSummaryRow,
  StageSummaryTotalCell,
  CellState,
  ChangeKind,
  Direction,
  TenderCard,
  TenderOurClass,
  TenderRow,
  WorkType,
  WorkPriceCloudPoint,
  WorkPriceContext,
  WorkPriceContractDeviation,
  WorkPriceContractRef,
  WorkPriceFamilyResponse,
  WorkPriceFamilyRow,
  WorkPriceLine,
  WorkPriceTypeStats,
  WorkPriceVariant,
  WorkPricesListResponse,
  ZoneChainInfo,
} from "@/types/domain";
import type { Position } from "@/pages/tenders/our-price/ourPriceScreen";
import type {
  SheetCheck,
  SheetCounts,
  SheetEstimate,
  SheetModelState,
  SheetOutgoing,
  SheetOutgoingPart,
  SheetFindingGroup,
  SheetFindingRow,
  SheetListItem,
} from "@/types/sheets";

export const sampleAdminUsers: AdminUser[] = [
  { id: 1, email: "a.petrov@example.com", role: "admin", is_active: true, created_at: "2026-08-01T10:00:00Z" },
  { id: 2, email: "i.orlova@example.com", role: "member", is_active: true, created_at: "2026-08-01T11:00:00Z" },
];

// ---------------------------------------------------------------------------
//  Домен фазы 5. Данные синтетические: реальные сметы из samples/ никуда не
//  выносятся, включая суммы (политика docs/phase0-input-data.md).
// ---------------------------------------------------------------------------

export const sampleRateClasses: RateClass[] = [
  {
    id: 1,
    title: "Жилые дома",
    description: "Многоквартирные жилые дома",
    contracts_count: 2,
    objects_count: 1,
    standards_count: 1,
    created_at: "2026-01-10T09:00:00Z",
    updated_at: "2026-01-10T09:00:00Z",
  },
  {
    id: 2,
    title: "Промышленные",
    description: null,
    contracts_count: 0,
    objects_count: 0,
    standards_count: 0,
    created_at: "2026-01-11T09:00:00Z",
    updated_at: "2026-01-11T09:00:00Z",
  },
];

export const sampleObjects: ObjectItem[] = [
  {
    id: 10,
    title: "ЖК Северный",
    address: "ул. Полярная, 1",
    rate_class_id: 1,
    rate_class_title: "Жилые дома",
    // ТЭП заведены — на этой записи стоят тесты живой суммы (спека §2.10).
    area_aboveground_sp: "62399.70",
    area_underground_sp: "13341.30",
    area_total_sp: "75741.00",
    // Полезная заведена и МЕНЬШЕ общей — часть общей, а не третье слагаемое:
    // 75741.00 остаётся суммой пары (спека 2026-08-15 §2.2).
    area_useful_sp: "54210.00",
    contracts_count: 1,
    tenders_count: 1,
    image: null,
    can_delete: false,
    created_at: null,
    updated_at: null,
  },
  {
    id: 11,
    title: "ЖК Южный",
    address: "ул. Солнечная, 7",
    rate_class_id: 2,
    rate_class_title: "Промышленные",
    // ТЭП не заведены — законное состояние NULL/NULL (спека §2.3); на ней стоит
    // тест пустого состояния.
    area_aboveground_sp: null,
    area_underground_sp: null,
    area_total_sp: null,
    area_useful_sp: null,
    contracts_count: 0,
    tenders_count: 0,
    image: null,
    can_delete: true,
    created_at: null,
    updated_at: null,
  },
];

/** Виды работ справочника «Объект первым» (данные вымышленные). */
export const sampleWorkTypes: WorkType[] = [
  {
    id: 5,
    title: "Фасады",
    tenders_count: 1,
    contracts_count: 1,
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-01T09:00:00Z",
  },
  {
    id: 6,
    title: "Кровля",
    tenders_count: 0,
    contracts_count: 0,
    created_at: "2026-12-01T09:05:00Z",
    updated_at: "2026-12-01T09:05:00Z",
  },
  {
    id: 7,
    title: "Благоустройство",
    tenders_count: 0,
    contracts_count: 0,
    created_at: "2026-12-01T09:10:00Z",
    updated_at: "2026-12-01T09:10:00Z",
  },
];

/** Библиотека картинок объектов: вторая свободна, первая у «ЖК Северный» (вымышленные записи). */
export const sampleObjectImages: ObjectImage[] = [
  {
    id: 31,
    title: "Северный парк — вид с бульвара",
    width: 1600,
    height: 900,
    cover_bytes: 219136,
    uploaded_by_email: "a.petrov@example.com",
    created_at: "2026-12-01T10:00:00Z",
    objects: [{ id: 10, title: "ЖК Северный" }],
  },
  {
    id: 32,
    title: "Башня на набережной — общий вид",
    width: 1200,
    height: 800,
    cover_bytes: 143360,
    uploaded_by_email: "a.petrov@example.com",
    created_at: "2026-12-01T10:05:00Z",
    objects: [],
  },
];

export const sampleContractors: Contractor[] = [
  {
    id: 20,
    title: "ООО СтройПодряд",
    inn: "123456789012",
    address: "г. Тест, ул. Подрядная, 1",
    accreditation: "да",
    contracts_count: 1,
    created_at: null,
    updated_at: null,
  },
  {
    id: 21,
    title: "ТОО Монолит",
    inn: "987654321098",
    address: "г. Тест, ул. Бетонная, 4",
    accreditation: "нет",
    contracts_count: 0,
    created_at: null,
    updated_at: null,
  },
];

export const sampleContracts: ContractRow[] = [
  {
    id: 100,
    contract_number: "ГП-2026-001",
    title: "Генподряд на ЖК Северный",
    object_id: 10,
    object_title: "ЖК Северный",
    contractor_id: 20,
    contractor_title: "ООО СтройПодряд",
    rate_class_id: 1,
    rate_class_title: "Жилые дома",
    work_type: { id: 5, title: "Фасады" },
    signer: "Иванов И.И.",
    signed_date: "2026-03-01",
    total_amount: "1234567890.12",
    estimates_count: 1,
    created_at: "2026-03-01T10:00:00Z",
    updated_at: "2026-03-01T10:00:00Z",
  },
  {
    id: 101,
    contract_number: "ГП-2026-002",
    title: null,
    object_id: 11,
    object_title: "ЖК Южный",
    contractor_id: 21,
    contractor_title: "ТОО Монолит",
    rate_class_id: 2,
    rate_class_title: "Промышленные",
    work_type: null,
    signer: null,
    signed_date: "2026-02-01",
    total_amount: null,
    estimates_count: 0,
    created_at: "2026-02-01T10:00:00Z",
    updated_at: "2026-02-01T10:00:00Z",
  },
];

export const sampleContractCard: ContractCard = {
  ...sampleContracts[0],
  notes: "Проверить индексацию в 2027",
  // Коммерческие условия (спека §2.5): аванс с комментарием, БГ без процента
  // (условие в виде свободного текста), удержание не заведено вовсе.
  advance_pct: "30",
  advance_note: "30% в течение 10 банковских дней с даты подписания",
  bank_guarantee_pct: null,
  bank_guarantee_note: "траншами по графику поставки",
  retention_pct: "5",
  retention_note: null,
  tender_basis: null,
  estimate_origin: null,
  can_take_award_kp: false,
  total_amount_source: { state: "none", vat_base: null, vat_target: null },
  estimates: [
    {
      id: 500,
      amendment_no: null,
      title: "Смета к договору",
      data_prepared_on_date: "2026-03-10",
      import_job_id: 900,
      positions_count: 1830,
      category_overrides_count: 0,
      created_at: "2026-03-11T08:00:00Z",
    },
  ],
};

export const sampleImportJobs: ContractImportJob[] = [
  {
    id: 900,
    owner_type: "contract",
    contract_id: 100,
    amendment_no: null,
    filename: "смета-актуальная.xlsx",
    file_sha256: "a".repeat(64),
    status: "done",
    error_text: null,
    warnings: ["Единица измерения «пог.м» не найдена (позиций: 3)."],
    counters: {
      positions_total: 1830,
      matched_cache: 400,
      matched_exact: 330,
      matched_nonposition: 100,
      to_review: 1000,
    },
    estimate_id: 500,
    estimates_created: 1,
    is_current: true,
    created_at: "2026-03-11T08:00:00Z",
    started_at: "2026-03-11T08:00:01Z",
    finished_at: "2026-03-11T08:00:18Z",
  },
  {
    id: 899,
    owner_type: "contract",
    contract_id: 100,
    amendment_no: null,
    filename: "смета-вытесненная.xlsx",
    file_sha256: "b".repeat(64),
    status: "done",
    error_text: null,
    warnings: [],
    counters: {
      positions_total: 1800,
      matched_cache: 0,
      matched_exact: 0,
      matched_nonposition: 0,
      to_review: 1800,
    },
    estimate_id: null,
    estimates_created: 1,
    is_current: false,
    created_at: "2026-03-05T08:00:00Z",
    started_at: "2026-03-05T08:00:01Z",
    finished_at: "2026-03-05T08:00:20Z",
  },
];

/** Задание, упавшее с ошибкой: сметы не создавало никогда. */
export const sampleFailedJob: ContractImportJob = {
  id: 898,
  owner_type: "contract",
  contract_id: 100,
  amendment_no: null,
  filename: "смета-битая.xlsx",
  file_sha256: "c".repeat(64),
  status: "error",
  error_text: "Не удалось разобрать файл: не найдена шапка сметы.",
  warnings: [],
  counters: {
    positions_total: 0,
    matched_cache: 0,
    matched_exact: 0,
    matched_nonposition: 0,
    to_review: 0,
  },
  estimate_id: null,
  estimates_created: null,
  is_current: false,
  created_at: "2026-03-04T08:00:00Z",
  started_at: "2026-03-04T08:00:01Z",
  finished_at: "2026-03-04T08:00:03Z",
};

/** Задание в работе: сметы ещё нет, но и «вытеснено заменой» о нём — ложь. */
export const sampleRunningJob: ContractImportJob = {
  ...sampleFailedJob,
  id: 897,
  filename: "смета-в-работе.xlsx",
  status: "matching",
  error_text: null,
  created_at: "2026-03-03T08:00:00Z",
  finished_at: null,
};

export const sampleReviewQueue: ReviewQueueItem[] = [
  {
    id: 700,
    standard_job_title: "Стяжка неведомая",
    normalized_job_title: "стяжка неведомый",
    unit_id: 5,
    unit_code: "M2",
    unit_name: "Кв. метр",
    position_count: 42,
    sample_titles: ["Стяжка пола 50мм", "Стяжка пола 50 мм"],
    created_at: "2026-03-11T08:00:10Z",
  },
  {
    id: 701,
    standard_job_title: "Кладка непонятная",
    normalized_job_title: "кладка непонятный",
    unit_id: null,
    unit_code: null,
    unit_name: null,
    position_count: 3,
    sample_titles: ["Кладка стен"],
    created_at: "2026-03-11T08:00:11Z",
  },
];

export const sampleRateStandards: RateStandard[] = [
  {
    id: 300,
    catalog_position_id: 800,
    catalog_position_title: "Кладка кирпичная",
    unit_code: "M3",
    rate_class_id: 1,
    rate_class_title: "Жилые дома",
    standard_unit_rate: "1000.33",
    valid_from: "2025-01-01",
    valid_to: null,
    inflation_index: null,
    approved_by: "Совет директоров",
    approved_at: null,
    note: null,
    created_at: null,
    updated_at: null,
  },
  {
    id: 301,
    catalog_position_id: 801,
    catalog_position_title: "Стяжка цементная",
    unit_code: "M2",
    rate_class_id: 1,
    rate_class_title: "Жилые дома",
    standard_unit_rate: "550.00",
    valid_from: "2024-01-01",
    valid_to: "2025-01-01",
    inflation_index: null,
    approved_by: null,
    approved_at: null,
    note: null,
    created_at: null,
    updated_at: null,
  },
];

// ---------------------------------------------------------------------------
//  Аналитика фазы 6. Данные синтетические — реальные сметы из samples/ никуда
//  не выносятся, включая суммы (политика docs/phase0-input-data.md).
//
//  Числа подобраны так, чтобы каждый случай §10 был представлен и различим:
//  превышение норматива, ровно по нормативу (0 %) и ОТСУТСТВИЕ норматива. Без
//  третьего случая тесты не отличили бы «нет норматива» от «0 %».
// ---------------------------------------------------------------------------

export const sampleAppSettings: AppSettings = {
  passport_top_n: 15,
  passport_top_n_min: 1,
  passport_top_n_max: 20,
  updated_at: "2026-08-04T09:00:00Z",
};

/** Наименование на килобайты — то, на чём фаза 5 обожглась (§11 AGENTS.md). */
export const longJobTitle =
  "Устройство монолитных конструкций с полной спецификацией: " +
  Array.from({ length: 40 }, (_, i) => `позиция ${i + 1} по ведомости ГОСТ ${20000 + i}`).join("; ");

export const sampleMatrixColumns: MatrixColumn[] = [
  {
    contract_id: 10,
    contract_number: "ГП-0114",
    object_id: 1,
    object_title: "ЖК Северный",
    contractor_title: 'ООО "Подрядчик"',
    rate_class_id: 1,
    rate_class_title: "Жилые дома",
    estimate_id: 500,
    amendment_no: 1,
    comparison_date: "2025-04-01",
  },
  {
    contract_id: 11,
    contract_number: "ГП-0131",
    object_id: 1,
    object_title: "ЖК Северный",
    contractor_title: 'ООО "Второй"',
    rate_class_id: 1,
    rate_class_title: "Жилые дома",
    estimate_id: 501,
    amendment_no: null,
    comparison_date: "2026-01-15",
  },
  {
    contract_id: 12,
    contract_number: "ГП-0140",
    object_id: 2,
    object_title: "БЦ Восточный",
    contractor_title: 'ООО "Третий"',
    rate_class_id: 2,
    rate_class_title: "Административные",
    estimate_id: 502,
    amendment_no: null,
    comparison_date: "2026-05-01",
  },
];

export const sampleMatrixRows: MatrixRow[] = [
  {
    catalog_position_id: 701,
    job_title: "Кладка кирпичная",
    unit_code: "M3",
    row_amount: "18000000.00",
    // Обе ячейки этой строки — с известной базой НДС, вес посчитан по обеим.
    row_amount_incomplete: false,
    cells: [
      {
        contract_id: 10,
        rate: "12000.50",
        amount: "10800450.00",
        standard_unit_rate: "10000.00",
        deviation_pct: "20.005000000000000000",
        rate_reason: null,
        deviation_reason: null,
      },
      // Второй договор дешевле норматива — знак отклонения обязан быть виден.
      {
        contract_id: 11,
        rate: "9500.00",
        amount: "7199550.00",
        standard_unit_rate: "10000.00",
        deviation_pct: "-5.000000000000000000",
        rate_reason: null,
        deviation_reason: null,
      },
      // У третьего работы в смете нет вовсе: ячейки не будет — и это НЕ «нет
      // норматива». §10 требует различать эти случаи.
    ],
  },
  {
    catalog_position_id: 703,
    job_title: longJobTitle,
    unit_code: "M2",
    row_amount: "192000.00",
    row_amount_incomplete: false,
    cells: [
      {
        contract_id: 12,
        /*
          Пересчёт НДС (задача 3, приложение оркестратора п.4): `rate`/`amount`
          квантуются ДО КОПЕЕК на границе ответа (`quantize_money` в
          `crud/analytics.py::_fold_cell`), поэтому длинного хвоста деления
          `numeric` в реальном ответе больше не бывает — прежнее значение
          "640.503222935929" проверяло формат, которого API больше не отдаёт.
          Округление показа (`MoneyCell`/tooltip с точным значением) по-прежнему
          покрыто на `per_sqm` паспорта (`ProjectPassportPage.test.tsx`).
        */
        rate: "640.50",
        amount: "12800.00",
        // Норматива нет вовсе (а не «база неизвестна») — отсюда deviation_reason.
        standard_unit_rate: null,
        deviation_pct: null,
        // Ставка ЕСТЬ (rate_reason пуст) — deviation_reason законно "no_standard".
        rate_reason: null,
        deviation_reason: "no_standard",
      },
    ],
  },
];

export const sampleMatrix: Matrix = {
  columns: sampleMatrixColumns,
  rows: sampleMatrixRows,
  total: 2,
  page: 1,
  page_size: 50,
  positions_pending_review: 0,
  positions_non_work: 0,
  positions_without_price: 0,
};

// ---------------------------------------------------------------------------
//  Паспорт проекта по статьям классификатора (фаза 7, Ф6, спека §2.6).
//
//  Форма зеркалит `backend/crud/project_passport.py::get_project_passport`.
//  Числа подобраны так, что СУММА `total` всех корней плюс `unallocated.amount`
//  РОВНО равна `totals.amount` — посчитано вручную десятичными строками (см.
//  комментарий у `totals` ниже), а не округлено на глаз: иначе инвариантные
//  проверки экранов задач 7-9 не значили бы ничего. `share_pct`/`per_sqm`
//  каждой строки посчитаны от ОДНОГО знаменателя (`totals.amount` = 4 700 000,
//  `object.area_total_sp` = 47 000) — того же, что использует бэкенд (спека
//  §2.6, правило 5).
//
//  Дерево (плоский список `categories`, порядок глубины — правило 2):
//  - «Земляные работы» (корень) с двумя детьми: «Разработка грунта» (деньги) и
//    «Водопонижение» (total РОВНО ноль — отличимо от отсутствия статьи).
//  - «Кровельные работы» (корень) — `is_bucket: true`.
//  - «Отделочные работы» (корень) ОТСУТСТВУЕТ в смете: `total: null, rows: 0`.
//  - «Инженерные сети» (корень) — есть `own` (собственные деньги узла) И дети,
//    и ДВА раздела в `own_sections`; один из детей, «Пусконаладочные работы»,
//    — лист, чьё единственное содержимое — строка `extras`.
//  - Ещё пять «плоских» корней с разными суммами — девятый нужен, чтобы кольцо
//    «топ-8» экрана задачи 8 имело что свернуть в «Остальные».
//  - «Прочие работы» (корень "10") несёт ТРЕТИЙ own_sections — с
//    `source: "manual"`, единственный в фикстуре (у "04" оба — "file"): без
//    него различие source: "file"/"manual" не имело бы покрытия вовсе.
//
//  Разнос (задачи 7-9, спека разноса §2.6): `unallocated.sections` — дерево
//  из трёх узлов (комментарий у `unallocated` ниже), `manual_assignments` —
//  одно действующее решение (комментарий у него ниже), `category_options` —
//  классификатор целиком, включая один вложенный код без строк, которого в
//  `categories` нет (комментарий у него ниже).
export const longAdvanceNote =
  "Аванс перечисляется траншами по графику поставки материалов и оборудования: " +
  Array.from(
    { length: 5 },
    (_, i) =>
      `транш ${i + 1} — не позднее 10 рабочих дней с даты письменной заявки подрядчика по форме приложения №${i + 1}`
  ).join("; ") +
  ".";

export const sampleProjectPassport: ProjectPassport = {
  contract: {
    id: 12,
    contract_number: "ГП-0212",
    title: "Генеральный подряд на строительство",
    signer: "Смирнов А.В.",
    signed_date: "2025-05-15",
    object_id: 3,
    object_title: "ЖК Заречный",
    contractor_title: 'ООО "СтройГарант"',
    rate_class_title: "Жилые дома",
    advance_pct: "30",
    advance_note: longAdvanceNote,
    bank_guarantee_pct: "10",
    bank_guarantee_note:
      "Гарантия открывается на весь срок строительства и продлевается на период гарантийных обязательств.",
    retention_pct: "5",
    retention_note: "Удержание перечисляется после подписания итогового акта приёмки.",
    object_contracts_count: 1,
  },
  object: {
    id: 3,
    title: "ЖК Заречный",
    area_underground_sp: "7000.00",
    area_aboveground_sp: "40000.00",
    area_total_sp: "47000.00",
    // Полезная в знаменатель ₽/м² НЕ входит: он остаётся 47 000 (спека §2.2),
    // поэтому все посчитанные ниже `per_sqm` этой фикстурой не меняются.
    area_useful_sp: "33500.00",
  },
  estimate: {
    id: 600,
    amendment_no: null,
    title: "Смета исходная",
    data_prepared_on_date: "2025-06-01",
    parser_version: "1.4.0",
    vat_rate: "20",
    // Ставки не правились — законное состояние по умолчанию (спека пересчёта §2.7).
    vat_rate_base_override: null,
    vat_rate_target: null,
    vat_rate_updated_at: null,
    // Без поправок ставка показа совпадает с заявленной (задача 10) —
    // `effective_display_rate` без override/target возвращает `declared`.
    vat_display_rate: "20",
  },
  totals: {
    // 500000 + 300000 + 175000 + 900000 + 800000 + 700000 + 600000 + 400000 +
    // 200000 (корни) + 125000 (unallocated) = 4700000.00 — сложено вручную.
    amount: "4700000.00",
    per_sqm: "100",
    positions_rows: 461,
    positions_rows_priced: 461,
    positions_rows_not_finite: 0,
    additional_works_rows: 2,
    // Валовое ИТОГО файла равно табличной сумме — тишина это нормальный вид
    // (расхождения нет), поэтому дельта ровно ноль.
    file_total_including_vat: "4700000.00",
    delta_to_file_total: "0.00",
    // Сверка нетто (спека пересчёта §2.10): предложение одно, ставка одна —
    // сравнимо и сходится. Расхождение (`mismatch`) — забота фикстур задачи 10.
    net_reconciliation: { status: "ok", delta: "0.00", mismatched_proposal_ids: [] },
  },
  categories: [
    {
      id: 1,
      code: "01",
      title: "Земляные работы",
      parent_id: null,
      is_bucket: false,
      sort_order: 10,
      total: "500000.00",
      rows: 51,
      rows_priced: 51,
      rows_not_finite: 0,
      share_pct: "10.638297872340425531",
      per_sqm: "10.63829787234042553191489362",
      own: null,
      own_rows: 0,
      own_rows_priced: 0,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      // Корень без собственной строки — деньги целиком у детей (own: null
      // выше); носителя кода "01" в смете нет, допработ у узла тоже нет.
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 2,
      code: "01.01",
      title: "Разработка грунта",
      parent_id: 1,
      is_bucket: false,
      sort_order: 10,
      total: "500000.00",
      rows: 50,
      rows_priced: 50,
      rows_not_finite: 0,
      share_pct: "10.638297872340425531",
      per_sqm: "10.63829787234042553191489362",
      own: "500000.00",
      own_rows: 50,
      own_rows_priced: 50,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      // Единственный узел фикстуры со ставкой (задача 6 плана). `unit_rate` —
      // ДЕЛЕНИЕ total/volume: 500000.00 / 3000.00 = 166,(6), бесконечная
      // периодическая дробь — но, В ОТЛИЧИЕ от `per_sqm` выше, `unit_rate`
      // сервер квантует ДО отдачи, безусловно (`quantize_money`, §2.10
      // ревизия «ставка квантуется всегда»): по проводу приходит уже
      // "166.67", а не хвост из `_RATE_CONTEXT` (`prec = 100`). Это форма
      // стенда, а не сокращение теста: округлённое и точное значение здесь
      // совпадают, и `MoneyCell` поэтому НЕ кладёт `title` вовсе (см. тест
      // на ставку в `PassportRates.test.tsx`).
      unit: "м³",
      volume: "3000.00",
      unit_rate: "166.67",
      rate_state: "rate",
      rate_note: null,
    },
    {
      id: 3,
      code: "01.02",
      title: "Водопонижение",
      parent_id: 1,
      is_bucket: false,
      sort_order: 20,
      // Ровно ноль — и это ОТЛИЧИМО от «статьи нет в смете» (id 5 ниже, где
      // total: null): здесь строки есть, они просто ничего не стоят.
      total: "0.00",
      rows: 1,
      rows_priced: 1,
      rows_not_finite: 0,
      // ФОРМА СТЕНДА, а не аккуратная короткая десятичная (замер плана Ф6a §1.2):
      // ноль от деления сервер отдаёт как "0" — `Decimal('0E+2')` через
      // `format(·, 'f')`. Прежняя запись "0.000000000000000000" уже сама несла
      // два знака и потому была зелена там, где стенд красен.
      share_pct: "0",
      per_sqm: "0",
      own: "0.00",
      own_rows: 1,
      own_rows_priced: 1,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 4,
      code: "99",
      title: "Кровельные работы",
      parent_id: null,
      // Бакет (спека §2.2) — заглушка-корень, а не листовая статья.
      is_bucket: true,
      sort_order: 20,
      total: "300000.00",
      rows: 30,
      rows_priced: 30,
      rows_not_finite: 0,
      share_pct: "6.382978723404255319",
      per_sqm: "6.382978723404255319148936170",
      own: "300000.00",
      own_rows: 30,
      own_rows_priced: 30,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 5,
      code: "03",
      title: "Отделочные работы",
      parent_id: null,
      is_bucket: false,
      sort_order: 30,
      // Статья ОТСУТСТВУЕТ в смете: null, а не 0 — и rows: 0, а не пропущена.
      total: null,
      rows: 0,
      rows_priced: 0,
      rows_not_finite: 0,
      share_pct: null,
      per_sqm: null,
      own: null,
      own_rows: 0,
      own_rows_priced: 0,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      // Статьи нет в смете вовсе — учебниковый no_carrier (нет ни строки, ни допработ).
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 6,
      code: "04",
      title: "Инженерные сети",
      parent_id: null,
      is_bucket: false,
      sort_order: 40,
      // 100000 (own) + 50000 (Внутренние сети) + 25000 (Пусконаладочные) = 175000.
      total: "175000.00",
      rows: 16,
      rows_priced: 16,
      rows_not_finite: 0,
      share_pct: "3.723404255319148936",
      per_sqm: "3.723404255319148936170212766",
      own: "100000.00",
      own_rows: 10,
      own_rows_priced: 10,
      own_rows_not_finite: 0,
      extras: [],
      // Два раздела дали узлу его собственные деньги — задача 5 спеки §2.9 п.6.
      // Оба source: "file" — раздел пришёл из файла, а не назначен вручную.
      own_sections: [
        { id: 1, number: "4.1", title: "Раздел «Водоснабжение и водоотведение»", source: "file" },
        { id: 2, number: "4.2", title: "Раздел «Электроснабжение сетей»", source: "file" },
      ],
      // Единственный unit_not_scalable фикстуры (задача 6 плана): своя строка
      // есть (own > 0), единица «Комплект» — количество не измеряет объём работ.
      unit: "компл",
      volume: null,
      unit_rate: null,
      rate_state: "unit_not_scalable",
      rate_note: null,
    },
    {
      id: 7,
      code: "04.01",
      title: "Внутренние сети водоснабжения",
      parent_id: 6,
      is_bucket: false,
      sort_order: 10,
      total: "50000.00",
      rows: 5,
      rows_priced: 5,
      rows_not_finite: 0,
      share_pct: "1.063829787234042553",
      per_sqm: "1.063829787234042553191489362",
      own: "50000.00",
      own_rows: 5,
      own_rows_priced: 5,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      // Единственный volume_missing фикстуры (задача 6 плана): единица
      // известна («м» — погонный метр труб), а объём на строке не указан.
      unit: "м",
      volume: null,
      unit_rate: null,
      rate_state: "volume_missing",
      rate_note: null,
    },
    {
      id: 8,
      code: "04.02",
      title: "Пусконаладочные работы",
      parent_id: 6,
      is_bucket: false,
      sort_order: 20,
      // Лист, чьё ЕДИНСТВЕННОЕ содержимое — строка допработы: own: null (своих
      // позиций нет), total равен сумме `extras`.
      total: "25000.00",
      rows: 1,
      rows_priced: 1,
      rows_not_finite: 0,
      share_pct: "0.531914893617021276",
      per_sqm: "0.5319148936170212765957446809",
      own: null,
      own_rows: 0,
      own_rows_priced: 0,
      own_rows_not_finite: 0,
      extras: [
        {
          id: 401,
          ordinal: 1,
          title: "Пусконаладочные работы по инженерным сетям (доп. соглашение к смете)",
          amount: "25000.00",
        },
      ],
      own_sections: [],
      // Единственный additional_works фикстуры (задача 6 плана): строки-
      // носителя нет, вся сумма узла — из extras выше; единицы нет по природе
      // данных (спека §2.5, состояние 1).
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "additional_works",
      rate_note: null,
    },
    {
      id: 9,
      code: "05",
      title: "Фасадные работы",
      parent_id: null,
      is_bucket: false,
      sort_order: 50,
      total: "900000.00",
      rows: 90,
      rows_priced: 90,
      rows_not_finite: 0,
      share_pct: "19.148936170212765957",
      per_sqm: "19.14893617021276595744680851",
      own: "900000.00",
      own_rows: 90,
      own_rows_priced: 90,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 10,
      code: "06",
      title: "Устройство кровли",
      parent_id: null,
      is_bucket: false,
      sort_order: 60,
      total: "800000.00",
      rows: 80,
      rows_priced: 80,
      rows_not_finite: 0,
      share_pct: "17.021276595744680851",
      per_sqm: "17.02127659574468085106382979",
      own: "800000.00",
      own_rows: 80,
      own_rows_priced: 80,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 11,
      code: "07",
      title: "Электромонтажные работы",
      parent_id: null,
      is_bucket: false,
      sort_order: 70,
      total: "700000.00",
      rows: 70,
      rows_priced: 70,
      rows_not_finite: 0,
      share_pct: "14.893617021276595744",
      per_sqm: "14.89361702127659574468085106",
      own: "700000.00",
      own_rows: 70,
      own_rows_priced: 70,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 12,
      code: "08",
      title: "Слаботочные системы",
      parent_id: null,
      is_bucket: false,
      sort_order: 80,
      total: "600000.00",
      rows: 60,
      rows_priced: 60,
      rows_not_finite: 0,
      share_pct: "12.765957446808510638",
      per_sqm: "12.76595744680851063829787234",
      own: "600000.00",
      own_rows: 60,
      own_rows_priced: 60,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      id: 13,
      code: "09",
      title: "Благоустройство",
      parent_id: null,
      is_bucket: false,
      sort_order: 90,
      total: "400000.00",
      rows: 40,
      rows_priced: 40,
      rows_not_finite: 0,
      share_pct: "8.510638297872340425",
      per_sqm: "8.510638297872340425531914894",
      own: "400000.00",
      own_rows: 40,
      own_rows_priced: 40,
      own_rows_not_finite: 0,
      extras: [],
      own_sections: [],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
    {
      // Девятая статья с деньгами — топ-8 кольца задачи 8 обязан свернуть её
      // в «Остальные».
      id: 14,
      code: "10",
      title: "Прочие работы",
      parent_id: null,
      is_bucket: false,
      sort_order: 100,
      total: "200000.00",
      rows: 20,
      rows_priced: 20,
      rows_not_finite: 0,
      share_pct: "4.255319148936170212",
      per_sqm: "4.255319148936170212765957447",
      own: "200000.00",
      own_rows: 20,
      own_rows_priced: 20,
      own_rows_not_finite: 0,
      extras: [],
      // Раздел «Устройство эстакад» (см. `manual_assignments` ниже) отнесён
      // сюда решением — source: "manual", в отличие от двух файловых записей
      // категории "04" выше. Оба значения `source` в одной фикстуре — иначе
      // задачи 8-9 не могли бы написать различающий тест «файл против
      // решения» без правки фикстуры (внешнее ревью).
      own_sections: [
        { id: 3, number: "5.3", title: "Раздел «Устройство эстакад»", source: "manual" },
      ],
      unit: null,
      volume: null,
      unit_rate: null,
      rate_state: "no_carrier",
      rate_note: null,
    },
  ],
  unallocated: {
    // 115000 (позиции без статьи, дерево ниже) + 10000 (допработа без статьи,
    // extras ниже) = 125000.
    amount: "125000.00",
    // ВСЕ позиции без статьи, а не только те, что сидят в дереве: 5 (сумма
    // own_rows по дереву ниже: 3 + 0 + 2) + 1 (rows_outside_structure) = 6.
    // Из них расценены только 2 (own_rows_priced у 5003) плюс сама
    // внестроечная позиция — 3; три строки узла 5001 намеренно НЕ расценены
    // (см. комментарий у дерева).
    rows: 6,
    rows_priced: 3,
    rows_not_finite: 0,
    share_pct: "2.659574468085106382",
    per_sqm: "2.659574468085106382978723404",
    chapters: 2,
    rows_outside_structure: 1,
    extras: [
      {
        id: 501,
        ordinal: 1,
        title: "Непредвиденные расходы вне структуры сметы",
        amount: "10000.00",
      },
    ],
    /*
      Дерево нераспределённого (задачи 7-9, спека разноса §2.6). `chapters: 2`
      считает разделы, под которыми есть хотя бы одна СВОЯ позиция (own_rows >
      0) — НЕ то же самое, что «корень дерева»: 5001 и 5003 держат свои
      позиции (own_rows 3 и 2) и оба входят в счётчик; 5002 — рехунг-корень БЕЗ
      единой своей позиции (own_rows: 0), в счётчик не входит, хотя и остаётся
      узлом дерева (у него есть ребёнок).

      Денежная свёртка складывает только ИЗВЕСТНЫЕ слагаемые (см. доккомент
      `amount`/`subtree_amount` в domain.ts): 5001 своих денег не несёт вовсе
      (`amount: null` — три позиции есть, но ни одна не расценена), поэтому в
      сумму 115000 идёт только 5003 (единственное известное слагаемое во всём
      дереве). Строки складываются ВСЕГДА, независимо от цены: 3 (5001) + 0
      (5002 own) + 2 (5003) = 5 own_rows по дереву — отсюда и `rows: 6` выше
      (5 + 1 внестроечная).
    */
    sections: [
      {
        // Свои позиции ЕСТЬ (`rows: 3` > 0 — узел входит в `chapters`), но ни
        // одна не расценена: `amount: null` здесь значит НЕ «позиций нет», а
        // «расценённой суммы среди них нет» (задача 7, правка по ревью —
        // прежняя фикстура путала эти два случая, ставя `rows: 0` рядом с
        // `amount: null`). Лист без детей — `subtree_amount` тоже `null`,
        // складывать было бы просто нечего.
        position_item_id: 5001,
        parent_position_item_id: null,
        number: "5.1",
        title: "Раздел «Устройство временных сооружений»",
        depth: 0,
        amount: null,
        subtree_amount: null,
        rows: 3,
        rows_priced: 0,
        rows_not_finite: 0,
        // Файл молчал — клетка «Статья СМР» была пустой.
        smr_article_raw: null,
      },
      {
        // Второй корень: СВОИХ позиций нет вовсе (`amount: null`, `rows: 0` —
        // здесь `null` означает именно это, второй, а не первый случай выше).
        // Все деньги дерева — у единственного ребёнка. `subtree_amount` при
        // этом НЕ null: он суммирует поддерево и показывает цену решения на
        // этой вершине (задачи 8-9 экрана разноса должны отличать эти два
        // поля). `rows`/`rows_priced` — тоже свёрнутые (2/2, от ребёнка), а не
        // «свои» — узел без своих строк всё равно несёт ненулевые счётчики.
        position_item_id: 5002,
        parent_position_item_id: null,
        number: "5.2",
        title: "Раздел «Демонтажные работы»",
        depth: 0,
        amount: null,
        subtree_amount: "115000.00",
        rows: 2,
        rows_priced: 2,
        rows_not_finite: 0,
        // Файл НЕ молчал — в клетке лежал нечитаемый текст, а не пустота.
        // Это другая причина, чем `null` у соседних узлов.
        smr_article_raw: "см. примечание к смете",
      },
      {
        // Лист под 5002 — единственное известное слагаемое всего дерева.
        position_item_id: 5003,
        parent_position_item_id: 5002,
        number: "5.2.1",
        title: "Подраздел «Демонтаж перегородок»",
        depth: 1,
        amount: "115000.00",
        subtree_amount: "115000.00",
        rows: 2,
        rows_priced: 2,
        rows_not_finite: 0,
        smr_article_raw: null,
      },
    ],
  },
  /*
    Одно действующее ручное решение: раздел «Устройство эстакад» отнесён на
    статью "10" (id 14, «Прочие работы»), которая ЕСТЬ в `categories` выше —
    build_tree держит КОРНИ безусловно (см. доккомент `ProjectPassportCategoryOption`
    в domain.ts), и код "10" — двузначный, то есть корневой, поэтому он не
    может быть отсутствующим примером (внешнее ревью нашло это и в прежней
    версии фикстуры: код "11" был двузначным/корневым и одновременно
    заявлен «отсутствующим», что по построению build_tree невозможно, а
    материализованные строки решения ниже сделали бы его сумму видимой в
    любом случае). Отсутствующий пример — в `category_options` ниже, и это
    ВЛОЖЕННЫЙ код без строк, а не корневой.

    `amount`/`subtree_amount`/`rows`* этой записи — ПОЛНАЯ файловая свёртка
    самого раздела 5004 (см. доккомент `ProjectPassportManualAssignment` в
    domain.ts: эти числа НЕ обязаны складываться с суммой целевой категории —
    `ProjectPassportSection` не несёт денег, и `own`/`total` статьи "10" уже
    накрывают эти строки по факту файла независимо от того, разбит ли этот
    own на секции).
  */
  manual_assignments: [
    {
      position_item_id: 5004,
      parent_position_item_id: null,
      number: "5.3",
      title: "Раздел «Устройство эстакад»",
      depth: 0,
      amount: "60000.00",
      subtree_amount: "60000.00",
      rows: 3,
      rows_priced: 3,
      rows_not_finite: 0,
      smr_article_raw: "уточнить у сметчика",
      work_category_id: 14,
      category_code: "10",
      category_title: "Прочие работы",
      assigned_by_email: "analyst@example.com",
      assigned_at: "2026-08-05T09:15:00Z",
      note: "Отнесено на «Прочие работы» по решению главного инженера.",
    },
  ],
  // Полный классификатор для выбора статьи при разносе (задачи 7-9). Коды
  // "01".."10" зеркалят корни/подстатьи `categories` выше. Последний вариант
  // (id 16, код "10.01") — ВЛОЖЕННЫЙ ребёнок корня "10", и в `categories` его
  // НЕТ: build_tree прячет узел глубже первого уровня, если в его поддереве
  // вообще нет строк (`rows > 0`) — а этот код строк не набрал НИКОГДА,
  // поэтому невидим в дереве категорий, но выбираем в него разносить всё
  // равно можно (то, ради чего `category_options`, а не `categories`, вообще
  // существует — см. доккомент типа в domain.ts).
  category_options: [
    { id: 1, code: "01", title: "Земляные работы", is_bucket: false },
    { id: 2, code: "01.01", title: "Разработка грунта", is_bucket: false },
    { id: 3, code: "01.02", title: "Водопонижение", is_bucket: false },
    { id: 4, code: "99", title: "Кровельные работы", is_bucket: true },
    { id: 5, code: "03", title: "Отделочные работы", is_bucket: false },
    { id: 6, code: "04", title: "Инженерные сети", is_bucket: false },
    { id: 7, code: "04.01", title: "Внутренние сети водоснабжения", is_bucket: false },
    { id: 8, code: "04.02", title: "Пусконаладочные работы", is_bucket: false },
    { id: 9, code: "05", title: "Фасадные работы", is_bucket: false },
    { id: 10, code: "06", title: "Устройство кровли", is_bucket: false },
    { id: 11, code: "07", title: "Электромонтажные работы", is_bucket: false },
    { id: 12, code: "08", title: "Слаботочные системы", is_bucket: false },
    { id: 13, code: "09", title: "Благоустройство", is_bucket: false },
    { id: 14, code: "10", title: "Прочие работы", is_bucket: false },
    // Вложенный, без единой строки — отсутствует в `categories`, см. комментарий выше.
    { id: 16, code: "10.01", title: "Демонтаж временных ограждений", is_bucket: false },
  ],
  /*
    Охват ставками (спека объёма и ставки §2.8, §2.10; задача 6 плана — только
    тип и согласованное число, печать самой строки охвата это задача 7).

    Неперекрывающийся набор §2.3 — статьи, названные в смете, внутри которых
    нет других названных статей: "01" и "04" из него ИСКЛЮЧЕНЫ, потому что у
    каждой есть названные дети ("01.01"/"01.02" и "04.01"/"04.02" —
    соответственно). "03" исключена по другой причине: total: null, rows: 0 —
    её нет в смете вовсе. Остаются 11: "01.01", "01.02", "99", "04.01",
    "04.02", "05", "06", "07", "08", "09", "10" — отсюда articles_total: 11.

    Из них состоянием rate несёт только "01.01" (id 2) — отсюда
    articles_with_rate: 1. money_share — её total ("500000.00") к
    totals.amount ("4700000.00"): 500000 / 4700000 = 0.106382978723404255319…,
    та же бесконечная дробь, что несёт `share_pct` узлов "01"/"01.01" выше
    (500000 — их общий total). НО, в отличие от `share_pct`, `money_share`
    сервер квантует до сотых процента безусловно (§2.10, ревизия «money_share
    квантуется» — тем же приёмом и по тому же доводу, что `unit_rate`): по
    проводу приходит "10.64", а не хвост `_RATE_CONTEXT`.
    positions_rows_priced (461) === positions_rows (461) у totals — суммы
    известны полностью, поэтому money_share_state: "complete".
  */
  rate_coverage: {
    articles_with_rate: 1,
    articles_total: 11,
    money_share: "10.64",
    money_share_state: "complete",
  },
};

export const sampleMatrixCellDetail: MatrixCellDetail = {
  contract_id: 10,
  catalog_position_id: 701,
  estimate_id: 500,
  amendment_no: 1,
  items: [
    {
      position_item_id: 9001,
      job_title: "Кладка кирпичная наружных стен",
      unit_code: "M3",
      weight: "30",
      unit_cost_total: "100.00",
      // База НДС известна — нетто выведено из валового (спека пересчёта §2.5).
      unit_cost_net: "83.33",
      vat_rate_base: "20",
      total_cost_total: "3000.00",
      standard_unit_rate: "100.00",
      deviation_pct: "0.000000000000000000",
      deviation_reason: null,
      included: true,
      excluded_reason: null,
    },
    {
      position_item_id: 9002,
      job_title: "Кладка кирпичная внутренних стен",
      unit_code: "M3",
      weight: "20",
      unit_cost_total: "200.00",
      unit_cost_net: "166.67",
      vat_rate_base: "20",
      total_cost_total: "4000.00",
      standard_unit_rate: "100.00",
      deviation_pct: "100.000000000000000000",
      deviation_reason: null,
      included: true,
      excluded_reason: null,
    },
  ],
};

// ---------------------------------------------------------------------------
//  Стартовый дашборд (спека 2026-08-16). Данные вымышленные: ни одного
//  реального контрагента, объекта и суммы (политика samples/).
// ---------------------------------------------------------------------------
//
// Фикстура НАРОЧНО неоднородна и повторяет разобранные на гейте 1 случаи:
//  · охваты у трёх слагаемых площади РАЗНЫЕ (2/4, 2/4, 1/4) — общий счётчик
//    «не заведена у N» это различие скрывал бы;
//  · один класс с ДВУМЯ объектами (полоса размаха есть) и один с ОДНИМ
//    (полосы нет) — иначе половину диаграммы нечем было бы проверить;
//  · объект без площади в рейтинге ЕСТЬ, а точки на диаграмме у него НЕТ.

export const sampleDashboard: Dashboard = {
  money: {
    amount: "2291000000.00",
    coverage: {
      total: 6,
      counted: 3,
      reasons: { no_estimate: 2, amendment: 0, no_rate: 1, incomplete: 0 },
    },
  },
  areas: {
    total: { value: "143300.00", coverage: { total: 4, counted: 2 } },
    aboveground: { value: "118900.00", coverage: { total: 4, counted: 2 } },
    underground: { value: "24400.00", coverage: { total: 4, counted: 2 } },
    useful: { value: "61700.00", coverage: { total: 4, counted: 1 } },
    largest: { object_id: 1, title: "ЖК «Северная гряда», корп. 2", area_total_sp: "78400.00" },
    smallest: { object_id: 2, title: "Детский сад на 240 мест", area_total_sp: "64900.00" },
  },
  counters: { objects: 4, classes: 2, contracts: 6, contracts_with_estimate: 4 },
  per_sqm: {
    max: {
      object_id: 2,
      title: "Детский сад на 240 мест",
      per_sqm: "12254.00",
      area_total_sp: "64900.00",
      rate_class_title: "Жилой дом",
    },
    min: {
      object_id: 1,
      title: "ЖК «Северная гряда», корп. 2",
      per_sqm: "9500.00",
      area_total_sp: "78400.00",
      rate_class_title: "Жилой дом",
    },
    coverage: { total: 4, counted: 2 },
  },
  ranking: [
    {
      object_id: 2,
      title: "Детский сад на 240 мест",
      rate_class_id: 1,
      rate_class_title: "Жилой дом",
      area_total_sp: "64900.00",
      amount: "795300000.00",
      per_sqm: "12254.00",
      display_rate: "0",
      contract: {
        id: 12,
        contract_number: "ДГП-121-ТУ",
        signed_date: "2025-03-14",
        contractor_title: "СтройМонтажСервис",
      },
    },
    {
      object_id: 3,
      title: "Складской комплекс «Восточный»",
      rate_class_id: 2,
      rate_class_title: "Склад",
      area_total_sp: null,
      amount: "750900000.00",
      per_sqm: null,
      display_rate: "12",
      contract: {
        id: 13,
        contract_number: "ДГП-097-ТУ",
        signed_date: "2024-11-21",
        contractor_title: "ПромСтройАльянс",
      },
    },
    {
      object_id: 1,
      title: "ЖК «Северная гряда», корп. 2",
      rate_class_id: 1,
      rate_class_title: "Жилой дом",
      area_total_sp: "78400.00",
      amount: "744800000.00",
      per_sqm: "9500.00",
      display_rate: "20",
      contract: {
        id: 11,
        contract_number: "ДГП-118-ТУ",
        signed_date: "2025-03-14",
        contractor_title: "СтройМонтажСервис",
      },
    },
  ],
  ranking_coverage: {
    total: 4,
    counted: 3,
    reasons: { many_contracts: 1, no_contracts: 0, no_counted_contract: 0 },
  },
  chart: {
    classes: [
      {
        rate_class_id: 1,
        rate_class_title: "Жилой дом",
        points: [
          {
            object_id: 1,
            title: "ЖК «Северная гряда», корп. 2",
            per_sqm: "9500.00",
            amount: "744800000.00",
            area_total_sp: "78400.00",
          },
          {
            object_id: 2,
            title: "Детский сад на 240 мест",
            per_sqm: "12254.00",
            amount: "795300000.00",
            area_total_sp: "64900.00",
          },
        ],
        spread: { min: "9500.00", max: "12254.00" },
      },
      {
        rate_class_id: 2,
        rate_class_title: "Гостиница",
        points: [
          {
            object_id: 4,
            title: "Гостиница «Приморская»",
            per_sqm: "21592.00",
            amount: "512800000.00",
            area_total_sp: "23750.00",
          },
        ],
        spread: null,
      },
    ],
    coverage: { total: 4, counted: 2 },
  },
};

export const sampleDashboardAttention: DashboardAttention = {
  estimates_without_vat_rate: 2,
  objects_with_several_contracts: 1,
  contracts_without_estimate: 3,
  objects_without_area: 4,
  failed_imports_30d: 1,
};

/** Пустое состояние второго таба: чинить нечего (макет, панель ok). */
export const sampleDashboardAttentionClean: DashboardAttention = {
  estimates_without_vat_rate: 0,
  objects_with_several_contracts: 0,
  contracts_without_estimate: 0,
  objects_without_area: 0,
  failed_imports_30d: 0,
};

// ---------------------------------------------------------------------------
//  Сравнение договоров (спека 2026-08-17, задача 8)
// ---------------------------------------------------------------------------
//
// Четыре договора, а не три-минимум задачи: три несут `area_total_sp` (нужно
// РОВНО три сопоставимых значения для строки «1» — испытание подсветки, §2.5
// правило 5), четвёртый (204) без ТЭП — испытание прочерка ₽/м² без нуля
// (§2.4). Порядок колонок — `signed_date DESC, id DESC` (спека §2.1, DoD 3),
// как их отдал бы сервер: 204 (новее всех) → 203 → 202 → 201 (старше всех).

/** Ячейка без статьи в смете — прочерк во всех трёх осях (спека §2.1.2). */
function absentBucket(): ComparisonBucketCell {
  return {
    net: null,
    shown: null,
    net_per_sqm: null,
    shown_per_sqm: null,
    state: "absent",
    deviation_pct: null,
    incomplete_reasons: [],
  };
}

/** Статья есть, расценена в ноль (спека §2.1.2) — не путать с `absentBucket`. */
function zeroBucket(perSqm: string | null = "0.00"): ComparisonBucketCell {
  return {
    net: "0.00",
    shown: "0.00",
    net_per_sqm: perSqm,
    shown_per_sqm: perSqm,
    state: "zero",
    deviation_pct: null,
    incomplete_reasons: [],
  };
}

/** Число показано; `perSqm`/`deviationPct` — `null`, когда нет ТЭП или строка не сопоставима. */
function valueBucket(
  net: string,
  shown: string,
  perSqm: { net: string; shown: string } | null,
  deviationPct: string | null = null
): ComparisonBucketCell {
  return {
    net,
    shown,
    net_per_sqm: perSqm?.net ?? null,
    shown_per_sqm: perSqm?.shown ?? null,
    state: "value",
    deviation_pct: deviationPct,
    incomplete_reasons: [],
  };
}

/**
 * Ячейка погашена причинами неполноты (спека §2.1.3) — `state` остаётся
 * `"value"` (статья ЕСТЬ), а `shown`/`net` гаснут в `null`. Ровно так
 * ведёт себя `_resolve_cell`/`_build_bucket_cell` на бэкенде: гасит число,
 * не факт присутствия строки.
 */
function blankedBucket(reasons: ComparisonIncompleteReason[]): ComparisonBucketCell {
  return {
    net: null,
    shown: null,
    net_per_sqm: null,
    shown_per_sqm: null,
    state: "value",
    deviation_pct: null,
    incomplete_reasons: reasons,
  };
}

const COMPARISON_CONTRACT_IDS = [204, 203, 202, 201] as const;

/** Ячейка "Итого" == "ДГП" (допсоглашений в фикстуре нет, ДС — везде ноль/прочерк). */
function comparisonCellFromTotal(
  contractId: number,
  total: ComparisonBucketCell,
  amendments: ComparisonBucketCell = total.state === "absent" ? absentBucket() : zeroBucket(null)
): ComparisonCell {
  return { contract_id: contractId, base: total, amendments, total };
}

export const sampleComparisonColumns = [
  {
    contract_id: 204,
    contract_number: "ДГП-204",
    object_title: "Объект D",
    contractor_title: "Подрядчик D",
    rate_class_id: 1,
    rate_class_title: "Класс A",
    signed_date: "2026-06-01",
    // ТЭП не заведены — ₽/м² договора обязан быть прочерком, не нулём (§2.4).
    area_total_sp: null,
    advance_pct: null,
    bank_guarantee_pct: null,
    retention_pct: null,
    composition_caption: "20 %",
  },
  {
    contract_id: 203,
    contract_number: "ДГП-203",
    object_title: "Объект C",
    contractor_title: "Подрядчик C",
    rate_class_id: 1,
    rate_class_title: "Класс A",
    signed_date: "2026-01-01",
    area_total_sp: "75741.00",
    advance_pct: "30.00",
    bank_guarantee_pct: "10.00",
    retention_pct: "5.00",
    composition_caption: "20 %",
  },
  {
    contract_id: 202,
    contract_number: "ДГП-202",
    object_title: "Объект B",
    contractor_title: "Подрядчик B",
    rate_class_id: 1,
    rate_class_title: "Класс A",
    signed_date: "2025-06-01",
    area_total_sp: "166756.90",
    advance_pct: null,
    bank_guarantee_pct: null,
    retention_pct: null,
    composition_caption: "22 %",
  },
  {
    contract_id: 201,
    contract_number: "ДГП-201",
    object_title: "Объект A",
    contractor_title: "Подрядчик A",
    rate_class_id: 2,
    rate_class_title: "Класс B",
    signed_date: "2025-01-01",
    area_total_sp: "79692.37",
    advance_pct: null,
    bank_guarantee_pct: null,
    retention_pct: null,
    composition_caption: "16 %",
  },
];

/**
 * Строка «1» («Земляные работы») — РОВНО три сопоставимых значения
 * (203, 202, 201; медиана 1 500,00 ₽/м²), 204 исключён из медианы отсутствием
 * ТЭП. Ровно та граница, на которой правило 5 §2.5 включает подсветку (DoD 11
 * — «меньше трёх — подсветки нет» проверяется на строке «2» ниже, где
 * сопоставимых 0).
 */
const comparisonRow1: ComparisonRow = {
  kind: "category",
  category_id: 1,
  code: "1",
  title: "Земляные работы",
  level: 1,
  parent_code: null,
  cells: COMPARISON_CONTRACT_IDS.map((id) => {
    if (id === 204) {
      return comparisonCellFromTotal(id, valueBucket("1200000.00", "1440000.00", null));
    }
    if (id === 203) {
      return comparisonCellFromTotal(
        id,
        valueBucket("75741000.00", "90889200.00", { net: "1000.00", shown: "1200.00" }, "-33.33")
      );
    }
    if (id === 202) {
      return comparisonCellFromTotal(
        id,
        valueBucket(
          "333513800.00",
          "406886836.00",
          { net: "2000.00", shown: "2440.00" },
          "33.33"
        )
      );
    }
    return comparisonCellFromTotal(
      id,
      valueBucket("119538555.00", "138664803.60", { net: "1500.00", shown: "1740.00" }, "0.00")
    );
  }),
  medians: {
    base: { value: "1500.00", comparable_count: 3, contract_ids: [203, 202, 201] },
    amendments: { value: null, comparable_count: 0, contract_ids: [] },
    total: { value: "1500.00", comparable_count: 3, contract_ids: [203, 202, 201] },
  },
};

/** Дочерняя статья «1.1» — испытание раскрытия ветки (DoD 16). */
const comparisonRow11: ComparisonRow = {
  kind: "category",
  category_id: 11,
  code: "1.1",
  title: "Разработка грунта",
  level: 2,
  parent_code: "1",
  cells: COMPARISON_CONTRACT_IDS.map((id) =>
    comparisonCellFromTotal(id, valueBucket("500000.00", "600000.00", null))
  ),
  medians: {
    base: { value: null, comparable_count: 0, contract_ids: [] },
    amendments: { value: null, comparable_count: 0, contract_ids: [] },
    total: { value: null, comparable_count: 0, contract_ids: [] },
  },
};

/** Синтетическая строка «Без подстатьи» статьи «1» (спека §2.1, own + прямые допработы). */
const comparisonRow1Own: ComparisonRow = {
  kind: "own",
  category_id: 1,
  code: "1::own",
  title: "Без подстатьи",
  level: 2,
  parent_code: "1",
  cells: COMPARISON_CONTRACT_IDS.map((id) =>
    comparisonCellFromTotal(id, valueBucket("100000.00", "120000.00", null))
  ),
  medians: {
    base: { value: null, comparable_count: 0, contract_ids: [] },
    amendments: { value: null, comparable_count: 0, contract_ids: [] },
    total: { value: null, comparable_count: 0, contract_ids: [] },
  },
};

/**
 * Строка «2» — три РАЗНЫХ написания пустоты и ноля в одной строке (спека
 * §2.1.2, §2.1.3): 204 — число, 203 — настоящий ноль, 202 — прочерк (статьи
 * нет), 201 — ячейка погашена ДВУМЯ причинами сразу (порядок — как отдаёт
 * сервер, `sorted()`: `not_finite_rows` раньше `unpriced_rows`). Ни одно
 * значение сюда не входит в медиану (ноль/прочерк/погашенная исключены §2.5
 * правила 3-4, а у 204 нет ТЭП) — сопоставимых 0, строка проверяет DoD 11.
 */
const comparisonRow2: ComparisonRow = {
  kind: "category",
  category_id: 2,
  code: "2",
  title: "Благоустройство, дороги",
  level: 1,
  parent_code: null,
  cells: [
    comparisonCellFromTotal(204, valueBucket("500000.00", "600000.00", null)),
    comparisonCellFromTotal(203, zeroBucket("0.00")),
    comparisonCellFromTotal(202, absentBucket()),
    comparisonCellFromTotal(201, blankedBucket(["not_finite_rows", "unpriced_rows"])),
  ],
  medians: {
    base: { value: null, comparable_count: 0, contract_ids: [] },
    amendments: { value: null, comparable_count: 0, contract_ids: [] },
    total: { value: null, comparable_count: 0, contract_ids: [] },
  },
};

/** «Нераспределённое» — последняя строка, вне медианы (спека §2.1.4). */
const comparisonRowUnallocated: ComparisonRow = {
  kind: "unallocated",
  category_id: null,
  code: "::unallocated",
  title: "Нераспределённое",
  level: 1,
  parent_code: null,
  cells: [
    comparisonCellFromTotal(204, valueBucket("50000.00", "60000.00", null)),
    comparisonCellFromTotal(203, absentBucket()),
    comparisonCellFromTotal(202, absentBucket()),
    comparisonCellFromTotal(201, absentBucket()),
  ],
  medians: {
    base: { value: null, comparable_count: 0, contract_ids: [] },
    amendments: { value: null, comparable_count: 0, contract_ids: [] },
    total: { value: null, comparable_count: 0, contract_ids: [] },
  },
};

const comparisonTotalsCells: ComparisonCell[] = [
  // Сумма НАМЕРЕННО с длинным хвостом, как её и отдаёт агрегат: он не квантует
  // деньги (иначе `ДГП + ДС = Итого` разошлось бы на копейку, DoD 5), а нетто —
  // частное от `gross_to_net`, почти никогда не представимое конечной дробью.
  // Круглые значения здесь скрыли настоящий дефект показа: на стенде экран
  // печатал «14 011 951 126,949999999999999982 ₽». Не заменять на круглое.
  comparisonCellFromTotal(204, valueBucket("1750000.00", "2100000.949999999999999982", null)),
  comparisonCellFromTotal(
    203,
    valueBucket("76241000.00", "91489200.00", { net: "1006.66", shown: "1207.99" }, "-33.11")
  ),
  comparisonCellFromTotal(
    202,
    valueBucket("333513800.00", "406886836.00", { net: "2000.00", shown: "2440.00" }, "32.90")
  ),
  comparisonCellFromTotal(
    201,
    valueBucket("119688555.00", "138839203.60", { net: "1501.88", shown: "1742.18" }, "0.21")
  ),
];

export const sampleComparison: Comparison = {
  vat_mode: "own",
  single_rate: null,
  rate_options: ["16.00", "20.00", "22.00"],
  rate_preselected: "20.00",
  caption:
    "Суммы — каждая в своей ставке договора: договор виден таким, каким существует. " +
    "Отклонения посчитаны без НДС.",
  columns: sampleComparisonColumns,
  // Классы РАЗНОГО размера намеренно: с равными `count` тест не заметил бы
  // перепутанных местами полей фасета. Порядок — по `title` (спека §2.7), и он
  // обязан совпадать с тем, что отдаёт сервер, а не с порядком колонок.
  available_rate_classes: [
    { id: 1, title: "Класс A", count: 3 },
    { id: 2, title: "Класс B", count: 1 },
  ],
  rows: [comparisonRow1, comparisonRow11, comparisonRow1Own, comparisonRow2, comparisonRowUnallocated],
  totals: comparisonTotalsCells,
  totals_medians: {
    base: { value: "1501.88", comparable_count: 3, contract_ids: [203, 202, 201] },
    amendments: { value: null, comparable_count: 0, contract_ids: [] },
    total: { value: "1501.88", comparable_count: 3, contract_ids: [203, 202, 201] },
  },
};


// ---------------------------------------------------------------------------
//  Ряды индексов инфляции (спека 2026-08-18 §2.6, §2.12)
// ---------------------------------------------------------------------------
//
//  Два активных ряда и один архивный. Два активных нужны не для полноты: у них
//  РАЗНЫЕ коэффициенты, потому что одинаковые означали бы, что селектор меняет
//  подпись, не меняя чисел, — та же ложь, только незаметнее (дефект макета, §7
//  спеки). Архивный нужен, чтобы проверять обратимость архивации и то, что в
//  селектор выбора он не попадает.

export const sampleInflationSeries: InflationSeries[] = [
  {
    id: 1,
    name: "Росстат, ИПЦ, декабрь к декабрю",
    note: "официальная публикация, по РФ",
    is_active: true,
    year_from: 2024,
    year_to: 2026,
    value_count: 3,
    created_at: "2026-01-12T10:00:00+03:00",
    updated_at: "2026-01-12T10:00:00+03:00",
  },
  {
    id: 2,
    name: "Внутренняя оценка ПЭО",
    note: "смета строительных ресурсов",
    is_active: true,
    year_from: 2024,
    year_to: 2026,
    value_count: 3,
    created_at: "2026-08-04T09:30:00+03:00",
    updated_at: "2026-08-04T09:30:00+03:00",
  },
  {
    id: 3,
    name: "Ряд 2024 года, выведен из обращения",
    note: null,
    is_active: false,
    year_from: 2024,
    year_to: 2024,
    value_count: 1,
    created_at: "2024-02-01T09:00:00+03:00",
    updated_at: "2024-02-01T09:00:00+03:00",
  },
];

export const sampleInflationValues: Record<number, InflationSeriesValue[]> = {
  1: [
    { year: 2024, coefficient: "1.0750", source: "бюллетень 01.2025", is_forecast: false,
      created_at: "2026-01-12T10:00:00+03:00", updated_at: "2026-01-12T10:00:00+03:00" },
    { year: 2025, coefficient: "1.0830", source: "бюллетень 01.2026", is_forecast: false,
      created_at: "2026-01-12T10:00:00+03:00", updated_at: "2026-01-12T10:00:00+03:00" },
    { year: 2026, coefficient: "1.0600", source: "прогноз Минэка 12.2025", is_forecast: true,
      created_at: "2026-01-12T10:00:00+03:00", updated_at: "2026-01-12T10:00:00+03:00" },
  ],
  2: [
    { year: 2024, coefficient: "1.1200", source: "внутренний расчёт", is_forecast: false,
      created_at: "2026-08-04T09:30:00+03:00", updated_at: "2026-08-04T09:30:00+03:00" },
    { year: 2025, coefficient: "1.1500", source: "внутренний расчёт", is_forecast: false,
      created_at: "2026-08-04T09:30:00+03:00", updated_at: "2026-08-04T09:30:00+03:00" },
    { year: 2026, coefficient: "1.0900", source: "внутренний расчёт", is_forecast: true,
      created_at: "2026-08-04T09:30:00+03:00", updated_at: "2026-08-04T09:30:00+03:00" },
  ],
  3: [
    { year: 2024, coefficient: "1.0800", source: "архивная публикация", is_forecast: false,
      created_at: "2024-02-01T09:00:00+03:00", updated_at: "2024-02-01T09:00:00+03:00" },
  ],
};

// ---------------------------------------------------------------------------
//  Тендерный контур (спека 2026-08-26-tenders-contour-design.md §2.13, §2.14).
//  Данные синтетические — реальные тендеры, участники и суммы из samples/
//  никуда не выносятся (политика docs/phase0-input-data.md).
// ---------------------------------------------------------------------------

export const sampleTenders: TenderRow[] = [
  { id: 300, tender_number: "Т-2026-001", title: "Генподряд на строительство", object_id: 10, object_title: "ЖК Северный",
    rate_class_id: 1, rate_class_title: "Жилые дома", work_type: { id: 5, title: "Фасады" },
    rounds_count: 2, participants_count: 2, created_at: "2026-08-01T08:00:00Z" },
];

export const sampleTenderCard: TenderCard = {
  ...sampleTenders[0],
  notes: null,
  object_address: "ул. Северная, 1",
  rounds: [
    { id: 3001, stage_no: 1, label: "Первичные предложения", held_on: "2026-06-01",
      latest_job: { id: 9101, status: "done", filename: "r1.xlsx", finished_at: "2026-06-02T10:00:00Z", created_at: "2026-06-02T09:00:00Z" },
      current_job_id: 9101, baseline_estimate_id: 8100, baseline_total_including_vat: "1150.00",
      baseline_total: { net: "958.33", shown: "1150.00" }, unallocated_pending_sections: 24 },
    { id: 3002, stage_no: 2, label: null, held_on: null,
      latest_job: null, current_job_id: null, baseline_estimate_id: null, baseline_total_including_vat: null,
      baseline_total: null, unallocated_pending_sections: null },
  ],
  participants: [
    { package_id: 501, contractor_id: 20, title: "ООО Альфа", inn: "7700000001", no: 1,
      bargain: { from_round_id: null, to_round_id: null, pct: null, amount: null, reason: "single_offer" },
      final: { rank: 1, to_lowest: { pct: "0.0", amount: { net: "0.00", shown: "0.00" } } } },
    { package_id: 502, contractor_id: 21, title: "ООО Бета", inn: "7700000002", no: 2, bargain: null, final: null },
  ],
  cells: [
    { round_id: 3001, package_id: 501, offer_id: 7001, estimate_id: 8001, total_including_vat: "1200.00",
      kp_total: { net: "1000.00", shown: "1200.00" }, vat_rate: "20", rank: 1,
      file_check: { state: "converged", delta: "0.00", reason: null }, change: null },
    { round_id: 3001, package_id: 502, offer_id: null, estimate_id: null, total_including_vat: null,
      kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
    { round_id: 3002, package_id: 501, offer_id: null, estimate_id: null, total_including_vat: null,
      kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
    { round_id: 3002, package_id: 502, offer_id: 7002, estimate_id: null, total_including_vat: null,
      kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
  ],
  award: null,
  award_history: [],
  verdict: { kind: "lowest", round_id: 3001, package_id: 501, ranked: 1, unranked: 0, second: null },
};

/** «Наш договор класса» тендера 300: этап 3001 в одной ставке, участник 7001 с процентом. */
export const sampleTenderOurClass: TenderOurClass = {
  reason: null,
  contracts: 2,
  area: "1000.00",
  rounds: [
    { round_id: 3001, whole: { net: "900.00", shown: "1080.00" } },
    { round_id: 3002, whole: { net: "900.00", shown: null } },
  ],
  cells: [{ offer_id: 7001, pct: "11.1" }],
};

/** Основание договора 100: отметка 7 тендера 300, финальный этап 2 (спека Б2 §2.6). */
export const sampleTenderBasis: TenderBasis = {
  award_id: 7,
  tender_id: 300,
  tender_number: "Т-2026-001",
  tender_title: "Генподряд на строительство",
  round_id: 3002,
  stage_no: 2,
  offer_id: 7002,
};

/** Действующая отметка победителя без договора: КП этапа 2, ООО Бета. */
export const sampleTenderAward: TenderAward = {
  id: 7,
  offer_id: 7002,
  package_id: 502,
  contractor_id: 21,
  contractor_title: "ТОО Монолит",
  contractor_inn: "987654321098",
  round_id: 3002,
  stage_no: 2,
  estimate_id: 8002,
  total_including_vat: "9720000000.00",
  awarded_at: "2026-01-20T10:00:00Z",
  awarded_by_email: "a.petrov@example.com",
  contract: null,
};

/** Кандидаты на привязку к отметке: второй — без итога «с НДС». */
export const sampleContractCandidates: ContractCandidate[] = [
  {
    id: 201,
    contract_number: "45/2026-ГП",
    signed_date: "2026-06-26",
    object_title: "ЖК Южный",
    contractor_title: "ТОО Монолит",
    base_total_including_vat: "9701000000.00",
  },
  {
    id: 202,
    contract_number: "12/2024",
    signed_date: "2024-04-03",
    object_title: "ЖК Южный",
    contractor_title: "ТОО Монолит",
    base_total_including_vat: null,
  },
];

/** Отметка победителя с заключённым договором. */
export const sampleTenderAwardWithContract: TenderAward = {
  ...sampleTenderAward,
  contract: { id: 100, contract_number: "45/2026-ГП", signed_date: "2026-06-26" },
};

/** История: Альфа отмечена и закрыта «договор не заключён», затем отмечена Бета. */
export const sampleAwardHistoryWithNotConcluded: TenderAwardEvent[] = [
  {
    award_id: 6,
    kind: "awarded",
    package_id: 501,
    contractor_title: "ООО Альфа",
    round_id: 3002,
    stage_no: 2,
    awarded_at: "2025-12-22T10:00:00Z",
    not_concluded_on: null,
    note: null,
    by_email: "a.petrov@example.com",
    is_active: false,
  },
  {
    award_id: 6,
    kind: "not_concluded",
    package_id: 501,
    contractor_title: "ООО Альфа",
    round_id: 3002,
    stage_no: 2,
    awarded_at: null,
    not_concluded_on: "2026-01-15",
    note: "Не согласовали размер аванса",
    by_email: "a.petrov@example.com",
    is_active: false,
  },
  {
    award_id: 7,
    kind: "awarded",
    package_id: 502,
    contractor_title: "ТОО Монолит",
    round_id: 3002,
    stage_no: 2,
    awarded_at: "2026-01-20T10:00:00Z",
    not_concluded_on: null,
    note: null,
    by_email: "a.petrov@example.com",
    is_active: true,
  },
];

/** Карточка договора 100, связанного с тендером, в одном из трёх состояний сметы. */
export function linkedContractCard(estimateOrigin: EstimateOrigin): ContractCard {
  return {
    ...sampleContractCard,
    tender_basis: sampleTenderBasis,
    estimate_origin: estimateOrigin,
    estimates: estimateOrigin === "no_estimate" ? [] : sampleContractCard.estimates,
  };
}

// ---------------------------------------------------------------------------
//  Свод по этапам (спека 2026-08-27-stage-summary-design.md §2.16).
//  Числа: три колонки (stage 1, 2, 4) из 4 этапов участника; totals 180 / 120 / 90.
// ---------------------------------------------------------------------------

/**
 * Пара сумм свода при ставке 20 %: литерал фикстуры — сумма «в ставке КП»,
 * нетто выводится из неё, чтобы два вида не совпадали и подмена одного другим
 * была видна тестам.
 */
function summaryMoney(shown: string | null): MoneyPair | null {
  return shown === null ? null : { net: (Number(shown) / 1.2).toFixed(2), shown };
}

function summaryChange(
  kind: ChangeKind,
  value: string | null,
  direction: Direction | null,
  reason: StageSummaryChangeReason | null
): StageSummaryChange {
  return {
    kind,
    pct: kind === "percent" ? value : null,
    amount: kind === "abs_only" ? summaryMoney(value) : null,
    direction,
    reason,
  };
}

/** Деньги изменения с процентом — разница двух соседних сумм того же вида. */
function moneyDelta(from: MoneyPair | null, to: MoneyPair | null): MoneyPair | null {
  if (from === null || to === null) return null;
  const diff = (a: string, b: string) => (Number(b) - Number(a)).toFixed(2);
  return {
    net: diff(from.net, to.net),
    shown: from.shown === null || to.shown === null ? null : diff(from.shown, to.shown),
  };
}

function fillChangeAmounts(summary: StageSummary): StageSummary {
  const fill = (change: StageSummaryChange, from: MoneyPair | null, to: MoneyPair | null) =>
    change.kind === "percent" ? { ...change, amount: moneyDelta(from, to) } : change;
  const fillRow = (row: StageSummaryRow): void => {
    row.cells = row.cells.map((cell, i) =>
      i === 0 ? cell : { ...cell, change: fill(cell.change, row.cells[i - 1].amount, cell.amount) }
    );
    row.bargain = fill(row.bargain, row.cells[0].amount, row.cells[row.cells.length - 1].amount);
    row.children.forEach(fillRow);
  };
  summary.rows.forEach(fillRow);
  fillRow(summary.unallocated);
  const { columns, total } = summary;
  columns.forEach((column, i) => {
    if (i > 0) column.total_change = fill(column.total_change, columns[i - 1].total, column.total);
    total.cells[i].change = column.total_change;
  });
  summary.kpi.first_to_last = fill(
    summary.kpi.first_to_last,
    columns[0].total,
    columns[columns.length - 1].total
  );
  return summary;
}

/** Суммы на двух ставках: в ставке КП их нет, литерал фикстуры — нетто. */
function toNetOnly(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  const pair = value as Partial<MoneyPair>;
  if (typeof pair.net === "string" && typeof pair.shown === "string") {
    pair.net = pair.shown;
    pair.shown = null;
    return;
  }
  Object.values(value).forEach(toNetOnly);
}

/**
 * Вспомогательная функция для создания ячейки свода.
 */
function stageSummaryCell(
  state: CellState,
  amount: string | null,
  additionalWorks: string | null,
  changeKind: ChangeKind,
  changeValue: string | null,
  changeDirection: Direction | null,
  changeReason: StageSummaryChangeReason | null,
  rowCount: number = 1,
  rowsWithAmount: number = 1
): StageSummaryCell {
  return {
    state,
    amount: summaryMoney(amount),
    amount_unavailable_reason: null,
    additional_works_amount: summaryMoney(additionalWorks),
    rows: { row_count: rowCount, rows_with_amount: rowsWithAmount, rows_not_finite: 0 },
    change: summaryChange(changeKind, changeValue, changeDirection, changeReason),
  };
}

/**
 * Собрать ячейки строки «Итого» из уже посчитанных частей фикстуры — колонок,
 * корневых строк и «Нераспределённого» (спека §2.16, ревизия 28.08.2026):
 * `StageSummaryTotalCell` не несёт `state`, а его поля — производные величины
 * контракта (`columns[].total = total.cells[].amount = Σ rows[].cells[].amount +
 * unallocated.cells[].amount`; `columns[].total_change = total.cells[].change`,
 * `backend/services/stage_summary.py::compute_summary`, `ColumnOut.total_change
 * = total_cells[idx].change`), а не второй независимый набор литералов. Ручной
 * набор (как было до этой правки) рисковал разойтись с колонками при первой же
 * правке фикстуры — эта функция читает те же данные, что уже стоят в
 * `columns`/`rows`/`unallocated`, и не может разойтись с ними по построению.
 *
 * Счётчики строк — сумма ТОЛЬКО по корневым строкам (без рекурсии в детей: их
 * строки уже включены в `rows` родителя, `build_tree`/`_node_inputs` на
 * бэкенде) плюс «Нераспределённое» — тот же набор, что суммирует
 * `compute_summary` (`row_inputs = [r.cells[idx].rows for r in rows] +
 * [unalloc_cells[idx].rows]`).
 */
function deriveTotalCells(
  columns: StageSummaryColumn[],
  rows: StageSummaryRow[],
  unallocated: StageSummaryRow
): StageSummaryTotalCell[] {
  return columns.map((column, i) => {
    const counters = [...rows.map((r) => r.cells[i].rows), unallocated.cells[i].rows];
    return {
      amount: column.total,
      amount_unavailable_reason: column.vat_state === "unknown_vat_base" ? "unknown_vat_base" : null,
      rows: {
        row_count: counters.reduce((sum, r) => sum + r.row_count, 0),
        rows_with_amount: counters.reduce((sum, r) => sum + r.rows_with_amount, 0),
        rows_not_finite: counters.reduce((sum, r) => sum + r.rows_not_finite, 0),
      },
      change: column.total_change,
    };
  });
}

/**
 * Главная фикстура свода с валовыми суммами, ставка 20%, gross-показ.
 * Три колонки: stage 1 (offer 7001), stage 2 (offer 7002), stage 4 (offer 7004).
 * Строки — в порядке МАССИВА `stageSummaryRows`, а не перечисления здесь:
 *         "2" Котлован (60→removed→removed), contribution величиной 60;
 *         "6" Фасадные (120→120→90) с ребёнком "6.99" (12→24→0 removed);
 *         unallocated (0).
 * Порядок фикстуры инвариантом НЕ проверяется: правило §2.13 — `sort_order`
 * классификатора, а его контракт ответа не несёт (см. `fixtures.test.ts`).
 */
const stageSummaryColumns: StageSummaryColumn[] = [
  {
    kind: "round",
    offer_id: 7001,
    estimate_id: 8001,
    round_id: 3001,
    stage_no: 1,
    label: "Первичные предложения",
    held_on: "2026-06-01",
    vat_rate_base: "20",
    vat_state: "known",
    total: summaryMoney("180.00"),
    total_change: summaryChange("none", null, null, "first_column"),
    manual_overrides: { count: 0, last_at: null },
    convergence: {
      categories_sum: "180.00",
      file_total: "180.00",
      converged: true,
      delta: "0.00",
      reason: null,
    },
  },
  {
    kind: "round",
    offer_id: 7002,
    estimate_id: 8002,
    round_id: 3002,
    stage_no: 2,
    label: null,
    held_on: null,
    vat_rate_base: "20",
    vat_state: "known",
    total: summaryMoney("120.00"),
    total_change: summaryChange("percent", "-33.3", "down", null),
    manual_overrides: { count: 1, last_at: "2026-08-26T10:00:00Z" },
    convergence: {
      categories_sum: "120.00",
      file_total: "120.00",
      converged: true,
      delta: "0.00",
      reason: null,
    },
  },
  {
    kind: "round",
    offer_id: 7004,
    estimate_id: 8004,
    round_id: 3004,
    stage_no: 4,
    label: null,
    held_on: null,
    vat_rate_base: "20",
    vat_state: "known",
    total: summaryMoney("90.00"),
    total_change: summaryChange("percent", "-25.0", "down", null),
    manual_overrides: { count: 0, last_at: null },
    convergence: {
      categories_sum: "90.00",
      file_total: "90.00",
      converged: true,
      delta: "0.00",
      reason: null,
    },
  },
];

const stageSummaryRows: StageSummaryRow[] = [
  {
    work_category_id: 2,
    code: "2",
    title: "Котлован",
    is_unallocated: false,
    has_drilldown_rows: true,
    // Согласовано с `has_drilldown_rows: true` выше (backend-тест
    // `test_has_drilldown_rows_agrees_with_drilldown_group_count` требует,
    // чтобы поле было > 0 ровно тогда, когда флаг истинен) — число условное,
    // ветка `feat/drilldown-polish`.
    drilldown_group_count: 4,
    cells: [
      stageSummaryCell("amount", "60.00", "0.00", "none", null, null, "first_column"),
      stageSummaryCell("removed", null, null, "removed", null, null, null),
      stageSummaryCell("removed", null, null, "none", null, null, "no_amounts"),
    ],
    bargain: summaryChange("removed", null, null, null),
    contribution: { value: summaryMoney("-60.00"), direction: "down", reason: null },
    children: [],
  },
  {
    work_category_id: 6,
    code: "6",
    title: "Фасадные работы",
    is_unallocated: false,
    has_drilldown_rows: true,
    // Поддерево «6» включает СВОИ группы плюс группы ребёнка «6.99» — свёртка
    // объединением ключей (`ss.rollup_group_counts`), не суммой, поэтому
    // число не обязано быть суммой с `children[0].drilldown_group_count`
    // (у которого 0). Условное значение, согласованное с `has_drilldown_rows:
    // true` (ветка `feat/drilldown-polish`).
    drilldown_group_count: 7,
    cells: [
      stageSummaryCell("amount", "120.00", "0.00", "none", null, null, "first_column"),
      stageSummaryCell("amount", "120.00", "0.00", "percent", "0.0", "flat", null),
      stageSummaryCell("amount", "90.00", "0.00", "percent", "-25.0", "down", null),
    ],
    bargain: summaryChange("percent", "-25.0", "down", null),
    contribution: { value: summaryMoney("-30.00"), direction: "down", reason: null },
    children: [
      {
        work_category_id: 699,
        code: "6.99",
        title: "Прочее (фасады)",
        is_unallocated: false,
        // Аллоцированная статья БЕЗ строк в поддереве (§2.1) — Task 11 тестирует
        // кнопку «Работы · N», чья видимость зависит от `has_drilldown_rows`, и
        // ей нужен такой случай: до этой правки в фикстуре было три аллоцированных
        // строки с `true` и ни одной с `false` (только у «Нераспределённого»,
        // у которого разложение адресовать нечем вовсе — своя причина, §2.11).
        has_drilldown_rows: false,
        // 0 согласовано с `has_drilldown_rows: false` выше — статья без строк
        // в своём поддереве не несёт ни одной группы разложения.
        drilldown_group_count: 0,
        cells: [
          stageSummaryCell("amount", "12.00", "0.00", "none", null, null, "first_column"),
          stageSummaryCell("amount", "24.00", "0.00", "percent", "100.0", "up", null),
          stageSummaryCell("absent", null, null, "disappeared", null, null, null),
        ],
        bargain: summaryChange("disappeared", null, null, null),
        contribution: { value: null, direction: null, reason: "absent_endpoint" },
        children: [],
      },
    ],
  },
];

const stageSummaryUnallocated: StageSummaryRow = {
  work_category_id: null,
  code: null,
  title: "Нераспределённое",
  is_unallocated: true,
  /** «Нераспределённое» не несёт work_category_id — разложение адресовать нечем (§2.11). */
  has_drilldown_rows: false,
  /** Всегда 0 — та же причина, что у `has_drilldown_rows` (`crud/stage_summary.py`). */
  drilldown_group_count: 0,
  // Счётчики строк (задача 13 плана этапного разноса, спека §2.8) — НЕ все
  // единицы по умолчанию: ячейке нужны и положительный, и нулевой
  // `row_count`, иначе тест StageSummaryTable про «разнести →» проверял бы
  // условие `row_count > 0` на фикстуре, где оно истинно всегда (или всегда
  // ложно) — совпадение, а не разбор случаев. Колонка 0 (round_id 3001) и
  // колонка 1 (round_id 3002, она же «неизвестная база НДС» у
  // `stageSummaryWithUnknownSecondColumn`) несут строки-разделы без статьи —
  // ссылка обязана появиться у обеих; колонка 2 (round_id 3004) уже разнесена
  // раундом целиком — строк без статьи нет, ссылки не будет.
  //
  // Ревью задачи 13: `row_count = 0` у колонки 2 — не независимый выбор,
  // а следствие равенства контракта (`backend/services/stage_summary.py`,
  // `_gross_or_zero`: `CellInput.gross is None` ⟺ `row_count == 0`, и
  // `cell_states` даёт `state = "absent"` ровно когда `gross is None`).
  // Состояние «не оценивалась» с нулевым числом строк — форма, которую
  // сервер произвести не может; колонка 2 несёт `state: "absent"`.
  // Из этого следует и `contribution` строки ниже: она считается ТЕМИ ЖЕ
  // концами, что и у обычной статьи (`_endpoints`/`contribution_between`),
  // фиксирован у «Нераспределённого» только `bargain` — концевое состояние
  // «absent» на последней колонке даёт `Contribution(null, null,
  // "absent_endpoint")`, а не «0.00/flat» прежней (не-нулевой) фикстуры.
  //
  // `rows_with_amount` колонок 0 и 1 — РАВНО `row_count` (5 и 3), как было
  // ДО этой правки (по умолчанию 1 = 1): падение до 0 включало бы значок
  // неполноты «◐» и подсказку «учтено 0 из N строк» на КАЖДОМ полном рендере
  // таблицы (и у «Нераспределённого», и — просуммированное с корневыми
  // строками — у «Итого»), причём непроверенно и не по делу задачи: правка
  // 13 должна вносить ровно один новый факт — нулевую колонку — а не менять
  // читаемость двух положительных колонок заодно.
  cells: [
    stageSummaryCell("not_evaluated", null, null, "none", null, null, "first_column", 5, 5),
    stageSummaryCell("not_evaluated", null, null, "none", null, null, "no_amounts", 3, 3),
    stageSummaryCell("absent", null, null, "none", null, null, "no_amounts", 0, 0),
  ],
  bargain: summaryChange("none", null, null, "unallocated"),
  contribution: { value: null, direction: null, reason: "absent_endpoint" },
  children: [],
};

export const sampleStageSummary: StageSummary = fillChangeAmounts({
  tender: {
    id: 300,
    tender_number: "Т-2026-001",
    title: "Генподряд на строительство",
    object_title: "ЖК Северный",
  },
  participant: {
    package_id: 501,
    no: 1,
    contractor_id: 20,
    title: "ООО Альфа",
    inn: "7700000001",
    rounds_with_estimate: 4,
    stages: [
      { stage_no: 1, label: "Первичные предложения", offer_id: 7001, selected: true },
      { stage_no: 2, label: null, offer_id: 7002, selected: true },
      { stage_no: 3, label: null, offer_id: 7003, selected: false },
      { stage_no: 4, label: null, offer_id: 7004, selected: true },
    ],
  },
  columns: stageSummaryColumns,
  rows: stageSummaryRows,
  unallocated: stageSummaryUnallocated,
  // Ячейки «Итого» — ПРОИЗВОДНЫЕ от columns/rows/unallocated выше
  // (`deriveTotalCells`, §2.16), а не отдельный ручной набор: счётчики строк
  // считаются суммой по ДВУМ корням ("2" и "6", "6.99" — ребёнок "6", его
  // строки уже внутри родителя, повторно не считаются) плюс «Нераспределённое».
  total: { cells: deriveTotalCells(stageSummaryColumns, stageSummaryRows, stageSummaryUnallocated) },
  display: {
    shown_available: true,
    reason: "single_rate",
    rates_by_column: ["20", "20", "20"],
    price_level: "nominal",
  },
  kpi: {
    stages_selected: 3,
    stages_loaded: 4,
    last_stage_positions: 1,
    categories_with_amount: 1,
    categories_total: 2,
    first_to_last: summaryChange("percent", "-50.0", "down", null),
  },
  // Оба корня несут вклад; у «Нераспределённого» его нет (статьи нет на конце), а денег там ноль.
  remainder: { amount: { net: "0.00", shown: "0.00" }, unallocated: { net: "0.00", shown: "0.00" } },
});

/**
 * Фикстура свода на нетто-оси (reason: mixed_rates).
 * Суммы — только нетто (вида «в ставке КП» нет): 150 / 120 / 75.
 * rates_by_column: ["20", "0", "20"].
 */
export function stageSummaryNet(): StageSummary {
  const base = JSON.parse(JSON.stringify(sampleStageSummary)) as StageSummary;
  base.display = {
    shown_available: false,
    reason: "mixed_rates",
    rates_by_column: ["20", "0", "20"],
    price_level: "nominal",
  };
  // Обновить VAT ставки: колонка 2 имеет 0% ставку
  base.columns[0].vat_rate_base = "20";
  base.columns[1].vat_rate_base = "0";
  base.columns[2].vat_rate_base = "20";

  // Обновить все суммы в колонках 1 и 3 (делены на 1.2)
  base.columns[0].total = summaryMoney("150.00");
  base.columns[0].total_change = summaryChange("none", null, null, "first_column");
  base.columns[1].total = summaryMoney("120.00"); // колонка 2: ставка 0%, не делится
  base.columns[1].total_change = summaryChange("percent", "-20.0", "down", null);
  base.columns[2].total = summaryMoney("75.00");
  base.columns[2].total_change = summaryChange("percent", "-37.5", "down", null);

  // Обновить строки и их contributions (делены на 1.2 для колонок 1 и 3)
  // Порядок массива: rows[0] — статья «2» Котлован, rows[1] — «6» Фасадные.
  base.rows[0].cells[0] = stageSummaryCell("amount", "50.00", "0.00", "none", null, null, "first_column");
  base.rows[0].cells[1] = stageSummaryCell("removed", null, null, "removed", null, null, null);
  base.rows[0].cells[2] = stageSummaryCell("removed", null, null, "none", null, null, "no_amounts");
  base.rows[0].contribution = { value: summaryMoney("-50.00"), direction: "down", reason: null }; // -60 / 1.2
  base.rows[1].cells[0] = stageSummaryCell("amount", "100.00", "0.00", "none", null, null, "first_column");
  base.rows[1].cells[1] = stageSummaryCell("amount", "120.00", "0.00", "percent", "20.0", "up", null);
  base.rows[1].cells[2] = stageSummaryCell("amount", "75.00", "0.00", "percent", "-37.5", "down", null);
  base.rows[1].contribution = { value: summaryMoney("-25.00"), direction: "down", reason: null }; // -30 / 1.2
  base.rows[1].children[0].cells[0] = stageSummaryCell("amount", "10.00", "0.00", "none", null, null, "first_column");
  base.rows[1].children[0].cells[1] = stageSummaryCell("amount", "24.00", "0.00", "percent", "140.0", "up", null);
  base.rows[1].children[0].cells[2] = stageSummaryCell("absent", null, null, "disappeared", null, null, null);
  base.unallocated.cells[0] = stageSummaryCell("not_evaluated", null, null, "none", null, null, "first_column");
  base.unallocated.cells[1] = stageSummaryCell("not_evaluated", null, null, "none", null, null, "no_amounts");
  base.unallocated.cells[2] = stageSummaryCell("not_evaluated", null, null, "none", null, null, "no_amounts");
  // «Итого» — производная от columns/rows/unallocated ВЫШЕ (`deriveTotalCells`,
  // §2.16), а не ручной набор: нетто-ось меняет суммы колонок и строк, а
  // «Итого» пересчитывается из них же, а не переписывается вторым литералом,
  // который может незаметно разойтись при следующей правке этой функции.
  base.total.cells = deriveTotalCells(base.columns, base.rows, base.unallocated);
  toNetOnly(base);
  return fillChangeAmounts(base);
}

/**
 * Фикстура свода со всеми неизвестными базами НДС.
 * reason: no_known_rates; вида «в ставке КП» нет, remainder тоже.
 */
export function stageSummaryAllUnknown(): StageSummary {
  const base = JSON.parse(JSON.stringify(sampleStageSummary)) as StageSummary;
  base.display = {
    shown_available: false,
    reason: "no_known_rates",
    rates_by_column: [null, null, null],
    price_level: "nominal",
  };
  base.remainder = null;
  base.kpi.first_to_last = summaryChange("none", null, null, "unknown_vat_base");

  // Все колонки unknown, но первая остаётся first_column
  for (let i = 0; i < base.columns.length; i++) {
    const col = base.columns[i];
    col.vat_state = "unknown_vat_base";
    col.vat_rate_base = null;
    col.total = null;
    col.total_change = summaryChange("none", null, null, i === 0 ? "first_column" : "unknown_vat_base");
  }

  // Transform cells: null amounts, set unavailability reason, suppress changes
  // Preserved: state, row_count, rows_with_amount, rows_not_finite
  const unknownCell = (original: StageSummaryCell, isFirst: boolean): StageSummaryCell => ({
    state: original.state,
    amount: null,
    amount_unavailable_reason: "unknown_vat_base",
    additional_works_amount: null,
    rows: original.rows,
    change: summaryChange("none", null, null, isFirst ? "first_column" : "unknown_vat_base"),
  });

  // Строки: трансформировать все клетки, синхронизировать bargain/contribution
  // Порядок массива: rows[0] — статья «2» Котлован (без детей), rows[1] — «6» Фасадные (с ребёнком).
  for (let i = 0; i < base.rows[0].cells.length; i++) {
    base.rows[0].cells[i] = unknownCell(base.rows[0].cells[i], i === 0);
  }
  base.rows[0].bargain = summaryChange("none", null, null, "unknown_vat_base");
  base.rows[0].contribution = { value: null, direction: null, reason: "unknown_vat_base" };

  for (let i = 0; i < base.rows[1].cells.length; i++) {
    base.rows[1].cells[i] = unknownCell(base.rows[1].cells[i], i === 0);
  }
  base.rows[1].bargain = summaryChange("none", null, null, "unknown_vat_base");
  base.rows[1].contribution = { value: null, direction: null, reason: "unknown_vat_base" };

  for (let i = 0; i < base.rows[1].children[0].cells.length; i++) {
    base.rows[1].children[0].cells[i] = unknownCell(base.rows[1].children[0].cells[i], i === 0);
  }
  base.rows[1].children[0].bargain = summaryChange("none", null, null, "unknown_vat_base");
  base.rows[1].children[0].contribution = { value: null, direction: null, reason: "unknown_vat_base" };

  for (let i = 0; i < base.unallocated.cells.length; i++) {
    base.unallocated.cells[i] = unknownCell(base.unallocated.cells[i], i === 0);
  }
  // Unallocated bargain фиксирован по контракту (backend line 383)
  base.unallocated.bargain = summaryChange("none", null, null, "unallocated");
  base.unallocated.contribution = { value: null, direction: null, reason: "unknown_vat_base" };

  // «Итого» — производная от columns/rows/unallocated ВЫШЕ (`deriveTotalCells`,
  // §2.16): у `StageSummaryTotalCell` нет `state` вовсе, поэтому пересчёт
  // читает `column.total`/`vat_state`/`total_change`, уже приведённые к
  // «все базы неизвестны» циклом выше, а не трансформирует старый набор
  // ячеек через `unknownCell` (тот приём — для `StageSummaryCell`, у которого
  // есть `state` для сохранения).
  base.total.cells = deriveTotalCells(base.columns, base.rows, base.unallocated);

  return base;
}

/**
 * Фикстура свода со второй колонкой (stage 2) неизвестной.
 * Остальные как в sampleStageSummary.
 */
export function stageSummaryWithUnknownSecondColumn(): StageSummary {
  const base = JSON.parse(JSON.stringify(sampleStageSummary)) as StageSummary;

  // Вторая колонка unknown
  base.columns[1].vat_rate_base = null;
  base.columns[1].vat_state = "unknown_vat_base";
  base.columns[1].total = null;
  base.columns[1].total_change = summaryChange("none", null, null, "unknown_vat_base");

  // Колонка 1 (stage 2) неизвестна: трансформировать её ячейки
  const unknownCell = (original: StageSummaryCell): StageSummaryCell => ({
    state: original.state,
    amount: null,
    amount_unavailable_reason: "unknown_vat_base",
    additional_works_amount: null,
    rows: original.rows,
    change: summaryChange("none", null, null, "unknown_vat_base"),
  });

  // Только колонка 1 неизвестна: трансформировать её ячейки
  // Концы (0 и 2) остаются known, поэтому bargain/contribution НЕ подавляются
  // НО: unavailability пропагируется forward (backend line 319: reason or prev_reason)
  const propagatedChange = summaryChange("none", null, null, "unknown_vat_base");

  base.rows[0].cells[1] = unknownCell(base.rows[0].cells[1]);
  base.rows[0].cells[2] = {
    ...base.rows[0].cells[2],
    change: propagatedChange,
  };

  base.rows[1].cells[1] = unknownCell(base.rows[1].cells[1]);
  base.rows[1].cells[2] = {
    ...base.rows[1].cells[2],
    change: propagatedChange,
  };

  base.rows[1].children[0].cells[1] = unknownCell(base.rows[1].children[0].cells[1]);
  base.rows[1].children[0].cells[2] = {
    ...base.rows[1].children[0].cells[2],
    change: propagatedChange,
  };

  base.unallocated.cells[1] = unknownCell(base.unallocated.cells[1]);
  base.unallocated.cells[2] = {
    ...base.unallocated.cells[2],
    change: propagatedChange,
  };

  // total_change в колонках также должны отражать пропагацию
  base.columns[2].total_change = summaryChange("none", null, null, "unknown_vat_base");

  base.display.rates_by_column = ["20", null, "20"];

  // «Итого» — производная от columns/rows/unallocated ВЫШЕ (`deriveTotalCells`,
  // §2.16): колонка 2 уже несёт пропагированный `total_change` (reason
  // "unknown_vat_base") при известной сумме "90.00" — тот же приём, что и
  // ниже у построчных ячеек, но для «Итого» его не нужно повторять вручную
  // (`unknownCell`/`propagatedChange`): пересчёт читает готовые `column.total`/
  // `total_change` и получает то же самое автоматически.
  base.total.cells = deriveTotalCells(base.columns, base.rows, base.unallocated);

  return base;
}

// ---------------------------------------------------------------------------
//  Разложение статьи свода (спека 2026-08-30-position-drilldown-design.md
//  §2.11): третий уровень свода. Минимальная валидная фикстура, а не зеркало
//  какого-то реального узла sampleStageSummary — она нужна только тестам
//  транспорта (Task 8), а не сходимости с конкретной статьёй.
// ---------------------------------------------------------------------------

/**
 * Минимальный валидный ответ `GET .../stage-summary/{workCategoryId}` — две
 * колонки (offer 7001, stage 1 и offer 7002, stage 2), одна строка `position`,
 * сходящаяся с показанным итогом статьи в обеих колонках (§2.13).
 * `workCategoryId` по умолчанию 22 — под него же заведён MSW-хендлер.
 */
export function stagePositionsResponse(workCategoryId = 22): StagePositions {
  return {
    work_category: { id: workCategoryId, code: "6", title: "Фасадные работы" },
    columns: [
      { offer_id: 7001, estimate_id: 8001, round_id: 3001, stage_no: 1, label: null, held_on: null },
      { offer_id: 7002, estimate_id: 8002, round_id: 3002, stage_no: 2, label: null, held_on: null },
    ],
    display: { shown_available: true, reason: "single_rate", rates_by_column: ["20", "20"], price_level: "nominal" },
    rows: [
      {
        kind: "position",
        row_key: "position:491",
        catalog_position_id: 491,
        chapter_ref_raw: null,
        lot_key: null,
        title: "Подготовка из щебня",
        ambiguous: false,
        group_count: null,
        cells: [
          {
            state: "amount",
            amount: summaryMoney("60.00"),
            amount_unavailable_reason: null,
            quantity: "10",
            quantity_unit: "м²",
            quantity_changed: false,
            estimate_rows: 1,
            change: summaryChange("none", null, null, "first_column"),
          },
          {
            state: "amount",
            amount: summaryMoney("60.00"),
            amount_unavailable_reason: null,
            quantity: "10",
            quantity_unit: "м²",
            quantity_changed: false,
            estimate_rows: 1,
            change: summaryChange("none", "0.0", "flat", null),
          },
        ],
        bargain: summaryChange("none", "0.0", "flat", null),
        contribution: { value: summaryMoney("60.00"), direction: "flat", reason: null },
      },
    ],
    convergence: [
      { stage_no: 1, article_amount: summaryMoney("60.00"), shown_sum: summaryMoney("60.00"), converged: true, reason: null },
      { stage_no: 2, article_amount: summaryMoney("60.00"), shown_sum: summaryMoney("60.00"), converged: true, reason: null },
    ],
    reason: null,
  };
}

/**
 * Фикстура разложения статьи для Task 10 (`PositionDrilldown.tsx`) и Task 11
 * (`StageSummaryTable`, кнопка «Работы · N») — две колонки, четыре строки,
 * по одной каждого «именного» вида плюс оба свёрнутых:
 *
 * - `position` — со своим объёмом (§2.4) на первой колонке и `disappeared`
 *   на второй (§2.5, §6.3): работа была, в файле второго этапа её нет;
 * - `additional_works` — `chapter_ref_raw: "1.2"`, `lot_key: "lot_1"` (§2.7);
 * - `collapsed_appeared_disappeared` с `group_count: 3` (§2.3);
 * - `rest` с `group_count: 2` (§2.3) — несёт остаток, поэтому сумма строк
 *   сходится с `article_amount` в каждой колонке (§2.13), проверено
 *   `fixtures.test.ts`.
 *
 * Свёрнутые строки не несут ни процентов, ни «Торга» (§2.3): их
 * `cells[*].change.kind` — `"none"`, `bargain.kind` — `"none"`,
 * `contribution.value` — `null`.
 */
const stagePositionsRows: StagePositionsRow[] = [
  {
    kind: "position",
    row_key: "position:501",
    catalog_position_id: 501,
    chapter_ref_raw: null,
    lot_key: null,
    title: "Геотекстильное полотно 150 г/м²",
    ambiguous: false,
    group_count: null,
    cells: [
      {
        state: "amount",
        amount: summaryMoney("100.00"),
        amount_unavailable_reason: null,
        quantity: "10",
        quantity_unit: "м²",
        quantity_changed: false,
        estimate_rows: 1,
        change: summaryChange("none", null, null, "first_column"),
      },
      {
        state: "absent",
        amount: null,
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 0,
        change: summaryChange("disappeared", null, null, null),
      },
    ],
    bargain: summaryChange("disappeared", null, null, null),
    contribution: { value: summaryMoney("-100.00"), direction: "down", reason: null },
  },
  {
    kind: "additional_works",
    row_key: "additional_works:lot_1:1.2",
    catalog_position_id: null,
    chapter_ref_raw: "1.2",
    lot_key: "lot_1",
    title: "Подготовка основания под устройство гидроизоляции",
    ambiguous: false,
    group_count: null,
    cells: [
      {
        state: "amount",
        amount: summaryMoney("50.00"),
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 1,
        change: summaryChange("none", null, null, "first_column"),
      },
      {
        state: "amount",
        amount: summaryMoney("55.00"),
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 1,
        change: summaryChange("percent", "10.0", "up", null),
      },
    ],
    bargain: summaryChange("percent", "10.0", "up", null),
    contribution: { value: summaryMoney("5.00"), direction: "up", reason: null },
  },
  {
    kind: "collapsed_appeared_disappeared",
    row_key: "collapsed",
    catalog_position_id: null,
    chapter_ref_raw: null,
    lot_key: null,
    title: "",
    ambiguous: false,
    group_count: 3,
    cells: [
      {
        state: "amount",
        amount: summaryMoney("30.00"),
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 3,
        change: summaryChange("none", null, null, "first_column"),
      },
      {
        state: "amount",
        amount: summaryMoney("25.00"),
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 3,
        change: summaryChange("none", null, null, null),
      },
    ],
    bargain: summaryChange("none", null, null, null),
    contribution: { value: null, direction: null, reason: null },
  },
  {
    kind: "rest",
    row_key: "rest",
    catalog_position_id: null,
    chapter_ref_raw: null,
    lot_key: null,
    title: "",
    ambiguous: false,
    group_count: 2,
    cells: [
      {
        state: "amount",
        amount: summaryMoney("20.00"),
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 2,
        change: summaryChange("none", null, null, "first_column"),
      },
      {
        state: "amount",
        amount: summaryMoney("15.00"),
        amount_unavailable_reason: null,
        quantity: null,
        quantity_unit: null,
        quantity_changed: false,
        estimate_rows: 2,
        change: summaryChange("none", null, null, null),
      },
    ],
    bargain: summaryChange("none", null, null, null),
    contribution: { value: null, direction: null, reason: null },
  },
];

/**
 * Валидный ответ разложения статьи «6» на двух колонках (offer 7001 · этап 1,
 * offer 7002 · этап 2) — фикстура для Task 10 (`PositionDrilldown.test.tsx`)
 * и Task 11 (кнопка «Работы · N»); сходится с показанным итогом статьи в
 * КАЖДОЙ колонке (§2.13): 100+50+30+20 = 200.00 на первой, 0+55+25+15 = 95.00
 * на второй — инварианты в `fixtures.test.ts`.
 */
export const sampleStagePositions: StagePositions = {
  work_category: { id: 22, code: "3.1", title: "Земляные работы" },
  columns: [
    { offer_id: 7001, estimate_id: 8001, round_id: 3001, stage_no: 1, label: null, held_on: null },
    { offer_id: 7002, estimate_id: 8002, round_id: 3002, stage_no: 2, label: null, held_on: null },
  ],
  display: { shown_available: true, reason: "single_rate", rates_by_column: ["20", "20"], price_level: "nominal" },
  rows: stagePositionsRows,
  convergence: [
    { stage_no: 1, article_amount: summaryMoney("200.00"), shown_sum: summaryMoney("200.00"), converged: true, reason: null },
    { stage_no: 2, article_amount: summaryMoney("95.00"), shown_sum: summaryMoney("95.00"), converged: true, reason: null },
  ],
  reason: null,
};

// Категории в conflict/manual ниже — реальные тройки id/code/title из
// `sampleProjectPassport.category_options` (id 10/11/18 макета туда не входят:
// сервер строит `conflict.categories` и поля ручной записи из того же
// классификатора, что отдаётся клиенту как `category_options`, поэтому
// фикстура с неразрешимыми id описывала бы невозможный ответ).
export const sampleRoundUnallocated: RoundUnallocated = {
  round: { id: 3001, stage_no: 1, label: "Первичные предложения", held_on: "2026-06-01" },
  // Round 3001 в sampleTenderCard.cells несёт estimate_id только у package 501
  // (package 502 — offer_id/estimate_id null) — то есть радиус разноса это
  // одна offer-смета.
  offers_count: 1,
  sections: [
    { lot_key: "lot_1", position_key_in_proposal: "3", parent_key: null, depth: 0, number: "14", title: "SHELL & CORE", smr_article_raw: "—", rows: 3, state: "unassigned" },
    { lot_key: "lot_1", position_key_in_proposal: "4", parent_key: ["lot_1", "3"], depth: 1, number: "14.1", title: "Маячковый ряд", smr_article_raw: null, rows: 2, state: "unassigned" },
    { lot_key: "lot_1", position_key_in_proposal: "20", parent_key: null, depth: 0, number: "12", title: "Лифтовое оборудование", smr_article_raw: null, rows: 6, state: "partial", partial: { assigned: 1, total: 2, notes: ["код в файле нечитаем"] } },
    { lot_key: "lot_1", position_key_in_proposal: "30", parent_key: null, depth: 0, number: "11", title: "Слаботочные системы", smr_article_raw: null, rows: 4, state: "conflict", conflict: { categories: [{ id: 12, code: "08", title: "Слаботочные системы" }, { id: 11, code: "07", title: "Электромонтажные работы" }], notes: [null], audit_differs: false } },
    { lot_key: "lot_1", position_key_in_proposal: "40", parent_key: null, depth: 0, number: "16", title: "Пусконаладочные работы", smr_article_raw: null, rows: 3, state: "conflict", conflict: { categories: [{ id: 13, code: "09", title: "Благоустройство" }], notes: [null], audit_differs: true } },
  ],
  manual: [
    { lot_key: "lot_1", position_key_in_proposal: "50", number: "13", title: "Благоустройство территории", rows: 5, work_category_id: 13, category_code: "09", category_title: "Благоустройство", assigned_by_email: "analyst@mr-group.kz", assigned_at: "2026-08-29T10:00:00Z", note: "код в файле нечитаем" },
  ],
  diagnostics: [
    { code: "unresolved_chapter_ref", contractor_title: "ООО «АНТТЕК»", title: "c +6,650м до +16,500м", rows: 1 },
    { code: "unresolved_chapter_ref", contractor_title: "ООО «ЕНИГЮН КОНСТРАКШН»", title: "Дополнительные работы", rows: 1 },
  ],
  category_options: sampleProjectPassport.category_options,
};

// ---------------------------------------------------------------------------
//  «Против нашей цены» (спека 4а §2.12). Форма — как у ответов бэкенда;
//  названия обезличены, числа выдуманы.
// ---------------------------------------------------------------------------

export const OUR_PRICE_TENDER_ID = 300;
export const OUR_PRICE_ROUND_ID = 31;
export const OUR_PRICE_OFFER_ID = 7001;
export const OUR_PRICE_LINE_ID = 5001;

/** Ряд ИПЦ фикстур приведения. */
export const OUR_PRICE_SERIES_ID = 3;

const pair = (net: string, shown: string | null): MoneyPair => ({ net, shown });

function ourPriceInflation(): OurPriceInflation {
  return {
    series_id: OUR_PRICE_SERIES_ID,
    series_name: "Ряд А",
    series_note: null,
    series_updated_at: null,
    target_month: "2026-03",
    has_forecast: false,
    used_years: [],
    sentence: "Цены приведены к марту 2026 по ряду «Ряд А».",
  };
}

function ourPriceProgress(inProgress: number): OurPriceProgress {
  return { lines_total: 10, in_progress: inProgress, waiting_admin: 0 };
}

function ourPriceTotals(): OurPriceTotals {
  return {
    over_lowest: pair("120000.00", "146400.00"),
    over_freshest: pair("90000.00", "109800.00"),
    comparable_lines: 6,
    freshest_lines: 6,
    below: pair("-30000.00", "-36600.00"),
    below_lines: 2,
    unit_mismatch_lines: 1,
    unit_mismatch_amount: pair("5000.00", "6100.00"),
    not_comparable: {
      total: pair("8000.00", "9760.00"),
      by_state: {
        no_history: {
          lines: 2,
          amount: pair("8000.00", "9760.00"),
          by_reason: { no_family: { lines: 2, amount: pair("8000.00", "9760.00") } },
        },
      },
    },
    comparable_amount: pair("100000.00", "122000.00"),
    kp_total: pair("113000.00", "137860.00"),
    outside_lines: pair("0.00", "0.00"),
  };
}

const OUR_PRICE_FORK: OurPriceFork = {
  min: pair("90000", "109800"),
  max: pair("130000", "158600"),
};

function ourPriceCell(perSqm: MoneyPair | null): OurPriceCell {
  return {
    per_sqm: perSqm,
    whole: perSqm === null ? null : pair("500000.00", "610000.00"),
    amount: perSqm === null ? null : pair("550000000.00", "671000000.00"),
    whole_pct: perSqm === null ? null : "22.2",
    unit_mismatch_lines: 0,
    ours_class_per_sqm: perSqm === null ? null : OUR_PRICE_FORK,
  };
}

/**
 * Пара «нетто → в ставке» для фикстуры единой ставки: в тесте `shown` считается обычным числом, сервер
 * считает точно (деньги клиента — только выбор поля пары). Без ставки — `shown` по умолчанию (ставка КП).
 */
function pairAt(net: string, shownByDefault: string, singleRate: string | null): MoneyPair {
  if (singleRate === null) return pair(net, shownByDefault);
  const shown = (Math.round(Number(net) * (100 + Number(singleRate))) / 100).toString();
  return pair(net, shown);
}

/**
 * Ответ экрана этапа: три участника (КП с базой, КП без сметы, КП с неизвестной базой).
 * `singleRate` — единая ставка запроса (эхо `vat_options.single_rate` как пришла): цифры участника с
 * базой, вилка и история отвечают в ней. `rates` — варианты «Единой ставки» этапа (по умолчанию база
 * участника А); `targetMonth` — месяц этапа.
 */
export function ourPriceRoundFixture(
  opts: {
    inProgress?: number;
    withInflation?: boolean;
    stageNo?: number;
    singleRate?: string | null;
    rates?: string[];
    targetMonth?: string | null;
  } = {}
): OurPriceRound {
  const singleRate = opts.singleRate ?? null;
  const rates = opts.rates ?? ["22.00"];
  const perSqmA = pairAt("110000", "134200", singleRate);
  const fork: OurPriceFork = {
    min: pairAt("90000", "109800", singleRate),
    max: pairAt("130000", "158600", singleRate),
  };
  const cell = (perSqm: MoneyPair | null): OurPriceCell => ({
    per_sqm: perSqm,
    whole: perSqm === null ? null : pairAt("500000.00", "610000.00", singleRate),
    amount: perSqm === null ? null : pairAt("550000000.00", "671000000.00", singleRate),
    whole_pct: perSqm === null ? null : "22.2",
    unit_mismatch_lines: 0,
    ours_class_per_sqm: perSqm === null ? null : fork,
  });
  const forkWhole: OurPriceFork = {
    min: pairAt("450000000.00", "549000000.00", singleRate),
    max: pairAt("650000000.00", "793000000.00", singleRate),
  };
  const cells = [
    { offer_id: 7001, ...cell(perSqmA) },
    { offer_id: 7002, ...cell(null) },
    { offer_id: 7003, ...cell(null) },
  ];
  return {
    tender_work_type: null,
    available_work_types: [],
    tender: {
      id: OUR_PRICE_TENDER_ID,
      title: "Тендер Т",
      object: { id: 21, title: "Объект Т", area_total_sp: "5000" },
      rate_class: { id: 2, title: "Класс 2" },
    },
    round: {
      id: OUR_PRICE_ROUND_ID,
      stage_no: opts.stageNo ?? 3,
      label: null,
      held_on: "2026-03-10",
      target_month: opts.targetMonth === undefined ? "2026-03" : opts.targetMonth,
    },
    progress: ourPriceProgress(opts.inProgress ?? 0),
    vat_options: { rates, preselected: rates.length === 0 ? null : rates[rates.length - 1], single_rate: singleRate },
    history: {
      contracts: [
        {
          id: 101,
          number: "Договор 1",
          object_title: "Объект Ж",
          year: 2025,
          rate_class: { id: 2, title: "Класс 2" },
          contractor_id: 401,
          area: "4000",
        },
      ],
      shown_rate: singleRate,
      per_sqm: [{ contract_id: 101, net: "100000", shown: singleRate === null ? null : pairAt("100000", "", singleRate).shown }],
    },
    ...(opts.withInflation ? { inflation: ourPriceInflation() } : {}),
    ours_class: {
      per_sqm: pairAt("100000", "122000", singleRate),
      whole: pairAt("500000000.00", "610000000.00", singleRate),
      contracts: 1,
    },
    participants: [
      {
        offer_id: 7001,
        no: 1,
        rank: 1,
        estimate_id: 9001,
        contractor: { id: 401, title: "Подрядчик А" },
        vat_rate: "22",
        state: "ok",
        per_sqm: perSqmA,
        per_sqm_reason: null,
        class_median_pct: "10.0",
        class_median_per_sqm: pairAt("100000", "122000", singleRate),
        class_median_whole: pairAt("500000000.00", "610000000.00", singleRate),
        to_class_median: pairAt("50000000.00", "61000000.00", singleRate),
        ours_with_contractor: 1,
        sent_files_count: 0,
        totals: ourPriceTotals(),
      },
      {
        offer_id: 7002,
        no: 2,
        rank: null,
        estimate_id: null,
        contractor: { id: 402, title: "Подрядчик Б" },
        vat_rate: null,
        state: "no_estimate",
        per_sqm: null,
        per_sqm_reason: null,
        class_median_pct: null,
        class_median_per_sqm: null,
        class_median_whole: null,
        to_class_median: null,
        ours_with_contractor: 0,
        sent_files_count: 0,
        totals: null,
      },
      {
        offer_id: 7003,
        no: 3,
        rank: null,
        estimate_id: 9003,
        contractor: { id: 403, title: "Подрядчик В" },
        vat_rate: null,
        state: "unknown_vat_base",
        per_sqm: null,
        per_sqm_reason: "unknown_vat_base",
        class_median_pct: null,
        class_median_per_sqm: null,
        class_median_whole: null,
        to_class_median: null,
        ours_with_contractor: 0,
        sent_files_count: 0,
        totals: null,
      },
    ],
    articles: [
      {
        work_category_id: 11,
        code: "01",
        title: "Статья 1",
        sort_order: 1,
        ours_class_per_sqm: fork,
        ours_class_whole: forkWhole,
        cells,
      },
    ],
    total: {
      work_category_id: null,
      code: null,
      title: "Итого на м² объекта",
      sort_order: null,
      ours_class_per_sqm: fork,
      ours_class_whole: forkWhole,
      cells,
    },
  };
}

/** Вывод по объёмам: по умолчанию «дороже» на 20 %, сравнено 80 %. */
export function volumeVerdictFixture(overrides: Partial<VolumeVerdict> = {}): VolumeVerdict {
  return {
    status: "ok",
    amount: pair("150000000.00", "183000000.00"),
    ours: pair("125000000.00", "152500000.00"),
    difference: pair("25000000.00", "30500000.00"),
    negative: pair("0", "0"),
    pct: "20.0",
    coverage_pct: "80.0",
    single_contract_pct: "0.0",
    ...overrides,
  };
}

export function volumePartFixture(overrides: Partial<VolumePart> = {}): VolumePart {
  return {
    kind_id: 1,
    title: "Стена в грунте",
    lines: 2,
    contracts: 1,
    amount: pair("100000000.00", "122000000.00"),
    ours: pair("80000000.00", "97600000.00"),
    difference: pair("20000000.00", "24400000.00"),
    pct: "25.0",
    coverage_pct: "100.0",
    ...overrides,
  };
}

/** Разбор участника тендера с оценкой по объёмам: вывод у участника, статьи и «Итого», класса нет. */
export function ourPriceVolumeOfferFixture(overrides: Partial<VolumeVerdict> = {}): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const verdict = volumeVerdictFixture(overrides);
  const cell = { whole: null, whole_pct: null, ours_class_per_sqm: null, volume_verdict: verdict };
  return {
    ...base,
    tender: { ...base.tender, price_basis: "volume" },
    history: { ...base.history, per_sqm: [] },
    participants: [
      {
        ...base.participants[0],
        class_median_pct: null,
        class_median_per_sqm: null,
        class_median_whole: null,
        to_class_median: null,
        totals: { ...(base.participants[0].totals as OurPriceTotals), kp_total: pair("190000000.00", "231800000.00") },
        volume_verdict: verdict,
        volume_parts: [
          volumePartFixture(),
          volumePartFixture({
            kind_id: null,
            title: "Остальные работы",
            lines: 3,
            contracts: null,
            amount: pair("50000000.00", "61000000.00"),
            ours: pair("45000000.00", "54900000.00"),
            difference: pair("5000000.00", "6100000.00"),
            pct: "11.1",
            coverage_pct: "62.5",
          }),
        ],
      },
    ],
    articles: base.articles.map((article) => ({ ...article, ...cell, ours_class_median: null, ours_class_contracts: null, ours_class_median_pct: null })),
    total: { ...base.total, ...cell },
  };
}

/** Этап тендера с оценкой по объёмам: участник 7001 посчитан, остальные — без вывода. */
export function ourPriceVolumeRoundFixture(overrides: Partial<VolumeVerdict> = {}): OurPriceRound {
  const base = ourPriceRoundFixture();
  const verdict = volumeVerdictFixture(overrides);
  const cells = (list: OurPriceRound["total"]["cells"]) =>
    list.map((cell) => ({
      ...cell,
      whole: null,
      ours_class_per_sqm: null,
      volume_verdict: cell.offer_id === 7001 ? verdict : null,
    }));
  return {
    ...base,
    tender: { ...base.tender, price_basis: "volume" },
    history: { ...base.history, per_sqm: [] },
    participants: base.participants.map((p) => ({
      ...p,
      class_median_pct: null,
      class_median_per_sqm: null,
      volume_verdict: p.offer_id === 7001 ? verdict : null,
    })),
    articles: base.articles.map((a) => ({ ...a, ours_class_per_sqm: null, cells: cells(a.cells) })),
    total: { ...base.total, ours_class_per_sqm: null, cells: cells(base.total.cells) },
  };
}

/** Корень сметы участника: первый шаг пути каждой строки, в дереве не показывается. */
const OUR_PRICE_ESTIMATE_ROOT: OurPriceChapterStep = { chapter_item_id: 6000, title: "Смета КП", number: null };

/** Итог узла по форме сервера: суммы округлены до копеек, база НДС известна. */
export function nodeTotalsFixture(
  lines: number,
  noPrice: number,
  kpTotal: MoneyPair | null = pair("1000000.00", "1220000.00")
): OurPriceNodeTotals {
  return { lines, no_price: noPrice, kp_total: kpTotal };
}

/** Параметр строки: по умолчанию главный, из наименования, «должен совпасть». */
export function ourPriceParamFixture(overrides: Partial<LineParam> = {}): LineParam {
  return {
    parameter_id: 100,
    name: "Параметр 1",
    role: "main",
    value: "значение 1",
    off_list: null,
    composite: false,
    source: "name",
    refreshing: false,
    catalog_value: null,
    match: "required",
    nearest: null,
    releasable: false,
    ...overrides,
  };
}

/** Правило «похоже на комплект» (контракт спеки комплектов §7 п. 1): по умолчанию комплект, ставка есть. */
export function lumpFixture(overrides: Partial<LumpView> = {}): LumpView {
  return {
    rule: true,
    is_lump: true,
    measure: true,
    unit_price: pair("69259002.83", "84495983.45"),
    typical: pair("4077.00", "4974.00"),
    typical_lines: 5,
    ratio: "16989.1234",
    threshold: "50",
    family: "Монтаж воздуховодов вентиляции",
    unit: "м2",
    override: null,
    ...overrides,
  };
}

/** Строка-комплект: состояние `lump_sum`, без цели и разницы. */
export function lumpLineFixture(overrides: Partial<OurPriceLine> = {}, lump: Partial<LumpView> = {}): OurPriceLine {
  return ourPriceLineFixture({
    state: "lump_sum",
    rung: null,
    rungs: [],
    lowest: null,
    range: null,
    to_lowest: null,
    over_lowest: null,
    position: null,
    target_kind: null,
    file_ours: null,
    lump: lumpFixture(lump),
    ...overrides,
  });
}

/** Строка разбора: по умолчанию сопоставимая работа на автоматической ступени. */
export function ourPriceLineFixture(overrides: Partial<OurPriceLine> = {}): OurPriceLine {
  return {
    position_item_id: OUR_PRICE_LINE_ID,
    context_id: 501,
    unit_id: 3,
    article_id: 11,
    category_id: 11,
    chapter_path: [OUR_PRICE_ESTIMATE_ROOT],
    title: "Работа 1",
    unit: "м2",
    quantity: "100",
    section_ref: "1.1",
    family: "Семья 1",
    family_id: null,
    breakdown_family: null,
    variant_id: null,
    variant_label: "Семья 1 · Вариант 1",
    // Ступень семьи `v` (ниже): правила подбора описывают фактический подбор, главные - `required`.
    params_basis: "rung",
    params: [
      ourPriceParamFixture({ parameter_id: 11, name: "Тип конструкции", value: "стены" }),
      ourPriceParamFixture({ parameter_id: 12, name: "Марка по водонепроницаемости", value: "W6" }),
      ourPriceParamFixture({ parameter_id: 13, name: "Цвет", role: "secondary", value: "серый", match: "ignored" }),
    ],
    state: "comparable",
    waiting_admin: false,
    suggestion_queue: null,
    kind: "work",
    kp: { unit_price: pair("1200", "1464"), total: pair("120000.00", "146400.00") },
    // Ступень семьи 4а (как у системы): ручная ступень и лестница живут на ней. Строка-работа
    // лестницы аналогов - `workLineFixture`: у неё `rung = null`, `rungs = []`, `work_rung` и аналоги.
    work_rung: null,
    rung: { level: "v", scope: "cls", auto: true, threshold_met: true },
    rungs: [
      { level: "v", scope: "cls", contracts: 3, selectable: true },
      { level: "v", scope: "all", contracts: 5, selectable: true },
      { level: "f", scope: "cls", contracts: 4, selectable: true },
      { level: "f", scope: "all", contracts: 6, selectable: false },
    ],
    zone: null,
    section_chain_id: null,
    range: { min: pair("900", "1098"), max: pair("1300", "1586"), median: pair("1100", "1342") },
    lowest: { value: pair("1000", "1220"), analog_id: null, contract_id: null, from_all_classes: false },
    freshest: null,
    contractor: null,
    position: "in",
    to_lowest: pair("20000.00", "24400.00"),
    to_freshest: null,
    to_lowest_unit: pair("200", "244"),
    to_lowest_pct: "20.0",
    to_freshest_unit: null,
    to_contractor: null,
    to_contractor_unit: null,
    over_lowest: pair("20000.00", "24400.00"),
    over_freshest: null,
    below: null,
    analogs_count: 0,
    contracts_count: 0,
    no_history_reason: null,
    composite_parameter: null,
    group: null,
    unit_mismatch: null,
    target_kind: "lowest",
    choice: null,
    agreed: null,
    // Решение в ставке КП: без явного значения повторяет `agreed` (ставка показа равна ставке КП).
    export_agreed:
      overrides.agreed === undefined || overrides.agreed === null
        ? null
        : { net: overrides.agreed.net, shown: overrides.agreed.shown },
    comment_kind: null,
    manual_rung: null,
    file_ours: pair("1000", "1220"),
    lump: null,
    ...overrides,
  };
}

/** Разбор участника 7001; `inProgress` — число строк, которые каталог ещё разбирает. */
export function ourPriceOfferFixture(
  opts: {
    inProgress?: number;
    withInflation?: boolean;
    lineState?: OurPriceLineState;
    singleRate?: string | null;
    rates?: string[];
    targetMonth?: string | null;
  } = {}
): OurPriceOffer {
  const round = ourPriceRoundFixture({
    inProgress: opts.inProgress,
    withInflation: opts.withInflation,
    singleRate: opts.singleRate,
    rates: opts.rates,
    targetMonth: opts.targetMonth,
  });
  const first = round.articles[0].cells[0];
  const cell: OurPriceCell = {
    per_sqm: first.per_sqm,
    whole: first.whole,
    amount: first.amount,
    whole_pct: first.whole_pct,
    unit_mismatch_lines: first.unit_mismatch_lines,
    ours_class_per_sqm: first.ours_class_per_sqm,
  };
  return {
    tender: round.tender,
    round: round.round,
    progress: round.progress,
    vat_options: round.vat_options,
    history: round.history,
    tender_work_type: round.tender_work_type,
    available_work_types: round.available_work_types,
    ...(round.inflation ? { inflation: round.inflation } : {}),
    participants: [round.participants[0]],
    round_offers: round.participants.map((participant) => ({
      offer_id: participant.offer_id,
      no: participant.no,
      rank: participant.rank,
      contractor: participant.contractor,
      state: participant.state,
      vat_rate: participant.vat_rate,
      kp_total: participant.totals?.kp_total ?? null,
    })),
    articles: [
      {
        work_category_id: 11,
        code: "01",
        title: "Статья 1",
        sort_order: 1,
        ...cell,
        lines_totals: ourPriceTotals(),
      },
    ],
    total: {
      work_category_id: null,
      code: null,
      title: "Итого на м² объекта",
      sort_order: null,
      ...cell,
    },
    categories: [{ id: 11, parent_id: null, code: "01", title: "Статья 1", sort_order: 1 }],
    node_totals: {
      categories: { "11": nodeTotalsFixture(1, opts.lineState === "no_price" ? 1 : 0) },
      chapters: { "11": { "6000": nodeTotalsFixture(1, opts.lineState === "no_price" ? 1 : 0) } },
    },
    lines: [ourPriceLineFixture({ state: opts.lineState ?? "comparable" })],
  };
}

const step = (chapter_item_id: number, title: string): OurPriceChapterStep => ({
  chapter_item_id,
  title,
  number: null,
});

/**
 * Разбор с деревом статей во всю глубину (форма ответа сервера): корень 11 → 21 → листья 31 и 32,
 * корень 12 (лист), «Нераспределённое» (ключ `"null"`). Разделы сметы: «1 Этап ЖК» и «2 Этап БЦ»
 * в статье 31, раздел-повтор названия статьи («Фундаментная плита:») и раздел-повтор с вложенным
 * разделом; строки 2, 5 и 9 без цены.
 */
export function ourPriceTreeOfferFixture(): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const cell = ourPriceCell(base.participants[0].per_sqm);
  const root = OUR_PRICE_ESTIMATE_ROOT;
  const stageA = step(6001, "1 Этап ЖК");
  const stageB = step(6011, "2 Этап БЦ");
  const lines: OurPriceLine[] = [
    ourPriceLineFixture({
      position_item_id: 1,
      title: "Плита корпусов 1,6",
      category_id: 31,
      article_id: 11,
      chapter_path: [root, stageA, step(6002, "Ж/Б конструкции подземной части")],
    }),
    ourPriceLineFixture({
      position_item_id: 2,
      title: "Плита корпуса 8",
      state: "no_price",
      category_id: 31,
      article_id: 11,
      chapter_path: [root, stageA, step(6002, "Ж/Б конструкции подземной части")],
    }),
    ourPriceLineFixture({
      position_item_id: 3,
      title: "Плита корпусов 2-5",
      category_id: 31,
      article_id: 11,
      chapter_path: [root, stageB, step(6012, "Ж/Б конструкции подземной части")],
    }),
    ourPriceLineFixture({
      position_item_id: 4,
      title: "Плита парковки",
      category_id: 31,
      article_id: 11,
      chapter_path: [root, step(6020, "Фундаментная плита:")],
    }),
    ourPriceLineFixture({
      position_item_id: 5,
      title: "Плита перекрытия",
      state: "no_price",
      category_id: 32,
      article_id: 11,
      chapter_path: [root, stageA, step(6030, "Монолитные плиты")],
    }),
    ourPriceLineFixture({
      position_item_id: 6,
      title: "Штукатурка стен",
      category_id: 12,
      article_id: 12,
      chapter_path: [root, step(6040, "Отделка")],
    }),
    ourPriceLineFixture({
      position_item_id: 7,
      title: "Прочая работа",
      category_id: null,
      article_id: null,
      chapter_path: [root, step(6050, "Прочее")],
    }),
    ourPriceLineFixture({
      position_item_id: 8,
      title: "Опалубка плиты",
      category_id: 31,
      article_id: 11,
      chapter_path: [root, step(6021, "ФУНДАМЕНТНАЯ  плита"), step(6022, "Опалубка")],
    }),
    ourPriceLineFixture({
      position_item_id: 9,
      title: "Армирование",
      state: "no_price",
      category_id: 31,
      article_id: 11,
      chapter_path: [root, step(6021, "ФУНДАМЕНТНАЯ  плита"), step(6022, "Опалубка")],
    }),
  ];
  const categories: OurPriceCategory[] = [
    { id: 11, parent_id: null, code: "04", title: "Конструктивные решения", sort_order: 1 },
    { id: 12, parent_id: null, code: "05", title: "Отделка", sort_order: 2 },
    { id: 21, parent_id: 11, code: "4.1", title: "Подземная часть", sort_order: 1 },
    { id: 31, parent_id: 21, code: "4.1.1", title: "Фундаментная плита", sort_order: 1 },
    { id: 32, parent_id: 21, code: "4.1.2", title: "Горизонтальные конструкции", sort_order: 2 },
  ];
  const totals = (lines: number, noPrice: number, net: string, shown: string) =>
    nodeTotalsFixture(lines, noPrice, pair(net, shown));
  return {
    ...base,
    articles: [
      {
        work_category_id: 11,
        code: "04",
        title: "Конструктивные решения",
        sort_order: 1,
        ...cell,
        lines_totals: ourPriceTotals(),
      },
      {
        work_category_id: 12,
        code: "05",
        title: "Отделка",
        sort_order: 2,
        ...cell,
        lines_totals: ourPriceTotals(),
      },
      {
        work_category_id: null,
        code: null,
        title: "Нераспределённое",
        sort_order: null,
        ...cell,
        lines_totals: ourPriceTotals(),
      },
    ],
    categories,
    node_totals: {
      categories: {
        "11": totals(7, 3, "4667321049.37", "5694131880.23"),
        "12": totals(1, 0, "98765.40", "120493.79"),
        "21": totals(7, 3, "4667321049.37", "5694131880.23"),
        "31": totals(6, 2, "858354549.01", "1047192549.79"),
        "32": totals(1, 1, "0.00", "0.00"),
        // Python `None` в ключе словаря уходит в JSON строкой "null".
        "null": totals(1, 0, "12233054.50", "14924326.49"),
      },
      // Раздел - в разрезе статьи строки: «1 Этап ЖК» (6001) стоит и в статье 31, и в статье 32,
      // итоги у него в каждой свои.
      chapters: {
        "31": {
          "6000": totals(6, 2, "858354549.01", "1047192549.79"),
          "6001": totals(2, 1, "626723621.40", "764602817.10"),
          "6002": totals(2, 1, "600000000.10", "732000000.12"),
          "6011": totals(1, 0, "231630928.00", "282589732.16"),
          "6012": totals(1, 0, "231630928.00", "282589732.16"),
          "6020": totals(1, 0, "5000.00", "6100.00"),
          "6021": totals(2, 1, "7000.00", "8540.00"),
          "6022": totals(2, 1, "7000.00", "8540.00"),
        },
        "32": {
          "6000": totals(1, 1, "0.00", "0.00"),
          "6001": totals(1, 1, "0.00", "0.00"),
          "6030": totals(1, 1, "0.00", "0.00"),
        },
        "12": {
          "6000": totals(1, 0, "98765.40", "120493.79"),
          "6040": totals(1, 0, "98765.40", "120493.79"),
        },
        "null": {
          "6000": totals(1, 0, "12233054.50", "14924326.49"),
          "6050": totals(1, 0, "12233054.50", "14924326.49"),
        },
      },
    },
    lines,
  };
}

/* Разделы нулевого цикла: форма строк `section_rows` ответа разбора, данные вымышленные. */

/** Итоги по строкам раздела или остатка: по умолчанию разницы нет ни в какую сторону. */
export function sectionTotalsFixture(overrides: Partial<OurPriceTotals> = {}): OurPriceTotals {
  return {
    over_lowest: pair("0.00", "0.00"),
    over_freshest: pair("0.00", "0.00"),
    comparable_lines: 0,
    freshest_lines: 0,
    below: pair("0.00", "0.00"),
    below_lines: 0,
    unit_mismatch_lines: 0,
    unit_mismatch_amount: pair("0.00", "0.00"),
    not_comparable: { total: pair("0.00", "0.00"), by_state: {} },
    comparable_amount: pair("0.00", "0.00"),
    kp_total: null,
    outside_lines: null,
    compared_sections: 0,
    compared_section_lines: 0,
    ...overrides,
  };
}

export function sectionHistoryFixture(
  overrides: Partial<SectionHistoryView> = {},
  contracts = 2
): SectionHistoryView {
  return {
    scope: "class",
    contracts: Array.from({ length: contracts }, (_, i) => ({
      contract_id: 101 + i,
      number: `Договор ${i + 1}`,
      object_title: `Объект ${i + 1}`,
      year: 2025,
      rate_class: { id: 2, title: "Класс 2" },
      contractor_id: 401,
      contractor_title: "Подрядчик А",
      rate: pair("28000", "34160"),
      volume: "4000",
    })),
    min: pair("28000", "34160"),
    max: pair("30000", "36600"),
    median: pair("29000", "35380"),
    objects: contracts,
    ...overrides,
  };
}

const sectionSide = (net: string, shown: string, share: string) => ({ amount: pair(net, shown), share });

export function sectionPartFixture(overrides: Partial<SectionPartView> = {}): SectionPartView {
  return {
    family_id: 1,
    title: "Траншея",
    volume: "2910",
    unit_code: "M3",
    volume_reason: null,
    unit_price: pair("25600", "31232"),
    missing: false,
    missing_titles: [],
    kp: sectionSide("74500000.00", "90890000.00", "49.0"),
    peers: sectionSide("70000000.00", "85400000.00", "47.0"),
    contracts: sectionSide("60000000.00", "73200000.00", "52.0"),
    ...overrides,
  };
}

/** Раздел своего вида: по умолчанию сравнён, объём подтверждён сверкой. */
export function sectionKindFixture(overrides: Partial<SectionKindView> = {}): SectionKindView {
  return {
    key: "kind:1",
    type: "kind",
    root_id: 11,
    work_category_id: 21,
    code: "2.4",
    title: "Стена в грунте",
    net_total: pair("151320000.00", "184610400.00"),
    lines_totals: sectionTotalsFixture({
      over_lowest: pair("15520000.00", "18934400.00"),
      compared_sections: 1,
      compared_section_lines: 2,
    }),
    line_ids: [1, 2],
    kind_id: 1,
    unit_label: "м² стены",
    volume: "4850.000000",
    volume_state: "confirmed",
    volume_reasons: [],
    model_volume: "4850",
    check_volume: "4850",
    basis: [
      {
        position_item_id: 2,
        title: "Бетонирование стены в грунте",
        unit_code: "M3",
        volume: "2910",
        thickness_mm: 600,
        thickness_from: "chapter",
      },
    ],
    price_state: "ok",
    price_place: null,
    unpriced: [],
    unit_price: pair("31200", "38064"),
    compared: true,
    reason: null,
    history: sectionHistoryFixture(),
    median_pct: "7.6",
    over_lowest: pair("15520000.00", "18934400.00"),
    over_freshest: pair("0.00", "0.00"),
    below: null,
    peers_median_volume: "4790",
    with_excluded_unit_price: null,
    excluded: null,
    parts: [
      sectionPartFixture(),
      sectionPartFixture({
        family_id: 2,
        title: "Бетон стены",
        kp: sectionSide("44230000.00", "53960600.00", "51.0"),
        peers: sectionSide("44000000.00", "53680000.00", "53.0"),
        contracts: sectionSide("40000000.00", "48800000.00", "48.0"),
      }),
    ],
    ...overrides,
  };
}

export function sectionRestFixture(overrides: Partial<SectionRowView> = {}): SectionRowView {
  return {
    key: "rest:21",
    type: "rest",
    root_id: 11,
    work_category_id: 21,
    code: "2.4",
    title: "Остальное статьи",
    net_total: pair("3000000.00", "3660000.00"),
    lines_totals: sectionTotalsFixture({
      over_lowest: pair("20000.00", "24400.00"),
      comparable_lines: 1,
      comparable_amount: pair("120000.00", "146400.00"),
    }),
    line_ids: [3],
    ...overrides,
  } as SectionRowView;
}

export function sectionArticleFixture(overrides: Partial<SectionArticleView> = {}): SectionArticleView {
  return {
    key: "article:22",
    type: "article",
    root_id: 11,
    work_category_id: 22,
    code: "2.1",
    title: "Свайное основание",
    net_total: pair("118400000.00", "144448000.00"),
    lines_totals: sectionTotalsFixture(),
    line_ids: [4],
    request_status: null,
    request_id: null,
    ...overrides,
  };
}

/**
 * Разбор участника с видами разделов: корень 11 → статья вида 21 (строки 1 и 2 — сравнённый раздел,
 * строка 3 — остаток) и статья без вида 22 (строка 4); корень 12 без разделов (строка 5).
 */
export function ourPriceSectionOfferFixture(
  rows: SectionRowView[] = [sectionKindFixture(), sectionRestFixture(), sectionArticleFixture()],
  requests: SectionRequests = { waiting: 0, held: 0, failed: 0, worker_on: true }
): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const cell = ourPriceCell(base.participants[0].per_sqm);
  const line = (id: number, category: number, article: number, title: string, compared: boolean | null) =>
    ourPriceLineFixture({
      position_item_id: id,
      title,
      category_id: category,
      article_id: article,
      section: compared === null ? null : { kind_id: 1, compared },
    });
  const compared = rows.some((row) => row.type === "kind" && row.compared);
  const totals = (count: number) => nodeTotalsFixture(count, 0);
  const median = {
    ours_class_median: pair("100000", "122000"),
    ours_class_contracts: 3,
    ours_class_median_pct: "10.0",
  };
  return {
    ...base,
    articles: [
      {
        work_category_id: 11,
        code: "2",
        title: "Котлован",
        sort_order: 1,
        ...cell,
        ...median,
        lines_totals: sectionTotalsFixture({
          over_lowest: pair("15540000.00", "18958800.00"),
          compared_sections: 1,
          compared_section_lines: 2,
        }),
      },
      {
        work_category_id: 12,
        code: "3",
        title: "Отделка",
        sort_order: 2,
        ...cell,
        ...median,
        lines_totals: sectionTotalsFixture(),
      },
    ],
    total: { ...base.total, ...median },
    categories: [
      { id: 11, parent_id: null, code: "2", title: "Котлован", sort_order: 1 },
      { id: 12, parent_id: null, code: "3", title: "Отделка", sort_order: 2 },
      { id: 21, parent_id: 11, code: "2.4", title: "Ограждение котлована", sort_order: 1 },
      { id: 22, parent_id: 11, code: "2.1", title: "Свайное основание", sort_order: 2 },
    ],
    node_totals: {
      categories: { "11": totals(4), "12": totals(1), "21": totals(3), "22": totals(1) },
      chapters: {
        "21": { "6000": totals(3), "6100": totals(3), "6101": totals(1) },
        "22": { "6000": totals(1) },
        "12": { "6000": totals(1) },
      },
    },
    lines: [
      line(1, 21, 11, "Разработка траншеи", compared),
      line(2, 21, 11, "Бетонирование стены в грунте", compared),
      line(3, 21, 11, "Обвязочная балка", null),
      line(4, 22, 11, "Устройство свай", null),
      line(5, 12, 12, "Штукатурка стен", null),
    ].map((item) => {
      if (item.category_id !== 21) return item;
      const chapter_path = [OUR_PRICE_ESTIMATE_ROOT, step(6100, "Стена 600 мм")];
      // Первая строка — ещё и в своём разделе сметы: он целиком внутри раздела вида.
      if (item.position_item_id === 1) chapter_path.push(step(6101, "Траншея"));
      return { ...item, chapter_path };
    }),
    section_rows: rows,
    section_requests: requests,
  };
}

/* Разделы «сумма строк» (железобетон генподряда): данные вымышленные. */

/** Итоги по строкам раздела: у тендера только с такими видами счётчиков разделов нет. */
function rowsTotals(overrides: Partial<OurPriceTotals> = {}): OurPriceTotals {
  const totals = sectionTotalsFixture(overrides);
  delete totals.compared_sections;
  delete totals.compared_section_lines;
  return totals;
}

/** Раздел «сумма строк»: по умолчанию сравнён, объём — сумма объёмов строк. */
export function rowsSectionFixture(overrides: Partial<SectionKindView> = {}): SectionKindView {
  return sectionKindFixture({
    key: "kind:7",
    root_id: 4,
    work_category_id: 41,
    code: "4.1",
    title: "Подземная часть",
    net_total: pair("799280000.00", "959136000.00"),
    lines_totals: rowsTotals({
      over_lowest: pair("9800000.00", "11760000.00"),
      comparable_lines: 1,
      comparable_amount: pair("150000000.00", "180000000.00"),
      below: pair("-4200000.00", "-5040000.00"),
      below_lines: 1,
      not_comparable: { total: pair("640100000.00", "768120000.00"), by_state: { no_history: { lines: 1, amount: pair("640100000.00", "768120000.00") } } },
    }),
    line_ids: [1, 2],
    kind_id: 7,
    unit_label: "м³ бетона",
    volume: "19400",
    volume_state: "confirmed",
    volume_reasons: [],
    model_volume: null,
    check_volume: "19400",
    basis: [],
    unit_price: pair("41200", "49440"),
    history: sectionHistoryFixture(
      { min: pair("36900", "44280"), max: pair("44100", "52920"), median: pair("39800", "47760"), objects: 3 },
      3
    ),
    median_pct: "3.5",
    over_lowest: null,
    over_freshest: null,
    below: null,
    peers_median_volume: "19400",
    parts: null,
    volume_method: "rows",
    volume_source: null,
    missing_volume: "0",
    volume_facts: { lump_share: "0.0", no_volume_share: "0.0", other_volume: "0" },
    rows_count: 2,
    ...overrides,
  });
}

/**
 * Разбор генподряда: статья 4 → подземная часть (строки 1, 2), надземная (строка 3) и «Остальное
 * статьи» (строка 4); статья 5 без разделов (строка 5). Ключей разделов `model` в ответе нет.
 */
export function ourPriceRowsOfferFixture(
  rows: SectionRowView[] = [
    rowsSectionFixture(),
    rowsSectionFixture({
      key: "kind:8",
      kind_id: 8,
      work_category_id: 42,
      code: "4.2",
      title: "Надземная часть",
      line_ids: [3],
      unit_price: pair("57800", "69360"),
    }),
    sectionRestFixture({
      key: "rest:4",
      root_id: 4,
      work_category_id: 4,
      code: "4",
      line_ids: [4],
      lines_totals: rowsTotals({ over_lowest: pair("2300000.00", "2760000.00"), comparable_lines: 1 }),
    }),
  ]
): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const participant = base.participants[0];
  const cell = ourPriceCell(participant.per_sqm);
  const line = (id: number, category: number, article: number, title: string) =>
    ourPriceLineFixture({ position_item_id: id, title, category_id: category, article_id: article });
  const totals = (count: number) => nodeTotalsFixture(count, 0);
  const article = (work_category_id: number, code: string, title: string) => ({
    work_category_id,
    code,
    title,
    sort_order: work_category_id,
    ...cell,
    ours_class_median: pair("18600", "22320"),
    ours_class_contracts: 3,
    ours_class_median_pct: "6.5",
    lines_totals: rowsTotals({ over_lowest: pair("2300000.00", "2760000.00") }),
  });
  return {
    ...base,
    articles: [article(4, "4", "Конструктивные решения"), article(5, "5", "Отделка")],
    categories: [
      { id: 4, parent_id: null, code: "4", title: "Конструктивные решения", sort_order: 4 },
      { id: 5, parent_id: null, code: "5", title: "Отделка", sort_order: 5 },
      { id: 41, parent_id: 4, code: "4.1", title: "Подземная часть", sort_order: 1 },
      { id: 42, parent_id: 4, code: "4.2", title: "Надземная часть", sort_order: 2 },
      { id: 43, parent_id: 4, code: "4.3", title: "Металлоконструкции", sort_order: 3 },
    ],
    node_totals: {
      categories: { "4": totals(4), "5": totals(1), "41": totals(2), "42": totals(1), "43": totals(1) },
      chapters: {
        "41": { "6000": totals(2) },
        "42": { "6000": totals(1) },
        "43": { "6000": totals(1) },
        "5": { "6000": totals(1) },
      },
    },
    lines: [
      line(1, 41, 4, "Фундаментная плита"),
      line(2, 41, 4, "Стены подземные"),
      line(3, 42, 4, "Перекрытия надземные"),
      line(4, 43, 4, "Косоуры лестниц"),
      line(5, 5, 5, "Штукатурка стен"),
    ],
    section_rows: rows,
  };
}

/** Панель строки: договоры выбранной ступени (без `rung` — автоматической). */
export function ourPriceLineViewFixture(
  opts: {
    lineState?: OurPriceLineState;
    rung?: { level: RungLevel; scope: RungScope } | null;
    /** Эхо единой ставки запроса, как пришла. */
    singleRate?: string | null;
    /** Вид тендера, виды истории для переключателя и лестницы подключённых видов (спека «Цены работ» §2.1). */
    tenderWorkType?: WorkTypeRef | null;
    availableWorkTypes?: AvailableWorkType[];
    otherTypes?: OtherTypeLadder[];
  } = {}
): OurPriceLineView {
  const rung = opts.rung ?? null;
  return {
    line: ourPriceLineFixture({
      state: opts.lineState ?? "comparable",
      rung: {
        level: rung?.level ?? "v",
        scope: rung?.scope ?? "cls",
        auto: rung === null,
        threshold_met: true,
      },
    }),
    to_target: { kind: "lowest", pct: "20.0", unit: pair("200", "244"), total: pair("20000.00", "24400.00") },
    group_lines: [],
    contracts: [
      {
        contract_id: 101,
        object_title: "Объект Ж",
        number: "Договор 1",
        year: 2025,
        rate_class: { id: 2, title: "Класс 2" },
        contractor_id: 401,
        contractor_title: "Подрядчик А",
        rate: pair("900", "1098"),
        is_lower_bound: true,
        with_this_contractor: true,
        ratio: null,
      },
    ],
    analogs: [],
    excluded: [],
    analog_columns: [],
    parts_reference: [],
    reference_zones: [],
    reference_links: [],
    vat_dropped: [],
    zone_chain: null,
    comment: { kind: "template", text: KP_FILE_TEMPLATE_TEXT, template_text: KP_FILE_TEMPLATE_TEXT },
    rule: null,
    single_rate: opts.singleRate ?? null,
    tender_work_type: opts.tenderWorkType ?? null,
    available_work_types: opts.availableWorkTypes ?? [],
    other_types: opts.otherTypes ?? [],
  };
}

/**
 * Блок «Зона места» панели строки (спека зоны в панели строки §1): по умолчанию цепочка без зоны
 * и без строк договоров, модель определяет. Названия разделов условные.
 */
export function zoneChainFixture(overrides: Partial<ZoneChainInfo> = {}): ZoneChainInfo {
  return {
    id: 91,
    titles: ["Раздел А", "Подраздел Б"],
    zone: null,
    zone_source: null,
    decided_at: null,
    rows_kp: 56,
    rows_contracts: 0,
    model_state: "running",
    model_answer: null,
    threshold: "0.95",
    ...overrides,
  };
}

/** Статья 4.2.4 с цепочкой от корня: форма `article` провода (строки КП и аналога). */
export function articleRefFixture(overrides: Partial<OurPriceArticleRef> = {}): OurPriceArticleRef {
  return {
    id: 31,
    code: "4.2.4",
    title: "Вертикальные конструкции",
    chain: [
      { id: 11, code: "4", title: "Несущие конструкции" },
      { id: 31, code: "4.2.4", title: "Вертикальные конструкции" },
    ],
    ...overrides,
  };
}

/** Путь по смете: корень первым; номера разделов строками, как их отдаёт сервер. */
export function chapterPathFixture(...titles: string[]): OurPriceChapterStep[] {
  return titles.map((title, i) => ({
    chapter_item_id: 7000 + i,
    title,
    number: ["4", "4.1", "4.1.2", "4.1.2.4"][i] ?? null,
  }));
}

/** Аналог справки: по умолчанию аналог остатка (`selectable`), без меток. */
export function ourPriceAnalogFixture(overrides: Partial<OurPriceAnalog> = {}): OurPriceAnalog {
  return {
    analog_id: 8001,
    contract_id: 101,
    object_title: "Объект Ж",
    number: "ГП-08",
    year: 2025,
    period: "2025-03",
    rate_class: { id: 2, title: "Класс 2" },
    contractor_id: 401,
    contractor_title: "Подрядчик А",
    section_titles: ["Корпус 1", "Надземная часть", "Монолит"],
    title: "Стены монолитные B40, 200 мм",
    unit: "м2",
    price: pair("1000", "1220"),
    nominal: pair("1000", "1220"),
    is_lowest: false,
    is_freshest: false,
    outlier_ratio: null,
    with_this_contractor: false,
    place_match: 2,
    selectable: true,
    article: articleRefFixture(),
    chapter_path: chapterPathFixture("Корпус 1", "Надземная часть"),
    zone: null,
    released_values: [],
    suspicion: null,
    not_error: [],
    ...overrides,
  };
}

/** Подсказка аналога по реальной форме ответа (`analog_suspicions`): выброс вверх, ×10,6, семь договоров. */
export function analogSuspicionFixture(overrides: Partial<AnalogSuspicion> = {}): AnalogSuspicion {
  return {
    facts: [
      {
        basis: { kind: "outlier", family_id: 11, unit_id: 3, direction: "up" },
        kind: "outlier",
        direction: "up",
        ratio: "10.649",
        usual: "1929.93",
        family_title: "Устройство плитной теплоизоляции",
        unit: "м²",
        contracts: 7,
      },
    ],
    net: "20550.98",
    prices: {
      family_title: "Устройство плитной теплоизоляции",
      unit: "м²",
      usual: "1929.93",
      contracts: [
        { contract_id: 101, object_title: "Объект Ж", lines: 1, price: "20550.98", low: "20550.98", high: "20550.98", is_own: true },
        { contract_id: 102, object_title: "VEER 1 оч UB9", lines: 2, price: "1740.75", low: "1700.00", high: "1800.00", is_own: false },
        { contract_id: 103, object_title: "TOP TOWER", lines: 1, price: "1929.93", low: "1929.93", high: "1929.93", is_own: false },
      ],
      other_types: [],
    },
    ...overrides,
  };
}

/** Отметка строки договора (спека «Не аналог» §7 п. 1): по умолчанию «ошибка в цене» от admin. */
export function markViewFixture(overrides: Partial<MarkView> = {}): MarkView {
  return {
    kind: "price_error",
    reason: "цена м² плитки на погонном метре плинтуса",
    set_by: { id: 1, email: "admin@example.com" },
    set_at: "2026-11-23T09:30:00+00:00",
    ...overrides,
  };
}

/** Исключённая строка договора панели: поля аналога без меток цели, пара следа и отметки. */
export function excludedAnalogFixture(overrides: Partial<ExcludedAnalog> = {}): ExcludedAnalog {
  const { outlier_ratio, is_lowest, is_freshest, selectable, suspicion, not_error, ...fields } = ourPriceAnalogFixture();
  void suspicion;
  void not_error;
  void outlier_ratio;
  void is_lowest;
  void is_freshest;
  void selectable;
  return {
    ...fields,
    analog_id: 8101,
    step: { rung: 1, zone_scope: "own" },
    marks: [markViewFixture()],
    ...overrides,
  };
}

/** Строка-работа лестницы аналогов: ступень 1, зона, самая низкая и самая свежая от аналогов. */
export function workLineFixture(overrides: Partial<OurPriceLine> = {}): OurPriceLine {
  return ourPriceLineFixture({
    work_rung: { no: 1, released: [], nearest: [], other_class: false, zone_scope: "own" },
    rung: null,
    rungs: [],
    zone: "aboveground",
    section_chain_id: 77,
    lowest: { value: pair("1000", "1220"), analog_id: 8001, contract_id: 101, from_all_classes: false },
    freshest: { value: pair("1100", "1342"), analog_id: 8002, contract_id: 102, period: "2026-08" },
    to_lowest: pair("20000.00", "24400.00"),
    to_freshest: pair("10000.00", "12200.00"),
    to_lowest_unit: pair("200", "244"),
    to_lowest_pct: "20.0",
    to_freshest_unit: pair("100", "122"),
    over_lowest: pair("20000.00", "24400.00"),
    over_freshest: pair("10000.00", "12200.00"),
    analogs_count: 2,
    ...overrides,
  });
}

/** Панель строки-работы: два аналога остатка, самая низкая и самая свежая. */
export function workLineViewFixture(
  opts: { line?: Partial<OurPriceLine>; analogs?: OurPriceAnalog[] } = {}
): OurPriceLineView {
  const base = ourPriceLineViewFixture();
  return {
    ...base,
    line: workLineFixture({ article: articleRefFixture(), ...opts.line }),
    contracts: [],
    analogs: opts.analogs ?? [
      ourPriceAnalogFixture({ analog_id: 8001, is_lowest: true, with_this_contractor: true }),
      ourPriceAnalogFixture({
        analog_id: 8002,
        contract_id: 102,
        object_title: "Объект З",
        number: "Д-112",
        period: "2026-08",
        contractor_id: 402,
        contractor_title: "Подрядчик Б",
        price: pair("1100", "1342"),
        nominal: pair("1100", "1342"),
        is_freshest: true,
      }),
    ],
  };
}

/** Самая свежая расценка среди аналогов с этим подрядчиком (поле `contractor` строки). */
export function contractorFigureFixture(overrides: Partial<NonNullable<OurPriceLine["contractor"]>> = {}) {
  return {
    value: pair("1050", "1281"),
    analog_id: 8001,
    contract_id: 101,
    period: "2026-01",
    ...overrides,
  };
}

/**
 * Панель сборной строки («плиты + балки» одной ценой): сборных аналогов нет, цели нет, файл без
 * числа; справка «по частям» с двумя частями. Деньги - строки с длинным хвостом, как на проводе.
 */
export function compositeLineViewFixture(
  opts: { line?: Partial<OurPriceLine>; parts?: OurPriceLineView["parts_reference"] } = {}
): OurPriceLineView {
  const base = workLineViewFixture({
    line: {
      state: "no_history",
      no_history_reason: "composite",
      composite_parameter: { id: 41, name: "Тип конструкции" },
      work_rung: null,
      zone: null,
      lowest: null,
      freshest: null,
      contractor: null,
      range: null,
      position: null,
      to_lowest: null,
      to_freshest: null,
      to_lowest_unit: null,
      to_lowest_pct: null,
      to_freshest_unit: null,
      to_contractor: null,
      to_contractor_unit: null,
      over_lowest: null,
      over_freshest: null,
      target_kind: null,
      analogs_count: 0,
      file_ours: null,
      ...opts.line,
    },
    analogs: [],
  });
  return {
    ...base,
    comment: { kind: null, text: null, template_text: null },
    parts_reference: opts.parts ?? [
      {
        parameter_id: 41,
        parameter_name: "Тип конструкции",
        kind: "all",
        parts: [
          {
            value_id: 501,
            value: "плиты",
            analogs: 6,
            contracts: 3,
            min: pair("36200.123456789012345678", "44164.15"),
            max: pair("42100", "51362"),
            lowest: {
              value: pair("36200.123456789012345678", "44164.15"),
              analog_id: 9101,
              object_title: "Объект Б",
              contract_number: "Б-1",
              period: "2025-03",
            },
            other_class: false,
            zone_scope: "own",
          },
          {
            value_id: 502,
            value: "балки",
            analogs: 3,
            contracts: 2,
            min: pair("45300", "55266"),
            max: pair("50800", "61976"),
            lowest: {
              value: pair("45300", "55266"),
              analog_id: 9102,
              object_title: "Объект В",
              contract_number: "В-1",
              period: "2024-11",
            },
            other_class: true,
            zone_scope: "own",
          },
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
//  Файл подрядчику (спека 4б §2.11). Форма провода: деньги с длинным хвостом,
//  `quantity` не единица, время с часовым поясом; названия обезличены.
// ---------------------------------------------------------------------------

/** Нетто «Договорились» с 24 значащими знаками: JS-число такой хвост потеряло бы. */
export const KP_FILE_AGREED_NET = "1234.56789012345678901234";
export const KP_FILE_FILENAME = "КП Подрядчик А этап 3 — наши расценки 2026-03-15.xlsx";
export const KP_FILE_TEMPLATE_TEXT = "Наша цена ниже: ориентир 1000 за м2 по 3 договорам.";

/** Автор решений фикстур: администратор. */
export const KP_FILE_AUTHOR = { id: 3, email: "admin@example.test" };

/** Решение «Договорились» строки: нетто и в ставке КП 22 %. */
export function agreedFixture(overrides: Partial<NonNullable<OurPriceLine["agreed"]>> = {}) {
  return {
    net: KP_FILE_AGREED_NET,
    shown: "1506.17283950617283950605",
    set_by: KP_FILE_AUTHOR,
    set_at: "2026-03-14T09:30:00+00:00",
    ...overrides,
  };
}

/**
 * Положение экрана, с которым открывают панель строки (`LineSheet`): по умолчанию «Без НДС», без единой
 * ставки и без ряда. `own` — «Своя ставка», `single` — «Единая» (ставка — `singleRate`).
 */
export function panelPosition(overrides: Partial<Position> = {}): Position {
  return { vatMode: "net", singleRate: null, seriesId: null, adjust: false, ...overrides };
}

/** `position_item_id` раздела предпросмотра. */
export const KP_FILE_SECTION_ID = 990001;

/** Предпросмотр: глава, строка со своим комментарием, строка в разборе, строка без цены. */
export function kpFilePreviewFixture(opts: { withInflation?: boolean } = {}): KpFilePreview {
  const withInflation = opts.withInflation ?? true;
  const columns = [
    { key: "number", title: "№" },
    { key: "title", title: "Наименование" },
    { key: "unit", title: "Ед." },
    { key: "quantity", title: "Кол-во" },
    { key: "kp_unit_price", title: "Цена за ед." },
    { key: "kp_total", title: "Стоимость" },
    { key: "ours", title: "Наша расценка за ед." },
    { key: "deviation_pct", title: "Отклонение, %" },
    { key: "source", title: "Источник" },
    ...(withInflation ? [{ key: "inflation", title: "Приведение по ИПЦ" }] : []),
    { key: "comment", title: "Комментарий" },
  ];
  return {
    header: {
      tender: "Тендер 1",
      object: "Объект Т",
      round: "Этап 3 от 10.03.2026",
      contractor: "Подрядчик А",
      vat_label: "Цены КП и наши расценки — с НДС 22 % (база НДС этого КП)",
      source_label: "Цена источника — как записана в договоре, без НДС",
      level_label: withInflation
        ? "приведено по ИПЦ: Ряд А, к 03.2026; КП не приводится"
        : "номинальные цены договоров",
      in_progress_lines: 1,
      inflation_years: withInflation
        ? [{ year: 2025, coefficient: "1.0873", source: "Источник А", is_forecast: false, updated_at: null }]
        : null,
      filename: KP_FILE_FILENAME,
      exported_on: "15.03.2026",
      inflation_series: withInflation ? "Ряд А" : null,
      inflation_target_month: withInflation ? "2026-03" : null,
      target_month: "2026-03",
      stage_no: 3,
      vat_rate: "22",
      kp_total: "58500.00",
    },
    columns,
    rows: [
      { kind: "section", number: "1", title: "Раздел 1", position_item_id: KP_FILE_SECTION_ID, chapter_item_id: null },
      {
        kind: "line",
        position_item_id: OUR_PRICE_LINE_ID,
        chapter_item_id: KP_FILE_SECTION_ID,
        number: "1.1",
        title: "Работа 1",
        unit: "м2",
        quantity: "37.5",
        kp_unit_price: "1464.00000000000000000001",
        kp_total: "54900.00",
        ours: "1220",
        deviation_pct: "20.0",
        source: "Договор 1, 2025",
        inflation: withInflation ? "Договор 1: ×1.0873" : null,
        comment: "Свой комментарий",
        comment_kind: "custom",
        state: "comparable",
      },
      {
        kind: "line",
        position_item_id: OUR_PRICE_LINE_ID + 1,
        chapter_item_id: KP_FILE_SECTION_ID,
        number: "1.2",
        title: "Работа 2",
        unit: "шт",
        quantity: "4",
        kp_unit_price: "900",
        kp_total: "3600",
        ours: null,
        deviation_pct: null,
        source: null,
        inflation: null,
        comment: null,
        comment_kind: null,
        state: "in_progress",
      },
    ],
  };
}

/** Список отправленных: новые сверху; время с часовым поясом, база НДС строкой. */
export function kpSentFilesFixture(): KpSentFileItem[] {
  return [
    {
      id: 12,
      filename: KP_FILE_FILENAME,
      created_at: "2026-03-15T10:05:00+00:00",
      created_by: KP_FILE_AUTHOR,
      vat_rate: "22",
      level_label: "приведено по ИПЦ: Ряд А, к 03.2026; КП не приводится",
      size_bytes: 18432,
    },
    {
      id: 11,
      filename: "КП Подрядчик А этап 3 — наши расценки 2026-03-12.xlsx",
      created_at: "2026-03-12T08:00:00+00:00",
      created_by: { id: 4, email: "member@example.test" },
      vat_rate: "22",
      level_label: "номинальные цены договоров",
      size_bytes: 17920,
    },
  ];
}

// ---------------------------------------------------------------------------
//  Справочные аналоги (спека справочных аналогов §2.16): форма провода, не тип TS.
//  Единица строки КП в этих фикстурах — м3; `factor` — строка с хвостовым нулём, как отдаёт сервер.
// ---------------------------------------------------------------------------

/** Строка справочного блока: одна несвёрнутая строка договора в той же единице, что строка КП (м3). */
export function refRowFixture(overrides: Partial<RefRow> = {}): RefRow {
  return {
    analog_id: 9001,
    ids: [9001],
    title: "Подготовка из бетона В7,5, Н=0,10 м",
    unit: "м3",
    zone: "territory",
    contract: {
      id: 301,
      object_title: "Объект Т",
      number: "Д-27",
      year: 2026,
      rate_class: { id: 2, title: "Класс 2" },
      contractor_id: 501,
      contractor_title: "Подрядчик В",
    },
    period: "2026-03",
    chapter_paths: [chapterPathFixture("Благоустройство", "МАФ")],
    price: pair("8372.92", "10215.96"),
    nominal: pair("8372.92", "10215.96"),
    needs_conversion: false,
    conversion: null,
    kp_unit_nominal: null,
    export_nominal: overrides.nominal ?? pair("8372.92", "10215.96"),
    export_kp_unit_nominal: overrides.kp_unit_nominal ?? null,
    no_conversion_reason: null,
    kp_unit_price: pair("8372.92", "10215.96"),
    deviation_pct: "182.4",
    outlier_ratio: null,
    with_this_contractor: false,
    param_value: null,
    family_id: 72,
    lump: null,
    marks: [],
    ...overrides,
  };
}

/** Строка договора в м2 с пересчётом по связи: 1 м2 = 0.100 м3 (толщина). */
export function refLinkRowFixture(overrides: Partial<RefRow> = {}): RefRow {
  return refRowFixture({
    analog_id: 9101,
    ids: [9101],
    title: "Бетонная подготовка B7,5, 100мм, армированная сеткой",
    unit: "м2",
    zone: "underground",
    price: pair("1107.24", "1350.83"),
    nominal: pair("1107.24", "1350.83"),
    needs_conversion: true,
    conversion: { method: "link", link_id: 41, factor: "0.100", factor_shown: "0,1", basis: "толщина 100 мм" },
    kp_unit_nominal: pair("11072.40", "13508.33"),
    kp_unit_price: pair("11072.40", "13508.33"),
    deviation_pct: "113.6",
    param_value: "100",
    family_id: 71,
    ...overrides,
  });
}

export function referenceZoneGroupFixture(overrides: Partial<ReferenceZoneGroup> = {}): ReferenceZoneGroup {
  return {
    zone: "territory",
    rung_no: 1,
    released: [],
    nearest: [],
    other_class: false,
    rows: [refRowFixture()],
    ...overrides,
  };
}

export function referenceLinkGroupFixture(overrides: Partial<ReferenceLinkGroup> = {}): ReferenceLinkGroup {
  return {
    link_id: 41,
    family: { id: 71, title: "Устройство бетонной подготовки", unit: "м2" },
    kind: "thickness",
    other_class: false,
    rows: [refLinkRowFixture()],
    ...overrides,
  };
}

/** Панель строки-работы без своих аналогов: причина `no_zone_match`, единица м3, блоки А и Г по параметрам. */
export function referenceLineViewFixture(
  opts: {
    zones?: ReferenceZoneGroup[];
    links?: ReferenceLinkGroup[];
    line?: Partial<OurPriceLine>;
  } = {}
): OurPriceLineView {
  const zones = opts.zones ?? [referenceZoneGroupFixture()];
  const otherZones: OtherZone[] = zones.map((g) => ({ zone: g.zone, lines: g.rows.length, contracts: 1 }));
  const base = workLineViewFixture({
    line: {
      unit: "м3",
      family_id: 70,
      state: "no_history",
      no_history_reason: "no_zone_match",
      zone: "underground",
      work_rung: null,
      lowest: null,
      freshest: null,
      contractor: null,
      range: null,
      position: null,
      to_lowest: null,
      to_freshest: null,
      to_lowest_unit: null,
      to_lowest_pct: null,
      to_freshest_unit: null,
      to_contractor: null,
      to_contractor_unit: null,
      over_lowest: null,
      over_freshest: null,
      target_kind: null,
      analogs_count: 0,
      file_ours: null,
      ...(otherZones.length > 0 ? { other_zones: otherZones } : {}),
      ...opts.line,
    },
    analogs: [],
  });
  return { ...base, reference_zones: zones, reference_links: opts.links ?? [] };
}

/** Строка выдачи поиска: форма строки блока плюс `conversion_kind`. */
export function referenceSearchRowFixture(overrides: Partial<ReferenceSearchRow> = {}): ReferenceSearchRow {
  const kind = overrides.conversion_kind ?? "none";
  // `none` ровно когда пересчёт не нужен (как на сервере)
  return { ...refRowFixture({ needs_conversion: kind !== "none" }), conversion_kind: kind, work_type: null, ...overrides };
}

export function referenceSearchFixture(
  rows: ReferenceSearchRow[],
  overrides: Partial<ReferenceSearchResult> = {}
): ReferenceSearchResult {
  return { rows, total_lines: rows.length, truncated: false, single_rate: null, other_types: [], ...overrides };
}

/** Действующая справочная цель строки: по умолчанию из поиска, без пересчёта, подсказок нет. */
export function referenceChoiceFixture(overrides: Partial<TargetChoice> = {}): TargetChoice {
  return {
    kind: "reference",
    analog_id: 9001,
    origin: "search",
    conversion: null,
    reference: refRowFixture(),
    hints: { link_now: null, link_gone: false, own_analogs: false },
    active: true,
    reset_reason: null,
    set_by: KP_FILE_AUTHOR,
    set_at: "2026-11-15T09:30:00+00:00",
    ...overrides,
  };
}

/** Связь «м2 — м3 через толщину» с карточки семьи в м2 (id 71): параметр этой стороны жив. */
export function familyLinkFixture(overrides: Partial<FamilyLinkView> = {}): FamilyLinkView {
  return {
    id: 41,
    other_family: { id: 72, title: "Бетонная подготовка в кубах", unit: "м3" },
    kind: "thickness",
    this_param: { id: 801, name: "Толщина, мм" },
    other_param: null,
    factor_from_family_id: null,
    factor: null,
    basis: null,
    shown: null,
    state: "active",
    inactive_reason: null,
    stale_sides: [],
    created_by: { id: 3, email: "admin@example.test" },
    created_at: "2026-11-14T10:00:00+00:00",
    updated_by: null,
    updated_at: null,
    ...overrides,
  };
}

/**
 * Постоянная связь: хранится «1 т = 0.6667 м3» (левая часть — семья 72, т), а с карточки семьи 71 (м3)
 * `shown` обращён и округлён: «≈1,4999 т» — печатная форма сервера с «≈» в начале.
 */
export function constantLinkFixture(overrides: Partial<FamilyLinkView> = {}): FamilyLinkView {
  return familyLinkFixture({
    id: 42,
    other_family: { id: 72, title: "Щебень гравийный, т", unit: "т" },
    kind: "constant",
    this_param: null,
    other_param: null,
    factor_from_family_id: 72,
    factor: "0.6667",
    basis: "насыпная плотность 1,5 т/м3 — по паспорту поставщика",
    shown: { from_family_id: 71, factor: "≈1.4999" },
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
//  Подозрительные строки договоров (спека 2026-11-24-suspicious-lines-design.md, раздел 4;
//  форма сверена с `backend/crud/suspicious_lines.py`: `neighbor_row_view`, `fact_view`, `decision_view`).
//  Цифры — со стенда, как в макете: велопарковка VEER за 239 133,50 при обычной 16 500,00.
// ---------------------------------------------------------------------------

export function neighborRowFixture(overrides: Partial<NeighborRow> = {}): NeighborRow {
  return {
    position_item_id: 9001,
    item_number: "998",
    title: "Урна тройная МАФ маркет артикул CS330x",
    unit: "шт",
    quantity: "7.000000",
    unit_price: "140985.54",
    materials: "90835.95",
    works: "36334.38",
    total: "986898.79",
    gross: false,
    is_self: false,
    is_twin: false,
    ...overrides,
  };
}

export const suspiciousGroupPrices: GroupPricesView = {
  family_title: "Велопарковки",
  unit: "шт",
  usual: "16500.00",
  contracts: [
    { contract_id: 11, object_title: "Jois 1", lines: 2, price: "9590.45", low: "7090.91", high: "12089.99", is_own: false },
    { contract_id: 12, object_title: "МИРА", lines: 2, price: "16385.42", low: "13750.00", high: "19020.83", is_own: false },
    { contract_id: 13, object_title: "TOP TOWER", lines: 3, price: "16500.00", low: "16500.00", high: "24462.10", is_own: false },
    { contract_id: 14, object_title: "VEER 1 оч UB9", lines: 1, price: "239133.50", low: "239133.50", high: "239133.50", is_own: true },
  ],
  other_types: [],
};

/** Группы других видов рядом с `suspiciousGroupPrices`: «Отделка» (обычная цена есть) и договор без вида. */
export const suspiciousOtherTypes: GroupPricesView["other_types"] = [
  {
    work_type: { id: 3, title: "Отделка" },
    usual: "21000.00",
    homogeneous: true,
    contracts: [
      { contract_id: 31, object_title: "Заря 1", lines: 1, price: "20000.00", low: "20000.00", high: "20000.00", is_own: false },
      { contract_id: 32, object_title: "Заря 2", lines: 2, price: "21000.00", low: "20500.00", high: "21500.00", is_own: false },
      { contract_id: 33, object_title: "Заря 3", lines: 1, price: "22000.00", low: "22000.00", high: "22000.00", is_own: false },
    ],
  },
  {
    work_type: null,
    usual: null,
    homogeneous: false,
    contracts: [
      { contract_id: 41, object_title: "Старый корпус", lines: 1, price: "15000.00", low: "15000.00", high: "15000.00", is_own: false },
    ],
  },
];

export const notErrorDecisionOutlier: NotErrorDecision = {
  basis: { kind: "outlier", family_id: 70, unit_id: 5, direction: "up", family_title: "Двери", unit: "шт" },
  reason: "автоматические раздвижные двери — другое изделие, цена верная",
  set_by: { id: 1, email: "admin@example.test" },
  set_at: "2026-11-24T10:00:00+00:00",
};

/** Выброс: велопарковка, неразобранная, один факт, окно соседей и таблица цен. */
export function suspectOutlierFixture(overrides: Partial<SuspectView> = {}): SuspectView {
  return {
    position_item_id: 5001,
    contract: { id: 14, number: "ВЕР1-ГП", object_title: "VEER 1 оч UB9" },
    item_number: "999",
    title: "Велопарковка МАФ маркет артикул BUS400",
    unit: "шт",
    latest: true,
    net: "239133.50",
    gross: null,
    raw: null,
    price_note: null,
    facts: [
      {
        basis: { kind: "outlier", family_id: 71, unit_id: 5, direction: "up" },
        kind: "outlier",
        direction: "up",
        ratio: "14.4929",
        usual: "16500.00",
        family_title: "Велопарковки",
        unit: "шт",
        contracts: 7,
      },
    ],
    previous: [],
    neighbors: [
      neighborRowFixture({ position_item_id: 9001, item_number: "998" }),
      neighborRowFixture({
        position_item_id: 5001,
        item_number: "999",
        title: "Велопарковка МАФ маркет артикул BUS400",
        quantity: "4.000000",
        unit_price: "239133.50",
        materials: "154071.95",
        works: "61628.78",
        total: "956534.00",
        is_self: true,
      }),
      neighborRowFixture({ position_item_id: 9002, item_number: "1000", title: "Стул Glyni Филдс", unit_price: "66532.27" }),
    ],
    where: {
      article: null,
      chapter_path: [{ chapter_item_id: 1, title: "Благоустройство", number: "900" }],
    },
    prices: suspiciousGroupPrices,
    ...overrides,
  };
}

/** Двойник: плинтус по цене керамогранита за м². */
export function suspectTwinFixture(overrides: Partial<SuspectView> = {}): SuspectView {
  const neighbor = neighborRowFixture({
    position_item_id: 6002,
    item_number: "672",
    title: "Керамогранит 600х1200 мм",
    unit: "м²",
    quantity: "3979.14",
    unit_price: "5085.00",
    materials: "1500.00",
    works: "2587.50",
    total: "20233937.63",
    is_twin: true,
  });
  return {
    position_item_id: 6001,
    contract: { id: 15, number: "UB2-CIW", object_title: "VEER 1 оч UB2" },
    item_number: "673",
    title: "Плинтус из керамогранита",
    unit: "м",
    latest: true,
    net: "5085.00",
    gross: null,
    raw: null,
    price_note: null,
    facts: [{ basis: { kind: "twin", neighbor_item_id: 6002 }, kind: "twin", neighbor }],
    previous: [],
    neighbors: [
      neighbor,
      neighborRowFixture({
        position_item_id: 6001,
        item_number: "673",
        title: "Плинтус из керамогранита",
        unit: "м",
        quantity: "1210.41",
        unit_price: "5085.00",
        materials: "1500.00",
        works: "2587.50",
        total: "6154914.51",
        is_self: true,
      }),
    ],
    where: { article: null, chapter_path: [] },
    prices: null,
    ...overrides,
  };
}

export function resolvedFixture(overrides: Partial<ResolvedView> = {}): ResolvedView {
  return {
    position_item_id: 7001,
    contract: { id: 16, number: "ТУШ-1-СМР", object_title: "Тушино 1 оч. Cityzen" },
    item_number: "119",
    title: "М/к для технического балкона",
    unit: "т",
    latest: true,
    net: "3698.75",
    gross: null,
    raw: null,
    price_note: null,
    price_error: {
      kind: "price_error",
      reason: "4 438 ₽ за тонну — строка-сумма с единицей «т»",
      set_by: { id: 1, email: "admin@example.test" },
      set_at: "2026-11-24T09:00:00+00:00",
    },
    not_error: [],
    facts: [],
    ...overrides,
  };
}

export const suspiciousListFixture: SuspiciousLinesResponse = {
  unresolved: [suspectOutlierFixture(), suspectTwinFixture()],
  resolved: [
    resolvedFixture(),
    resolvedFixture({
      position_item_id: 7002,
      title: "Двери тамбура раздвижные автоматические",
      unit: "шт",
      item_number: "300",
      net: "1575000.00",
      price_error: null,
      not_error: [notErrorDecisionOutlier],
      facts: [
        {
          basis: { kind: "outlier", family_id: 70, unit_id: 5, direction: "up" },
          kind: "outlier",
          direction: "up",
          ratio: "19.6",
          usual: "80208.00",
          family_title: "Двери",
          unit: "шт",
          contracts: 6,
        },
      ],
    }),
  ],
  contracts: [
    { contract_id: 14, number: "ВЕР1-ГП", object_title: "VEER 1 оч UB9", unresolved: 1 },
    { contract_id: 15, number: "UB2-CIW", object_title: "VEER 1 оч UB2", unresolved: 1 },
  ],
};

export const suspiciousCountsFixture: SuspiciousCounts = {
  total: 2,
  by_contract: { "14": 1, "15": 1 },
};

/**
 * Карточка объекта 10 (спека «Объект первым» §3.4): три тендера и два договора в трёх группах видов
 * работ. Возвращает НОВЫЙ объект — тесты правят его по месту.
 *
 * - «Генеральный подряд»: тендер 300 с победителем и договором 100 (смета есть) и строкой истории;
 * - «Фасады»: тендер 301 с победителем без договора и свободный договор 101 без сметы, КП взять можно;
 * - «Вид работ не указан»: тендер 302 идёт, без этапов.
 */
export function sampleObjectCard(): ObjectCard {
  return {
    object: { ...sampleObjects[0] },
    tenders: [
      {
        id: 302,
        tender_number: "Т-2026-003",
        title: "Благоустройство территории",
        work_type: null,
        rounds_count: 0,
        last_stage_no: null,
        state: "running",
        award: null,
        history: [],
        created_at: "2026-05-01T09:00:00Z",
      },
      {
        id: 301,
        tender_number: "Т-2026-002",
        title: "Вентилируемый фасад",
        work_type: { id: 5, title: "Фасады" },
        rounds_count: 1,
        last_stage_no: 1,
        state: "awarded",
        award: {
          id: 8,
          stage_no: 1,
          contractor_title: "ООО Фасадстрой",
          awarded_at: "2026-04-20T09:00:00Z",
          not_concluded_on: null,
          contract_id: null,
        },
        history: [],
        created_at: "2026-04-01T09:00:00Z",
      },
      {
        id: 300,
        tender_number: "Т-2026-001",
        title: "Генподряд на строительство",
        work_type: { id: 1, title: "Генеральный подряд" },
        rounds_count: 2,
        last_stage_no: 2,
        state: "awarded",
        award: {
          id: 7,
          stage_no: 2,
          contractor_title: "ООО СтройПодряд",
          awarded_at: "2026-03-01T09:00:00Z",
          not_concluded_on: null,
          contract_id: 100,
        },
        history: [{ stage_no: 1, contractor_title: "ОСНОВА", not_concluded_on: "2026-11-12" }],
        created_at: "2026-02-01T09:00:00Z",
      },
    ],
    contracts: [
      {
        id: 101,
        contract_number: "ГП-2026-002",
        title: null,
        contractor_title: "ООО Фасадстрой",
        total_amount: "98000000.00",
        signed_date: "2026-06-01",
        work_type: { id: 5, title: "Фасады" },
        tender_id: null,
        award_id: null,
        estimates_count: 0,
        can_take_award_kp: true,
        import_job: null,
      },
      {
        id: 100,
        contract_number: "ГП-2026-001",
        title: "Генподряд на ЖК Северный",
        contractor_title: "ООО СтройПодряд",
        total_amount: "1234567890.12",
        signed_date: "2026-03-01",
        work_type: { id: 1, title: "Генеральный подряд" },
        tender_id: 300,
        award_id: 7,
        estimates_count: 1,
        can_take_award_kp: false,
        import_job: null,
      },
    ],
  };
}

/**
 * Ветка строки в смете договора (спека «Строка в смете договора» §2.3) — вымышленные
 * данные. Раздел «5.2» внутри раздела «5»; найденная строка «Перегородки t=100» стоит
 * между соседями; ряд подраздела без цен и строка с файловым нулём показывают разницу
 * между «—» и «0,00» (Review Focus 1). Положение — «как в файле»: `own`, база 20 %,
 * «Номинал»; строка пришла из панели КП со ставкой 22 %.
 */
export const sampleContractLine: ContractLine = {
  contract: {
    id: 1,
    number: "Д-2026-0412",
    object_id: 7,
    object_title: "ЖК «Северный квартал», корпус 2",
    contractor_title: "ООО «СтройМонолит»",
    rate_class_title: "Жильё — комфорт",
    signed_date: "2024-03-14",
  },
  estimate: {
    id: 11,
    amendment_no: null,
    loaded_on: "2026-09-02",
    total_with_vat: "9614827305.48",
    vat_rate: "20",
    latest: true,
    latest_estimate: null,
    file: {
      import_job_id: 77,
      filename: "Смета_Д-2026-0412_ЖК_Северный_квартал_к2.xlsx",
      from_kp: false,
    },
  },
  line_id: 29932,
  path: [
    {
      position_item_id: 29920,
      kind: "chapter",
      number: "5",
      title: "Общестроительные работы - перегородки и стены",
      total: "276131468.35",
    },
    {
      position_item_id: 29930,
      kind: "chapter",
      number: "5.2",
      title: "Устройство перегородок и стен надземной части",
      total: "204625083.95",
    },
  ],
  rows: [
    {
      position_item_id: 29931,
      kind: "item",
      number: "158",
      title: "Перегородки из газобетона D600, t=50мм",
      unit: "Кв. метр",
      quantity: "1083.48",
      unit_materials: "488.69",
      unit_works: "2446.94",
      unit_total: "2935.63",
      total: "3180696.39",
      is_target: false,
    },
    {
      position_item_id: 29932,
      kind: "item",
      number: "159",
      title: "Перегородки из газобетона D600, t=100мм",
      unit: "Кв. метр",
      quantity: "8054.58",
      unit_materials: "977.38",
      unit_works: "1571.70",
      unit_total: "2549.08",
      total: "20531768.79",
      is_target: true,
    },
    {
      position_item_id: 29933,
      kind: "item",
      number: "160",
      title: "Монтаж каркаса под обшивку",
      unit: "Кв. метр",
      quantity: "179.5",
      unit_materials: null,
      unit_works: "0.00",
      unit_total: null,
      total: "825170.48",
      is_target: false,
    },
    {
      position_item_id: 29934,
      kind: "chapter",
      number: "5.2.1",
      title: "Обшивка и отделка перегородок",
      total: "14143842.15",
    },
  ],
  prices: {
    vat_mode: "own",
    single_rate: null,
    base_rate: "20",
    rate_options: ["20", "22"],
    own_only: false,
  },
  inflation: null,
  inflation_refusal: null,
  origin: null,
};

/** Строка КП, из панели которой пришли: ставка 22 %, этап приведён к августу 2025. */
export const sampleContractLineOrigin: NonNullable<ContractLine["origin"]> = {
  kp_line_id: 7001,
  title: "Перегородки из газобетона D600, t=100мм",
  unit: "Кв. метр",
  price: "3264.11",
  contractor_title: "ООО «Альфа Строй»",
  tender: {
    id: 5,
    tender_number: "101-ТУ",
    title: "Генеральный подряд",
    object: { id: 10, title: "ЖК Северный" },
  },
  round: { id: 8, stage_no: 2 },
  offer_id: 31,
  kp_rate: "22",
  target_month: "2025-08",
};

/** Разбивка сводки волны: нули, поверх — то, что нужно сцене. */
export function waveCountsFixture(overrides: Partial<WaveCounts> = {}): WaveCounts {
  return {
    requests: 0,
    cost_usd: "0",
    checked: 0,
    pinned: 0,
    assigned: 0,
    changed: 0,
    pending: 0,
    queued: 0,
    queued_no_family: 0,
    queued_objection: 0,
    doubt: 0,
    yielded: 0,
    unfit: 0,
    confirmed: 0,
    unapplied: 0,
    stale: 0,
    asked: 0,
    attached: 0,
    skipped_answered: 0,
    skipped_error: 0,
    skipped_declined: 0,
    sending: 0,
    budget_wait: 0,
    held: 0,
    ...overrides,
  };
}

/** Волна единицы в статусе: по умолчанию идёт, 1 246 из 2 010 (макет пересмотра семей); единицы — из справочника тестов (`м³`, `м²`). */
export function waveInfoFixture(
  overrides: Partial<Omit<WaveInfo, "counts">> & { counts?: Partial<WaveCounts> } = {}
): WaveInfo {
  const { counts, ...rest } = overrides;
  return {
    wave_id: 11,
    unit_id: 3,
    unit_code: "M3",
    kind: "auto",
    state: "running",
    last_edit_at: "2026-12-04T10:56:00+00:00",
    due_at: "2026-12-04T11:01:00+00:00",
    started_at: "2026-12-04T11:02:00+00:00",
    finished_at: null,
    planned: 2010,
    answered: 1246,
    scope: "full",
    scope_reason: "policy1",
    composition: { touched: 0, search: 0, control: 0, full: 0, expanded: 0, kept: 0 },
    expansion: null,
    released: 0,
    ...rest,
    counts: waveCountsFixture({ checked: rest.answered ?? 1246, changed: 21, queued: 2, doubt: 17, ...counts }),
  };
}

/** Единица в списке «Ревизия единицы…»: по умолчанию без ответа 82, остальное нулевое, полного прохода не было. */
export function revisionUnitFixture(overrides: Partial<RevisionUnitInfo> = {}): RevisionUnitInfo {
  return {
    unit_id: 5,
    unit_code: "M2",
    unanswered: 82,
    kept: 0,
    no_model_answer: 0,
    last_full_pass_at: null,
    wave_open: false,
    ...overrides,
  };
}

/** Сводка волны по макету: готова, 292 проверено, откат допустим. */
export function waveSummaryFixture(
  overrides: Partial<Omit<WaveSummary, "counts">> & { counts?: Partial<WaveCounts> } = {}
): WaveSummary {
  const { counts, ...rest } = overrides;
  return {
    wave_id: 12,
    unit_id: 5,
    unit_code: "M2",
    kind: "auto",
    state: "done",
    last_edit_at: "2026-12-04T10:56:00+00:00",
    due_at: "2026-12-04T11:01:00+00:00",
    started_at: "2026-12-04T11:02:00+00:00",
    finished_at: "2026-12-04T11:20:00+00:00",
    planned: 292,
    answered: 292,
    scope: "full",
    scope_reason: "policy1",
    composition: { touched: 0, search: 0, control: 0, full: 0, expanded: 0, kept: 0 },
    expansion: null,
    released: 0,
    edits: [
      {
        event_id: 501,
        event_type: "family_activated",
        family_id: 811,
        family_title: "Монтаж водосточных желобов",
        created_at: "2026-12-04T10:41:00+00:00",
      },
      {
        event_id: 502,
        event_type: "family_updated",
        family_id: 812,
        family_title: "Монтаж ограждений",
        created_at: "2026-12-04T10:56:00+00:00",
      },
    ],
    rollback: { allowed: true, reason: null, count: 0 },
    undoable: 19,
    ...rest,
    counts: waveCountsFixture({
      requests: 292,
      cost_usd: "0.41",
      checked: 292,
      pinned: 4,
      assigned: 12,
      changed: 7,
      pending: 2,
      queued: 3,
      queued_no_family: 2,
      queued_objection: 1,
      doubt: 9,
      yielded: 1,
      confirmed: 258,
      ...counts,
    }),
  };
}


// ---------------------------------------------------------------------------
//  «Цены работ»: список семей (выдуманные семьи, подрядчики и цены)
// ---------------------------------------------------------------------------

function workPriceType(
  id: number | "none",
  title: string,
  contracts: number,
  usual: string | null,
  low: string,
  high: string
): WorkPriceTypeStats {
  return {
    work_type_id: id,
    title,
    contracts,
    lines: contracts * 4,
    objects: contracts,
    contractors: Math.max(1, contracts - 1),
    usual,
    q1: usual,
    q3: usual,
    homogeneous: true,
    low,
    high,
    dominant: null,
    contract_prices: [],
    contract_low: null,
    contract_high: null,
  };
}

/** Строки списка: одна с обычной ценой, одна из двух видов, одна без обычной цены, одна с единственной ценой. */
export const sampleWorkPriceFamilies: WorkPriceFamilyRow[] = [
  {
    family_id: 701,
    title: "Устройство плит перекрытий монолитных",
    category_id: 1,
    unit_id: 3,
    types: [workPriceType(1, "Генподряд", 5, "9800.00", "8900.00", "11200.00")],
    contracts: 5,
    lines: 120,
    period: { from: "2024-03", to: "2026-09" },
    dots: [
      {
        work_type_id: 1,
        ratios: ["0.92", "0.97", "1", "1.04", "2.4"],
        outliers: [0, 0, 0, 0, 1],
        outliers_above: [null, null, null, null, true],
      },
    ],
    spread: "1.15",
    match: null,
  },
  {
    family_id: 702,
    title: "Кладка стен из газобетонных блоков",
    category_id: 1,
    unit_id: 5,
    types: [
      workPriceType(1, "Генподряд", 4, "1450.50", "1300.00", "1700.00"),
      workPriceType(2, "Отделка", 2, null, "1210.00", "1390.00"),
    ],
    contracts: 6,
    lines: 54,
    period: { from: "2025-01", to: "2026-07" },
    dots: [
      {
        work_type_id: 1,
        ratios: ["0.9", "1", "1.1", "0.4"],
        outliers: [0, 0, 0, 1],
        outliers_above: [null, null, null, false],
      },
    ],
    spread: "1.31",
    match: null,
  },
  {
    family_id: 703,
    title: "Окраска фасадов силикатной краской",
    category_id: 1,
    unit_id: 5,
    types: [workPriceType(1, "Генподряд", 2, null, "640.00", "810.00")],
    contracts: 2,
    lines: 9,
    period: { from: "2026-02", to: "2026-02" },
    dots: [],
    spread: null,
    match: null,
  },
  {
    family_id: 704,
    title: "Монтаж дымовых клапанов",
    category_id: 2,
    unit_id: null,
    types: [workPriceType("none", "Вид не указан", 1, null, "5200.00", "5200.00")],
    contracts: 1,
    lines: 1,
    period: { from: null, to: null },
    dots: [],
    spread: null,
    match: null,
  },
];

export const sampleWorkPricesList: WorkPricesListResponse = {
  pool_version: "pool-v1",
  caption: { vat: "Суммы показаны без НДС (нетто).", inflation: null },
  inflation: null,
  target_month: null,
  single_rate: null,
  rate_options: ["20", "22"],
  summary: {
    families_total: 4,
    families_with_usual: 2,
    lines_total: 184,
    lines_under_usual: 174,
    contracts_by_type: [
      { work_type_id: 1, title: "Генподряд", contracts: 11 },
      { work_type_id: 2, title: "Отделка", contracts: 2 },
      { work_type_id: "none", title: "Вид не указан", contracts: 1 },
    ],
    dominant: { contractor_id: 31, contractor_title: "ООО «Северный ряд»", contracts: 8 },
  },
  units: [
    { key: "3", unit_id: 3, title: "м³", families: 1 },
    { key: "5", unit_id: 5, title: "м²", families: 2 },
    { key: "шт", unit_id: null, title: "шт", families: 0 },
    { key: "other", unit_id: null, title: "Другие", families: 1 },
  ],
  categories: [
    { category_id: 1, title: "Работа", families: 3 },
    { category_id: 2, title: "Затраты и услуги", families: 1 },
  ],
  families: sampleWorkPriceFamilies,
};


// ---------------------------------------------------------------------------
//  «Цены работ»: карточка семьи (выдуманные семья, подрядчики, объекты, номера и цены)
// ---------------------------------------------------------------------------

function contractRef(
  id: number,
  object: string,
  contractor: string,
  number: string,
  month: string,
  type: { id: number | "none"; title: string }
): WorkPriceContractRef {
  return {
    id,
    number,
    object_id: id * 10,
    object_title: object,
    contractor_id: contractor === "ООО «Северный ряд»" ? 31 : id * 100,
    contractor_title: contractor,
    month,
    work_type_id: type.id,
    work_type_title: type.title,
  };
}

const GP = { id: 1, title: "Генподряд" };
const FINISH = { id: 2, title: "Отделка" };

/** Договоры карточки: пять генподряда (трое — «Северный ряд») и два отделки. */
export const sampleWorkPriceContracts: Record<string, WorkPriceContractRef> = {
  "11": contractRef(11, "Квартал «Озёрный», корпус 1", "ООО «Северный ряд»", "ГП-11/24", "2024-03", GP),
  "12": contractRef(12, "Квартал «Озёрный», корпус 2", "ООО «Северный ряд»", "ГП-12/24", "2024-09", GP),
  "13": contractRef(13, "Дом на набережной", "ООО «Северный ряд»", "ГП-13/25", "2025-02", GP),
  "14": contractRef(14, "Школа в Липовой роще", "АО «Строй-Вест»", "ГП-14/25", "2025-08", GP),
  "15": contractRef(15, "Бизнес-парк «Ривьера»", "ООО «Опора»", "ГП-15/26", "2026-04", GP),
  "21": contractRef(21, "Офис на Тихой", "ООО «Лада-Отделка»", "ОТ-21/26", "2026-01", FINISH),
  "22": contractRef(22, "Клуб «Маяк»", "ИП Орлов", "ОТ-22/26", "2026-06", FINISH),
};

function cardType(
  id: number | "none",
  title: string,
  contracts: number,
  prices: Array<[number, string, string, string]>,
  usual: string | null,
  extra: Partial<WorkPriceTypeStats> = {}
): WorkPriceTypeStats {
  return {
    work_type_id: id,
    title,
    contracts,
    lines: prices.length * 4,
    objects: contracts,
    contractors: Math.max(1, contracts - 1),
    usual,
    q1: usual === null ? null : extra.q1 ?? "9100.00",
    q3: usual === null ? null : extra.q3 ?? "10400.00",
    homogeneous: true,
    low: prices.reduce((a, p) => (Number(p[2]) < Number(a) ? p[2] : a), prices[0][2]),
    high: prices.reduce((a, p) => (Number(p[3]) > Number(a) ? p[3] : a), prices[0][3]),
    dominant: null,
    contract_prices: prices.map(([contract_id, price, low, high]) => ({ contract_id, lines: 4, price, low, high, outlier: 0 as const, outlier_above: null })),
    contract_low:
      usual === null ? null : prices.reduce((a, p) => (Number(p[1]) < Number(a) ? p[1] : a), prices[0][1]),
    contract_high:
      usual === null ? null : prices.reduce((a, p) => (Number(p[1]) > Number(a) ? p[1] : a), prices[0][1]),
    ...extra,
  };
}

const gpType = cardType(
  1,
  "Генподряд",
  5,
  [
    [11, "9200.00", "8900.00", "9500.00"],
    [12, "9600.00", "9400.00", "9900.00"],
    [13, "9800.00", "9800.00", "9800.00"],
    [14, "10300.00", "10000.00", "10700.00"],
    [15, "11000.00", "10800.00", "11200.00"],
  ],
  "9800.00",
  { contractors: 3, dominant: { contractor_id: 31, contractor_title: "ООО «Северный ряд»", contracts: 3 } }
);
const finishType = cardType(
  2,
  "Отделка",
  2,
  [
    [21, "7400.00", "7200.00", "7600.00"],
    [22, "7900.00", "7700.00", "8100.00"],
  ],
  null
);

function cloudPoint(
  context_id: number,
  contract_id: number,
  variant_id: number,
  work_type_id: number,
  price: string,
  lines: number,
  ratio: string | null
): WorkPriceCloudPoint {
  const times = ratio === null ? 1 : Math.max(Number(ratio), 1 / Number(ratio));
  const outlier = times >= 3 ? 2 : times >= 2 ? 1 : 0;
  return {
    context_id,
    contract_id,
    variant_id,
    work_type_id,
    price,
    lines,
    ratio,
    outlier,
    outlier_above: outlier === 0 ? null : Number(ratio) > 1,
    in_filter: true,
  };
}

export const sampleWorkPriceCloud: WorkPriceCloudPoint[] = [
  cloudPoint(501, 11, 801, 1, "9200.00", 4, "0.94"),
  cloudPoint(501, 12, 801, 1, "9600.00", 4, "0.98"),
  cloudPoint(502, 13, 801, 1, "9800.00", 6, "1"),
  cloudPoint(502, 14, 801, 1, "10300.00", 3, "1.05"),
  cloudPoint(503, 15, 802, 1, "11000.00", 2, "1.12"),
  cloudPoint(504, 11, 801, 1, "34300.00", 1, "3.5"),
  cloudPoint(505, 13, 803, 1, "9900.00", 2, "1.01"),
  cloudPoint(506, 21, 801, 2, "7400.00", 2, null),
  cloudPoint(506, 22, 801, 2, "7900.00", 3, null),
];

function variant(
  id: number,
  values: Array<[string, string | null]>,
  contracts: number,
  lines: number,
  types: WorkPriceTypeStats[],
  flags: { single?: boolean; unspecified?: boolean } = {}
): WorkPriceVariant {
  return {
    variant_id: id,
    label: `Семья · ${values.map((v) => v[1] ?? "не уточнено").join(" · ")}`,
    values: values.map(([name, text], index) => ({
      parameter_id: 12 + index,
      name,
      value_id: text === null ? null : id,
      text,
    })),
    contracts,
    lines,
    types,
    single_contract: flags.single === true,
    unspecified: flags.unspecified === true,
  };
}

export const sampleWorkPriceVariants: WorkPriceVariant[] = [
  variant(801, [["Толщина, мм", "150"]], 4, 34, [gpType, finishType]),
  variant(802, [["Толщина, мм", "200"]], 3, 12, [gpType]),
  variant(803, [["Толщина, мм", "250"]], 1, 2, [cardType(1, "Генподряд", 1, [[13, "9900.00", "9800.00", "10000.00"]], null)], {
    single: true,
  }),
  variant(804, [["Толщина, мм", "300"]], 1, 2, [cardType(1, "Генподряд", 1, [[14, "12500.00", "12400.00", "12600.00"]], null)], {
    single: true,
  }),
  variant(805, [["Толщина, мм", null]], 2, 5, [cardType(1, "Генподряд", 2, [[11, "9000.00", "8800.00", "9300.00"], [12, "9100.00", "9000.00", "9200.00"]], null)], {
    unspecified: true,
  }),
];

export const sampleWorkPriceCard: WorkPriceFamilyResponse = {
  pool_version: "pool-v1",
  caption: { vat: "Суммы показаны без НДС (нетто).", inflation: null },
  inflation: null,
  target_month: null,
  single_rate: null,
  rate_options: ["20", "22"],
  family: {
    id: 701,
    title: "Устройство плит перекрытий монолитных",
    unit_id: 3,
    unit: "м³",
    category_id: 1,
    category: "Работа",
    can_edit: true,
  },
  filters: {
    work_types: [
      { key: 1, title: "Генподряд", count: 5 },
      { key: 2, title: "Отделка", count: 2 },
      { key: 3, title: "Инженерные системы", count: 0 },
    ],
    zones: [
      { key: "underground", title: "Подземная", count: 40 },
      { key: "aboveground", title: "Надземная", count: 12 },
    ],
    rate_classes: [{ key: 7, title: "Комфорт", count: 36 }],
    period: { from: "2024-03", to: "2026-06" },
    facets: [
      {
        parameter_id: 12,
        name: "Толщина, мм",
        values: [
          { key: "801", value_id: 801, text: "150", lines: 34 },
          { key: "802", value_id: 802, text: "200", lines: 12 },
          { key: "803", value_id: 803, text: "250", lines: 2 },
          { key: "none", value_id: null, text: null, lines: 5 },
          { key: "conflict", value_id: null, text: null, lines: 1 },
        ],
      },
    ],
  },
  types: [gpType, finishType],
  cloud: sampleWorkPriceCloud,
  variants: sampleWorkPriceVariants,
  excluded: { total: 14, by_reason: { lump: 6, no_unit: 5, archived: 3 } },
  query_applied: false,
  contract_refs: sampleWorkPriceContracts,
};

export const sampleWorkPriceContexts: Record<number, WorkPriceContext[]> = {
  801: [
    {
      context_id: 501,
      title: "Плита перекрытия, бетон B25, 150 мм",
      section: "Монолитные работы",
      zone: "underground",
      contracts: [
        { contract_id: 11, contract: sampleWorkPriceContracts["11"], price: "9200.00", lines: 4, ratio: "0.94" },
        { contract_id: 12, contract: sampleWorkPriceContracts["12"], price: "9600.00", lines: 4, ratio: "0.98" },
      ],
    },
    {
      context_id: 504,
      title: "Плита покрытия технического этажа",
      section: null,
      zone: null,
      contracts: [
        { contract_id: 11, contract: sampleWorkPriceContracts["11"], price: "34300.00", lines: 1, ratio: "3.5" },
      ],
    },
  ],
  802: [
    {
      context_id: 503,
      title: "Плита 200 мм, надземная часть",
      section: "Монолитные работы",
      zone: "aboveground",
      contracts: [{ contract_id: 15, contract: sampleWorkPriceContracts["15"], price: "11000.00", lines: 2, ratio: "1.12" }],
    },
  ],
};

export const sampleWorkPriceLines: Record<number, WorkPriceLine[]> = {
  501: [
    {
      position_item_id: 9001,
      title: "Устройство плиты перекрытия толщиной 150 мм",
      contract: sampleWorkPriceContracts["11"],
      section: "Монолитные работы",
      quantity: "120.500",
      unit: "м³",
      price: "8900.00",
      ratio: "0.91",
    },
    {
      position_item_id: 9002,
      title: "Бетонирование плиты, B25",
      contract: sampleWorkPriceContracts["12"],
      section: "Монолитные работы",
      quantity: "80.000",
      unit: "м³",
      price: "9800.00",
      ratio: "1",
    },
  ],
  504: [
    {
      position_item_id: 9010,
      title: "Плита покрытия технического этажа",
      contract: sampleWorkPriceContracts["11"],
      section: "Покрытие",
      quantity: "4.000",
      unit: "м³",
      price: "34300.00",
      ratio: "3.5",
    },
  ],
};

function deviation(id: number, value: string | null, shared: number): WorkPriceContractDeviation {
  return {
    contract_id: id,
    contract: sampleWorkPriceContracts[String(id)],
    work_type_id: sampleWorkPriceContracts[String(id)].work_type_id,
    deviation: value,
    shared,
  };
}

export const sampleWorkPriceContractsTab = {
  contracts: [deviation(11, "-0.12", 4), deviation(15, "0.18", 3)],
  early: [deviation(13, "0.04", 2), deviation(14, null, 0)],
};

export function sectionKindDefFixture(overrides: Partial<SectionKindDef> = {}): SectionKindDef {
  return {
    id: 1,
    work_category_id: 21,
    code: "2.4",
    article_title: "Ограждение котлована",
    work_type_id: 3,
    work_type_title: "Нулевой цикл",
    title: "Стена в грунте",
    unit_id: 2,
    unit_code: "M2",
    unit_label: "м² стены",
    description: "площадь стены: объём бетона, делённый на толщину.",
    divisor: "thickness",
    check_mode: "sum",
    min_objects: 1,
    sort_order: 20,
    version: 3,
    check_families: [{ id: 31, title: "Бетонирование стены", unit_code: "M3" }],
    excluded_families: [{ id: 32, title: "Грунтовые анкеры", unit_code: "PCS" }],
    ...overrides,
  };
}

/** Смета окна вида: участник этапа со сверенным объёмом; договор — `offer_id: null` и номер. */
export function sectionEstimateFixture(overrides: Partial<SectionEstimateView> = {}): SectionEstimateView {
  return {
    estimate_id: 9001,
    offer_id: 7001,
    contract_id: null,
    title: "Подрядчик А",
    number: null,
    has_rows: true,
    request_status: null,
    request_id: 61,
    volume: "4850.000000",
    volume_state: "confirmed",
    volume_reasons: [],
    model_volume: "4850.000000",
    check_volume: "4850.000000",
    net_total: null,
    model_basis: [],
    check_basis: [],
    model_unit_price: null,
    check_unit_price: null,
    price_state: "ok",
    unpriced: [],
    fingerprint: { volume: "fp-volume", price: "fp-price" },
    confirmations: [],
    ...overrides,
  };
}

export function sectionWindowFixture(
  estimates: SectionEstimateView[] = [sectionEstimateFixture()],
  kind: SectionKindDef = sectionKindDefFixture(),
  worker_on = true
): SectionKindWindow {
  return { kind, worker_on, estimates };
}

// ---------------------------------------------------------------------------
//  Ведомости до рассылки. Всё вымышлено: репозиторий публичный.
// ---------------------------------------------------------------------------

export function sheetRow(patch: Partial<SheetFindingRow> & { key: string; row_no: number }): SheetFindingRow {
  const row: SheetFindingRow = {
    kind: "work",
    number: null,
    article: null,
    title: "Аренда башенного крана",
    unit: "мес",
    quantity: "1",
    comment: null,
    chain: ["Подготовительные работы"],
    section: 13,
    part: 12,
    text: "1",
    editable: true,
    choices: [],
    context: [],
    decision: null,
    ...patch,
  };
  if (row.context.length === 0) {
    row.context = [
      {
        row_no: row.row_no,
        kind: row.kind,
        number: row.number,
        article: row.article,
        title: row.title,
        unit: row.unit,
        quantity: row.quantity,
        comment: row.comment,
      },
    ];
  }
  return row;
}

export function sheetGroup(
  patch: Partial<SheetFindingGroup> & { id: string; rows: SheetFindingRow[] }
): SheetFindingGroup {
  return {
    kind: "question",
    important: false,
    rule: "quantity_zero",
    column: "quantity",
    fragment: null,
    replacement: null,
    why: null,
    title: patch.rows[0].title,
    ...patch,
  };
}

export function sheetCounts(groups: SheetFindingGroup[]): SheetCounts {
  const open = groups.filter((g) => g.rows.some((r) => !r.decision));
  return {
    questions: open.filter((g) => g.kind === "question").length,
    typos: open.filter((g) => g.kind === "typo").length,
    articles: open.filter((g) => g.kind === "article").length,
    open: open.length,
    total: groups.length,
  };
}

/** Замечания всех видов; порядок в списке намеренно перемешан. */
export function sampleSheetGroups(): SheetFindingGroup[] {
  return [
    sheetGroup({
      id: "typo-1",
      kind: "typo",
      rule: "typo",
      column: "title",
      fragment: "гаранития",
      replacement: "гарантия",
      rows: [
        sheetRow({ key: "k-typo-1", row_no: 16, title: "Банковская гаранития на аванс", text: "Банковская гаранития на аванс", unit: "компл" }),
      ],
    }),
    sheetGroup({
      id: "q-zero",
      rows: [sheetRow({ key: "k-zero", row_no: 20, title: "Охрана площадки", quantity: "0", text: "0" })],
    }),
    sheetGroup({
      id: "art-1",
      kind: "article",
      rule: "article_missing",
      column: "article",
      replacement: "8.3. Двери, ворота, люки",
      rows: [
        sheetRow({
          key: "k-art-1",
          row_no: 61,
          kind: "section",
          number: "2.2.1",
          title: "Двери наружные",
          text: null,
          section: 40,
          part: 39,
          chain: ["Фасады"],
          choices: [
            { code: "8.3", label: "8.3. Двери, ворота, люки" },
            { code: "8.4", label: "8.4. Витражи" },
          ],
        }),
      ],
    }),
    sheetGroup({
      id: "art-2",
      kind: "article",
      rule: "article_missing",
      column: "article",
      rows: [
        sheetRow({
          key: "k-art-2",
          row_no: 18,
          kind: "section",
          number: "1.1.2",
          title: "Дополнительные мероприятия",
          text: null,
          choices: [
            { code: "1.1", label: "1.1. Содержание площадки" },
            { code: "1.2", label: "1.2. Обеспечение финансовых условий" },
          ],
        }),
      ],
    }),
    sheetGroup({
      id: "q-month",
      important: true,
      rule: "month_one",
      rows: [
        sheetRow({ key: "k-month-1", row_no: 23, title: "Аренда подъёмника" }),
        sheetRow({ key: "k-month-2", row_no: 24, title: "Аренда подъёмника" }),
      ],
    }),
    sheetGroup({
      id: "typo-2",
      kind: "typo",
      rule: "typo",
      column: "title",
      fragment: "мусра",
      replacement: "мусора",
      rows: [
        sheetRow({ key: "k-typo-2", row_no: 45, title: "Вывоз мусра", text: "Вывоз мусра", section: 40, part: 39, chain: ["Фасады"], unit: "т" }),
      ],
    }),
  ];
}

export function sampleSheet(patch: Partial<SheetCheck> = {}): SheetCheck {
  const groups = patch.groups ?? sampleSheetGroups();
  return {
    id: 1,
    revision: 1,
    filename: "Ведомость пример.xlsx",
    object: { id: 900, title: "ЖК «Берег»", area: "30000" },
    area: null,
    uploaded_by: { id: 1, email: "test@example.com" },
    uploaded_at: "2026-12-29T14:20:00+03:00",
    can_delete: true,
    sheet_name: "Лист1",
    looks_like_offer: false,
    work_rows: 42,
    parts: [
      { row_no: 12, number: "1", title: "Фиксированная часть" },
      { row_no: 39, number: "2", title: "Опциональная часть" },
    ],
    sections: [
      { row_no: 13, number: "1.1", title: "Подготовительные работы (аренда и прочее)", part: 12 },
      { row_no: 30, number: "1.2", title: "Котлован", part: 12 },
      { row_no: 40, number: "2.2", title: "Фасады", part: 39 },
    ],
    model: {
      total: null,
      done: 0,
      running: 0,
      queued: 0,
      waiting_budget: 0,
      budget_frees_at: null,
      needs_confirm: null,
      never_sent: true,
      failed: 0,
      failed_hashes: [],
      price_usd: null,
      retry_price_usd: "0.0000",
      worker_on: false,
      customer_names_missing: false,
    },
    ...patch,
    groups,
    counts: sheetCounts(groups),
  };
}

export function sampleSheetListItem(patch: Partial<SheetListItem> = {}): SheetListItem {
  return {
    id: 1,
    revision: 1,
    filename: "Ведомость пример.xlsx",
    object: { id: 900, title: "ЖК «Берег»", area: "30000" },
    area: null,
    uploaded_by: { id: 1, email: "test@example.com" },
    uploaded_at: "2026-12-29T14:20:00+03:00",
    can_delete: true,
    counts: { questions: 2, typos: 2, articles: 2, open: 6, total: 6 },
    estimate: {
      reason: null,
      month: "2026-12",
      vat_rate: "22",
      series: { id: 1, name: "ИПЦ" },
      low: { net: "2950819672.13", shown: "3600000000.00" },
      high: { net: "4426229508.20", shown: "5400000000.00" },
      counted: 10,
      total: 12,
      sections_without_article: 0,
      is_full: false,
      missing_index_years: [],
    },
    ...patch,
  };
}

export function sampleSheetList(): SheetListItem[] {
  return [
    sampleSheetListItem(),
    sampleSheetListItem({
      id: 2,
      filename: "Ведомость паркинг.xlsx",
      object: null,
      can_delete: false,
      uploaded_by: { id: 2, email: "other@example.com" },
      counts: { questions: 0, typos: 0, articles: 0, open: 0, total: 31 },
      estimate: {
        reason: "no_area",
        month: "2026-12",
        vat_rate: "22",
        series: { id: 1, name: "ИПЦ" },
        low: null,
        high: null,
        counted: 0,
        total: 0,
        sections_without_article: 0,
        is_full: false,
        missing_index_years: [],
      },
    }),
  ];
}

export function sampleModelState(patch: Partial<SheetModelState> = {}): SheetModelState {
  return {
    total: 8,
    done: 8,
    running: 0,
    queued: 0,
    waiting_budget: 0,
    budget_frees_at: null,
    needs_confirm: 0,
    never_sent: false,
    failed: 0,
    failed_hashes: [],
    price_usd: "0.0000",
    retry_price_usd: "0.0000",
    worker_on: true,
    customer_names_missing: false,
    ...patch,
  };
}

export function sampleOutgoingPart(patch: Partial<SheetOutgoingPart> = {}): SheetOutgoingPart {
  return {
    request_hash: "hash-a",
    header: "",
    lines: ["1|раздел 1|Стены|||", "2|работа|Кладка [объект] Norden|шт|5|"],
    row_nos: [12, 13],
    price_usd: "0.2500",
    reserve_usd: "0.3000",
    blocked: false,
    header_block: null,
    state: "new",
    ...patch,
  };
}

/** Окно отправки: две части, по строке на каждый род отказа. */
export function sampleOutgoing(patch: Partial<SheetOutgoing> = {}): SheetOutgoing {
  const row = (row_no: number, title: string, held: SheetOutgoing["rows"][number]["held"] = null) => ({
    row_no,
    kind: "work" as const,
    number: null,
    title,
    unit: "шт",
    quantity: "5",
    comment: null,
    held,
  });
  return {
    revision: 1,
    customer_names_missing: false,
    rows: [
      { ...row(12, "Стены"), kind: "section", number: "1", unit: null, quantity: null },
      row(13, "Кладка [объект] Norden"),
      row(14, "Фасад подрядчика", "dictionary"),
      row(15, "тел. +7 900 000-00-00", "mark"),
      row(16, "Уборка мусора", "skipped"),
      row(20, "Покраска Axis"),
    ],
    parts: [
      sampleOutgoingPart(),
      sampleOutgoingPart({
        request_hash: "hash-b",
        header: "Разделы, в которых начинается эта часть: 2 Отделка",
        lines: ["1|работа|Покраска Axis|шт|5|Комментарий Axis"],
        row_nos: [20],
      }),
    ],
    unfamiliar: [
      { word: "Norden", rows: [13], spellings: ["Norden"], group: "latin" },
      { word: "Axis", rows: [20], spellings: ["Axis"], group: "latin" },
    ],
    hidden: [
      { word: "ЖК «Берег»", mask: "[объект]", rows: [13], manual: false },
      { word: "Вяземский", mask: "[скрыто]", rows: [20], manual: true },
    ],
    held: [
      {
        row_no: 14,
        reason: "dictionary",
        detail: "фасадстрой",
        entry: { kind: "contractor", text: "фасадстрой" },
        releasable: true,
      },
      { row_no: 15, reason: "mark", detail: "phone", entry: null, releasable: false },
      { row_no: 16, reason: "skipped", detail: "", entry: null, releasable: false },
    ],
    releasable: [{ kind: "contractor", text: "фасадстрой", rows: [14], rows_hash: "rows-hash" }],
    blocked_rows: [],
    totals: { rows: 3, parts: 2, price_usd: "0.5000" },
    ...patch,
  };
}

const money = (shown: string) => ({ net: "1.00", shown });

/** Ориентир: три договора, две посчитанные статьи и две непосчитанные. */
export function sampleEstimate(patch: Partial<SheetEstimate> = {}): SheetEstimate {
  const rates = (values: [number, string][]) =>
    values.map(([contract_id, shown]) => ({
      contract_id,
      label: `Объект пример ${contract_id}`,
      per_sqm: money(shown),
    }));
  const article = (code: string, title: string) => ({ code, title, reason: null, contracts: 3, rates: [] });
  return {
    reason: null,
    month: "2026-12",
    vat_rate: "22",
    series: { id: 1, name: "ИПЦ", note: null },
    series_options: [
      { id: 1, name: "ИПЦ" },
      { id: 2, name: "Фактическая инфляция" },
    ],
    area: "30000",
    low: money("3600000000.00"),
    high: money("5400000000.00"),
    middle: money("4500000000.00"),
    middle_per_sqm: money("150000.00"),
    counted: 2,
    total: 4,
    sections_without_article: 3,
    is_full: false,
    missing_index_years: [],
    articles: [
      {
        ...article("1", "Подготовительные работы"),
        median: money("20000.00"),
        total: money("600000000.00"),
        rates: rates([[1, "13200.00"], [2, "20000.00"], [3, "37200.00"]]),
      },
      { ...article("2", "Котлован"), reason: "excluded", contracts: 3, median: null, total: null },
      {
        ...article("4", "Несущие конструкции"),
        median: money("130000.00"),
        total: money("3900000000.00"),
        rates: rates([[1, "120000.00"], [2, "130000.00"]]),
      },
      { ...article("8", "Лифты"), reason: "few_contracts", contracts: 2, median: null, total: null },
    ],
    points: [
      { contract_id: 1, label: "Объект пример 1", per_sqm: money("133200.00"), missing: [] },
      { contract_id: 2, label: "Объект пример 2", per_sqm: money("150000.00"), missing: [] },
      { contract_id: 3, label: "Объект пример 3", per_sqm: money("37200.00"), missing: ["4"] },
    ],
    accuracy: {
      limit: "0.2",
      compared: 2,
      within: 1,
      contracts: [
        { contract_id: 1, label: "Объект пример 1", error: "0.0500", coverage: "1.0000" },
        { contract_id: 2, label: "Объект пример 2", error: "-0.3600", coverage: "0.9500" },
        { contract_id: 3, label: "Объект пример 3", error: null, coverage: "0.5000" },
      ],
    },
    skipped: [
      { contract_id: 7, label: "Объект пример 7", reason: "no_estimate", years: [] },
      { contract_id: 8, label: "Объект пример 8", reason: "no_area", years: [] },
    ],
    ...patch,
  };
}
