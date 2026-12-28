/**
 * Транспорт для эндпоинтов фазы 5 (AGENTS.md §7).
 *
 * `baseURL` клиента — `"/api"`, а эндпоинты фазы 4–5 живут на `/api/v1/...`,
 * поэтому пути здесь начинаются с `/v1` и `/api` НЕ дублируется (грабли §7
 * брифинга).
 */
import api from "@/lib/api";
import type { ID } from "@/types/common";
import type {
  AcceptTargetDecisionInput,
  ContractLine,
  ContractLineParams,
  BasisKey,
  NotErrorDecision,
  SuspiciousCounts,
  SuspiciousLinesResponse,
  AcceptTargetDecisionResult,
  AcceptTransferInput,
  AcceptTransferResult,
  ArchiveContextInput,
  AssignFamilyInput,
  NewFamilyMoveInput,
  NewFamilyMoveResult,
  PendingFingerprint,
  ConfirmKindInput,
  ContextCardData,
  ContextsPage,
  ContextsParams,
  JournalItem,
  JournalItemDetail,
  JournalPage,
  JournalDoubtsPage,
  JournalDoubtsParams,
  JournalParams,
  ConfirmSuggestionsResult,
  ActivateDiscoveryInput,
  ActivationOutcome,
  CreateFamilyFromSuggestionInput,
  DiscoveryDraftsResponse,
  DiscoveryPreview,
  DiscoveryUnitRow,
  DraftEditInput,
  DraftMergeTarget,
  DraftActionResult,
  FamilyCategory,
  UnitBusyLookup,
  FamilyCategoryFilter,
  FamilyCategoryInput,
  FamilyChangeResult,
  FamilyLinkBody,
  FamilyLinkView,
  FamilySchema,
  FamilyVariant,
  JobsResponse,
  MergeValuesInput,
  MergeValuesResult,
  PositionKindResult,
  PositionMarkKind,
  RebuildSchemaResult,
  ResolveOffListInput,
  SchemaEditDraft,
  SchemaEditSummary,
  JobsStatus,
  PrivacyMatch,
  QueueStatus,
  ReleasableProposalList,
  AcceptAllReleasableResult,
  AcceptAllZonesResult,
  SectionChainList,
  SectionConfirmSubject,
  SectionKindChanges,
  SectionKindDef,
  SectionKindPreview,
  SectionKindWindow,
  SectionRequestView,
  SectionChainRow,
  SectionChainsParams,
  SectionZone,
  ReaskPreview,
  ReconcileResult,
  WaveRollbackPreview,
  WaveRollbackResult,
  WaveSummary,
  SuggestionQueue,
  SuggestionsParams,
  InflationSeries,
  InflationSeriesInput,
  InflationSeriesPatch,
  InflationSeriesValue,
  BatchKindResult,
  CatalogPositionRow,
  CategoryOverrideChangeSummary,
  ClearRoundCategoryOverrideInput,
  ContractCandidate,
  ContractCard,
  ContractFromAwardInput,
  ContractFromAwardResult,
  ContractImportJob,
  ContractInput,
  ContractRow,
  Contractor,
  ContractorInput,
  Decimal,
  EstimateVatState,
  GroupMemberIdsResult,
  GroupMembersPage,
  GroupSelector,
  GroupState,
  ImportJob,
  ManualKind,
  MergeContextsResult,
  MergeResult,
  MoveMembersInput,
  MoveMembersResult,
  ObjectCard,
  ObjectImage,
  ObjectImageUploadResult,
  ObjectItem,
  ObjectInput,
  Paginated,
  RateClass,
  RateClassInput,
  RateStandard,
  RateStandardInput,
  RateStandardParams,
  ReapproveInput,
  ReapproveResult,
  ReviewQueueItem,
  ReviewQueueParams,
  RoundImportJob,
  RoundInput,
  AgreedBasis,
  KpFilePreview,
  KpSentFileItem,
  LineIds,
  LumpVerdict,
  OurPriceLineView,
  ReferenceSearchResult,
  ReferenceTargetBody,
  ReferenceUnits,
  OurPriceOffer,
  OurPriceRound,
  RungLevel,
  RungScope,
  RoundUnallocated,
  SetNameRoleInput,
  SetRoundCategoryOverrideInput,
  SplitContextInput,
  SplitContextResult,
  StaleGroupTransferInput,
  StaleGroupTransferResult,
  StagePositions,
  StageSummary,
  TenderCard,
  TenderOurClass,
  TenderInput,
  TenderRow,
  TransferProposalResponse,
  UploadEstimateInput,
  UploadRoundInput,
  Unit,
  WorkType,
  WorkFamily,
  WorkFamilyInput,
  WorkFamilyPatch,
  WorkPriceCardParams,
  WorkPriceContextsResponse,
  WorkPriceContractsResponse,
  WorkPriceFamilyResponse,
  WorkPriceLinesResponse,
  WorkPricesListParams,
  WorkPricesListResponse,
} from "@/types/domain";

// ---------------------------------------------------------------------------
//  Справочники
// ---------------------------------------------------------------------------

export const referencesApi = {
  listRateClasses: (): Promise<RateClass[]> =>
    api.get<RateClass[]>("/v1/rate-classes").then((r) => r.data),

  createRateClass: (input: RateClassInput): Promise<RateClass> =>
    api.post<RateClass>("/v1/rate-classes", input).then((r) => r.data),

  updateRateClass: (id: number, input: Partial<RateClassInput>): Promise<RateClass> =>
    api.patch<RateClass>(`/v1/rate-classes/${id}`, input).then((r) => r.data),

  deleteRateClass: (id: number): Promise<void> =>
    api.delete(`/v1/rate-classes/${id}`).then(() => undefined),

  listObjects: (params?: { q?: string; page?: number; page_size?: number }): Promise<Paginated<ObjectItem>> =>
    api.get<Paginated<ObjectItem>>("/v1/objects", { params }).then((r) => r.data),

  getObject: (id: number): Promise<ObjectItem> =>
    api.get<ObjectItem>(`/v1/objects/${id}`).then((r) => r.data),

  /** Карточка объекта: запись, тендеры и договоры одним запросом (спека «Объект первым» §3.4). */
  getObjectCard: (id: number): Promise<ObjectCard> =>
    api.get<ObjectCard>(`/v1/objects/${id}/card`).then((r) => r.data),

  createObject: (input: ObjectInput): Promise<ObjectItem> =>
    api.post<ObjectItem>("/v1/objects", input).then((r) => r.data),

  updateObject: (id: number, input: Partial<ObjectInput>): Promise<ObjectItem> =>
    api.patch<ObjectItem>(`/v1/objects/${id}`, input).then((r) => r.data),

  /** `409` при договорах или тендерах — текст отказа показывает вызывающий. */
  deleteObject: (id: number): Promise<void> =>
    api.delete(`/v1/objects/${id}`).then(() => undefined),

  listContractors: (params?: { q?: string; page?: number; page_size?: number }): Promise<Paginated<Contractor>> =>
    api.get<Paginated<Contractor>>("/v1/contractors", { params }).then((r) => r.data),

  createContractor: (input: ContractorInput): Promise<Contractor> =>
    api.post<Contractor>("/v1/contractors", input).then((r) => r.data),

  updateContractor: (id: number, input: Partial<ContractorInput>): Promise<Contractor> =>
    api.patch<Contractor>(`/v1/contractors/${id}`, input).then((r) => r.data),

  listUnits: (): Promise<Unit[]> => api.get<Unit[]>("/units").then((r) => r.data),
};

// ---------------------------------------------------------------------------
//  Договоры
// ---------------------------------------------------------------------------

export interface ContractListParams {
  q?: string;
  object_id?: number;
  contractor_id?: number;
  rate_class_id?: number;
  page?: number;
  page_size?: number;
}

