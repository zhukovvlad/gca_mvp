import type { ContractListParams } from "./api/domain";
import type {
  ComparisonParams,
  ContractLineParams,
  FamilyCategoryFilter,
  ContextsParams,
  GroupSelector,
  GroupState,
  JournalDoubtsParams,
  JournalParams,
  MatrixParams,
  RateStandardParams,
  ReviewQueueParams,
  JobsStatus,
  SectionChainsParams,
  SuggestionsParams,
  WorkFamilyStatus,
  WorkPriceCardParams,
  WorkPricesListParams,
} from "@/types/domain";

/**
 * Ключи TanStack Query — централизованно, чтобы инвалидация не гадала.
 *
 * У каждой сущности есть корневой префикс (`*.all`): им инвалидируются сразу все
 * варианты фильтров после мутации. Точечный ключ со всеми параметрами нужен
 * кэшу, а инвалидация по префиксу — экрану: иначе после создания договора
 * обновлялся бы только тот список, чьи фильтры совпали с текущими.
 */
export const qk = {
  admin: {
    users: (q?: string, page?: number, pageSize?: number) =>
      ["admin", "users", q ?? "", page ?? 1, pageSize ?? 20] as const,
  },

  rateClasses: {
    all: ["rate-classes"] as const,
    list: () => ["rate-classes", "list"] as const,
  },

  sheets: {
    all: ["sheets"] as const,
    lists: ["sheets", "list"] as const,
    list: (objectId?: number) => ["sheets", "list", objectId ?? null] as const,
    one: (id: number) => ["sheets", "one", id] as const,
    outgoing: (id: number) => ["sheets", "outgoing", id] as const,
    estimates: (id: number) => ["sheets", "estimate", id] as const,
    estimate: (id: number, seriesId?: number) => ["sheets", "estimate", id, seriesId ?? null] as const,
  },

  objects: {
    all: ["objects"] as const,
    list: (params?: { q?: string; page?: number; page_size?: number }) =>
      ["objects", "list", params ?? {}] as const,
    one: (id: number) => ["objects", "one", id] as const,
    /** Карточка объекта «Объект первым»: лежит под `objects.all`, его инвалидация её накрывает. */
    card: (id: number) => ["objects", "card", id] as const,
    /**
     * Префикс ВСЕХ карточек объектов: список и записи объектов он не задевает. Мутации соседних
     * экранов (договор, тендер, отметка, импорт) не знают объект наверняка — договор может
     * переехать между объектами, — поэтому помечают устаревшими все карточки сразу.
     */
    cards: ["objects", "card"] as const,
  },

  workTypes: {
    all: ["work-types"] as const,
  },

  objectImages: {
    all: ["object-images"] as const,
  },

  contractors: {
    all: ["contractors"] as const,
    list: (params?: { q?: string; page?: number; page_size?: number }) =>
      ["contractors", "list", params ?? {}] as const,
  },

  contracts: {
    all: ["contracts"] as const,
    list: (params?: ContractListParams) => ["contracts", "list", params ?? {}] as const,
    card: (id: number) => ["contracts", "card", id] as const,
    importJobs: (id: number) => ["contracts", "import-jobs", id] as const,
    /** Ветка строки в смете: параметры адреса — часть ключа (другой месяц — другой ответ). */
    line: (contractId: number, positionItemId: number, params: ContractLineParams) =>
      ["contracts", "line", contractId, positionItemId, params] as const,
  },

  /** Подозрительные строки договоров: список по договору и счётчики (спека, раздел 3). */
  suspicious: {
    /** Префикс списка и счётчиков: его перечитывают мутации «не ошибки» и «ошибки в цене». */
    all: ["suspicious"] as const,
    list: (contractId: number | null) => ["suspicious", "list", contractId] as const,
    counts: ["suspicious", "counts"] as const,
  },

  importJobs: {
    all: ["import-jobs"] as const,
    one: (id: number) => ["import-jobs", id] as const,
  },

  review: {
    all: ["review"] as const,
    queue: (params?: ReviewQueueParams) => ["review", "queue", params ?? {}] as const,
    targets: (q: string, unitId?: number) => ["review", "targets", q, unitId ?? null] as const,
  },

  catalog: {
    all: ["catalog"] as const,
    search: (q: string, unitId?: number) => ["catalog", "search", q, unitId ?? null] as const,
  },

  rateStandards: {
    all: ["rate-standards"] as const,
    list: (params?: RateStandardParams) => ["rate-standards", "list", params ?? {}] as const,
  },

  units: {
    all: ["units"] as const,
  },

  // Аналитика фазы 6 (§6, §7.4–§7.5)
  settings: {
    all: ["settings"] as const,
  },

  passport: {
    all: ["passport"] as const,
    /**
     * Паспорт проекта по статьям классификатора (Ф6 фазы 7, задача 6).
     *
     * Корень НЕ заводится заново — `["passport"]` уже является префиксом ключа
     * `project`, поэтому инвалидация `qk.passport.all`, которая уже стоит в
     * `useUpdateObject` (пять корней, F5) и `useUpdateAppSettings`, накрывает
     * паспорт проекта ПО ПОСТРОЕНИЮ — без правки списка инвалидации. Так
     * обязательство 1, унаследованное из F5 («правка объекта обязана
     * перерисовать всё, где лежит его название»), закрывается для Ф6
     * бесплатно: свой отдельный корень (например `qk.projectPassport`)
     * выглядел бы так же удобно, но молча выпал бы из этой инвалидации, и ни
     * один существующий тест F5 этого не заметил бы — см. `queries.test.tsx`,
     * тест «корень паспорта переиспользован новым хуком».
     */
    project: (contractId: number) => ["passport", "project", contractId] as const,
  },

  /**
   * Стартовый дашборд (спека 2026-08-16). Два ключа под одним корнем: главная
   * и её админский таб диагностик — разные эндпоинты и разные права, но одна
   * поверхность, и инвалидируются они вместе.
   */
  dashboard: {
    all: ["dashboard"] as const,
    main: () => ["dashboard", "main"] as const,
    attention: () => ["dashboard", "attention"] as const,
  },

  matrix: {
    all: ["matrix"] as const,
    list: (params?: MatrixParams) => ["matrix", "list", params ?? {}] as const,
    cell: (contractId: number, catalogPositionId: number) =>
      ["matrix", "cell", contractId, catalogPositionId] as const,
  },

  /** Ряды индексов инфляции (спека 2026-08-18 §2.12). */
  inflationSeries: {
    all: ["inflation-series"] as const,
    list: (includeArchived = false) =>
      ["inflation-series", "list", includeArchived] as const,
    values: (id: number) => ["inflation-series", "values", id] as const,
  },

  /** Сравнение договоров по статьям классификатора (спека 2026-08-17, задача 8). */
  comparison: {
    all: ["comparison"] as const,
    get: (params?: ComparisonParams) => ["comparison", "get", params ?? {}] as const,
  },

  /** Тендерный контур (спека 2026-08-26-tenders-contour-design.md §2.13). */
  /** Виды разделов главного объёма, окно вида и запрос модели. */
  sectionKinds: {
    all: ["section-kinds"] as const,
    list: ["section-kinds", "list"] as const,
    window: (kindId: number, tenderId: number, roundId: number, singleRate: string | null = null) =>
      ["section-kinds", "window", kindId, tenderId, roundId, singleRate] as const,
    request: (requestId: number) => ["section-kinds", "request", requestId] as const,
    /** Ключ записей: пока запись идёт, прежние цифры под слоем пересчёта. */
    writes: ["section-kinds", "write"] as const,
  },

  tenders: {
    all: ["tenders"] as const,
    list: (params?: { q?: string; page?: number; page_size?: number }) =>
      ["tenders", "list", params ?? {}] as const,
    card: (id: number) => ["tenders", "card", id] as const,
    /** Префикс всех карточек тендеров: список и сводки этапов он не задевает. */
    cards: ["tenders", "card"] as const,
    roundJobs: (tenderId: number, roundId: number) =>
      ["tenders", "round-jobs", tenderId, roundId] as const,
    /** Свод по этапам одного участника (спека 2026-08-27-stage-summary-design.md §2.16). */
    stageSummary: (tenderId: number, offerIds: number[]) =>
      ["tenders", "stage-summary", tenderId, [...offerIds].sort((a, b) => a - b)] as const,
    /**
     * Разложение статьи свода (спека 2026-08-30-position-drilldown-design.md
     * §2.12). Ключ канонический: сортировка offerIds — иначе тот же выбор,
     * поданный в другом порядке, создал бы вторую запись кэша вместо
     * попадания в ту же.
     */
    stagePositions: (tenderId: number, workCategoryId: number, offerIds: number[]) =>
      ["tenders", "stage-positions", tenderId, workCategoryId,
       [...offerIds].sort((a, b) => a - b)] as const,
    /**
     * Префикс свода И разложения по этапам одного тендера — инвалидировать
     * ВСЕ комбинации `offerIds` (а у разложения ещё и `workCategoryId`) разом,
     * не зная заранее, какой выбор сейчас открыт на экране (ревью PR #35,
     * finding 2). Раунд после ЗАМЕНЫ переиспользует ТУ ЖЕ строку `Offer`
     * (`services/round_import.py`: `on_conflict_do_nothing` по
     * `(round_id, package_id)`), так что id предложений не меняются, и точечный
     * ключ (`stageSummary`/`stagePositions` с конкретными `offerIds`) навсегда
     * остался бы прежним — прогадать выбор невозможно, только инвалидировать
     * ВЕСЬ префикс тендера. `staleTime: Infinity` у `useStagePositions` (§6.3)
     * делает это ЕДИНСТВЕННЫМ способом освежить кэш разложения — без рефетча
     * по времени и без смены ключа сам хук никогда не перезапросит данные
     * заново.
     *
     * По умолчанию `invalidateQueries` матчит ПО ПРЕФИКСУ (`exact: false`), так
     * что `["tenders", "stage-summary", tenderId]` попадает во ВСЕ записи
     * `qk.tenders.stageSummary(tenderId, любые offerIds)`, а
     * `["tenders", "stage-positions", tenderId]` — во ВСЕ записи
     * `qk.tenders.stagePositions(tenderId, любой workCategoryId, любые
     * offerIds)`. Отдельные функции здесь — а не общий `qk.tenders.all` —
     * чтобы не задевать `tenders.list`/`tenders.card`/`tenders.roundJobs`
     * тем же вызовом: они инвалидируются отдельно, своей логикой.
     */
    stageSummaryForTender: (tenderId: number) => ["tenders", "stage-summary", tenderId] as const,
    stagePositionsForTender: (tenderId: number) => ["tenders", "stage-positions", tenderId] as const,
    /** Нераспределённое раунда (спека этапного разноса §2.3). */
    roundUnallocated: (tenderId: number, roundId: number) => ["tenders", "round-unallocated", tenderId, roundId] as const,
    /** Кандидаты на привязку к отметке победителя (спека Б2 §2.6). */
    contractCandidates: (tenderId: number, awardId: number) =>
      ["tenders", "contract-candidates", tenderId, awardId] as const,
    /**
     * «Против нашей цены» (спека 4а §2.12). Все ключи — под одним префиксом
     * `["tenders", "our-price", …]`, отдельно от прочих ключей тендера, и
     * иерархичны: `ourPriceOffersOfRound` — префикс всех разборов этапа,
     * `ourPriceLinesOfOffer` — префикс всех панелей строк участника. Новый ответ
     * этапа инвалидирует первый, новый ответ разбора — второй; ряд ИПЦ (или его
     * отсутствие, `null`) и единая ставка показа (`null` — без неё) — хвост ключа: ставка
     * последняя. Префиксы по ряду и ставке накрывают все положения.
     */
    ourPriceRound: (tenderId: number, roundId: number, seriesId: number | null, singleRate: string | null = null) =>
      ["tenders", "our-price", "round", tenderId, roundId, seriesId, singleRate] as const,
    ourPriceOffersOfRound: (tenderId: number, roundId: number) =>
      ["tenders", "our-price", "offer", tenderId, roundId] as const,
    ourPriceOffer: (
      tenderId: number,
      roundId: number,
      offerId: number,
      seriesId: number | null,
      singleRate: string | null = null
    ) => ["tenders", "our-price", "offer", tenderId, roundId, offerId, seriesId, singleRate] as const,
    ourPriceLinesOfOffer: (tenderId: number, roundId: number, offerId: number) =>
      ["tenders", "our-price", "line", tenderId, roundId, offerId] as const,
    ourPriceLine: (
      tenderId: number,
      roundId: number,
      offerId: number,
      positionItemId: number,
      level: string | null,
      scope: string | null,
      seriesId: number | null,
      /** Правило пользователя (спека А12 §5 п. 3): отсортированный список или `null` - правило каталога. */
      ignore: number[] | null = null,
      singleRate: string | null = null,
      /** Подключённые виды договоров (`extra_work_types`): «3,none» в порядке запроса или `null` без них. */
      extraWorkTypes: string | null = null
    ) =>
      [
        "tenders",
        "our-price",
        "line",
        tenderId,
        roundId,
        offerId,
        positionItemId,
        level,
        scope,
        seriesId,
        ignore === null ? null : [...ignore].sort((a, b) => a - b),
        singleRate,
        extraWorkTypes,
      ] as const,
    /** Поиск справочных строк строки КП: под префиксом панелей, решение по строке обновляет и его. */
    ourPriceReferenceSearch: (
      tenderId: number,
      roundId: number,
      offerId: number,
      positionItemId: number,
      query: string,
      units: string,
      seriesId: number | null,
      singleRate: string | null = null,
      /** Подключённые виды договоров (`extra_work_types`): «3,none» или `null` без них. */
      extraWorkTypes: string | null = null
    ) =>
      [
        "tenders",
        "our-price",
        "line",
        tenderId,
        roundId,
        offerId,
        positionItemId,
        "reference-search",
        query,
        units,
        seriesId,
        singleRate,
        extraWorkTypes,
      ] as const,
    /** Префиксы по ряду ИПЦ: все ряды (и `null`) одного этапа, разбора, панелей. */
    ourPriceRoundAllSeries: (tenderId: number, roundId: number) =>
      ["tenders", "our-price", "round", tenderId, roundId] as const,
    ourPriceOfferAllSeries: (tenderId: number, roundId: number, offerId: number) =>
      ["tenders", "our-price", "offer", tenderId, roundId, offerId] as const,
    ourPriceLinesOfRound: (tenderId: number, roundId: number) =>
      ["tenders", "our-price", "line", tenderId, roundId] as const,
    /**
     * Файл подрядчику (спека 4б §2.11): предпросмотр и список отправленных. Предпросмотр
     * ключуется рядом ИПЦ, как разбор; `kpFilePreviewOfOffer` - префикс всех его рядов,
     * `kpFilePreviewsOfRound` - всех офферов этапа.
     */
    kpFilePreviewsOfRound: (tenderId: number, roundId: number) =>
      ["tenders", "kp-file", "preview", tenderId, roundId] as const,
    kpFilePreviewOfOffer: (tenderId: number, roundId: number, offerId: number) =>
      ["tenders", "kp-file", "preview", tenderId, roundId, offerId] as const,
    kpFilePreview: (tenderId: number, roundId: number, offerId: number, seriesId: number | null) =>
      ["tenders", "kp-file", "preview", tenderId, roundId, offerId, seriesId] as const,
    /** «Наш договор класса» на карточке: под префиксом `ourPriceAll`, медиана та же, что у этапа. */
    ourClass: (tenderId: number) => ["tenders", "our-price", "our-class", tenderId] as const,
    /** Все экраны «Против нашей цены» разом (решения лестницы меняют аналоги везде). */
    ourPriceAll: ["tenders", "our-price"] as const,
    /** Все предпросмотры файла подрядчику, без списка отправленных. */
    kpFilePreviewsAll: ["tenders", "kp-file", "preview"] as const,
    kpSentFiles: (tenderId: number, roundId: number, offerId: number) =>
      ["tenders", "kp-file", "sent", tenderId, roundId, offerId] as const,
  },

  /** Семьи работ (спека 2026-09-22-catalog-families-design.md §2.7, §2.10). */
  workFamilies: {
    all: ["work-families"] as const,
    list: (status?: WorkFamilyStatus, unitId?: number, categoryId?: FamilyCategoryFilter) =>
      ["work-families", "list", status ?? "any", unitId ?? null, categoryId ?? null] as const,
    /** Схема и варианты семьи (спека 2026-10-02-catalog-variants-design.md §2.12). */
    schema: (familyId: number) => ["work-families", "schema", familyId] as const,
    /** Префикс схем всех семей: решение зоны меняет аналоги всюду, схема семьи показывает признак. */
    schemasAll: ["work-families", "schema"] as const,
    variants: (familyId: number) => ["work-families", "variants", familyId] as const,
    /** Связи семьи (спека справочных аналогов §2.16) и префикс связей всех семей. */
    links: (familyId: number) => ["work-families", "links", familyId] as const,
    linksAll: ["work-families", "links"] as const,
  },

  /** Единица по введённому имени и число живых заданий предложений (смена единицы семьи). */
  unitBusy: (unitName: string) => ["unit-busy-jobs", unitName] as const,

  /** Справочник категорий семей (спека 3б §2.9). */
  familyCategories: {
    all: ["family-categories"] as const,
    list: () => ["family-categories", "list"] as const,
  },

  /** Открытие семей: блок по единицам и черновики последнего открытия (спека 3б §2.12). */
  discovery: {
    all: ["discovery"] as const,
    units: () => ["discovery", "units"] as const,
    draftsAll: ["discovery", "drafts"] as const,
    /** Ключ несёт id последнего выполненного открытия: новое открытие — новый запрос. */
    drafts: (unitId: number | null, draftsJobId: number | null) =>
      ["discovery", "drafts", unitId, draftsJobId] as const,
  },

  /** Контексты каталога — очередь и карточка (спека §2.10). */
  semanticContexts: {
    all: ["semantic-contexts"] as const,
    list: (params?: ContextsParams) => ["semantic-contexts", "list", params ?? {}] as const,
    card: (id: number) => ["semantic-contexts", "card", id] as const,
    /** Страница членств группы (спека §2.8 п. 3) — ключует контекст, селектор группы, фильтр состояния и страницу. */
    groupMembers: (
      contextId: number,
      selector: GroupSelector,
      state: GroupState,
      page: number,
      pageSize: number
    ) => ["semantic-contexts", "group-members", contextId, selector, state, page, pageSize] as const,
  },

  /** «Журнал ИИ»: страница ленты и запись с подробностями (спека упрощения каталога §2.7). */
  journal: {
    all: ["semantic-journal"] as const,
    list: (params: JournalParams) => ["semantic-journal", "list", params] as const,
    item: (id: number) => ["semantic-journal", "item", id] as const,
    /** Отбор «ИИ сомневается» (спека пересмотра семей §7.3). */
    doubts: (params: JournalDoubtsParams) => ["semantic-journal", "doubts", params] as const,
  },

  /** Экран «Предложения»: очередь предложений и сводка шапки (спека semantic-suggestions §2.12). */
  semanticQueue: {
    all: ["semantic-queue"] as const,
    /** Префикс всех очередей предложений (любые фильтры) — инвалидация решений. */
    suggestionsAll: ["semantic-queue", "suggestions"] as const,
    /** Префикс обоих списков заданий («Ошибки» и «Задержанные»). */
    jobsAll: ["semantic-queue", "jobs"] as const,
    suggestions: (params: SuggestionsParams) => ["semantic-queue", "suggestions", params] as const,
    status: ["semantic-queue", "status"] as const,
    /** Сводка волны пересмотра семей (без кэша на сервере). */
    wave: (waveId: number) => ["semantic-queue", "wave", waveId] as const,
    jobs: (status: JobsStatus) => ["semantic-queue", "jobs", status] as const,
    /** Очередь «Зоны» (лестница аналогов §2.17): префикс и ключ с фильтром, поиском и страницей. */
    zonesAll: ["semantic-queue", "zones"] as const,
    zones: (params: SectionChainsParams) => ["semantic-queue", "zones", params] as const,
    /** Одна цепочка (карточка входа по ссылке): под префиксом «Зоны», решение перечитывает её тем же сбросом. */
    zoneChain: (chainId: number) => ["semantic-queue", "zones", "chain", chainId] as const,
    /** Очередь «Можно отпустить»: префикс и ключ страницы. */
    releasableAll: ["semantic-queue", "releasable"] as const,
    releasable: (page: number) => ["semantic-queue", "releasable", page] as const,
  },

  /** «Цены работ»: правка состава инвалидирует `all` — и список, и карточки сразу. */
  workPrices: {
    all: ["work-prices"] as const,
    list: (params: WorkPricesListParams) => ["work-prices", "list", params] as const,
    /** Всё, что карточка семьи держит в кэше: сама карточка, раскрытия и вкладка — один сброс при смене версии пула. */
    familyAll: (familyId: number) => ["work-prices", "family", familyId] as const,
    family: (familyId: number, params: WorkPriceCardParams) =>
      ["work-prices", "family", familyId, "card", params] as const,
    contexts: (familyId: number, variantId: number, params: WorkPriceCardParams) =>
      ["work-prices", "family", familyId, "contexts", variantId, params] as const,
    lines: (familyId: number, contextId: number, params: WorkPriceCardParams) =>
      ["work-prices", "family", familyId, "lines", contextId, params] as const,
    contracts: (familyId: number, params: WorkPriceCardParams) =>
      ["work-prices", "family", familyId, "contracts", params] as const,
  },
};