export const contractsApi = {
  list: (params?: ContractListParams): Promise<Paginated<ContractRow>> =>
    api.get<Paginated<ContractRow>>("/v1/contracts", { params }).then((r) => r.data),

  get: (id: number): Promise<ContractCard> =>
    api.get<ContractCard>(`/v1/contracts/${id}`).then((r) => r.data),

  importJobs: (id: number): Promise<ContractImportJob[]> =>
    api.get<ContractImportJob[]>(`/v1/contracts/${id}/import-jobs`).then((r) => r.data),

  /** Ветка строки в смете договора (спека «Строка в смете договора» §2). */
  line: (
    contractId: number,
    positionItemId: number,
    params: ContractLineParams
  ): Promise<ContractLine> =>
    api
      .get<ContractLine>(`/v1/contracts/${contractId}/lines/${positionItemId}`, { params })
      .then((r) => r.data),

  create: (input: ContractInput): Promise<ContractCard> =>
    api.post<ContractCard>("/v1/contracts", input).then((r) => r.data),

  update: (id: number, input: Partial<ContractInput>): Promise<ContractCard> =>
    api.patch<ContractCard>(`/v1/contracts/${id}`, input).then((r) => r.data),

  remove: (id: number): Promise<void> =>
    api.delete(`/v1/contracts/${id}`).then(() => undefined),

  /** Снять основание «по тендеру»: договор и смета остаются (спека Б2 §2.6). */
  unlinkTenderAward: (id: number): Promise<ContractCard> =>
    api.delete<ContractCard>(`/v1/contracts/${id}/tender-award`).then((r) => r.data),

  /**
   * «Взять смету из КП победителя» (спека «Объект первым» §3.5): `202` с заданием
   * импорта; смета появится, когда оно завершится.
   */
  takeAwardKp: (id: number): Promise<{ job: ImportJob }> =>
    api.post<{ job: ImportJob }>(`/v1/contracts/${id}/estimate-from-award`).then((r) => r.data),
};

// ---------------------------------------------------------------------------
//  «Объект первым»: виды работ и библиотека картинок (спека §3.1, §3.6)
// ---------------------------------------------------------------------------

export const workTypesApi = {
  list: (): Promise<WorkType[]> => api.get<WorkType[]>("/v1/work-types").then((r) => r.data),
  create: (title: string): Promise<WorkType> =>
    api.post<WorkType>("/v1/work-types", { title }).then((r) => r.data),
  update: (id: number, title: string): Promise<WorkType> =>
    api.patch<WorkType>(`/v1/work-types/${id}`, { title }).then((r) => r.data),
  remove: (id: number): Promise<void> =>
    api.delete(`/v1/work-types/${id}`).then(() => undefined),
};

export const objectImagesApi = {
  list: (): Promise<ObjectImage[]> =>
    api.get<ObjectImage[]>("/v1/object-images").then((r) => r.data),
  /** Загрузка — `multipart` с полем `file`, как у `estimatesApi.upload`. */
  upload: (file: File): Promise<ObjectImageUploadResult> => {
    const form = new FormData();
    form.append("file", file);
    return api.post<ObjectImageUploadResult>("/v1/object-images", form).then((r) => r.data);
  },
  rename: (id: number, title: string): Promise<ObjectImage> =>
    api.patch<ObjectImage>(`/v1/object-images/${id}`, { title }).then((r) => r.data),
  remove: (id: number): Promise<void> =>
    api.delete(`/v1/object-images/${id}`).then(() => undefined),
};

/**
 * Адрес файла картинки. `<img>` идёт мимо axios, поэтому адрес собирается строкой
 * от того же `/api`, что у `baseURL` клиента: файл отдаёт `GET /v1/object-images/{id}/{kind}`.
 */
export function objectImageUrl(id: number, kind: "cover" | "preview"): string {
  return `/api/v1/object-images/${id}/${kind}`;
}

// ---------------------------------------------------------------------------
//  Загрузка смет и задания импорта (контракты фазы 4)
// ---------------------------------------------------------------------------

export const estimatesApi = {
  /**
   * Загрузка сметы. Отвечает `202` с заданием в статусе `pending` — смета
   * появится позже, и экран обязан это показывать, а не считать загрузку
   * завершённой (грабли §7 брифинга).
   *
   * `409` — не ошибка, а развилка: смета уже есть, нужен `replace=true`
   * (право `admin`).
   */
  upload: ({ file, contract_id, amendment_no, replace }: UploadEstimateInput): Promise<ImportJob> => {
    const form = new FormData();
    form.append("file", file);
    form.append("contract_id", String(contract_id));
    if (amendment_no !== null && amendment_no !== undefined) {
      form.append("amendment_no", String(amendment_no));
    }
    if (replace) form.append("replace", "true");
    return api.post<ImportJob>("/v1/estimates/upload", form).then((r) => r.data);
  },

  getJob: (jobId: number): Promise<ImportJob> =>
    api.get<ImportJob>(`/v1/import-jobs/${jobId}`).then((r) => r.data),

  /**
   * Скачивание исходника — **через API-клиент, а не ссылкой** `<a href>`.
   *
   * Экран обязан различать 404 («задания нет») и 410 («запись аудита есть, файл
   * удалён ретенцией §8») — это требование §5. Обычная ссылка отдала бы разбор
   * статуса браузеру, и человек увидел бы сырой JSON вместо объяснения, какой из
   * двух случаев произошёл.
   */
  downloadFile: (jobId: number): Promise<Blob> =>
    api
      .get<Blob>(`/v1/import-jobs/${jobId}/file`, { responseType: "blob" })
      .then((r) => r.data),

  /**
   * Правка ставок НДС сметы (спека пересчёта §2.7).
   *
   * Ответ идёт через `decimal_json` на бэкенде (`routers/estimate_vat.py`) —
   * ставки и время приезжают строками, а не `float`/`number`: `Decimal` во
   * фронте — это строка (`types/domain.ts:13`), и приводить их к `number`
   * здесь нельзя ни на входе, ни на выходе (§3).
   */
  setVat: (
    estimateId: ID,
    input: { base_override?: Decimal | null; target?: Decimal | null }
  ): Promise<EstimateVatState> =>
    api.patch<EstimateVatState>(`/v1/estimates/${estimateId}/vat`, input).then((r) => r.data),
};

// ---------------------------------------------------------------------------
//  Каталог и ручной матчинг
// ---------------------------------------------------------------------------

export const catalogApi = {
  search: (q: string, unit_id?: number): Promise<CatalogPositionRow[]> =>
    api
      .get<CatalogPositionRow[]>("/v1/catalog-positions", { params: { q, unit_id } })
      .then((r) => r.data),
};

export const reviewApi = {
  queue: (params?: ReviewQueueParams): Promise<Paginated<ReviewQueueItem>> =>
    api.get<Paginated<ReviewQueueItem>>("/v1/review/queue", { params }).then((r) => r.data),

  targets: (q: string, unit_id?: number): Promise<CatalogPositionRow[]> =>
    api
      .get<CatalogPositionRow[]>("/v1/review/targets", { params: { q, unit_id } })
      .then((r) => r.data),

  merge: (toReviewId: number, targetId: number): Promise<MergeResult> =>
    api
      .post<MergeResult>(`/v1/review/${toReviewId}/merge`, { target_id: targetId })
      .then((r) => r.data),

  setKind: (toReviewId: number, kind: ManualKind): Promise<CatalogPositionRow> =>
    api.post<CatalogPositionRow>(`/v1/review/${toReviewId}/kind`, { kind }).then((r) => r.data),

  batchKind: (ids: number[], kind: ManualKind): Promise<BatchKindResult> =>
    api.post<BatchKindResult>("/v1/review/batch-kind", { ids, kind }).then((r) => r.data),
};

// ---------------------------------------------------------------------------
//  Нормативы
// ---------------------------------------------------------------------------

/**
 * Ряды индексов инфляции (спека 2026-08-18 §2.12). `DELETE` нет нигде: ошибочное
 * значение исправляется правкой, ненужный ряд архивируется через `is_active`.
 */
export const inflationSeriesApi = {
  list: (includeArchived = false): Promise<InflationSeries[]> =>
    api
      .get<InflationSeries[]>("/v1/inflation-series", {
        params: includeArchived ? { include_archived: 1 } : undefined,
      })
      .then((r) => r.data),

  values: (id: ID): Promise<InflationSeriesValue[]> =>
    api.get<InflationSeriesValue[]>(`/v1/inflation-series/${id}/values`).then((r) => r.data),

  create: (input: InflationSeriesInput): Promise<InflationSeries> =>
    api.post<InflationSeries>("/v1/inflation-series", input).then((r) => r.data),

  update: (id: ID, input: InflationSeriesPatch): Promise<InflationSeries> =>
    api.patch<InflationSeries>(`/v1/inflation-series/${id}`, input).then((r) => r.data),
};

export const rateStandardsApi = {
  list: (params?: RateStandardParams): Promise<Paginated<RateStandard>> =>
    api.get<Paginated<RateStandard>>("/v1/rate-standards", { params }).then((r) => r.data),

  create: (input: RateStandardInput): Promise<RateStandard> =>
    api.post<RateStandard>("/v1/rate-standards", input).then((r) => r.data),

  update: (id: number, input: Partial<RateStandardInput>): Promise<RateStandard> =>
    api.patch<RateStandard>(`/v1/rate-standards/${id}`, input).then((r) => r.data),

  reapprove: (id: number, input: ReapproveInput): Promise<ReapproveResult> =>
    api.post<ReapproveResult>(`/v1/rate-standards/${id}/reapprove`, input).then((r) => r.data),

  remove: (id: number): Promise<void> =>
    api.delete(`/v1/rate-standards/${id}`).then(() => undefined),
};

// ---------------------------------------------------------------------------
//  Тендерный контур (спека 2026-08-26-tenders-contour-design.md §2.13, §2.14)
// ---------------------------------------------------------------------------

/** Адрес разбора участника: общая часть путей предпросмотра, выгрузки и отправленных файлов. */
const offerUrl = (tenderId: number, roundId: number, offerId: number) =>
  `/v1/tenders/${tenderId}/rounds/${roundId}/our-price/offers/${offerId}`;

/**
 * Параметры цен четырёх чтений «Против нашей цены»: ряд приведения и единая ставка показа уходят
 * только когда заданы. Ставка идёт строкой как есть — `16.5` не превращается в число.
 */
const priceParams = (seriesId: number | null, singleRate: string | null) => {
  const params = {
    ...(seriesId === null ? {} : { inflation_series_id: seriesId }),
    ...(singleRate === null ? {} : { single_rate: singleRate }),
  };
  return Object.keys(params).length === 0 ? undefined : params;
};

const lineDecisionUrl = (tenderId: number, roundId: number, offerId: number, positionItemId: number) =>
  `${offerUrl(tenderId, roundId, offerId)}/lines/${positionItemId}`;

const notAnalogUrl = (ids: LineIds, positionItemId: number) =>
  `${lineDecisionUrl(ids.tenderId, ids.roundId, ids.offerId, ids.kpItemId)}/not-analog/${positionItemId}`;

export const tendersApi = {
  /** Тендерная отметка «не аналог» (спека «Не аналог» §2 п. 2): ключ формы берётся со строки КП. */
  putNotAnalog: (ids: LineIds, positionItemId: number, reason: string): Promise<void> =>
    api.put(`${notAnalogUrl(ids, positionItemId)}`, { reason }).then(() => undefined),
  deleteNotAnalog: (ids: LineIds, positionItemId: number): Promise<void> =>
    api.delete(notAnalogUrl(ids, positionItemId)).then(() => undefined),
  list: (params?: { q?: string; page?: number; page_size?: number }): Promise<Paginated<TenderRow>> =>
    api.get<Paginated<TenderRow>>("/v1/tenders", { params }).then((r) => r.data),
  get: (id: number): Promise<TenderCard> =>
    api.get<TenderCard>(`/v1/tenders/${id}`).then((r) => r.data),
  create: (input: TenderInput): Promise<TenderCard> =>
    api.post<TenderCard>("/v1/tenders", input).then((r) => r.data),
  update: (
    id: number,
    input: Partial<Pick<TenderInput, "title" | "notes" | "work_type_id">>
  ): Promise<TenderCard> =>
    api.patch<TenderCard>(`/v1/tenders/${id}`, input).then((r) => r.data),
  remove: (id: number): Promise<void> => api.delete(`/v1/tenders/${id}`).then(() => undefined),
  /** 202: договор создан, копия КП импортируется фоном (спека Б2 §2.5, §2.6). */
  createContractFromAward: (
    tenderId: number,
    awardId: number,
    input: ContractFromAwardInput
  ): Promise<ContractFromAwardResult> =>
    api
      .post<ContractFromAwardResult>(`/v1/tenders/${tenderId}/awards/${awardId}/contract`, input)
      .then((r) => r.data),
  /** Отметить победителем по КП финального этапа (спека Б2 §2.6); ответ — карточка тендера. */
  awardWinner: (tenderId: number, offerId: number): Promise<TenderCard> =>
    api.post<TenderCard>(`/v1/tenders/${tenderId}/awards`, { offer_id: offerId }).then((r) => r.data),
  /** Снять действующую отметку: в истории она не остаётся. */
  removeAward: (tenderId: number, awardId: number): Promise<TenderCard> =>
    api.delete<TenderCard>(`/v1/tenders/${tenderId}/awards/${awardId}`).then((r) => r.data),
  /** «Договор не заключён»: отметка закрывается и остаётся в истории; комментарий пустой — `null`. */
  markNotConcluded: (
    tenderId: number,
    awardId: number,
    input: { not_concluded_on: string; note: string | null }
  ): Promise<TenderCard> =>
    api
      .post<TenderCard>(`/v1/tenders/${tenderId}/awards/${awardId}/not-concluded`, input)
      .then((r) => r.data),
  /** Договоры того же объекта и подрядчика без основания. */
  contractCandidates: (tenderId: number, awardId: number): Promise<ContractCandidate[]> =>
    api
      .get<ContractCandidate[]>(`/v1/tenders/${tenderId}/awards/${awardId}/contract-candidates`)
      .then((r) => r.data),
  /** Привязать существующий договор к действующей отметке. */
  linkContract: (tenderId: number, awardId: number, contractId: number): Promise<TenderCard> =>
    api
      .post<TenderCard>(`/v1/tenders/${tenderId}/awards/${awardId}/link`, { contract_id: contractId })
      .then((r) => r.data),
  createRound: (tenderId: number, input: RoundInput): Promise<TenderCard> =>
    api.post<TenderCard>(`/v1/tenders/${tenderId}/rounds`, input).then((r) => r.data),
  updateRound: (tenderId: number, roundId: number, input: Partial<Omit<RoundInput, "stage_no">>): Promise<TenderCard> =>
    api.patch<TenderCard>(`/v1/tenders/${tenderId}/rounds/${roundId}`, input).then((r) => r.data),
  removeRound: (tenderId: number, roundId: number): Promise<void> =>
    api.delete(`/v1/tenders/${tenderId}/rounds/${roundId}`).then(() => undefined),
  roundImportJobs: (tenderId: number, roundId: number): Promise<RoundImportJob[]> =>
    api.get<RoundImportJob[]>(`/v1/tenders/${tenderId}/rounds/${roundId}/import-jobs`).then((r) => r.data),
  uploadRound: ({ file, tender_id, round_id, replace }: UploadRoundInput): Promise<ImportJob> => {
    const form = new FormData();
    form.append("file", file);
    if (replace) form.append("replace", "true");
    return api.post<ImportJob>(`/v1/tenders/${tender_id}/rounds/${round_id}/upload`, form).then((r) => r.data);
  },
  /** Без token — сервер отвечает 409 `confirmation_required` с preview; с token — 204. */
  removeParticipant: (tenderId: number, packageId: number, confirmationToken?: string): Promise<void> =>
    api.delete(`/v1/tenders/${tenderId}/participants/${packageId}`, {
      params: confirmationToken ? { confirmation_token: confirmationToken } : undefined,
    }).then(() => undefined),
  /** «Наш договор класса» по этапам и участникам тендера. */
  ourClass: (tenderId: number): Promise<TenderOurClass> =>
    api.get<TenderOurClass>(`/v1/tenders/${tenderId}/our-class`).then((r) => r.data),
  /** Свод по этапам одного участника (спека §2.16). */
  stageSummary: (tenderId: number, offerIds: number[]): Promise<StageSummary> =>
    api
      .get<StageSummary>(`/v1/tenders/${tenderId}/stage-summary`, {
        params: { offers: offerIds },
        paramsSerializer: { indexes: null },
      })
      .then((r) => r.data),
  /** Попозиционное раскрытие статьи свода (спека 2026-08-30-position-drilldown-design.md §2.11). */
  stagePositions: (tenderId: number, workCategoryId: number, offerIds: number[]): Promise<StagePositions> =>
    api
      .get<StagePositions>(`/v1/tenders/${tenderId}/stage-summary/${workCategoryId}`, {
        params: { offers: offerIds },
        paramsSerializer: { indexes: null },
      })
      .then((r) => r.data),
  /**
   * Экран этапа «Против нашей цены» (спека 4а §2.12). `seriesId = null` — запрос
   * без `inflation_series_id`: ключа приведения в ответе нет.
   */
  ourPriceRound: (
    tenderId: number,
    roundId: number,
    seriesId: number | null,
    singleRate: string | null = null
  ): Promise<OurPriceRound> =>
    api
      .get<OurPriceRound>(`/v1/tenders/${tenderId}/rounds/${roundId}/our-price`, {
        params: priceParams(seriesId, singleRate),
      })
      .then((r) => r.data),
  /** Разбор участника: статьи с суммами и все строки его КП. */
  ourPriceOffer: (
    tenderId: number,
    roundId: number,
    offerId: number,
    seriesId: number | null,
    singleRate: string | null = null
  ): Promise<OurPriceOffer> =>
    api
      .get<OurPriceOffer>(`/v1/tenders/${tenderId}/rounds/${roundId}/our-price/offers/${offerId}`, {
        params: priceParams(seriesId, singleRate),
      })
      .then((r) => r.data),
  /** Панель строки; `rung = null` — автоматическая ступень, без `level` и `scope` в адресе. */
  ourPriceLine: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    rung: { level: RungLevel; scope: RungScope } | null,
    seriesId: number | null,
    singleRate: string | null = null,
    /** Правило пользователя: id главных параметров, которые не учитываются; `null` - правило каталога. */
    ignore: number[] | null = null,
    /** Подключённые виды договоров: «3,none»; `null` - только свой вид. */
    extraWorkTypes: string | null = null
  ): Promise<OurPriceLineView> =>
    api
      .get<OurPriceLineView>(
        `/v1/tenders/${tenderId}/rounds/${roundId}/our-price/offers/${offerId}/lines/${positionItemId}`,
        {
          params: {
            ...(rung === null ? {} : { level: rung.level, scope: rung.scope }),
            ...priceParams(seriesId, singleRate),
            // Пустая строка - «все главные должны совпасть», не отсутствие параметра.
            ...(ignore === null ? {} : { ignore: [...ignore].sort((a, b) => a - b).join(",") }),
            ...(extraWorkTypes === null ? {} : { extra_work_types: extraWorkTypes }),
          },
        }
      )
      .then((r) => r.data),
  /**
   * Решения по строке КП (спека 4б §2.11): все шесть отвечают `204`. Цена и текст уходят
   * строками как есть, арифметики над ними на клиенте нет.
   */
  putAgreed: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    body: { value: Decimal; basis: AgreedBasis }
  ): Promise<void> => api.put(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/agreed`, body).then(() => undefined),
  deleteAgreed: (tenderId: number, roundId: number, offerId: number, positionItemId: number): Promise<void> =>
    api.delete(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/agreed`).then(() => undefined),
  putComment: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    body: { text: string }
  ): Promise<void> => api.put(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/comment`, body).then(() => undefined),
  deleteComment: (tenderId: number, roundId: number, offerId: number, positionItemId: number): Promise<void> =>
    api.delete(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/comment`).then(() => undefined),
  putRung: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    body: { level: RungLevel; scope: RungScope }
  ): Promise<void> => api.put(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/rung`, body).then(() => undefined),
  deleteRung: (tenderId: number, roundId: number, offerId: number, positionItemId: number): Promise<void> =>
    api.delete(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/rung`).then(() => undefined),
  /**
   * Выбор цели строки-работы (спека лестницы аналогов §2.17). `seriesId` - ряд ИПЦ экрана: остаток
   * аналогов от него зависит, сервер проверяет строку с тем же рядом, с которым читалась панель.
   */
  putTarget: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    body: { kind: "freshest" | "contractor" } | { kind: "analog"; analog_id: number },
    seriesId: number | null
  ): Promise<void> =>
    api
      .put(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/target`, body, {
        params: seriesId === null ? undefined : { inflation_series_id: seriesId },
      })
      .then(() => undefined),
  /** Справочная цель (спека справочных аналогов §2.13): `factor` и `expected_factor` уходят строкой, как пришли. */
  putReferenceTarget: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    body: ReferenceTargetBody,
    seriesId: number | null
  ): Promise<void> =>
    api
      .put(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/target`, body, {
        params: seriesId === null ? undefined : { inflation_series_id: seriesId },
      })
      .then(() => undefined),
  /** Поиск справочных строк договоров (спека справочных аналогов §2.12); запрос короче двух знаков не отправляют. */
  referenceSearch: (
    tenderId: number,
    roundId: number,
    offerId: number,
    positionItemId: number,
    query: string,
    units: ReferenceUnits,
    seriesId: number | null,
    singleRate: string | null = null,
    extraWorkTypes: string | null = null
  ): Promise<ReferenceSearchResult> =>
    api
      .get<ReferenceSearchResult>(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/reference-search`, {
        params: {
          q: query,
          units,
          ...priceParams(seriesId, singleRate),
          ...(extraWorkTypes === null ? {} : { extra_work_types: extraWorkTypes }),
        },
      })
      .then((r) => r.data),
  deleteTarget: (tenderId: number, roundId: number, offerId: number, positionItemId: number): Promise<void> =>
    api.delete(`${lineDecisionUrl(tenderId, roundId, offerId, positionItemId)}/target`).then(() => undefined),
  /** Предпросмотр файла подрядчику; `seriesId = null` - без приведения по ИПЦ. */
  kpFilePreview: (
    tenderId: number,
    roundId: number,
    offerId: number,
    seriesId: number | null
  ): Promise<KpFilePreview> =>
    api
      .get<KpFilePreview>(`${offerUrl(tenderId, roundId, offerId)}/export-preview`, {
        params: seriesId === null ? undefined : { inflation_series_id: seriesId },
      })
      .then((r) => r.data),
  /** Выгрузка: книга xlsx телом ответа; сервер пишет в отправленные ровно одну запись. */
  kpFileExport: (tenderId: number, roundId: number, offerId: number, seriesId: number | null): Promise<Blob> =>
    api
      .post<Blob>(`${offerUrl(tenderId, roundId, offerId)}/export`, undefined, {
        params: seriesId === null ? undefined : { inflation_series_id: seriesId },
        responseType: "blob",
      })
      .then((r) => r.data),
  kpSentFiles: (tenderId: number, roundId: number, offerId: number): Promise<KpSentFileItem[]> =>
    api.get<KpSentFileItem[]>(`${offerUrl(tenderId, roundId, offerId)}/sent-files`).then((r) => r.data),
  kpSentFile: (tenderId: number, roundId: number, offerId: number, fileId: number): Promise<Blob> =>
    api
      .get<Blob>(`${offerUrl(tenderId, roundId, offerId)}/sent-files/${fileId}/file`, { responseType: "blob" })
      .then((r) => r.data),
  roundUnallocated: (tenderId: number, roundId: number): Promise<RoundUnallocated> =>
    api.get<RoundUnallocated>(`/v1/tenders/${tenderId}/rounds/${roundId}/unallocated`).then((r) => r.data),
  setRoundCategoryOverride: ({ tenderId, roundId, lotKey, positionKey, workCategoryId, note }: SetRoundCategoryOverrideInput): Promise<CategoryOverrideChangeSummary> =>
    api.put<CategoryOverrideChangeSummary>(`/v1/tenders/${tenderId}/rounds/${roundId}/category-overrides`,
      { lot_key: lotKey, position_key_in_proposal: positionKey, work_category_id: workCategoryId, note }).then((r) => r.data),
  clearRoundCategoryOverride: ({ tenderId, roundId, lotKey, positionKey }: ClearRoundCategoryOverrideInput): Promise<CategoryOverrideChangeSummary> =>
    api.delete<CategoryOverrideChangeSummary>(`/v1/tenders/${tenderId}/rounds/${roundId}/category-overrides`,
      { data: { lot_key: lotKey, position_key_in_proposal: positionKey } }).then((r) => r.data),
  /**
   * Книга «Изменения КП» — лист на каждого участника с двумя и более сметами
   * (спека 2026-09-16-tender-changes-export-design.md §2.1, §2.11). Собирается
   * по ВСЕМ этапам всех сравнимых участников — выбор на решётке карточки
   * здесь не участвует, поэтому вход один: `tenderId`.
   */
  changesExport: (tenderId: number): Promise<Blob> =>
    api
      .get<Blob>(`/v1/tenders/${tenderId}/changes-export`, { responseType: "blob" })
      .then((r) => r.data),
};

/** Поправка «комплект или ставка» к строке сметы (спека комплектов §3): действует на всех экранах. */
export const positionItemsApi = {
  putLumpSum: (id: number, verdict: LumpVerdict): Promise<void> =>
    api.put(`/v1/position-items/${id}/lump-sum`, { verdict }).then(() => undefined),

  deleteLumpSum: (id: number): Promise<void> =>
    api.delete(`/v1/position-items/${id}/lump-sum`).then(() => undefined),

  /** «Ошибка в цене» (спека «Не аналог» §2 п. 1): строка перестаёт быть аналогом во всех тендерах. */
  putPriceError: (id: number, reason: string): Promise<void> =>
    api.put(`/v1/position-items/${id}/price-error`, { reason }).then(() => undefined),

  deletePriceError: (id: number): Promise<void> =>
    api.delete(`/v1/position-items/${id}/price-error`).then(() => undefined),

  /** «Не ошибка» (спека подозрительных строк, раздел 3 п. 1): `bases` — основания показанных фактов. */
  putNotError: (id: number, reason: string, bases: BasisKey[]): Promise<NotErrorDecision[]> =>
    api.put<NotErrorDecision[]>(`/v1/position-items/${id}/not-error`, { reason, bases }).then((r) => r.data),

  deleteNotError: (id: number): Promise<void> =>
    api.delete(`/v1/position-items/${id}/not-error`).then(() => undefined),
};

/** Список «Подозрительные строки» и счётчики (спека, раздел 3 п. 3-4) — право `admin`. */
export const suspiciousApi = {
  list: (contractId?: number): Promise<SuspiciousLinesResponse> =>
    api
      .get<SuspiciousLinesResponse>("/v1/suspicious-lines", {
        params: contractId === undefined ? undefined : { contract_id: contractId },
      })
      .then((r) => r.data),

  counts: (): Promise<SuspiciousCounts> =>
    api.get<SuspiciousCounts>("/v1/suspicious-lines/counts").then((r) => r.data),
};

// ---------------------------------------------------------------------------
//  Семьи и контексты (спека 2026-09-22-catalog-families-design.md §2.10,
//  `backend/routers/semantic.py`) — право `admin` на каждом маршруте.
// ---------------------------------------------------------------------------

export const semanticApi = {
  listFamilies: (params?: {
    status?: WorkFamily["status"];
    unit_id?: number;
    family_category_id?: FamilyCategoryFilter;
  }): Promise<WorkFamily[]> =>
    api
      .get<{ items: WorkFamily[] }>("/v1/semantic/families", { params })
      .then((r) => r.data.items),

  /** Единица по имени, как её разрешит правка семьи, и число живых заданий её предложений. */
  unitBusyJobs: (unitName: string): Promise<UnitBusyLookup> =>
    api
      .get<UnitBusyLookup>("/v1/semantic/unit-busy-jobs", { params: { unit_name: unitName } })
      .then((r) => r.data),

  /** Справочник категорий семей с числом семей у каждой (спека 3б §2.9). */
  listFamilyCategories: (): Promise<FamilyCategory[]> =>
    api
      .get<{ items: FamilyCategory[] }>("/v1/semantic/family-categories")
      .then((r) => r.data.items),

  createFamilyCategory: (input: FamilyCategoryInput): Promise<FamilyCategory> =>
    api.post<FamilyCategory>("/v1/semantic/family-categories", input).then((r) => r.data),

  updateFamilyCategory: (id: number, input: Partial<FamilyCategoryInput>): Promise<FamilyCategory> =>
    api.patch<FamilyCategory>(`/v1/semantic/family-categories/${id}`, input).then((r) => r.data),

  deleteFamilyCategory: (id: number): Promise<void> =>
    api.delete(`/v1/semantic/family-categories/${id}`).then(() => undefined),

  createFamily: (input: WorkFamilyInput): Promise<WorkFamily> =>
    api.post<WorkFamily>("/v1/semantic/families", input).then((r) => r.data),

  updateFamily: (id: number, input: WorkFamilyPatch): Promise<WorkFamily> =>
    api.patch<WorkFamily>(`/v1/semantic/families/${id}`, input).then((r) => r.data),

  activateFamily: (id: number): Promise<WorkFamily> =>
    api.post<WorkFamily>(`/v1/semantic/families/${id}/activate`).then((r) => r.data),

  archiveFamily: (id: number): Promise<WorkFamily> =>
    api.post<WorkFamily>(`/v1/semantic/families/${id}/archive`).then((r) => r.data),

  setFamilyZoneRequired: (id: number, value: boolean): Promise<WorkFamily> =>
    api
      .put<WorkFamily>(`/v1/semantic/families/${id}/zone-required`, { zone_required: value })
      .then((r) => r.data),

  mergeFamilies: (id: number, targetFamilyId: number): Promise<WorkFamily> =>
    api
      .post<WorkFamily>(`/v1/semantic/families/${id}/merge`, { target_family_id: targetFamilyId })
      .then((r) => r.data),

  listContexts: (params?: ContextsParams): Promise<ContextsPage> =>
    api.get<ContextsPage>("/v1/semantic/contexts", { params }).then((r) => r.data),

  contextCard: (id: number): Promise<ContextCardData> =>
    api.get<ContextCardData>(`/v1/semantic/contexts/${id}`).then((r) => r.data),

  confirmKind: (contextId: number, input: ConfirmKindInput): Promise<ContextCardData> =>
    api.post<ContextCardData>(`/v1/semantic/contexts/${contextId}/kind`, input).then((r) => r.data),

  setNameRole: (contextId: number, input: SetNameRoleInput): Promise<ContextCardData> =>
    api
      .post<ContextCardData>(`/v1/semantic/contexts/${contextId}/name-role`, input)
      .then((r) => r.data),

  /** Единая точка смены семьи: исход `assigned` / `pending` / `unchanged` (спека вариантов §2.5, §2.12). */
  assignFamily: (contextId: number, input: AssignFamilyInput): Promise<FamilyChangeResult> =>
    api.post<FamilyChangeResult>(`/v1/semantic/contexts/${contextId}/family`, input).then((r) => r.data),

  /** Без отпечатка — прежняя отмена; с отпечатком — только ожидания, которое видел оператор (`409 pending_changed`). */
  cancelPendingFamily: (contextId: number, expected?: PendingFingerprint): Promise<ContextCardData> =>
    api
      .delete<ContextCardData>(`/v1/semantic/contexts/${contextId}/pending-family`, {
        params: expected,
      })
      .then((r) => r.data),

  /** Перенос в новую семью одной транзакцией: создать, активировать, запросить смену. */
  createFamilyAndMove: (contextId: number, input: NewFamilyMoveInput): Promise<NewFamilyMoveResult> =>
    api.post<NewFamilyMoveResult>(`/v1/semantic/contexts/${contextId}/new-family`, input).then((r) => r.data),

  markNotWork: (contextId: number): Promise<ContextCardData> =>
    api.post<ContextCardData>(`/v1/semantic/contexts/${contextId}/not-work`).then((r) => r.data),

  /** «Вернуть в разбор» контекста «не работа», поставленной человеком (спека 3б §2.8). */
  reopenContext: (contextId: number): Promise<ContextCardData> =>
    api.post<ContextCardData>(`/v1/semantic/contexts/${contextId}/reopen`).then((r) => r.data),

  /** Глобальная пометка строки каталога: касается всех её будущих вхождений (спека вариантов §2.11). */
  setPositionKind: (positionId: number, kind: PositionMarkKind): Promise<PositionKindResult> =>
    api
      .post<PositionKindResult>(`/v1/semantic/positions/${positionId}/kind`, { kind })
      .then((r) => r.data),

  splitContext: (contextId: number, input: SplitContextInput): Promise<SplitContextResult> =>
    api.post<SplitContextResult>(`/v1/semantic/contexts/${contextId}/split`, input).then((r) => r.data),

  mergeContexts: (contextId: number, targetContextId: number): Promise<MergeContextsResult> =>
    api
      .post<MergeContextsResult>(`/v1/semantic/contexts/${contextId}/merge`, { target_context_id: targetContextId })
      .then((r) => r.data),

  archiveContext: (contextId: number, input: ArchiveContextInput): Promise<{ context_id: number; archived: boolean }> =>
    api
      .post<{ context_id: number; archived: boolean }>(`/v1/semantic/contexts/${contextId}/archive`, input)
      .then((r) => r.data),

  moveMembers: (input: MoveMembersInput): Promise<MoveMembersResult> =>
    api.post<MoveMembersResult>("/v1/semantic/members/move", input).then((r) => r.data),

  transferProposal: (positionItemId: number): Promise<TransferProposalResponse> =>
    api
      .get<TransferProposalResponse>(`/v1/semantic/members/${positionItemId}/transfer-proposal`)
      .then((r) => r.data),

  acceptTransfer: (positionItemId: number, input: AcceptTransferInput): Promise<AcceptTransferResult> =>
    api
      .post<AcceptTransferResult>(`/v1/semantic/members/${positionItemId}/transfer`, input)
      .then((r) => r.data),

  acceptTargetDecision: (input: AcceptTargetDecisionInput): Promise<AcceptTargetDecisionResult> =>
    api
      .post<AcceptTargetDecisionResult>("/v1/semantic/members/accept-target-decision", input)
      .then((r) => r.data),

  /**
   * Постраничный список членств ОДНОЙ группы (спека §2.8 п. 3, редакция 3)
   * — вкладка «Членства» карточки раскрывает группу этим запросом, а не
   * обрезанным списком карточки (его больше нет, §2.8 п. 5).
   * `selector.chapter_item_ids` уходит РЕПЕТИЦИЕЙ ключа `chapter_item_id`
   * (`?chapter_item_id=1&chapter_item_id=2`, БЕЗ индексов/скобок — тот же
   * приём, что `stageSummary`/`stagePositions` несут для `offers`,
   * `paramsSerializer: { indexes: null }`) — сервер принимает ровно этот
   * вид (`Query(default=None)` списком, `routers/semantic.py`). Пустой
   * массив/`undefined` у axios не сериализуется, поэтому «весь контекст»
   * (оба поля пустые/ложные) не шлёт лишних параметров.
   */
  groupMembers: (
    contextId: number,
    selector: GroupSelector,
    state: GroupState,
    limit: number,
    offset: number
  ): Promise<GroupMembersPage> =>
    api
      .get<GroupMembersPage>(`/v1/semantic/contexts/${contextId}/members`, {
        params: {
          chapter_item_id: selector.chapter_item_ids.length ? selector.chapter_item_ids : undefined,
          no_chapter: selector.no_chapter ? true : undefined,
          state,
          limit,
          offset,
        },
        paramsSerializer: { indexes: null },
      })
      .then((r) => r.data),

  /**
   * Полный список id членств группы, без обрезки (спека §2.8 п. 3) — тот же
   * набор, что галочка группы передаёт целиком в «Разделить…»/«Перенести…».
   */
  groupMemberIds: (
    contextId: number,
    selector: GroupSelector,
    state: GroupState
  ): Promise<GroupMemberIdsResult> =>
    api
      .get<GroupMemberIdsResult>(`/v1/semantic/contexts/${contextId}/member-ids`, {
        params: {
          chapter_item_id: selector.chapter_item_ids.length ? selector.chapter_item_ids : undefined,
          no_chapter: selector.no_chapter ? true : undefined,
          state,
        },
        paramsSerializer: { indexes: null },
      })
      .then((r) => r.data),

  /** Пакетный перенос устаревшей группы одной строки внимания (спека §2.6, §2.8 п. 4). */
  transferStaleGroup: (
    contextId: number,
    input: StaleGroupTransferInput
  ): Promise<StaleGroupTransferResult> =>
    api
      .post<StaleGroupTransferResult>(
        `/v1/semantic/contexts/${contextId}/stale-groups/transfer`,
        input
      )
      .then((r) => r.data),

  // ---- Экран «Предложения» (спека 2026-09-28-semantic-suggestions-design.md §2.12) ----

  listSuggestions: (params: SuggestionsParams): Promise<SuggestionQueue> =>
    api
      .get<SuggestionQueue>("/v1/semantic/suggestions", {
        params: {
          queue: params.queue,
          unit: params.unit,
          band: params.band,
          multi_owner: params.multi_owner ? true : undefined,
        },
      })
      .then((r) => r.data),

  queueStatus: (): Promise<QueueStatus> =>
    api.get<QueueStatus>("/v1/semantic/status").then((r) => r.data),

  listSectionChains: (params: SectionChainsParams): Promise<SectionChainList> =>
    api
      .get<SectionChainList>("/v1/semantic/section-chains", {
        params: { filter: params.filter, q: params.q.trim() === "" ? undefined : params.q.trim(), page: params.page },
      })
      .then((r) => r.data),

  getSectionChain: (chainId: number): Promise<SectionChainRow> =>
    api.get<SectionChainRow>(`/v1/semantic/section-chains/${chainId}`).then((r) => r.data),

  decideChainZone: (chainId: number, zone: SectionZone): Promise<void> =>
    api.put(`/v1/semantic/section-chains/${chainId}/zone`, { zone }).then(() => undefined),

  acceptAllChainZones: (): Promise<AcceptAllZonesResult> =>
    api.post<AcceptAllZonesResult>("/v1/semantic/section-chains/accept-all").then((r) => r.data),

  acceptAllReleasable: (): Promise<AcceptAllReleasableResult> =>
    api
      .post<AcceptAllReleasableResult>("/v1/semantic/releasable-proposals/accept-all")
      .then((r) => r.data),

  listReleasableProposals: (page: number): Promise<ReleasableProposalList> =>
    api
      .get<ReleasableProposalList>("/v1/semantic/releasable-proposals", { params: { page } })
      .then((r) => r.data),

  decideReleasable: (
    familyId: number,
    parameterId: number,
    input: { releasable: boolean; request_hash: string }
  ): Promise<void> =>
    api
      .put(`/v1/semantic/families/${familyId}/parameters/${parameterId}/releasable`, input)
      .then(() => undefined),

  confirmSuggestions: (suggestionIds: number[]): Promise<ConfirmSuggestionsResult> =>
    api
      .post<ConfirmSuggestionsResult>("/v1/semantic/suggestions/confirm", {
        suggestion_ids: suggestionIds,
      })
      .then((r) => r.data),

  rejectSuggestion: (suggestionId: number): Promise<{ suggestion_id: number; decision: string }> =>
    api
      .post<{ suggestion_id: number; decision: string }>(
        `/v1/semantic/suggestions/${suggestionId}/reject`
      )
      .then((r) => r.data),

  otherFamily: (
    suggestionId: number,
    familyId: number
  ): Promise<{ suggestion_id: number; decision: string; family_id: number }> =>
    api
      .post<{ suggestion_id: number; decision: string; family_id: number }>(
        `/v1/semantic/suggestions/${suggestionId}/other-family`,
        { family_id: familyId }
      )
      .then((r) => r.data),

  createFamilyFromSuggestion: (
    suggestionId: number,
    input: CreateFamilyFromSuggestionInput
  ): Promise<{ suggestion_id: number; decision: string; family_id: number }> =>
    api
      .post<{ suggestion_id: number; decision: string; family_id: number }>(
        `/v1/semantic/suggestions/${suggestionId}/create-family`,
        input
      )
      .then((r) => r.data),

  listJobs: (status: JobsStatus): Promise<JobsResponse> =>
    api.get<JobsResponse>("/v1/semantic/jobs", { params: { status } }).then((r) => r.data),

  retryJob: (jobId: number): Promise<{ job_id: number; status: string }> =>
    api.post<{ job_id: number; status: string }>(`/v1/semantic/jobs/${jobId}/retry`).then((r) => r.data),

  /** «Отправить»: `shown_matches` — ровно тот набор, что пришёл в `GET /jobs`. */
  privacyRelease: (
    jobId: number,
    shownMatches: PrivacyMatch[]
  ): Promise<{ job_id: number; status: string }> =>
    api
      .post<{ job_id: number; status: string }>(`/v1/semantic/jobs/${jobId}/privacy-release`, {
        shown_matches: shownMatches,
      })
      .then((r) => r.data),

  privacyDecline: (
    jobId: number,
    shownMatches: PrivacyMatch[]
  ): Promise<{ job_id: number; status: string }> =>
    api
      .post<{ job_id: number; status: string }>(`/v1/semantic/jobs/${jobId}/privacy-decline`, {
        shown_matches: shownMatches,
      })
      .then((r) => r.data),

  /** «Отправить все K»: `unit_id: null` — задания без единицы, ключ обязателен. */
  unitPrivacyRelease: (
    unitId: number | null,
    shownMatches: PrivacyMatch[]
  ): Promise<ConfirmSuggestionsResult> =>
    api
      .post<ConfirmSuggestionsResult>("/v1/semantic/unit-privacy-release", {
        unit_id: unitId,
        shown_matches: shownMatches,
      })
      .then((r) => r.data),

  /** Preview перезапроса единицы; `unit_id: null` — задания без единицы. */
  unitReaskPreview: (unitId: number | null): Promise<ReaskPreview> =>
    api
      .post<ReaskPreview>("/v1/semantic/unit-reask/preview", { unit_id: unitId })
      .then((r) => r.data),

  unitReask: (unitId: number | null, previewHash: string): Promise<ReconcileResult> =>
    api
      .post<ReconcileResult>("/v1/semantic/unit-reask", {
        unit_id: unitId,
        preview_hash: previewHash,
      })
      .then((r) => r.data),

  /** Сводка волны пересмотра семей (без кэша, спека §6.5). */
  waveSummary: (waveId: number): Promise<WaveSummary> =>
    api.get<WaveSummary>(`/v1/semantic/waves/${waveId}`).then((r) => r.data),

  /** «Начать сейчас»: ждущая волна получает `due_at = now()`; ответ — её сводка. */
  startWaveNow: (waveId: number): Promise<WaveSummary> =>
    api.post<WaveSummary>(`/v1/semantic/waves/${waveId}/start-now`).then((r) => r.data),

  waveRollbackPreview: (waveId: number): Promise<WaveRollbackPreview> =>
    api
      .post<WaveRollbackPreview>(`/v1/semantic/waves/${waveId}/rollback/preview`)
      .then((r) => r.data),

  waveRollback: (waveId: number, previewHash: string): Promise<WaveRollbackResult> =>
    api
      .post<WaveRollbackResult>(`/v1/semantic/waves/${waveId}/rollback`, { preview_hash: previewHash })
      .then((r) => r.data),

  /** Блок «Открыть семьи»: строка на единицу с охватом или семьями без категории (спека 3б §2.12). */
  discoveryUnits: (): Promise<DiscoveryUnitRow[]> =>
    api
      .get<{ units: DiscoveryUnitRow[] }>("/v1/semantic/discovery/units")
      .then((r) => r.data.units),

  discoveryPreview: (unitId: number | null): Promise<DiscoveryPreview> =>
    api
      .post<DiscoveryPreview>("/v1/semantic/discovery/preview", { unit_id: unitId })
      .then((r) => r.data),

  launchDiscovery: (
    unitId: number | null,
    previewHash: string
  ): Promise<{ job_id: number; status: string; unit_id: number | null }> =>
    api
      .post<{ job_id: number; status: string; unit_id: number | null }>("/v1/semantic/discovery", {
        unit_id: unitId,
        preview_hash: previewHash,
      })
      .then((r) => r.data),

  /** Черновики последнего выполненного открытия единицы; `unit_id` не передан — единица «без единицы». */
  discoveryDrafts: (unitId: number | null): Promise<DiscoveryDraftsResponse> =>
    api
      .get<DiscoveryDraftsResponse>("/v1/semantic/discovery/drafts", {
        params: unitId === null ? {} : { unit_id: unitId },
      })
      .then((r) => r.data),

  editDraft: (draftId: number, input: DraftEditInput): Promise<DraftActionResult> =>
    api.patch<DraftActionResult>(`/v1/semantic/discovery/drafts/${draftId}`, input).then((r) => r.data),

  mergeDraft: (draftId: number, target: DraftMergeTarget): Promise<DraftActionResult> =>
    api
      .post<DraftActionResult>(`/v1/semantic/discovery/drafts/${draftId}/merge`, target)
      .then((r) => r.data),

  discardDraft: (draftId: number): Promise<DraftActionResult> =>
    api.post<DraftActionResult>(`/v1/semantic/discovery/drafts/${draftId}/discard`).then((r) => r.data),

  restoreDraft: (draftId: number): Promise<DraftActionResult> =>
    api.post<DraftActionResult>(`/v1/semantic/discovery/drafts/${draftId}/restore`).then((r) => r.data),

  activateDiscovery: (jobId: number, input: ActivateDiscoveryInput): Promise<ActivationOutcome> =>
    api
      .post<ActivationOutcome>(`/v1/semantic/discovery/${jobId}/activate`, input)
      .then((r) => r.data),

  reaskAllPreview: (): Promise<ReaskPreview> =>
    api.post<ReaskPreview>("/v1/semantic/reask-all/preview").then((r) => r.data),

  reaskAll: (previewHash: string): Promise<ReconcileResult> =>
    api
      .post<ReconcileResult>("/v1/semantic/reask-all", { preview_hash: previewHash })
      .then((r) => r.data),

  batchPreview: (batchId: number): Promise<ReaskPreview> =>
    api.post<ReaskPreview>(`/v1/semantic/batches/${batchId}/preview`).then((r) => r.data),

  approveBatch: (batchId: number, previewHash: string): Promise<ReconcileResult> =>
    api
      .post<ReconcileResult>(`/v1/semantic/batches/${batchId}/approve`, {
        preview_hash: previewHash,
      })
      .then((r) => r.data),

  discardBatch: (batchId: number): Promise<{ batch_id: number; status: string }> =>
    api
      .post<{ batch_id: number; status: string }>(`/v1/semantic/batches/${batchId}/discard`)
      .then((r) => r.data),

  familyLinks: (familyId: number): Promise<FamilyLinkView[]> =>
    api
      .get<{ items: FamilyLinkView[] }>(`/v1/semantic/families/${familyId}/links`)
      .then((r) => r.data.items),

  createFamilyLink: (body: FamilyLinkBody): Promise<{ id: number }> =>
    api.post<{ id: number }>("/v1/semantic/family-links", body).then((r) => r.data),

  updateFamilyLink: (id: number, body: FamilyLinkBody): Promise<{ id: number }> =>
    api.put<{ id: number }>(`/v1/semantic/family-links/${id}`, body).then((r) => r.data),

  deleteFamilyLink: (id: number): Promise<void> =>
    api.delete(`/v1/semantic/family-links/${id}`).then(() => undefined),

  getFamilySchema: (familyId: number): Promise<FamilySchema> =>
    api.get<FamilySchema>(`/v1/semantic/families/${familyId}/schema`).then((r) => r.data),

  familyVariants: (familyId: number): Promise<FamilyVariant[]> =>
    api.get<FamilyVariant[]>(`/v1/semantic/families/${familyId}/variants`).then((r) => r.data),

  rebuildSchemaPreview: (familyId: number): Promise<ReaskPreview> =>
    api
      .post<ReaskPreview>(`/v1/semantic/families/${familyId}/schema/rebuild/preview`)
      .then((r) => r.data),

  rebuildSchema: (familyId: number, previewHash: string): Promise<RebuildSchemaResult> =>
    api
      .post<RebuildSchemaResult>(`/v1/semantic/families/${familyId}/schema/rebuild`, {
        preview_hash: previewHash,
      })
      .then((r) => r.data),

  schemaEditPreview: (familyId: number, parameters: SchemaEditDraft[]): Promise<SchemaEditSummary> =>
    api
      .post<SchemaEditSummary>(`/v1/semantic/families/${familyId}/schema/edit-preview`, { parameters })
      .then((r) => r.data),

  updateSchema: (
    familyId: number,
    parameters: SchemaEditDraft[],
    previewHash: string
  ): Promise<FamilySchema> =>
    api
      .patch<FamilySchema>(`/v1/semantic/families/${familyId}/schema`, {
        parameters,
        preview_hash: previewHash,
      })
      .then((r) => r.data),

  resolveOffList: (familyId: number, input: ResolveOffListInput): Promise<FamilySchema> =>
    api
      .post<FamilySchema>(`/v1/semantic/families/${familyId}/schema/off-list/resolve`, input)
      .then((r) => r.data),

  cancelSchemaBuild: (familyId: number): Promise<FamilySchema> =>
    api.post<FamilySchema>(`/v1/semantic/families/${familyId}/schema/cancel`).then((r) => r.data),

  mergeSchemaValues: (familyId: number, input: MergeValuesInput): Promise<MergeValuesResult> =>
    api
      .post<MergeValuesResult>(`/v1/semantic/families/${familyId}/schema/values/merge`, input)
      .then((r) => r.data),

  /** «Журнал ИИ» (спека упрощения каталога §2.7): лента, запись с подробностями и три действия. */
  listJournal: (params?: JournalParams): Promise<JournalPage> =>
    api
      // `kind` повторяется (`kind=a&kind=b`), как принимает сервер; без `indexes: null` ушло бы `kind[]=`.
      .get<JournalPage>("/v1/semantic/journal", { params, paramsSerializer: { indexes: null } })
      .then((r) => r.data),

  /** Отбор «ИИ сомневается» (спека пересмотра семей §7.3). */
  journalDoubts: (params?: JournalDoubtsParams): Promise<JournalDoubtsPage> =>
    api.get<JournalDoubtsPage>("/v1/semantic/journal/doubts", { params }).then((r) => r.data),

  /** «Закрепить» / «Открепить» назначение и «Снять запрет»: ответ — карточка контекста (спека §5.2, §5.4). */
  pinContext: (contextId: number): Promise<ContextCardData> =>
    api.post<ContextCardData>(`/v1/semantic/contexts/${contextId}/pin`).then((r) => r.data),

  unpinContext: (contextId: number): Promise<ContextCardData> =>
    api.delete<ContextCardData>(`/v1/semantic/contexts/${contextId}/pin`).then((r) => r.data),

  removeFamilyBan: (contextId: number, familyId: number): Promise<ContextCardData> =>
    api
      .delete<ContextCardData>(`/v1/semantic/contexts/${contextId}/family-bans/${familyId}`)
      .then((r) => r.data),

  journalItem: (id: number): Promise<JournalItemDetail> =>
    api.get<JournalItemDetail>(`/v1/semantic/journal/${id}`).then((r) => r.data),

  undoJournal: (id: number): Promise<JournalItem> =>
    api.post<JournalItem>(`/v1/semantic/journal/${id}/undo`).then((r) => r.data),

  resplitJournal: (id: number, level: number): Promise<JournalItem> =>
    api.post<JournalItem>(`/v1/semantic/journal/${id}/resplit`, { level }).then((r) => r.data),

  restoreJournal: (id: number): Promise<JournalItem> =>
    api.post<JournalItem>(`/v1/semantic/journal/${id}/restore-auto`).then((r) => r.data),

  resumeWorker: (): Promise<{ claim_paused: boolean }> =>
    api.post<{ claim_paused: boolean }>("/v1/semantic/worker/resume").then((r) => r.data),
};

/** «Цены работ» (спека work-prices §6): чтение любому вошедшему. */
export const workPricesApi = {
  /** Список семей и сводка; ставка и приведение — в параметрах, деньги считает сервер. */
  list: (params: WorkPricesListParams): Promise<WorkPricesListResponse> =>
    api.get<WorkPricesListResponse>("/v1/work-prices/families", { params }).then((r) => r.data),
  /** Карточка семьи: плита, облако, фильтры и строки вариантов одним ответом. */
  family: (familyId: number, params: WorkPriceCardParams): Promise<WorkPriceFamilyResponse> =>
    api.get<WorkPriceFamilyResponse>(`/v1/work-prices/families/${familyId}`, { params }).then((r) => r.data),
  /** Раскрытие варианта: контексты с ценами по договорам. */
  variantContexts: (
    familyId: number,
    variantId: number,
    params: WorkPriceCardParams
  ): Promise<WorkPriceContextsResponse> =>
    api
      .get<WorkPriceContextsResponse>(`/v1/work-prices/families/${familyId}/variants/${variantId}/contexts`, { params })
      .then((r) => r.data),
  /** Раскрытие контекста: строки смет от дешёвой к дорогой. */
  contextLines: (familyId: number, contextId: number, params: WorkPriceCardParams): Promise<WorkPriceLinesResponse> =>
    api
      .get<WorkPriceLinesResponse>(`/v1/work-prices/families/${familyId}/contexts/${contextId}/lines`, { params })
      .then((r) => r.data),
  /** Вкладка «Договоры»: отклонение договора от остальных того же вида. */
  contracts: (familyId: number, params: WorkPriceCardParams): Promise<WorkPriceContractsResponse> =>
    api
      .get<WorkPriceContractsResponse>(`/v1/work-prices/families/${familyId}/contracts`, { params })
      .then((r) => r.data),
};

// ---------------------------------------------------------------------------
//  Виды разделов главного объёма (`backend/routers/section_kinds.py`)
// ---------------------------------------------------------------------------

export const sectionKindsApi = {
  list: (): Promise<SectionKindDef[]> => api.get<SectionKindDef[]>("/v1/section-kinds").then((r) => r.data),

  estimates: (
    kindId: number,
    tenderId: number,
    roundId: number,
    singleRate: string | null = null
  ): Promise<SectionKindWindow> =>
    api
      .get<SectionKindWindow>(`/v1/section-kinds/${kindId}/estimates`, {
        params: { tender_id: tenderId, round_id: roundId, ...(singleRate === null ? {} : { single_rate: singleRate }) },
      })
      .then((r) => r.data),

  preview: (kindId: number, changes: SectionKindChanges): Promise<SectionKindPreview> =>
    api.post<SectionKindPreview>(`/v1/section-kinds/${kindId}/preview`, changes).then((r) => r.data),

  update: (kindId: number, body: SectionKindChanges & { version: number }): Promise<SectionKindDef> =>
    api.put<SectionKindDef>(`/v1/section-kinds/${kindId}`, body).then((r) => r.data),

  confirmVolume: (
    kindId: number,
    estimateId: number,
    body: { source: "model" | "check" | "manual"; volume?: Decimal; fingerprint: string }
  ): Promise<void> =>
    api.put(`/v1/section-kinds/${kindId}/estimates/${estimateId}/volume`, body).then(() => undefined),

  confirmPrice: (
    kindId: number,
    estimateId: number,
    body: { place: "inside" | "elsewhere"; fingerprint: string }
  ): Promise<void> =>
    api.put(`/v1/section-kinds/${kindId}/estimates/${estimateId}/price`, body).then(() => undefined),

  withdraw: (kindId: number, estimateId: number, subject: SectionConfirmSubject): Promise<void> =>
    api.delete(`/v1/section-kinds/${kindId}/estimates/${estimateId}/${subject}`).then(() => undefined),

  request: (requestId: number): Promise<SectionRequestView> =>
    api.get<SectionRequestView>(`/v1/section-kinds/requests/${requestId}`).then((r) => r.data),

  requestAction: (requestId: number, action: "retry" | "release"): Promise<void> =>
    api.post(`/v1/section-kinds/requests/${requestId}/${action}`).then(() => undefined),
};
