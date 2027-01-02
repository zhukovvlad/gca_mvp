import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { AxiosError } from "axios";

import { adminApi } from "./api/admin";
import { analyticsApi, comparisonApi, reportsApi, settingsApi } from "./api/analytics";
import {
  inflationSeriesApi,
  catalogApi,
  positionItemsApi,
  contractsApi,
  estimatesApi,
  rateStandardsApi,
  referencesApi,
  reviewApi,
  semanticApi,
  sectionKindsApi,
  suspiciousApi,
  objectImagesApi,
  tendersApi,
  workPricesApi,
  workTypesApi,
  type ContractListParams,
} from "./api/domain";
import { sheetsApi, type SheetDecisionInput, type SheetUploadInput } from "./api/sheets";
import {
  CATALOG_REVIEW_KIND_LABEL,
  contextRefusalLabel,
  DISCOVERY_REFUSAL_TEMPLATE,
  discoveryRefusalLabel,
  pluralRu,
  schemaRefusalLabel,
} from "@/pages/families/labels";
import { isTerminal, jobRefetchInterval } from "./jobPolling";
import { qk } from "./queryKeys";

import type { ID } from "@/types/common";
import type { AdminUserCreateInput, AdminUserUpdateInput } from "@/types/admin";
import type {
  AcceptTargetDecisionInput,
  ActivateDiscoveryInput,
  AgreedBasis,
  ComparisonVatMode,
  KpFilePreview,
  LineIds,
  LumpVerdict,
  BasisKey,
  MarkKind,
  OurPriceLineView,
  SectionRequests,
  ReferenceConversionBody,
  ReferenceOrigin,
  ReferenceSearchResult,
  ReferenceUnits,
  RefRow,
  RungLevel,
  RungScope,
  ArchiveContextInput,
  AssignFamilyInput,
  NewFamilyMoveInput,
  PendingFingerprint,
  ChangeGroup,
  ConfirmKindInput,
  ContextCardData,
  ContextsParams,
  GroupSelector,
  GroupState,
  InflationSeriesInput,
  InflationSeriesPatch,
  BankComparisonParams,
  ClearCategoryOverrideInput,
  ComparisonParams,
  ContractFromAwardInput,
  ContractLineParams,
  ContractInput,
  ContractorInput,
  Decimal,
  DraftEditInput,
  DraftMergeTarget,
  FamilyCategoryFilter,
  FamilyCategoryInput,
  FamilyLinkBody,
  FamilySchema,
  ManualKind,
  MoveMembersInput,
  CreateFamilyFromSuggestionInput,
  JobsStatus,
  JournalItem,
  JournalDoubtsParams,
  JournalParams,
  MergeValuesInput,
  PositionMarkKind,
  PreviewTarget,
  ResolveOffListInput,
  SchemaEditDraft,
  PrivacyMatch,
  StaleGroupTransferInput,
  SectionChainsParams,
  SectionConfirmSubject,
  SectionKindChanges,
  SectionZone,
  SuggestionsParams,
  ObjectInput,
  RateClassInput,
  RateStandardInput,
  RateStandardParams,
  ReapproveInput,
  MatrixParams,
  ReviewQueueParams,
  RoundInput,
  SetCategoryOverrideInput,
  SetNameRoleInput,
  SplitContextInput,
  TenderInput,
  WorkFamilyInput,
  WorkFamilyPatch,
  WorkPriceCardParams,
  WorkPriceContextsResponse,
  WorkPriceContractsResponse,
  WorkPriceFamilyResponse,
  WorkPriceLinesResponse,
  WorkPricesListParams,
  WorkPricesListResponse,
  WorkFamilyStatus,
} from "@/types/domain";
import type { SheetCheck, SheetEntry, SheetOutgoing, SheetOutgoingChange, SheetTarget } from "@/types/sheets";
import { pollInterval } from "@/pages/sheets/modelStripModel";

/** Элемент `detail` при ошибке валидации Pydantic. */
interface ValidationIssue {
  msg?: string;
  loc?: (string | number)[];
}

/**
 * Достаёт человекочитаемую причину отказа из ответа FastAPI.
 *
 * `detail` бывает **двух видов**, и это не мелочь. Доменные отказы
 * (`HTTPException`) кладут туда строку. А ошибки валидации Pydantic — **список**
 * объектов, и сообщение лежит в `msg` каждого, с приставкой «Value error, ».
 *
 * Пока разбиралась только строка, все тексты, написанные в валидаторах, до
 * человека не доходили: он видел «Request failed with status code 422». А это
 * ровно те подсказки, которые нужны в момент ошибки — «сумму передавайте
 * строкой», «поле не может быть null», «в пакете не больше 200 строк».
 */
/**
 * Кодированный доменный отказ: `detail` объектом (спека инфляции §2.12).
 *
 * ТРЕТЬЯ форма `detail`, и без её разбора тост печатал бы `[object Object]`:
 * ветвление по типу здесь не украшение, а условие того, что человек вообще
 * увидит причину.
 */
interface CodedDetail {
  code: string;
  message: string;
  [key: string]: unknown;
}

function codedDetail(err: unknown): CodedDetail | undefined {
  const detail = (err as AxiosError<{ detail?: unknown }>)?.response?.data?.detail;
  if (
    detail !== null &&
    typeof detail === "object" &&
    !Array.isArray(detail) &&
    typeof (detail as CodedDetail).code === "string" &&
    typeof (detail as CodedDetail).message === "string"
  ) {
    return detail as CodedDetail;
  }
  return undefined;
}

export function apiErrorDetail(err: unknown): string | undefined {
  const detail = (err as AxiosError<{ detail?: string | ValidationIssue[] }>)?.response?.data
    ?.detail;

  if (typeof detail === "string") return detail;

  if (Array.isArray(detail)) {
    const messages = detail
      .map((issue) => (issue?.msg ?? "").replace(/^Value error,\s*/, "").trim())
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }

  const coded = codedDetail(err);
  if (coded) return coded.message;

  return undefined;
}

/**
 * Машинный код отказа — по нему экран выбирает ПОВЕДЕНИЕ, а не только текст.
 *
 * Разные коды дают разные баннеры: у `missing_inflation_years` есть кнопка
 * «Заполнить недостающие годы», у `amendment_date_missing` кнопки НЕТ — правкой
 * ряда это не лечится, и предлагать её значило бы звать человека делать работу,
 * которая ничего не исправит (§2.9).
 */
export function apiErrorCode(err: unknown): string | undefined {
  return codedDetail(err)?.code;
}

/**
 * Контекст отказа — ключи лежат РЯДОМ с `code` и `message`, а не вложенным узлом
 * (§2.12), поэтому весь объект и есть контекст.
 */
export function apiErrorContext<T>(err: unknown): T | undefined {
  const coded = codedDetail(err);
  return coded === undefined ? undefined : (coded as unknown as T);
}

export function apiErrorStatus(err: unknown): number | undefined {
  return (err as AxiosError)?.response?.status;
}

export function toastApiError(err: unknown) {
  const detail = apiErrorDetail(err);
  toast.error(detail ?? (err instanceof Error ? err.message : "Произошла ошибка"));
}

// ========== Admin (пользователи) ==========

export function useAdminUsers(params?: { q?: string; page?: number; page_size?: number }) {
  return useQuery({
    queryKey: qk.admin.users(params?.q, params?.page, params?.page_size),
    queryFn: () => adminApi.listUsers(params),
  });
}

export function useCreateAdminUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AdminUserCreateInput) => adminApi.createUser(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: toastApiError,
  });
}

export function useUpdateAdminUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, input }: { userId: ID; input: AdminUserUpdateInput }) =>
      adminApi.updateUser(userId, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast.success("Пользователь обновлён");
    },
    onError: toastApiError,
  });
}

export function useResetUserPassword() {
  // Намеренно без инвалидации — возвращает plaintext-пароль, который страница
  // показывает в диалоге. Тост-напоминание вызывается на странице после показа.
  return useMutation({
    mutationFn: (userId: ID) => adminApi.resetPassword(userId),
  });
}

// ========== Справочники (§7.1, §7.3) ==========

export function useRateClasses() {
  return useQuery({ queryKey: qk.rateClasses.list(), queryFn: referencesApi.listRateClasses });
}

export function useUnits() {
  // Справочник единиц меняется редко — держим дольше обычного staleTime.
  return useQuery({
    queryKey: qk.units.all,
    queryFn: referencesApi.listUnits,
    staleTime: 30 * 60_000,
  });
}

/**
 * Медиана класса зависит от договоров, их смет и площадей объектов. Она стоит на карточке тендера, на
 * экранах «Против нашей цены» и в файле подрядчику — перечитываются все три.
 */
function invalidateContractPool(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
  qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsAll });
}

/**
 * Карточка объекта («Объект первым», спека §3.4) собрана из тендеров с их этапами и отметками,
 * договоров с сметами и заданиями импорта, названий подрядчиков, классов и видов работ. Мутации
 * соседних экранов не знают объект наверняка (договор может переехать), поэтому помечают
 * устаревшими все карточки: список объектов префикс `qk.objects.cards` не задевает.
 */
function invalidateObjectCards(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.objects.cards });
}

export function useCreateRateClass() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RateClassInput) => referencesApi.createRateClass(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      toast.success("Класс объектов создан");
    },
    onError: toastApiError,
  });
}

export function useUpdateRateClass() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<RateClassInput> }) =>
      referencesApi.updateRateClass(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      // Название класса денормализовано в шапку паспорта (`rate_class_title`) и в договоры карточки объекта.
      qc.invalidateQueries({ queryKey: qk.passport.all });
      invalidateObjectCards(qc);
      toast.success("Класс объектов обновлён");
    },
    onError: toastApiError,
  });
}

export function useDeleteRateClass() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => referencesApi.deleteRateClass(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      toast.success("Класс объектов удалён");
    },
    onError: toastApiError,
  });
}

export function useObjects(
  params?: { q?: string; page?: number; page_size?: number },
  options?: {
    /** Прежняя выборка остаётся на экране, пока грузится новая (страница, поиск). */
    keepPrevious?: boolean;
  }
) {
  return useQuery({
    queryKey: qk.objects.list(params),
    queryFn: () => referencesApi.listObjects(params),
    placeholderData: options?.keepPrevious ? keepPreviousData : undefined,
  });
}

/**
 * Один объект (спека §2.9) — отдельным запросом, а не полями, подмешанными в
 * карточку договора: в карточке уже есть `rate_class_id` (снимок договора), и
 * класс объекта рядом с ним дал бы два поля с одним именем и разным смыслом.
 *
 * `id` необязателен, и `enabled` обязателен вместе с ним: вызывающая сторона
 * узнаёт идентификатор объекта только из загруженной карточки договора, а хуки
 * вызываются до ранних `return`. Без `enabled` запрос уходил бы по подставному
 * `0` при каждом открытии карточки и штатно получал `404` — лишний ошибочный
 * запрос и мусор в журналах. Форма та же, что у `useContract` ниже.
 */
export function useObject(id: number | undefined) {
  return useQuery({
    queryKey: qk.objects.one(id ?? 0),
    queryFn: () => referencesApi.getObject(id as number),
    enabled: id !== undefined,
  });
}

/**
 * Карточка объекта (спека «Объект первым» §3.4): запись, тендеры и договоры одним
 * запросом. Ключ лежит под `qk.objects.all`, поэтому инвалидация объектов накрывает
 * и карточки.
 */
export function useObjectCard(id: number | undefined) {
  return useQuery({
    queryKey: qk.objects.card(id ?? 0),
    queryFn: () => referencesApi.getObjectCard(id as number),
    enabled: id !== undefined,
  });
}

export function useCreateObject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ObjectInput) => referencesApi.createObject(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.objects.all });
      // Счётчик объектов у класса тоже изменился.
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
    },
    onError: toastApiError,
  });
}

export function useUpdateObject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: number;
      input: Partial<ObjectInput>;
      /** Класс объекта сменён этой правкой: сбрасывается весь кэш (см. ниже). */
      classChanged?: boolean;
    }) => referencesApi.updateObject(id, input),
    onSuccess: (_object, { id, classChanged }) => {
      // Класс объекта стоит в ответах договоров, тендеров, главной, сравнения, матрицы,
      // отчётов и «Против нашей цены»; действие редкое, перечень ключей разъехался бы
      // (спека «Класс — свойство объекта» §4.3) — сбрасывается всё.
      if (classChanged) {
        qc.invalidateQueries();
        return;
      }
      qc.invalidateQueries({ queryKey: qk.objects.all });
      // Карточка объекта лежит под тем же корнем; ключ назван явно, чтобы перенос
      // карточки в другой корень не вывел её из инвалидации молча.
      qc.invalidateQueries({ queryKey: qk.objects.card(id) });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      // Название объекта денормализовано в договоры, паспорт и колонки матрицы
      // (спека §2.11). Корень, а не карточка: у объекта может быть несколько
      // договоров, и название лежит в каждом.
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      qc.invalidateQueries({ queryKey: qk.passport.all });
      qc.invalidateQueries({ queryKey: qk.matrix.all });
      // Правка площади идёт той же мутацией, что и правка названия.
      invalidateContractPool(qc);
    },
    onError: toastApiError,
  });
}

/**
 * Удаление объекта (спека §3.4): при договорах или тендерах сервер отвечает 409 с
 * текстом, его показывает тост. Картинка остаётся в библиотеке, но её счётчик
 * «используется» меняется — поэтому перечитывается и библиотека.
 */
export function useDeleteObject() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => referencesApi.deleteObject(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.objects.all });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      qc.invalidateQueries({ queryKey: qk.objectImages.all });
      toast.success("Объект удалён");
    },
    onError: toastApiError,
  });
}

// ========== Виды работ и библиотека картинок («Объект первым») ==========

export function useWorkTypes() {
  return useQuery({ queryKey: qk.workTypes.all, queryFn: workTypesApi.list });
}

/**
 * Вид работ показан в тендерах, договорах и карточках объектов: его создание,
 * правка и удаление меняют все четыре семейства ответов (спека §4.8).
 */
function invalidateWorkTypeConsumers(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.workTypes.all });
  qc.invalidateQueries({ queryKey: qk.tenders.all });
  qc.invalidateQueries({ queryKey: qk.contracts.all });
  qc.invalidateQueries({ queryKey: qk.objects.all });
}

export function useCreateWorkType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (title: string) => workTypesApi.create(title),
    onSuccess: () => {
      invalidateWorkTypeConsumers(qc);
      toast.success("Вид работ создан");
    },
    onError: toastApiError,
  });
}

export function useUpdateWorkType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: number; title: string }) => workTypesApi.update(id, title),
    onSuccess: () => {
      invalidateWorkTypeConsumers(qc);
      toast.success("Вид работ обновлён");
    },
    onError: toastApiError,
  });
}

export function useDeleteWorkType() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => workTypesApi.remove(id),
    onSuccess: () => {
      invalidateWorkTypeConsumers(qc);
      toast.success("Вид работ удалён");
    },
    onError: toastApiError,
  });
}

export function useObjectImages() {
  return useQuery({ queryKey: qk.objectImages.all, queryFn: objectImagesApi.list });
}

/** Картинка показана в библиотеке и на плитках объектов (спека §4.8). */
function invalidateObjectImageConsumers(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.objectImages.all });
  qc.invalidateQueries({ queryKey: qk.objects.all });
}

/**
 * Загрузка картинки. Отказ сервера (415, 413, 422) **здесь тостом не показывается**:
 * его текст — ответ на конкретный файл, и окно библиотеки печатает его над сеткой
 * (`role="alert"`). Показать причину обязан вызывающий (`apiErrorDetail`).
 */
export function useUploadObjectImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => objectImagesApi.upload(file),
    onSuccess: () => invalidateObjectImageConsumers(qc),
  });
}

export function useRenameObjectImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: number; title: string }) => objectImagesApi.rename(id, title),
    onSuccess: () => {
      invalidateObjectImageConsumers(qc);
      toast.success("Картинка переименована");
    },
    onError: toastApiError,
  });
}

export function useDeleteObjectImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => objectImagesApi.remove(id),
    onSuccess: () => {
      invalidateObjectImageConsumers(qc);
      toast.success("Картинка удалена");
    },
    onError: toastApiError,
  });
}

export function useContractors(params?: { q?: string; page?: number; page_size?: number }) {
  return useQuery({
    queryKey: qk.contractors.list(params),
    queryFn: () => referencesApi.listContractors(params),
  });
}

export function useCreateContractor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ContractorInput) => referencesApi.createContractor(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.contractors.all });
    },
    onError: toastApiError,
  });
}

export function useUpdateContractor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<ContractorInput> }) =>
      referencesApi.updateContractor(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.contractors.all });
      // Название подрядчика денормализовано в шапку паспорта (`contractor_title`), в договоры и отметки карточки объекта.
      qc.invalidateQueries({ queryKey: qk.passport.all });
      invalidateObjectCards(qc);
    },
    onError: toastApiError,
  });
}

// ========== Договоры (§7.1) ==========

export function useContracts(params?: ContractListParams) {
  return useQuery({
    queryKey: qk.contracts.list(params),
    queryFn: () => contractsApi.list(params),
  });
}

export function useContract(id: number | undefined) {
  return useQuery({
    queryKey: qk.contracts.card(id ?? 0),
    queryFn: () => contractsApi.get(id as number),
    enabled: id !== undefined,
  });
}

/**
 * Ветка строки в смете договора (спека «Строка в смете договора» §3.3).
 *
 * `placeholderData` держит прошлый ответ на время нового запроса — серый слой над
 * цифрами, а не скелет. Прошлый ответ берётся ТОЛЬКО той же строки того же договора:
 * чужая строка под слоем показала бы чужие цифры. Раз данные могут описывать прошлый
 * адрес, потребитель обязан молчать с записью разрешённых значений в адрес, пока
 * `isPlaceholderData` истинно (`docs/TECH_DEBT.md`, запись 16).
 */
export function useContractLine(
  contractId: number,
  positionItemId: number,
  params: ContractLineParams
) {
  return useQuery({
    queryKey: qk.contracts.line(contractId, positionItemId, params),
    queryFn: () => contractsApi.line(contractId, positionItemId, params),
    retry: false,
    placeholderData: (previous, previousQuery) => {
      const key = previousQuery?.queryKey;
      return key !== undefined && key[2] === contractId && key[3] === positionItemId
        ? previous
        : undefined;
    },
  });
}

export function useContractImportJobs(id: number | undefined) {
  return useQuery({
    queryKey: qk.contracts.importJobs(id ?? 0),
    queryFn: () => contractsApi.importJobs(id as number),
    enabled: id !== undefined,
  });
}

export function useCreateContract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ContractInput) => contractsApi.create(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      qc.invalidateQueries({ queryKey: qk.objects.all });
      qc.invalidateQueries({ queryKey: qk.contractors.all });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      // Новый договор меняет `object_contracts_count` у ВСЕХ паспортов этого
      // объекта: бейдж «у объекта N договоров» предупреждает, что ₽/м² делит
      // разные деньги на одну площадь (спека Ф6 §2.6, обязательство 3 Ф5).
      // Без инвалидации он ещё минуту показывал бы прежнее N.
      qc.invalidateQueries({ queryKey: qk.passport.all });
      invalidateContractPool(qc);
      toast.success("Договор создан");
    },
    onError: toastApiError,
  });
}

export function useUpdateContract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<ContractInput> }) =>
      contractsApi.update(id, input),
    onSuccess: (contract) => {
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      // Шапка паспорта проекта денормализует реквизиты договора целиком —
      // номер, подписанта, дату, класс и три коммерческих условия (спека Ф6
      // §2.6). При `staleTime: 60_000` без этой инвалидации правка реквизитов
      // не доезжала бы до уже открытого паспорта целую минуту, и он был бы
      // «свежим» по мнению React Query и устаревшим по факту.
      qc.invalidateQueries({ queryKey: qk.passport.all });
      // Плашка победителя берёт номер и дату договора из карточки тендера.
      qc.invalidateQueries({ queryKey: qk.tenders.cards });
      // Реквизиты, вид работ и объект договора стоят в карточке объекта; перенос договора между
      // объектами меняет ещё и счётчики и `can_delete` в списке и записях обоих объектов —
      // поэтому общий корень объектов, а не только префикс карточек.
      qc.invalidateQueries({ queryKey: qk.objects.all });
      invalidateContractPool(qc);
      toast.success(`Договор ${contract.contract_number} обновлён`);
    },
    onError: toastApiError,
  });
}

export function useDeleteContract() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => contractsApi.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      // Удаление бьёт по паспорту дважды: у остальных договоров объекта
      // меняется `object_contracts_count`, а паспорт САМОГО удалённого договора
      // остаётся в кэше — и без инвалидации к нему можно вернуться назад и
      // увидеть документ по договору, которого уже нет.
      qc.invalidateQueries({ queryKey: qk.passport.all });
      // Каскад уносит сметы и позиции, поэтому устаревает всё, где договор
      // виден или посчитан (спека §2.7). `qk.contracts.all` накрывает и историю
      // загрузок договора; поллинг задания живёт в ОТДЕЛЬНОМ пространстве
      // `qk.importJobs`, под префикс договоров он не попадает.
      qc.invalidateQueries({ queryKey: qk.importJobs.all });
      qc.invalidateQueries({ queryKey: qk.matrix.all });
      qc.invalidateQueries({ queryKey: qk.dashboard.all });
      // Позиции ушли — фактическая очередь Review изменилась.
      qc.invalidateQueries({ queryKey: qk.review.all });
      // Счётчики договоров в справочниках: ровно их инвалидирует
      // `useCreateContract`, и несимметричность была бы дефектом.
      qc.invalidateQueries({ queryKey: qk.objects.all });
      qc.invalidateQueries({ queryKey: qk.contractors.all });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      // Плашка победителя берёт наличие договора из карточки тендера.
      qc.invalidateQueries({ queryKey: qk.tenders.cards });
      invalidateContractPool(qc);
      toast.success("Договор удалён");
    },
    onError: toastApiError,
  });
}

/**
 * Договор из КП победителя (спека Б2 §2.5, §2.6): `202 {contract, job}`. Смета
 * появится позже, когда фоновое задание завершится, — её ждёт карточка договора
 * ({@link useActiveContractImport}), а не форма.
 *
 * Инвалидируется то же, что у `useCreateContract`, плюс карточка тендера: у
 * отметки появился договор, и плашка победителя должна это показать.
 */
export function useCreateContractFromAward(tenderId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ awardId, input }: { awardId: number; input: ContractFromAwardInput }) =>
      tendersApi.createContractFromAward(tenderId, awardId, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      qc.invalidateQueries({ queryKey: qk.tenders.card(tenderId) });
      qc.invalidateQueries({ queryKey: qk.objects.all });
      qc.invalidateQueries({ queryKey: qk.contractors.all });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      qc.invalidateQueries({ queryKey: qk.passport.all });
      invalidateContractPool(qc);
      toast.success("Договор создан, смета копируется из КП");
    },
    onError: toastApiError,
  });
}

/**
 * «Взять смету из КП победителя» (спека «Объект первым» §3.5): `202 {job}`. Задание
 * ждёт карточка объекта через `useImportJob(job.id, { objectId })`. Карточки
 * объектов лежат под `qk.objects.all`; какой именно объект у договора, хук не знает.
 */
export function useTakeAwardKp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (contractId: number) => contractsApi.takeAwardKp(contractId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      qc.invalidateQueries({ queryKey: qk.importJobs.all });
      qc.invalidateQueries({ queryKey: qk.objects.all });
    },
    onError: toastApiError,
  });
}

/**
 * «Отвязать от тендера» (спека Б2 §2.6): договор и смета остаются, пропадает
 * основание. Перечитываются карточка договора и карточка тендера основания —
 * у отметки снова нет договора, поэтому `tenderId` приходит вместе с запросом.
 */
export function useUnlinkTenderAward() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contractId }: { contractId: number; tenderId: number }) =>
      contractsApi.unlinkTenderAward(contractId),
    onSuccess: (contract, { tenderId }) => {
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      qc.invalidateQueries({ queryKey: qk.tenders.card(tenderId) });
      // У отметки пропал договор, у договора — основание: обе строки карточки объекта.
      invalidateObjectCards(qc);
      toast.success(`Договор ${contract.contract_number} отвязан от тендера`);
    },
    onError: toastApiError,
  });
}

// ========== Загрузка сметы и поллинг задания (§7.1) ==========

/**
 * Загрузка сметы.
 *
 * **Без общего тоста на ошибку.** `409` здесь — не сбой, а развилка «смета уже
 * загружена, нужна замена» (§5, правило 2), и экран показывает её диалогом, а не
 * красным тостом. Поэтому обработку ошибок целиком ведёт компонент.
 */
export function useUploadEstimate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: estimatesApi.upload,
    onSuccess: (job) => {
      // `contract_id` живёт только у задания-владельца "contract" (§2.13); проверка
      // САМОГО поля рядом с `owner_type` — не только по смыслу, но и чтобы TS
      // сузил `number | undefined` до `number` для инвалидации ниже.
      if (job.owner_type !== "contract" || job.contract_id === undefined) return;
      qc.invalidateQueries({ queryKey: qk.contracts.card(job.contract_id) });
      qc.invalidateQueries({ queryKey: qk.contracts.importJobs(job.contract_id) });
      // Задание появилось в строке договора на карточке объекта (`import_job`).
      invalidateObjectCards(qc);
    },
  });
}

/**
 * Скачивание исходного XLSX задания с разбором статуса (§5, §8).
 *
 * Два отказа обязаны звучать по-разному, и это не косметика: 404 значит «такого
 * задания нет», а 410 — «задание есть, это аудит, но файл уже удалён ретенцией».
 * Второе — нормальный ход событий, а не поломка, и человек должен это понять.
 */
export function useDownloadJobFile() {
  return useMutation({
    mutationFn: async ({ jobId, filename }: { jobId: number; filename: string }) => {
      const blob = await estimatesApi.downloadFile(jobId);
      // Клик по временной ссылке — единственный способ отдать blob на диск из
      // браузера. В jsdom createObjectURL отсутствует, поэтому шаг необязательный:
      // тесты проверяют разбор статусов, а не работу файлового диалога.
      if (typeof URL.createObjectURL === "function") {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
      }
      return blob;
    },
    onError: (error) => {
      const status = apiErrorStatus(error);
      if (status === 410) {
        toast.error(
          "Файл удалён при очистке хранилища: запись о загрузке сохранена как аудит, " +
            "но исходник уже недоступен."
        );
        return;
      }
      if (status === 404) {
        toast.error("Задание импорта не найдено.");
        return;
      }
      toastApiError(error);
    },
  });
}

/** Чей job поллит {@link useImportJob}: договор, раунд тендера либо карточка объекта. */
export interface ImportJobOwnerRef {
  contractId?: number;
  tenderId?: number;
  /** Только вместе с `tenderId` — какой раунд инвалидировать в истории загрузок. */
  roundId?: number;
  /**
   * Карточка объекта, которая ждёт копию КП договора (спека «Объект первым» §4.8). На
   * `done` и `error` карточки объектов перечитываются при любом владельце, поле лишь
   * называет, кто ждёт.
   */
  objectId?: number;
}

/**
 * Поллинг задания импорта. Прекращается на `done`/`error`.
 *
 * `ownerRef` — чтобы при завершении обновить владельца: смета (или сметы)
 * появляются в БД позже ответа `202`, и без инвалидации экран показывал бы
 * «смет нет» у успешного задания. Два владельца задания (спека контура §2.13)
 * инвалидируют РАЗНОЕ: договор — свою карточку и историю загрузок (поведение
 * не менялось задачей 10 ни на строку); раунд тендера — карточку тендера,
 * которая несёт решётку и baseline (`ImportJobPanel`, задача 11, читает
 * именно её, чтобы обновить грид после загрузки раунда), и историю загрузок
 * ИМЕННО этого раунда (`qk.tenders.roundJobs`, требует `ownerRef.roundId`) —
 * без неё таблица истории под гридом (та же карточка тендера) держит job «в
 * процессе» без бейджа «актуальный» неопределённо долго: `staleTime` истории —
 * минута, а загрузочный `202` инвалидирует её РАНЬШЕ, пока job ещё pending, не
 * в момент перехода в `done`.
 *
 * **Оба терминальных статуса, не только `done`** (находка внешнего ревью
 * PR #33, finding 1). Загрузочный `202` кладёт `pending`-job в карточку/
 * историю владельца сразу; если импорт затем падает в `error`, и владелец
 * инвалидируется ТОЛЬКО на `done`, ничто больше не обновит эти кэши —
 * `staleTime` карточки/истории минута, рефетча по фокусу нет, и job навсегда
 * остаётся «в процессе» на экране, хотя работа давно закончилась отказом.
 * Владельца (карточку и историю) освежаем на ОБОИХ терминальных статусах;
 * `review.all`/`passport.all` — ТОЛЬКО на `done`: провалившийся импорт не
 * создаёт сметы, и смотреть/пересчитывать нечего.
 */
export function useImportJob(jobId: number | undefined, ownerRef?: ImportJobOwnerRef) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.importJobs.one(jobId ?? 0),
    queryFn: async () => {
      const job = await estimatesApi.getJob(jobId as number);
      const terminal = job.status === "done" || job.status === "error";
      if (terminal) {
        // Смета или ошибка задания видны в строке договора на карточке объекта, а владелец
        // задания может быть любым (договор, раунд тендера, сама карточка): карточки
        // объектов освежаются на терминальном статусе всегда.
        invalidateObjectCards(qc);
        if (ownerRef?.contractId !== undefined) {
          qc.invalidateQueries({ queryKey: qk.contracts.card(ownerRef.contractId) });
          qc.invalidateQueries({ queryKey: qk.contracts.importJobs(ownerRef.contractId) });
        }
        if (ownerRef?.tenderId !== undefined) {
          qc.invalidateQueries({ queryKey: qk.tenders.card(ownerRef.tenderId) });
          if (ownerRef.roundId !== undefined) {
            qc.invalidateQueries({ queryKey: qk.tenders.roundJobs(ownerRef.tenderId, ownerRef.roundId) });
          }
        }
      }
      if (job.status === "done") {
        // Импорт договора меняет и его сумму (спека «Сумма договора из сметы» §6.3):
        // список договоров устаревает. Условие — по заданию, а не по `ownerRef`: карточка
        // объекта ждёт импорт через `{ objectId }`, задание раунда `contract_id` не несёт.
        if (job.contract_id != null) {
          qc.invalidateQueries({ queryKey: qk.contracts.all });
          invalidateContractPool(qc);
        }
        // Успешный импорт создаёт/обновляет корзины, контексты и членства
        // (спека контура §2.9) — счётчики на карточках и сама очередь
        // экрана `/families`, открытого до загрузки, иначе оставались бы
        // прежними до истечения `staleTime`. Общая для ОБОИХ владельцев,
        // не привязана к `contractId`/`tenderId` отдельно.
        qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
        // Копия КП договора, которую ждёт карточка объекта, — тот же успешный импорт
        // договора: смета появилась, очередь и паспорт устарели (спека §4.8).
        if (ownerRef?.contractId !== undefined || ownerRef?.objectId !== undefined) {
          qc.invalidateQueries({ queryKey: qk.review.all });
          // Успешный импорт МЕНЯЕТ содержимое паспорта целиком: смета появляется
          // или заменяется, а с ней все суммы по статьям. Без этой инвалидации
          // паспорт, открытый до загрузки, ещё минуту показывал бы «смета не
          // загружена» либо суммы прежней сметы (спека Ф6 §2.4).
          qc.invalidateQueries({ queryKey: qk.passport.all });
        }
        if (ownerRef?.tenderId !== undefined) {
          qc.invalidateQueries({ queryKey: qk.review.all });
          // Ревью PR #35, finding 2: раунд после ЗАМЕНЫ переиспользует ТУ ЖЕ
          // строку `Offer` (`services/round_import.py`), значит id
          // предложений не меняются и точечные ключи свода/разложения
          // (построенные из этих id) остаются прежними — без инвалидации
          // `useStageSummary` рефетчил бы по своему обычному `staleTime`, а
          // `useStagePositions` с `staleTime: Infinity` (§6.3) не обновился бы
          // НИКОГДА, и открытое разложение показывало бы старые деньги рядом
          // со свежим сводом до перезагрузки страницы. Префиксные ключи —
          // потому что здесь неизвестно, какие `offerIds` (и для разложения —
          // какой `workCategoryId`) сейчас выбраны на экране.
          qc.invalidateQueries({ queryKey: qk.tenders.stageSummaryForTender(ownerRef.tenderId) });
          qc.invalidateQueries({ queryKey: qk.tenders.stagePositionsForTender(ownerRef.tenderId) });
          // Разбор одного КП держит суммы всех участников этапа: замена сметы соседа
          // меняет и его, а `staleTime` ещё минуту отдавал бы прежние. Этап из задания
          // здесь не важен — ключи префиксные.
          qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
          qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsAll });
        }
      }
      return job;
    },
    enabled: jobId !== undefined,
    refetchInterval: (query) => jobRefetchInterval(query.state.data),
  });
}

/**
 * Активное задание импорта договора — то, что ещё не `done`/`error` — и его
 * опрос (спека Б2 §2.8, решение 8). Копию КП после `202` ждёт карточка договора,
 * а не форма: опрос, привязанный к форме, пропал бы при перезагрузке страницы и
 * при открытии карточки из списка. Задание находится в истории загрузок, а на
 * терминальном статусе `useImportJob` перезапрашивает карточку и историю — в
 * ней активного задания уже нет, и опрос гаснет сам.
 *
 * Возвращает активное задание из истории (`undefined` — активного нет).
 */
export function useActiveContractImport(contractId: number | undefined) {
  const jobsQ = useContractImportJobs(contractId);
  const active = jobsQ.data?.find((job) => !isTerminal(job));
  useImportJob(active?.id, contractId === undefined ? undefined : { contractId });
  return active;
}

// ========== Ручной матчинг (§7.2) ==========

export function useReviewQueue(params?: ReviewQueueParams) {
  return useQuery({
    queryKey: qk.review.queue(params),
    queryFn: () => reviewApi.queue(params),
  });
}

export function useMergeTargets(q: string, unitId?: number) {
  return useQuery({
    queryKey: qk.review.targets(q, unitId),
    queryFn: () => reviewApi.targets(q, unitId),
    // Пустой запрос сервер отклонил бы 422 — не спрашиваем.
    enabled: q.trim().length > 0,
  });
}

export function useCatalogSearch(q: string, unitId?: number) {
  return useQuery({
    queryKey: qk.catalog.search(q, unitId),
    queryFn: () => catalogApi.search(q, unitId),
    enabled: q.trim().length > 0,
  });
}

/**
 * Слияние меняет и очередь, и каталог, и нормативы могли переехать на цель.
 * Решения Review (слияние, `set_kind`) архивируют и переселяют контексты
 * каталога, меняют `semantic_state` строк-разделов/мусора — без этой
 * инвалидации экран `/families`, открытый заранее, показывал бы прежнюю
 * очередь/карточку контекста до истечения `staleTime`.
 */
function invalidateAfterReviewDecision(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.review.all });
  qc.invalidateQueries({ queryKey: qk.catalog.all });
  qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
}

export function useMergeReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ toReviewId, targetId }: { toReviewId: number; targetId: number }) =>
      reviewApi.merge(toReviewId, targetId),
    onSuccess: (result) => {
      invalidateAfterReviewDecision(qc);
      // Существующий тост успеха остаётся РОВНО ОДИН независимо от warnings
      // (спека §2.8): предупреждение о конфликте дополняет подтверждение
      // слияния, а не заменяет и не дублирует его.
      toast.success(
        `Слито с «${result.target.standard_job_title}»: перенесено позиций — ${result.moved_positions}`
      );
      // `member`, выполняющий слияние, экрана семей не видит вовсе (он под
      // `RequireAdmin`) — тост здесь единственное место, где он узнаёт о
      // конфликте разошедшихся решений.
      for (const warning of result.warnings) {
        toast.warning(warning);
      }
    },
    onError: toastApiError,
  });
}

export function useSetReviewKind() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ toReviewId, kind }: { toReviewId: number; kind: ManualKind }) =>
      reviewApi.setKind(toReviewId, kind),
    onSuccess: () => {
      invalidateAfterReviewDecision(qc);
    },
    onError: toastApiError,
  });
}

export function useBatchReviewKind() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, kind }: { ids: number[]; kind: ManualKind }) =>
      reviewApi.batchKind(ids, kind),
    onSuccess: (result) => {
      invalidateAfterReviewDecision(qc);
      // Пропущенные строки — не сбой пакета, а разошедшееся состояние: их
      // разобрал другой оператор. Говорим об этом отдельно от успеха.
      toast.success(`Размечено строк: ${result.applied.length}`);
      if (result.skipped.length > 0) {
        toast.warning(
          `Пропущено: ${result.skipped.length}. ${result.skipped[0]?.reason ?? ""}`
        );
      }
    },
    onError: toastApiError,
  });
}

// ========== Нормативы (§7.3) ==========

export function useRateStandards(params?: RateStandardParams) {
  return useQuery({
    queryKey: qk.rateStandards.list(params),
    queryFn: () => rateStandardsApi.list(params),
  });
}

export function useCreateRateStandard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RateStandardInput) => rateStandardsApi.create(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.rateStandards.all });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      toast.success("Норматив создан");
    },
    onError: toastApiError,
  });
}

export function useUpdateRateStandard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<RateStandardInput> }) =>
      rateStandardsApi.update(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.rateStandards.all });
      toast.success("Норматив исправлен");
    },
    onError: toastApiError,
  });
}

export function useReapproveRateStandard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: ReapproveInput }) =>
      rateStandardsApi.reapprove(id, input),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: qk.rateStandards.all });
      toast.success(
        `Переутверждено с ${result.current.valid_from}; прежний период закрыт ${result.previous.valid_to}`
      );
    },
    onError: toastApiError,
  });
}

export function useDeleteRateStandard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => rateStandardsApi.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.rateStandards.all });
      qc.invalidateQueries({ queryKey: qk.rateClasses.all });
      toast.success("Норматив удалён");
    },
    onError: toastApiError,
  });
}

// ---------------------------------------------------------------------------
//  Аналитика фазы 6: настройки, паспорт, матрица (§6, §7.4–§7.5)
// ---------------------------------------------------------------------------

export function useAppSettings() {
  return useQuery({
    queryKey: qk.settings.all,
    queryFn: () => settingsApi.get(),
  });
}

export function useUpdateAppSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (passportTopN: number) => settingsApi.update(passportTopN),
    onSuccess: (settings) => {
      qc.invalidateQueries({ queryKey: qk.settings.all });
      // Хвост фазы 6: паспорт объекта зависел от N, и эта инвалидация держала его
      // перерисовку. Паспорт проекта (Ф6 фазы 7) от `passport_top_n` не зависит —
      // после задачи 11 эта строка не обновляет ничего значимого, но и не вредит
      // (лишний рефетч по корню, которого никто не показывает), поэтому не снята.
      qc.invalidateQueries({ queryKey: qk.passport.all });
      toast.success(`Ключевых расценок в паспорте: ${settings.passport_top_n}`);
    },
    onError: toastApiError,
  });
}

/**
 * Паспорт проекта по статьям классификатора (Ф6 фазы 7, спека §2.6, задача 6).
 *
 * Форма та же, что у `useContract`/`useObject` выше: `contractId` необязателен
 * (карточка договора грузится первой), `enabled` держит запрос под замком до
 * появления идентификатора — без него ушёл бы `GET /project-passport/0` при
 * каждом первом рендере со штатным 404 (тот же класс дефекта, что P3 у F5).
 *
 * Ключ — `qk.passport.project`, под тем же корнем `qk.passport.all` (см.
 * комментарий у `qk.passport.project`): инвалидация `useUpdateObject`/
 * `useUpdateAppSettings` уже накрывает паспорт проекта, без правки списка
 * инвалидации.
 */
/** Основной таб стартового дашборда (спека 2026-08-16 §2.8) — читает и `member`. */
export function useDashboard() {
  return useQuery({
    queryKey: qk.dashboard.main(),
    queryFn: analyticsApi.dashboard,
  });
}

/**
 * Диагностики второго таба — **под условием**, а не безусловно.
 *
 * `enabled` здесь не оптимизация. Дорогой расчёт как раз и не запустится:
 * `require_admin` — зависимость, она отклоняет запрос ДО обработчика, и
 * `member` получил бы `403`, ничего не посчитав. Причина другая: безусловный
 * хук штатно генерирует запрещённые запросы, засоряет журнал сервера отказами и
 * делает право видимым только на сервере, тогда как §2.8 разводит эндпоинты,
 * чтобы клиент И НЕ ПЫТАЛСЯ.
 */
export function useDashboardAttention(enabled: boolean) {
  return useQuery({
    queryKey: qk.dashboard.attention(),
    queryFn: analyticsApi.dashboardAttention,
    enabled,
  });
}

export function useProjectPassport(contractId: number | undefined) {
  return useQuery({
    queryKey: qk.passport.project(contractId ?? 0),
    queryFn: () => analyticsApi.projectPassport(contractId as number),
    enabled: contractId !== undefined,
  });
}

/**
 * Назначить статью разделу вручную (спека разноса).
 *
 * `contractId` — отдельное поле входа, хотя эндпоинту оно не нужно: снести
 * нужно кэш запроса паспорта, а он ключуется договором, не сметой (спека
 * разноса, правило про инвалидацию).
 */
export function useSetCategoryOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SetCategoryOverrideInput) => analyticsApi.setCategoryOverride(input),
    onSuccess: (_data, input) => {
      qc.invalidateQueries({ queryKey: qk.passport.project(input.contractId) });
      // Карточка договора несёт свой СОБСТВЕННЫЙ счёт `category_overrides_count`
      // на смету (задача 6, `EstimateUploadPanel`), а не производную от паспорта —
      // без этой инвалидации она оставалась бы устаревшей для ЛЮБОГО потребителя
      // `qk.contracts.card`, не только для формы замены (находка ревью PR #16).
      qc.invalidateQueries({ queryKey: qk.contracts.card(input.contractId) });
      // Разнос меняет `membership_state` членств контекста (CURRENT/STALE) —
      // очередь/карточка экрана `/families`, открытые заранее, иначе
      // держали бы прежнее состояние до истечения `staleTime`.
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
    },
    onError: toastApiError,
  });
}

/** Снять ручное решение о статье — см. {@link useSetCategoryOverride}. */
export function useClearCategoryOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ClearCategoryOverrideInput) => analyticsApi.clearCategoryOverride(input),
    onSuccess: (_data, input) => {
      qc.invalidateQueries({ queryKey: qk.passport.project(input.contractId) });
      qc.invalidateQueries({ queryKey: qk.contracts.card(input.contractId) });
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
    },
    onError: toastApiError,
  });
}

/**
 * Правка ставок НДС сметы (спека пересчёта §2.7, задача 9).
 *
 * `contractId` — отдельное поле входа, хотя эндпоинту оно не нужно: правка
 * меняет паспорт ДОГОВОРА (все деньги пересчитываются в ставке показа), а
 * паспорт ключуется договором, не сметой — тот же приём, что у
 * `useSetCategoryOverride`/`useClearCategoryOverride` выше.
 */
export interface SetEstimateVatInput {
  estimateId: ID;
  contractId: ID;
  input: { base_override?: Decimal | null; target?: Decimal | null };
}

export function useSetEstimateVat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ estimateId, input }: SetEstimateVatInput) =>
      estimatesApi.setVat(estimateId, input),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: qk.passport.project(variables.contractId) });
      // Правка ставок пересчитывает сумму договора из сметы (спека «Сумма договора из
      // сметы» §6.3): карточка и список договоров, строки договоров на карточках объектов.
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      invalidateObjectCards(qc);
      invalidateContractPool(qc);
      toast.success("Ставка НДС обновлена");
    },
    onError: toastApiError,
  });
}

export function useMatrix(params: MatrixParams) {
  return useQuery({
    queryKey: qk.matrix.list(params),
    queryFn: () => analyticsApi.matrix(params),
    // Матрица тяжелее списков: держим предыдущую страницу на экране, пока едет
    // следующая, — иначе таблица мигает пустотой на каждом шаге пагинации.
    placeholderData: (previous) => previous,
  });
}

export function useMatrixCell(
  contractId: number | undefined,
  catalogPositionId: number | undefined
) {
  return useQuery({
    queryKey: qk.matrix.cell(contractId ?? 0, catalogPositionId ?? 0),
    queryFn: () => analyticsApi.matrixCell(contractId as number, catalogPositionId as number),
    enabled: contractId !== undefined && catalogPositionId !== undefined,
  });
}

/**
 * Сравнение договоров по статьям классификатора (спека 2026-08-17, задача 8).
 *
 * `enabled` по умолчанию `true`, но страница обязана передать `false`, пока
 * в адресе нет ни `ids`, ни `all=1` (§2.6): без выборки эндпоинт отвечает 400
 * («выборка не задана»), а безусловный хук штатно генерировал бы этот отказ
 * при каждом заходе на голый `/compare` — тот же приём, что у
 * `useDashboardAttention`.
 */
export function useComparison(params: ComparisonParams, enabled = true) {
  return useQuery({
    queryKey: qk.comparison.get(params),
    queryFn: () => comparisonApi.get(params),
    enabled,
  });
}

// ---------------------------------------------------------------------------
//  Выгрузки §7.6
// ---------------------------------------------------------------------------

/**
 * Сохранение blob на диск.
 *
 * Вынесено из `useDownloadJobFile`, потому что выгрузок стало три и повторять этот
 * танец с временной ссылкой в каждой — верный способ разойтись в деталях.
 * `createObjectURL` в jsdom отсутствует, поэтому шаг необязательный: тесты проверяют
 * запрос и разбор отказов, а не работу файлового диалога.
 */
function saveBlob(blob: Blob, filename: string): void {
  if (typeof URL.createObjectURL !== "function") return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Часть имени файла, свободная от разделителей пути — фронтовый эквивалент
 * `backend/responses.py::safe_filename_part` (внешнее ревью H3). Номер
 * тендера/договора вида «12/2025» — законная нумерация, а не опечатка, и `/`
 * в имени файла браузер и Windows трактуют как разделитель пути: часть имени
 * после него ушла бы не в файл, а в путь. `fallback` — обязательный параметр
 * без значения по умолчанию, по той же причине, что и у именованного
 * `fallback` бэкендового хелпера (в TS он позиционный — keyword-only здесь
 * нет): слово по умолчанию было бы скрытой договорённостью, а не контрактом
 * вызывающего.
 */
function safeFilenamePart(value: string, fallback: string): string {
  let cleaned = value;
  for (const bad of ["/", "\\", ":", "*", "?", '"', "<", ">", "|"]) {
    cleaned = cleaned.split(bad).join("-");
  }
  cleaned = cleaned.trim();
  return cleaned || fallback;
}

/**
 * Причина отказа выгрузки — из блоба.
 *
 * `responseType: "blob"` меняет форму тела: при отказе `axios` отдаёт JSON сервера
 * тоже блобом, и `apiErrorDetail` из него ничего не достаёт. Без разбора человек
 * видел бы «Request failed with status code 500» — по-английски и не о том, тогда как
 * сервер объяснил причину (например «Договор 10 не найден»).
 */
async function reportErrorMessage(err: unknown): Promise<string> {
  const data = (err as AxiosError)?.response?.data;
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text());
      const detail = (parsed as { detail?: unknown })?.detail;
      if (typeof detail === "string" && detail) return detail;
      // Кодированный отказ приходит и в блоб-пути: выгрузка сравнения отвечает
      // тем же структурированным 422, что экран (DoD 11), и без этой ветки
      // человек увидел бы общее «Не удалось построить файл отчёта» вместо
      // перечня недостающих годов.
      if (
        detail !== null &&
        typeof detail === "object" &&
        typeof (detail as { message?: unknown }).message === "string"
      ) {
        return (detail as { message: string }).message;
      }
    } catch {
      // Тело не JSON — значит объяснения нет, идём к общему сообщению ниже.
    }
  }
  return apiErrorDetail(err) ?? "Не удалось построить файл отчёта.";
}

function toastReportError(err: unknown): void {
  void reportErrorMessage(err).then((message) => toast.error(message));
}

export function useContractSummaryReport() {
  return useMutation({
    mutationFn: async ({ contractId, filename }: { contractId: number; filename: string }) => {
      const blob = await reportsApi.contractSummary(contractId);
      saveBlob(blob, filename);
      return blob;
    },
    onError: toastReportError,
  });
}

/**
 * Выгрузка сравнения договоров в Excel — третий отчёт §7.6 (`AGENTS.md` v6.8).
 *
 * Живёт рядом с двумя другими выгрузками и по той же схеме: `blob` →
 * `saveBlob`. Кнопка стоит НА СТРАНИЦЕ СРАВНЕНИЯ, а не на экране отчётов, и
 * это не вкусовое решение: выгрузке нужна выборка договоров, а `ReportsPage`
 * её дать не может — там есть период и класс, но не набор договоров (§2.6).
 * Без кнопки именно здесь третий отчёт был бы недостижим из интерфейса.
 */
export function useComparisonReport() {
  return useMutation({
    mutationFn: async (params: ComparisonParams) => {
      const blob = await reportsApi.comparison(params);
      saveBlob(blob, "Сравнение договоров.xlsx");
      return blob;
    },
    onError: toastReportError,
  });
}

export function useBankComparisonReport() {
  return useMutation({
    mutationFn: async (params: BankComparisonParams) => {
      const blob = await reportsApi.bankComparison(params);
      saveBlob(blob, "Сравнение с нормативами.xlsx");
      return blob;
    },
    onError: toastReportError,
  });
}

// ---------------------------------------------------------------------------
//  Ряды индексов инфляции (спека 2026-08-18 §2.10, §2.12)
// ---------------------------------------------------------------------------

export function useInflationSeries(includeArchived = false) {
  return useQuery({
    queryKey: qk.inflationSeries.list(includeArchived),
    queryFn: () => inflationSeriesApi.list(includeArchived),
  });
}

export function useInflationSeriesValues(id: number | null) {
  return useQuery({
    queryKey: qk.inflationSeries.values(id ?? 0),
    queryFn: () => inflationSeriesApi.values(id as number),
    enabled: id !== null,
  });
}

export function useCreateInflationSeries() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: InflationSeriesInput) => inflationSeriesApi.create(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.inflationSeries.all });
      toast.success("Ряд индексов создан");
    },
    onError: toastApiError,
  });
}

/**
 * Правка ряда — ОДИН запрос на всё окно (§2.12).
 *
 * Инвалидирует и `qk.comparison.all`: после сохранения сравнение обязано
 * перезапроситься (DoD 36). Иначе на экране остались бы числа по прежним
 * коэффициентам при уже новой подписи — ровно то расхождение подписи с числами,
 * против которого написан §2.8.
 */
export function useUpdateInflationSeries() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: InflationSeriesPatch }) =>
      inflationSeriesApi.update(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.inflationSeries.all });
      qc.invalidateQueries({ queryKey: qk.comparison.all });
      qc.invalidateQueries({ queryKey: qk.sheets.all });
      toast.success("Ряд индексов сохранён");
    },
    onError: toastApiError,
  });
}

// ---------------------------------------------------------------------------
//  Тендеры (§7.8)
// ---------------------------------------------------------------------------

export function useTenders(params?: { q?: string; page?: number; page_size?: number }) {
  return useQuery({ queryKey: qk.tenders.list(params), queryFn: () => tendersApi.list(params) });
}

export function useTender(id: number | undefined) {
  return useQuery({ queryKey: qk.tenders.card(id ?? 0), queryFn: () => tendersApi.get(id as number), enabled: id !== undefined });
}

export function useTenderOurClass(tenderId: number | undefined) {
  return useQuery({
    queryKey: qk.tenders.ourClass(tenderId ?? 0),
    queryFn: () => tendersApi.ourClass(tenderId as number),
    enabled: tenderId !== undefined,
  });
}

/**
 * Выгрузка «Изменения КП» — книга на всех участников тендера с двумя и более
 * сметами (спека 2026-09-16-tender-changes-export-design.md §2.1, §2.11).
 *
 * Живёт рядом с тремя выгрузками §7.6 (`useContractSummaryReport`,
 * `useComparisonReport`, `useBankComparisonReport`) и по той же схеме: `blob`
 * → `saveBlob`, отказ разбирает `toastReportError` — ТЕМ ЖЕ путём, каким она
 * достаёт сообщение сервера из блоб-ответа у трёх соседей. Без этого разбора
 * `422 no_comparable_participants` показался бы тостом «Request failed with
 * status code 422» вместо текста сервера (план фичи, Task 5).
 *
 * Книга собирается по ВСЕМ участникам и ВСЕМ их этапам — выбор предложений на
 * решётке карточки сюда не входит, поэтому вход мутации несёт `tenderId` и
 * `tenderNumber` — номер идёт от вызывающего, тем же приёмом, каким
 * `useContractSummaryReport` принимает готовое `filename`.
 *
 * **Имя файла несёт номер тендера** (внешнее ревью H3): зашитое имя
 * «Изменения КП.xlsx» не различало книги разных тендеров на диске, хотя
 * сервер уже отдаёт номер в `Content-Disposition` — атрибут `download`
 * браузера его молча перекрывал. `safeFilenamePart` чистит номер тем же
 * набором символов, что и серверный `responses.safe_filename_part`.
 */
export function useTenderChangesExport() {
  return useMutation({
    mutationFn: async ({ tenderId, tenderNumber }: { tenderId: number; tenderNumber: string }) => {
      const blob = await tendersApi.changesExport(tenderId);
      saveBlob(blob, `Изменения КП ${safeFilenamePart(tenderNumber, "тендер")}.xlsx`);
      return blob;
    },
    onError: toastReportError,
  });
}

export function useRoundImportJobs(tenderId: number | undefined, roundId: number | undefined) {
  return useQuery({
    queryKey: qk.tenders.roundJobs(tenderId ?? 0, roundId ?? 0),
    queryFn: () => tendersApi.roundImportJobs(tenderId as number, roundId as number),
    enabled: tenderId !== undefined && roundId !== undefined,
  });
}

/**
 * Свод по этапам одного участника (спека 2026-08-27-stage-summary-design.md §2.16).
 * Требует хотя бы два предложения (Р8); 4xx кодов не повторяет (retry: false).
 */
export function useStageSummary(tenderId: number | undefined, offerIds: number[]) {
  return useQuery({
    queryKey: qk.tenders.stageSummary(tenderId ?? 0, offerIds),
    queryFn: () => tendersApi.stageSummary(tenderId as number, offerIds),
    enabled: tenderId !== undefined && offerIds.length >= 1,
    retry: false,
    // Смена этапов или участника: прежние цифры остаются под слоем пересчёта, а не пропадают.
    placeholderData: keepPreviousData,
  });
}

/**
 * Разложение статьи свода по этапам (спека 2026-08-30-position-drilldown-
 * design.md §2.12). Раскрытие ленивое (§2.1) — `enabled` учитывает и флаг
 * вызывающего, и наличие tenderId/offerIds, поэтому строка со свёрнутым
 * блоком работ не шлёт запрос вовсе.
 */
export function useStagePositions(
  tenderId: number | undefined,
  workCategoryId: number,
  offerIds: number[],
  enabled: boolean
) {
  return useQuery({
    queryKey: qk.tenders.stagePositions(tenderId ?? 0, workCategoryId, offerIds),
    queryFn: () => tendersApi.stagePositions(tenderId as number, workCategoryId, offerIds),
    enabled: enabled && tenderId !== undefined && offerIds.length >= 1,
    // §6.3: раскрытие шлёт РОВНО ОДИН запрос и не шлёт повторно при
    // сворачивании и повторном раскрытии. Двух настроек мало по отдельности:
    // `staleTime` держит данные свежими, пока запрос жив, а `gcTime` — сам
    // запрос, когда наблюдателей не осталось. Наблюдателей теряет РЕАЛЬНЫЙ
    // случай: блок работ подстатьи размонтируется вместе с ней, когда
    // сворачивают статью-предка (свёрнутая строка детей не рендерит вовсе), и
    // с дефолтным gcTime = 5 мин повторное раскрытие ушло бы за данными
    // заново (ревью плана 31.08.2026 — прежняя редакция обещала «компонент
    // остаётся смонтированным», что для потомков неверно).
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
}

export function useRoundUnallocated(tenderId: number | undefined, roundId: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: qk.tenders.roundUnallocated(tenderId ?? 0, roundId ?? 0),
    queryFn: () => tendersApi.roundUnallocated(tenderId as number, roundId as number),
    // Ленивый GET (§2.7): запрос уходит только при открытом Sheet; 404 не повторяется.
    enabled: enabled && tenderId !== undefined && roundId !== undefined,
    retry: false,
  });
}

function invalidateAfterRoundOverride(qc: ReturnType<typeof useQueryClient>, tenderId: number, roundId: number) {
  // §2.7: карточка (счётчик), ОБА префикса свода, сам верстак. Ничего договорного.
  qc.invalidateQueries({ queryKey: qk.tenders.card(tenderId) });
  qc.invalidateQueries({ queryKey: qk.tenders.stageSummaryForTender(tenderId) });
  qc.invalidateQueries({ queryKey: qk.tenders.stagePositionsForTender(tenderId) });
  qc.invalidateQueries({ queryKey: qk.tenders.roundUnallocated(tenderId, roundId) });
  // Тот же факт, что у сметного разноса (`useSetCategoryOverride`):
  // `membership_state` контекста зависит от статьи строки раунда.
  qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
  // От статьи строки зависят суммы статей «КП против нашей цены» и файла подрядчику.
  qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
  qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsAll });
}

export function useSetRoundCategoryOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: tendersApi.setRoundCategoryOverride,
    onSuccess: (_d, input) => invalidateAfterRoundOverride(qc, input.tenderId, input.roundId),
    onError: toastApiError,
  });
}

export function useClearRoundCategoryOverride() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: tendersApi.clearRoundCategoryOverride,
    onSuccess: (_d, input) => invalidateAfterRoundOverride(qc, input.tenderId, input.roundId),
    onError: toastApiError,
  });
}

function invalidateTender(qc: ReturnType<typeof useQueryClient>, tenderId: number) {
  qc.invalidateQueries({ queryKey: qk.tenders.card(tenderId) });
  qc.invalidateQueries({ queryKey: qk.tenders.all });
  // Число этапов, состояние, отметка и её договор стоят в строке тендера на карточке объекта
  // (спека «Объект первым» §3.4); один помощник покрывает команды отметки, привязку, этапы и участников.
  invalidateObjectCards(qc);
}

export function useCreateTender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: tendersApi.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.tenders.all });
      // Новый тендер появляется на карточке объекта (спека «Объект первым» §4.3).
      qc.invalidateQueries({ queryKey: qk.objects.all });
      toast.success("Тендер создан");
    },
    onError: toastApiError,
  });
}

export function useUpdateTender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      input,
    }: {
      id: number;
      input: Partial<Pick<TenderInput, "title" | "notes" | "work_type_id">>;
    }) => tendersApi.update(id, input),
    onSuccess: (card) => {
      invalidateTender(qc, card.id);
      // Смена вида переносится на привязанные договоры и видна на карточке объекта.
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      qc.invalidateQueries({ queryKey: qk.objects.all });
    },
    onError: toastApiError,
  });
}

export function useDeleteTender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => tendersApi.remove(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.tenders.all });
      qc.invalidateQueries({ queryKey: qk.importJobs.all });
      qc.invalidateQueries({ queryKey: qk.review.all });
      qc.invalidateQueries({ queryKey: qk.contractors.all });
      // Строка тендера исчезает с карточки объекта, а у объекта меняются `tenders_count` и
      // `can_delete` (плитка списка открывает «Удалить») — общий корень объектов.
      qc.invalidateQueries({ queryKey: qk.objects.all });
      toast.success("Тендер удалён");
    },
    onError: toastApiError,
  });
}

/**
 * Отметка победителя (спека Б2 §2.6): команды отвечают карточкой тендера, но
 * экран перечитывает её запросом — единый путь для всех команд.
 */
export function useAwardWinner(tenderId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (offerId: number) => tendersApi.awardWinner(tenderId, offerId),
    onSuccess: () => {
      invalidateTender(qc, tenderId);
      toast.success("Победитель отмечен");
    },
    onError: toastApiError,
  });
}

export function useRemoveAward(tenderId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (awardId: number) => tendersApi.removeAward(tenderId, awardId),
    onSuccess: () => {
      invalidateTender(qc, tenderId);
      toast.success("Отметка снята");
    },
    onError: toastApiError,
  });
}

export function useMarkNotConcluded(tenderId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ awardId, notConcludedOn, note }: { awardId: number; notConcludedOn: string; note: string | null }) =>
      tendersApi.markNotConcluded(tenderId, awardId, { not_concluded_on: notConcludedOn, note }),
    onSuccess: () => {
      invalidateTender(qc, tenderId);
      toast.success("Записано: договор не заключён");
    },
    onError: toastApiError,
  });
}

/** Кандидаты на привязку; без id отметки запроса нет (окно закрыто). */
export function useContractCandidates(tenderId: number, awardId: number | undefined) {
  return useQuery({
    queryKey: qk.tenders.contractCandidates(tenderId, awardId ?? 0),
    queryFn: () => tendersApi.contractCandidates(tenderId, awardId as number),
    enabled: awardId !== undefined,
    // Список меняется вне экрана (договоры заводят и привязывают в других местах).
    refetchOnMount: "always",
  });
}

/** Привязка меняет и договор (появилось основание), поэтому перечитывается его карточка. */
export function useLinkContract(tenderId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ awardId, contractId }: { awardId: number; contractId: number }) =>
      tendersApi.linkContract(tenderId, awardId, contractId),
    onSuccess: () => {
      invalidateTender(qc, tenderId);
      qc.invalidateQueries({ queryKey: qk.contracts.all });
      toast.success("Договор привязан к тендеру");
    },
    onError: toastApiError,
  });
}

export function useCreateRound() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tenderId, input }: { tenderId: number; input: RoundInput }) => tendersApi.createRound(tenderId, input),
    onSuccess: (card) => invalidateTender(qc, card.id),
    onError: toastApiError,
  });
}

export function useUpdateRound() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tenderId, roundId, input }: { tenderId: number; roundId: number; input: Partial<Omit<RoundInput, "stage_no">> }) =>
      tendersApi.updateRound(tenderId, roundId, input),
    onSuccess: (card) => invalidateTender(qc, card.id),
    onError: toastApiError,
  });
}

export function useDeleteRound() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tenderId, roundId }: { tenderId: number; roundId: number }) => tendersApi.removeRound(tenderId, roundId),
    onSuccess: (_, { tenderId }) => {
      invalidateTender(qc, tenderId);
      qc.invalidateQueries({ queryKey: qk.importJobs.all });
      qc.invalidateQueries({ queryKey: qk.review.all });
      toast.success("Раунд удалён");
    },
    onError: toastApiError,
  });
}

/** Без общего тоста: 409 — развилка «нужна замена раунда», её ведёт компонент. */
export function useUploadRound() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: tendersApi.uploadRound,
    onSuccess: (job) => { if (job.tender_id !== undefined) invalidateTender(qc, job.tender_id); },
  });
}

/**
 * Удаление участника — протокол token (спека §2.11).
 *
 * Без собственного `onError` этот запрос падал бы в ГЛОБАЛЬНЫЙ обработчик
 * (`App.tsx`), а тот кладёт в тост `error.message` — сырую строку axios вида
 * «Request failed with status code 409». Для 409 `confirmation_required` это
 * враньё: это не сбой, а ОЖИДАЕМЫЙ первый шаг протокола (preview состава),
 * диалог его уже показывает своим текстом. Поэтому именно этот код молчит.
 * Всякий ДРУГОЙ отказ того же запроса (409 `active_import`, 404, 500) —
 * настоящий, и должен дойти до человека по-русски, текстом сервера, — через
 * `toastApiError`, как у остальных мутаций.
 */
export function useDeleteParticipant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tenderId, packageId, confirmationToken }: { tenderId: number; packageId: number; confirmationToken?: string }) =>
      tendersApi.removeParticipant(tenderId, packageId, confirmationToken),
    onSuccess: (_, { tenderId }) => {
      invalidateTender(qc, tenderId);
      qc.invalidateQueries({ queryKey: qk.review.all });
      toast.success("Участник удалён; исходные файлы и результаты разбора сохранены");
    },
    onError: (error) => {
      if (apiErrorCode(error) === "confirmation_required") return;
      toastApiError(error);
    },
  });
}

// ========== Семьи и контексты (спека 2026-09-22-catalog-families-design.md §2.10) ==========

export function useWorkFamilies(
  status?: WorkFamilyStatus,
  unitId?: number,
  categoryId?: FamilyCategoryFilter
) {
  return useQuery({
    queryKey: qk.workFamilies.list(status, unitId, categoryId),
    queryFn: () =>
      semanticApi.listFamilies({ status, unit_id: unitId, family_category_id: categoryId }),
  });
}

/** Справочник категорий семей с числом семей у каждой (спека 3б §2.9). */
/** Единица по введённому имени и её живые задания; без запроса, пока имя не передано (`null`). */
export function useUnitBusyJobs(unitName: string | null) {
  return useQuery({
    queryKey: qk.unitBusy(unitName ?? ""),
    queryFn: () => semanticApi.unitBusyJobs(unitName ?? ""),
    enabled: unitName !== null,
    staleTime: 0,
    // Ответ по уже проверенному тексту остаётся в кэше и виден сразу, но повторный ввод всегда
    // перезапрашивает (`staleTime: 0`), а сохранение ждёт свежий ответ.
    gcTime: 5 * 60_000,
    // Отказ проверки экран показывает сразу, а не после повторов.
    retry: false,
  });
}

export function useFamilyCategories() {
  return useQuery({
    queryKey: qk.familyCategories.list(),
    queryFn: () => semanticApi.listFamilyCategories(),
  });
}

/**
 * Отказ с кодом из таблицы §2.12 печатается подписью по коду (имя и число — из контекста отказа,
 * иначе текст сервера); любой другой отказ — как раньше, общим тостом.
 */
function toastCodedRefusal(error: unknown) {
  const code = apiErrorCode(error);
  if (code === undefined || !(code in DISCOVERY_REFUSAL_TEMPLATE)) {
    toastApiError(error);
    return;
  }
  const context = apiErrorContext<{ title?: string; family_count?: number; catalog_kind?: string }>(
    error
  );
  // Отказ «Вернуть в разбор» на строке, размеченной в Review, называет вид строки: на экран он
  // выходит словом («мусор»), а не кодом вида.
  const name =
    code === "context_not_applicable_by_position" && context?.catalog_kind !== undefined
      ? CATALOG_REVIEW_KIND_LABEL[context.catalog_kind]
      : context?.title;
  toast.error(
    discoveryRefusalLabel(code, { name, count: context?.family_count }, apiErrorDetail(error))
  );
}

export function useCreateFamilyCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: FamilyCategoryInput) => semanticApi.createFamilyCategory(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      toast.success("Категория добавлена");
    },
    onError: toastCodedRefusal,
  });
}

export function useUpdateFamilyCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: Partial<FamilyCategoryInput> }) =>
      semanticApi.updateFamilyCategory(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      // Имя категории денормализовано в строку семьи (`family_category_title`).
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      toast.success("Категория обновлена");
    },
    onError: toastCodedRefusal,
  });
}

export function useDeleteFamilyCategory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => semanticApi.deleteFamilyCategory(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      toast.success("Категория удалена");
    },
    onError: (error) => {
      // Отказ мог прийти из-за семьи, успевшей сослаться на категорию: счётчик перечитывается.
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      toastApiError(error);
    },
  });
}

export function useCreateWorkFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: WorkFamilyInput) => semanticApi.createFamily(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      toast.success("Семья создана");
    },
    onError: toastApiError,
  });
}

export function useUpdateWorkFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: number; input: WorkFamilyPatch }) =>
      semanticApi.updateFamily(id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      // Смена категории семьи двигает «Семей» в справочнике.
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      // Имя семьи денормализовано в карточку контекста (`family_title`).
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      toast.success("Семья обновлена");
    },
    onError: toastApiError,
  });
}

export function useActivateWorkFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => semanticApi.activateFamily(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      // Статус семьи виден в карточке и очереди контекстов.
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      toast.success("Семья активирована");
    },
    onError: toastCodedRefusal,
  });
}

export function useArchiveWorkFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => semanticApi.archiveFamily(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      // Статус семьи виден в карточке и очереди контекстов.
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      toast.success("Семья архивирована");
    },
    onError: toastApiError,
  });
}

export function useSetFamilyZoneRequired() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, value }: { id: number; value: boolean }) => semanticApi.setFamilyZoneRequired(id, value),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      // Область подбора аналогов зависит от флажка семьи.
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
    },
    onError: toastApiError,
  });
}

export function useMergeWorkFamilies() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, targetFamilyId }: { id: number; targetFamilyId: number }) =>
      semanticApi.mergeFamilies(id, targetFamilyId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      // Флажок зоны переезжает на цель: подбор аналогов на экранах «Против нашей цены» меняется.
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
      toast.success("Семьи слиты");
    },
    onError: toastApiError,
  });
}

export function useSemanticContexts(params?: ContextsParams) {
  return useQuery({
    queryKey: qk.semanticContexts.list(params),
    queryFn: () => semanticApi.listContexts(params),
  });
}

/** Пока в карточке висит ожидание семьи или считаются значения, она перечитывается сама. */
const CONTEXT_CARD_POLL_MS = 5_000;

/**
 * Карточка ещё меняется на сервере: контекст ждёт смены семьи или задание значений в очереди
 * (`pending`/`running`). Задание в ошибке или на удержании само не закончится — не опрашивается.
 */
function contextCardIsBusy(card: ContextCardData | undefined): boolean {
  const variant = card?.variant;
  if (variant === undefined) return false;
  return (
    variant.pending !== null ||
    variant.values_job_status === "pending" ||
    variant.values_job_status === "running"
  );
}

/**
 * Закрепление, снятие закрепления и запрета: ответ — карточка контекста, она кладётся в кэш;
 * после действия перечитываются карточка, очереди предложений и журнал (отбор «ИИ сомневается»),
 * потому что открепление может сразу сменить семью по правилу публикации.
 */
function useFamilyPinAction<TVariables extends { contextId: number }>(
  run: (variables: TVariables) => Promise<ContextCardData>
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (card, { contextId }) => {
      qc.setQueryData(qk.semanticContexts.card(contextId), card);
      invalidateContext(qc, contextId);
      invalidateAfterContextChange(qc);
      qc.invalidateQueries({ queryKey: qk.journal.all });
    },
    onError: (error, { contextId }) => {
      qc.invalidateQueries({ queryKey: qk.semanticContexts.card(contextId) });
      invalidateQueue(qc);
      toastApiError(error);
    },
  });
}

export function usePinContext() {
  return useFamilyPinAction(({ contextId }: { contextId: number }) => semanticApi.pinContext(contextId));
}

export function useUnpinContext() {
  return useFamilyPinAction(({ contextId }: { contextId: number }) => semanticApi.unpinContext(contextId));
}

export function useRemoveBan() {
  return useFamilyPinAction(({ contextId, familyId }: { contextId: number; familyId: number }) =>
    semanticApi.removeFamilyBan(contextId, familyId)
  );
}

export function useContextCard(contextId: number | null) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: qk.semanticContexts.card(contextId ?? -1),
    queryFn: () => semanticApi.contextCard(contextId as number),
    enabled: contextId !== null,
    refetchInterval: (q) => (contextCardIsBusy(q.state.data) ? CONTEXT_CARD_POLL_MS : false),
    refetchIntervalInBackground: false,
  });

  // Работа закончилась: карточка и очередь перечитываются ещё раз, чтобы не остаться на
  // снимке, снятом до последнего шага (семья, вариант и значения меняются разными записями).
  const busy = contextCardIsBusy(query.data);
  const busyFor = useRef<number | null>(null);
  useEffect(() => {
    if (contextId === null) return;
    if (busy) {
      busyFor.current = contextId;
    } else if (busyFor.current === contextId) {
      busyFor.current = null;
      // Один вызов на весь префикс (карточка и очередь): два подряд отменяли бы друг друга.
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
    }
  }, [busy, contextId, qc]);

  return query;
}

/** Инвалидация после мутации контекста: очередь целиком и карточка. */
function invalidateContext(qc: ReturnType<typeof useQueryClient>, contextId: number) {
  qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
  qc.invalidateQueries({ queryKey: qk.semanticContexts.card(contextId) });
}

export function useConfirmKind() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: ConfirmKindInput }) =>
      semanticApi.confirmKind(contextId, input),
    onSuccess: (_, { contextId, input }) => {
      invalidateContext(qc, contextId);
      toast.success(input.unconfirm ? "Подтверждение вида снято" : "Вид подтверждён");
    },
    onError: toastApiError,
  });
}

export function useSetNameRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: SetNameRoleInput }) =>
      semanticApi.setNameRole(contextId, input),
    onSuccess: (_, { contextId }) => {
      invalidateContext(qc, contextId);
      toast.success("Роль имени переопределена");
    },
    onError: toastApiError,
  });
}

/**
 * Смена семьи контексту: исход (`assigned` / `pending` / `unchanged`) и отказ показывает окно,
 * из которого действие вызвано, — тоста у этой мутации нет.
 */
export function useAssignFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: AssignFamilyInput }) =>
      semanticApi.assignFamily(contextId, input),
    onSuccess: (_, { contextId }) => {
      invalidateContext(qc, contextId);
      invalidateAfterContextChange(qc);
    },
  });
}

/**
 * Перенос в новую семью одной транзакцией (спека «Цены работ» §7.2): создать, активировать, запросить смену.
 * Исход (`pending` / `assigned`) и отказ (`family_exists`, `context_archived`, 422) показывает окно — тоста нет.
 */
export function useCreateFamilyAndMove() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: NewFamilyMoveInput }) =>
      semanticApi.createFamilyAndMove(contextId, input),
    onSuccess: (_, { contextId }) => {
      invalidateContext(qc, contextId);
      invalidateAfterContextChange(qc);
    },
  });
}

/** Что меняется на экране после смены семьи, варианта или состояния контекста: семьи, очереди, счётчики шапки. */
function invalidateAfterContextChange(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.workFamilies.all });
  // Состав семей меняет цены раздела «Цены работ»: список и карточки перечитываются целиком.
  qc.invalidateQueries({ queryKey: qk.workPrices.all });
  invalidateQueueAndStatus(qc);
}

/**
 * «Отменить» ожидание семьи: карточка перечитывается, отказ — подписью по коду. С отпечатком (`expected`) —
 * только того ожидания, которое видел оператор; `409 pending_changed` разбирает экран (тоста нет).
 */
export function useCancelPendingFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg: number | { contextId: number; expected: PendingFingerprint }) =>
      typeof arg === "number"
        ? semanticApi.cancelPendingFamily(arg)
        : semanticApi.cancelPendingFamily(arg.contextId, arg.expected),
    onSuccess: (_, arg) => {
      invalidateContext(qc, typeof arg === "number" ? arg : arg.contextId);
      invalidateAfterContextChange(qc);
      toast.success("Ожидание семьи отменено.");
    },
    onError: (error, arg) => {
      invalidateContext(qc, typeof arg === "number" ? arg : arg.contextId);
      if (apiErrorCode(error) === "pending_changed") {
        // Ожидание уже другое или снято: карточка «Цен работ» перечитывается, слово об этом говорит экран.
        qc.invalidateQueries({ queryKey: qk.workPrices.all });
        return;
      }
      toast.error(contextRefusalLabel(apiErrorCode(error)));
    },
  });
}

/** «Не работа»: семья, вариант и значения контекста снимаются; отказ — подписью по коду. */
export function useMarkNotWork() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (contextId: number) => semanticApi.markNotWork(contextId),
    onSuccess: (_, contextId) => {
      invalidateContext(qc, contextId);
      invalidateAfterContextChange(qc);
      toast.success("Контекст отмечен как не работа.");
    },
    onError: (error, contextId) => {
      invalidateContext(qc, contextId);
      toast.error(contextRefusalLabel(apiErrorCode(error)));
    },
  });
}

/**
 * «Вернуть в разбор»: контекст «не работа» человека снова в разборе, семья и вариант остаются
 * пустыми. Отказ — подписью по коду (`context_not_reopenable_state`, `context_not_applicable_by_position`).
 */
export function useReopenContext() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (contextId: number) => semanticApi.reopenContext(contextId),
    onSuccess: (_, contextId) => {
      invalidateContext(qc, contextId);
      invalidateAfterContextChange(qc);
      toast.success("Контекст возвращён в разбор.");
    },
    onError: (error, contextId) => {
      invalidateContext(qc, contextId);
      toastCodedRefusal(error);
    },
  });
}

/**
 * Глобальная пометка строки каталога. Отказ (в том числе `409` с перечнем нормативов) разбирает
 * диалог, из которого она вызвана, — тоста у этой мутации нет.
 */
export function useMarkPositionKind() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ positionId, kind }: { positionId: number; kind: PositionMarkKind }) =>
      semanticApi.setPositionKind(positionId, kind),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      invalidateAfterContextChange(qc);
      toast.success("Написание помечено целиком.");
    },
  });
}

export function useSplitContext() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: SplitContextInput }) =>
      semanticApi.splitContext(contextId, input),
    onSuccess: (_, { contextId }) => {
      invalidateContext(qc, contextId);
      toast.success("Контекст разделён");
    },
    onError: toastApiError,
  });
}

export function useMergeContexts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, targetContextId }: { contextId: number; targetContextId: number }) =>
      semanticApi.mergeContexts(contextId, targetContextId),
    onSuccess: (_, { contextId, targetContextId }) => {
      invalidateContext(qc, contextId);
      invalidateContext(qc, targetContextId);
      toast.success("Контексты слиты");
    },
    onError: toastApiError,
  });
}

export function useArchiveContext() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: ArchiveContextInput }) =>
      semanticApi.archiveContext(contextId, input),
    onSuccess: (_, { contextId }) => {
      invalidateContext(qc, contextId);
      toast.success("Контекст архивирован");
    },
    onError: toastApiError,
  });
}

export function useMoveMembers() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: MoveMembersInput) => semanticApi.moveMembers(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      toast.success("Членства перенесены");
    },
    onError: toastApiError,
  });
}

/**
 * Устаревшее членство целиком — ОДНА мутация на оба шага контракта («сначала
 * `GET transfer-proposal`, затем `POST transfer` с `expected_category_id`»,
 * план задачи 13, «Решения оркестратора»): по-строчная кнопка карточки
 * контекста знает только `position_item_id` — читает предложение
 * сама и передаёт его же `effective_category_id` дальше, а не заставляет
 * оператора нажимать дважды.
 */
export function useAcceptStaleTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (positionItemId: number) => {
      const { proposal } = await semanticApi.transferProposal(positionItemId);
      if (!proposal) {
        throw new Error("Предложения переноса нет — членство уже действующее.");
      }
      return semanticApi.acceptTransfer(positionItemId, {
        expected_category_id: proposal.effective_category_id,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      toast.success("Перенос принят");
    },
    onError: toastApiError,
  });
}

export function useAcceptTargetDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AcceptTargetDecisionInput) => semanticApi.acceptTargetDecision(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      toast.success("Решение цели принято");
    },
    onError: toastApiError,
  });
}

/**
 * Страница членств ОДНОЙ группы карточки (спека §2.8 п. 3) — вкладка
 * «Членства» раскрывает группу этим запросом постранично, не читая
 * обрезанный список карточки (его больше нет).
 */
export function useContextGroupMembers(
  contextId: number | null,
  selector: GroupSelector,
  state: GroupState,
  page: number,
  pageSize: number
) {
  return useQuery({
    queryKey: qk.semanticContexts.groupMembers(contextId ?? -1, selector, state, page, pageSize),
    queryFn: () =>
      semanticApi.groupMembers(contextId as number, selector, state, pageSize, (page - 1) * pageSize),
    enabled: contextId !== null,
  });
}

/**
 * Пакетный перенос устаревшей группы одной строки внимания (спека §2.6,
 * §2.8 п. 4). Без своего `toast` — успех несёт частичный отказ («перенесено
 * N из M» плюс тексты отказов), и текст печатает сама строка внимания, а не
 * общий тост.
 */
export function useTransferStaleGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ contextId, input }: { contextId: number; input: StaleGroupTransferInput }) =>
      semanticApi.transferStaleGroup(contextId, input),
    onSuccess: (_, { contextId }) => {
      invalidateContext(qc, contextId);
    },
    onError: toastApiError,
  });
}

// ========== Экран «Предложения» (спека 2026-09-28-semantic-suggestions-design.md §2.12) ==========

/**
 * Сводка шапки. Серверу она стоит дорого (обход всех контекстов каталога), поэтому
 * свежей считается минуту, а перечитывается действиями, которые её меняют, и раз в
 * минуту на открытой вкладке: остановку захвата предохранителем, расход и пачки,
 * изменённые сервером, иначе не увидеть. В фоновой вкладке опроса нет.
 */
const QUEUE_STATUS_STALE_MS = 60_000;
const QUEUE_STATUS_POLL_MS = QUEUE_STATUS_STALE_MS;

/**
 * Очереди и задания читаются тем же опросом, но только видимая очередь (`poll`):
 * ответы исполнителя приходят без действий пользователя. Скрытые очереди держат
 * только счётчики вкладок, их перечитывает переключение на них.
 */
export function useSuggestions(params: SuggestionsParams, { poll = true }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: qk.semanticQueue.suggestions(params),
    queryFn: () => semanticApi.listSuggestions(params),
    refetchInterval: poll ? QUEUE_STATUS_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/** Очередь «Смена семьи»: группы «семья → семья + полоса» (спека вариантов §2.12). */
export function useChangeQueue(
  params: Omit<SuggestionsParams, "queue"> = {},
  { poll = true }: { poll?: boolean } = {}
) {
  const query = useSuggestions({ ...params, queue: "change" }, { poll });
  return { ...query, groups: (query.data?.groups ?? []) as ChangeGroup[] };
}

export function useQueueStatus() {
  return useQuery({
    queryKey: qk.semanticQueue.status,
    queryFn: () => semanticApi.queueStatus(),
    staleTime: QUEUE_STATUS_STALE_MS,
    refetchInterval: QUEUE_STATUS_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

/**
 * Сводка волны для панели «Пересмотр семей»: пока панель открыта, цифры перечитываются тем же
 * опросом, что и статус (`poll: false` — подпись над лентой журнала, ей опрос не нужен).
 * `waveId: null` — панель закрыта, запроса нет.
 */
export function useWaveSummary(waveId: number | null, { poll = true }: { poll?: boolean } = {}) {
  return useQuery({
    enabled: waveId !== null,
    queryKey: qk.semanticQueue.wave(waveId ?? -1),
    queryFn: () => semanticApi.waveSummary(waveId as number),
    refetchInterval: poll ? QUEUE_STATUS_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/** «Начать сейчас»: статус перечитывается, чтобы строка волны перешла из «ждёт» в «идёт». */
export function useStartWaveNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (waveId: number) => semanticApi.startWaveNow(waveId),
    onSuccess: (summary) => {
      qc.setQueryData(qk.semanticQueue.wave(summary.wave_id), summary);
      return qc.invalidateQueries({ queryKey: qk.semanticQueue.status });
    },
    onError: (error) => {
      qc.invalidateQueries({ queryKey: qk.semanticQueue.status });
      toastApiError(error);
    },
  });
}

/** Предпросмотр отката волны; отказ (волна занята) показывает окно подписью по коду. */
export function useWaveRollbackPreview() {
  return useMutation({
    mutationFn: (waveId: number) => semanticApi.waveRollbackPreview(waveId),
  });
}

/**
 * Откат волны по `preview_hash` показанного предпросмотра. `409 preview_changed` не показывается
 * тостом: окно сообщает «набор изменился» и запрашивает предпросмотр заново.
 */
export function useWaveRollback() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ waveId, previewHash }: { waveId: number; previewHash: string }) =>
      semanticApi.waveRollback(waveId, previewHash),
    onSuccess: (_result, { waveId }) => {
      invalidateAfterAssignment(qc);
      qc.invalidateQueries({ queryKey: qk.semanticQueue.status });
      qc.invalidateQueries({ queryKey: qk.semanticQueue.wave(waveId) });
      qc.invalidateQueries({ queryKey: qk.journal.all });
    },
    onError: (error, { waveId }) => {
      if (apiErrorCode(error) === "preview_changed") return;
      qc.invalidateQueries({ queryKey: qk.semanticQueue.status });
      qc.invalidateQueries({ queryKey: qk.semanticQueue.wave(waveId) });
      toastApiError(error);
    },
  });
}

/** Очереди предложений и списки заданий: любое решение над ними их перечитывает. */
function invalidateQueue(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: qk.semanticQueue.suggestionsAll });
  qc.invalidateQueries({ queryKey: qk.semanticQueue.jobsAll });
}

/**
 * То же и шапка — для действий, меняющих её числа: перезапрос единицы или
 * конфигурации, постановка или отброс пачки, снятие остановки, новая семья
 * (единица становится «список семей изменён»), решения по задержанным.
 */
function invalidateQueueAndStatus(qc: ReturnType<typeof useQueryClient>) {
  invalidateQueue(qc);
  qc.invalidateQueries({ queryKey: qk.semanticQueue.status });
}

/**
 * Назначение семьи из предложения меняет и карточку контекста (`family_title`,
 * состояние), поэтому вместе с очередью инвалидируется очередь контекстов.
 */
function invalidateAfterAssignment(qc: ReturnType<typeof useQueryClient>) {
  invalidateQueue(qc);
  qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
  qc.invalidateQueries({ queryKey: qk.workFamilies.all });
}

/** Отказ решения над очередью: экран устарел — перечитать, потом показать причину. */
function onQueueDecisionError(
  qc: ReturnType<typeof useQueryClient>,
  { status = false }: { status?: boolean } = {}
) {
  return (error: unknown) => {
    if (status) invalidateQueueAndStatus(qc);
    else invalidateQueue(qc);
    toastApiError(error);
  };
}

export function useConfirmSuggestions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ids }: { ids: number[]; familyTitle: string; leftCount: number; change?: boolean }) =>
      semanticApi.confirmSuggestions(ids),
    onSuccess: (result, { familyTitle, leftCount, change }) => {
      invalidateAfterAssignment(qc);
      if (result.confirmed.length > 0) {
        const n = result.confirmed.length;
        const leftover =
          leftCount > 0
            ? `Снятые (${leftCount}) остались в очереди: назначьте им другую семью или отклоните.`
            : undefined;
        if (change) {
          // Сервер не сообщает исход по каждому предложению: у контекста с вариантом семья
          // сменится только после значений по схеме новой семьи, у контекста без варианта — сразу.
          toast.success(`Смена семьи принята: ${n}. Новая семья — «${familyTitle}».`, {
            description: ["Контексты с вариантом получат её после значений по схеме новой семьи.", leftover]
              .filter(Boolean)
              .join(" "),
          });
        } else {
          toast.success(
            `${n} ${pluralRu(n, "контекст", "контекста", "контекстов")} ${pluralRu(n, "получил", "получили", "получили")} семью «${familyTitle}».`,
            { description: leftover }
          );
        }
      }
      if (result.skipped.length > 0) {
        toast.warning(
          `Пропущено предложений: ${result.skipped.length} — они изменились и ушли из очереди до нового ответа модели`
        );
      }
    },
    onError: onQueueDecisionError(qc),
  });
}

/** Отклонение предложения: число — как в «Семье из списка», объект с `change` — в очереди «Смена семьи». */
export function useRejectSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg: number | { suggestionId: number; change: boolean }) =>
      semanticApi.rejectSuggestion(typeof arg === "number" ? arg : arg.suggestionId),
    onSuccess: (_, arg) => {
      invalidateQueue(qc);
      toast.success(
        typeof arg !== "number" && arg.change
          ? "Предложение отклонено. Семья контекста остаётся прежней."
          : "Предложение отклонено. Контекст остаётся без семьи."
      );
    },
    onError: onQueueDecisionError(qc),
  });
}

export function useOtherFamily() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      suggestionId,
      familyId,
    }: {
      suggestionId: number;
      familyId: number;
      familyTitle: string;
      change?: boolean;
    }) => semanticApi.otherFamily(suggestionId, familyId),
    onSuccess: (_, { familyTitle, change }) => {
      invalidateAfterAssignment(qc);
      // Ответ сервера исхода не несёт. В «Семье из списка» у контекста семьи нет — назначение
      // сразу; в «Смене семьи» у контекста с вариантом семья сменится только после значений
      // по схеме новой семьи, и экран этого не знает.
      toast.success(
        change
          ? `Новая семья — «${familyTitle}»: контекст без варианта получит её сразу, с вариантом — после значений по схеме новой семьи.`
          : `Назначена семья «${familyTitle}».`
      );
    },
    onError: onQueueDecisionError(qc),
  });
}

/** Preview четырёх действий, ставящих задания: перезапрос единицы, по конфигурации, удержанная пачка, пересборка схемы. */
export function useReaskPreview() {
  return useMutation({
    mutationFn: (target: PreviewTarget) => {
      switch (target.kind) {
        case "unit":
          return semanticApi.unitReaskPreview(target.unitId);
        case "config":
          return semanticApi.reaskAllPreview();
        case "batch":
          return semanticApi.batchPreview(target.batchId);
        case "schema":
          return semanticApi.rebuildSchemaPreview(target.familyId);
      }
    },
  });
}

/**
 * Подтверждение по `preview_hash` из показанного preview. `409 preview_changed`
 * не показывается тостом — его обрабатывает диалог (новая оценка на экране).
 */
export function useReaskConfirm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ target, previewHash }: { target: PreviewTarget; previewHash: string }) => {
      switch (target.kind) {
        case "unit":
          return semanticApi.unitReask(target.unitId, previewHash);
        case "config":
          return semanticApi.reaskAll(previewHash);
        case "batch":
          return semanticApi.approveBatch(target.batchId, previewHash);
        case "schema":
          // Пересборку подтверждает `useRebuildSchema`; диалог до сюда не доходит.
          throw new Error("schema target is confirmed by useRebuildSchema");
      }
    },
    onSuccess: (_, { target }) => {
      invalidateQueueAndStatus(qc);
      toast.success(
        target.kind === "batch" ? "Пачка поставлена в очередь." : "Задания поставлены в очередь."
      );
    },
    onError: (error) => {
      if (apiErrorCode(error) === "preview_changed") return;
      invalidateQueueAndStatus(qc);
      toastApiError(error);
    },
  });
}

// ---- Открытие семей и черновики (спека 3б §2.3–§2.5) ----

/** Пока задание открытия живо (`pending`/`running`), блок перечитывается сам. */
const DISCOVERY_POLL_MS = 5_000;
const DISCOVERY_LIVE_STATUSES = ["pending", "running"];

/** Отказ из таблицы §2.12 — подписью по коду; иной отказ — общим тостом. */
function toastDiscoveryRefusal(
  error: unknown,
  values: Record<string, string | number | null | undefined> = {}
) {
  const code = apiErrorCode(error);
  if (code === undefined || !(code in DISCOVERY_REFUSAL_TEMPLATE)) {
    toastApiError(error);
    return;
  }
  toast.error(discoveryRefusalLabel(code, values, apiErrorDetail(error)));
}

export function useDiscoveryUnits() {
  return useQuery({
    queryKey: qk.discovery.units(),
    queryFn: () => semanticApi.discoveryUnits(),
    refetchInterval: (q) =>
      (q.state.data ?? []).some(
        (row) =>
          row.last_discovery !== null && DISCOVERY_LIVE_STATUSES.includes(row.last_discovery.status)
      )
        ? DISCOVERY_POLL_MS
        : false,
    refetchIntervalInBackground: false,
  });
}

/** Preview окна запуска: числа охвата, оценка и `preview_hash` для запуска. */
export function useDiscoveryPreview() {
  return useMutation({
    mutationFn: (unitId: number | null) => semanticApi.discoveryPreview(unitId),
  });
}

/**
 * Запуск открытия по `preview_hash` из показанного preview. `409 preview_changed` тостом не
 * показывается — его разбирает окно (новая оценка на экране, без молчаливого повтора).
 */
export function useLaunchDiscovery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      unitId,
      previewHash,
    }: {
      unitId: number | null;
      unitLabel: string;
      previewHash: string;
    }) => semanticApi.launchDiscovery(unitId, previewHash),
    onSuccess: (_, { unitLabel }) => {
      qc.invalidateQueries({ queryKey: qk.discovery.all });
      invalidateQueueAndStatus(qc);
      toast.success(`Открытие семей для единицы «${unitLabel}» запущено.`);
    },
    onError: (error, { unitLabel }) => {
      if (apiErrorCode(error) === "preview_changed") return;
      qc.invalidateQueries({ queryKey: qk.discovery.all });
      toastDiscoveryRefusal(error, { unit: unitLabel });
    },
  });
}

/** Черновики последнего выполненного открытия единицы (`null` — единица «без единицы»). */
export function useDiscoveryDrafts(unitId: number | null, draftsJobId: number | null) {
  return useQuery({
    queryKey: qk.discovery.drafts(unitId, draftsJobId),
    queryFn: () => semanticApi.discoveryDrafts(unitId),
    // Новое выполненное открытие подменяет черновики на месте: прежние остаются на экране до ответа.
    placeholderData: keepPreviousData,
  });
}

/** Действие над черновиком: перечитывает экран и блок; отказ называет черновик по `name`. */
function useDraftAction<TVars extends { name: string }>(
  mutationFn: (vars: TVars) => Promise<unknown>
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.discovery.all });
    },
    onError: (error, { name }) => {
      // Отказ означает, что экран устарел (черновик уже слит, открытие вытеснено): перечитать.
      qc.invalidateQueries({ queryKey: qk.discovery.all });
      toastDiscoveryRefusal(error, { name });
    },
  });
}

export function useEditDraft() {
  return useDraftAction(
    ({ draftId, input }: { draftId: number; name: string; input: DraftEditInput }) =>
      semanticApi.editDraft(draftId, input)
  );
}

export function useMergeDraft() {
  return useDraftAction(
    ({ draftId, target }: { draftId: number; name: string; target: DraftMergeTarget }) =>
      semanticApi.mergeDraft(draftId, target)
  );
}

export function useDiscardDraft() {
  return useDraftAction(({ draftId }: { draftId: number; name: string }) =>
    semanticApi.discardDraft(draftId)
  );
}

export function useRestoreDraft() {
  return useDraftAction(({ draftId }: { draftId: number; name: string }) =>
    semanticApi.restoreDraft(draftId)
  );
}

/** Отказы активации, которые экран печатает подписью у черновика, а не тостом. */
export const ACTIVATION_DRAFT_REFUSALS = ["duplicate_active_family", "draft_without_category"];

/**
 * «Активировать отмеченные» (спека 3б §2.5): одна транзакция на сервере. Успех перечитывает
 * черновики, семьи, категории, очереди и контексты; отказ с черновиком в контексте экран
 * печатает у черновика сам — отметки при этом остаются.
 */
export function useActivateDiscovery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, input }: { jobId: number; input: ActivateDiscoveryInput }) =>
      semanticApi.activateDiscovery(jobId, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.discovery.all });
      qc.invalidateQueries({ queryKey: qk.workFamilies.all });
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
      invalidateQueueAndStatus(qc);
    },
    onError: (error) => {
      const code = apiErrorCode(error);
      if (code !== undefined && ACTIVATION_DRAFT_REFUSALS.includes(code)) return;
      qc.invalidateQueries({ queryKey: qk.discovery.all });
      toastDiscoveryRefusal(error);
    },
  });
}

// ---- Схема и варианты семьи (спека 2026-10-02-catalog-variants-design.md §2.8, §2.12) ----

/** Пересборка идёт заданием очереди: пока она строится, схема перечитывается сама. */
const SCHEMA_BUILD_POLL_MS = 5_000;

/**
 * Схема перестраивается или пересчитываются значения контекстов: версия и счётчики вариантов
 * ещё меняются на сервере, и опрос нужен и схеме, и вариантам.
 */
function schemaIsBusy(schema: FamilySchema | undefined): boolean {
  return schema !== undefined && (schema.building || schema.values_jobs_live > 0);
}

export function useFamilySchema(familyId: number, { enabled = true }: { enabled?: boolean } = {}) {
  const qc = useQueryClient();
  const query = useQuery({
    enabled,
    queryKey: qk.workFamilies.schema(familyId),
    queryFn: () => semanticApi.getFamilySchema(familyId),
    refetchInterval: (q) => (schemaIsBusy(q.state.data) ? SCHEMA_BUILD_POLL_MS : false),
    refetchIntervalInBackground: false,
  });

  // Работа закончилась: варианты перечитываются ещё раз, чтобы не остаться на снимке,
  // снятом до последнего задания значений.
  const busy = schemaIsBusy(query.data);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) {
      wasBusy.current = true;
    } else if (wasBusy.current) {
      wasBusy.current = false;
      qc.invalidateQueries({ queryKey: qk.workFamilies.variants(familyId) });
    }
  }, [busy, familyId, qc]);

  return query;
}

export function useFamilyVariants(familyId: number) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.workFamilies.variants(familyId),
    queryFn: () => semanticApi.familyVariants(familyId),
    // Пока схема занята, варианты опрашиваются тем же шагом, что и она.
    refetchInterval: () =>
      schemaIsBusy(qc.getQueryData<FamilySchema>(qk.workFamilies.schema(familyId)))
        ? SCHEMA_BUILD_POLL_MS
        : false,
    refetchIntervalInBackground: false,
  });
}

/** Связи семьи, развёрнутые от неё (спека справочных аналогов §2.16): читают все. */
export function useFamilyLinks(familyId: number) {
  return useQuery({
    queryKey: qk.workFamilies.links(familyId),
    queryFn: () => semanticApi.familyLinks(familyId),
  });
}

/** Отказы записи связи, которые объясняет диалог на месте: тоста у них нет. */
const FAMILY_LINK_DIALOG_CODES: ReadonlySet<string> = new Set(["link_invalid", "link_exists"]);

/** Причина отказа `422 link_invalid` (поле `reason` рядом с `code`). */
export function linkInvalidReason(error: unknown): string | undefined {
  return apiErrorCode(error) === "link_invalid" ? apiErrorContext<{ reason?: string }>(error)?.reason : undefined;
}

function invalidateFamilyLinks(qc: ReturnType<typeof useQueryClient>) {
  // Связь одна на пару: перечитываются связи обеих семей.
  return qc.invalidateQueries({ queryKey: qk.workFamilies.linksAll });
}

function onFamilyLinkError(error: unknown) {
  if (!FAMILY_LINK_DIALOG_CODES.has(apiErrorCode(error) ?? "")) toastApiError(error);
}

export function useCreateFamilyLink() {
  const qc = useQueryClient();
  return useMutation<{ id: number }, AxiosError, FamilyLinkBody>({
    mutationFn: (body) => semanticApi.createFamilyLink(body),
    onSuccess: () => invalidateFamilyLinks(qc),
    onError: onFamilyLinkError,
  });
}

export function useUpdateFamilyLink() {
  const qc = useQueryClient();
  return useMutation<{ id: number }, AxiosError, { id: number; body: FamilyLinkBody }>({
    mutationFn: ({ id, body }) => semanticApi.updateFamilyLink(id, body),
    onSuccess: () => invalidateFamilyLinks(qc),
    onError: onFamilyLinkError,
  });
}

export function useDeleteFamilyLink() {
  const qc = useQueryClient();
  return useMutation<void, AxiosError, number>({
    mutationFn: (id) => semanticApi.deleteFamilyLink(id),
    onSuccess: () => invalidateFamilyLinks(qc),
    onError: (error) => {
      // Связи уже нет (удалил другой админ): список перечитывается.
      void invalidateFamilyLinks(qc);
      toastApiError(error);
    },
  });
}

/** Схема, варианты и всё, что от них зависит на экране: значения контекстов, шапка очереди. */
function invalidateSchema(qc: ReturnType<typeof useQueryClient>, familyId: number) {
  qc.invalidateQueries({ queryKey: qk.workFamilies.schema(familyId) });
  qc.invalidateQueries({ queryKey: qk.workFamilies.variants(familyId) });
  qc.invalidateQueries({ queryKey: qk.semanticContexts.all });
  // Журнал показывает нынешний текст значений и состояние записей: правка схемы меняет и то, и другое.
  qc.invalidateQueries({ queryKey: qk.journal.all });
  invalidateQueueAndStatus(qc);
}

/**
 * Подтверждение пересборки по `preview_hash` из показанного preview. `409 preview_changed`
 * разбирает диалог; прочие отказы — подписью по коду, не текстом сервера и не кодом.
 */
export function useRebuildSchema() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ familyId, previewHash }: { familyId: number; previewHash: string }) =>
      semanticApi.rebuildSchema(familyId, previewHash),
    onSuccess: (_, { familyId }) => {
      invalidateSchema(qc, familyId);
      toast.success("Пересборка схемы поставлена в очередь.");
    },
    onError: (error, { familyId }) => {
      const code = apiErrorCode(error);
      if (code === "preview_changed") return;
      invalidateSchema(qc, familyId);
      toast.error(schemaRefusalLabel(code));
    },
  });
}

export function useCancelSchemaBuild() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (familyId: number) => semanticApi.cancelSchemaBuild(familyId),
    onSuccess: (_, familyId) => {
      invalidateSchema(qc, familyId);
      toast.success("Пересборка схемы отменена.");
    },
    onError: (error, familyId) => {
      invalidateSchema(qc, familyId);
      toast.error(schemaRefusalLabel(apiErrorCode(error)));
    },
  });
}

/** Отказы правки и слияния показывает диалог подписью по коду — тоста у этих двух хуков нет. */
export function useUpdateSchema() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      familyId,
      parameters,
      previewHash,
    }: {
      familyId: number;
      parameters: SchemaEditDraft[];
      previewHash: string;
    }) => semanticApi.updateSchema(familyId, parameters, previewHash),
    onSuccess: (_, { familyId }) => {
      invalidateSchema(qc, familyId);
      // Правка главных параметров и признак «можно отпустить» меняют аналоги: расчёт и файл устарели.
      void invalidateAfterLadderDecision(qc);
      toast.success("Схема сохранена.");
    },
    onError: (error, { familyId }) => {
      // Схема ушла вперёд от показанной сводки: окно пересчитывает сводку по перечитанной схеме.
      if (apiErrorCode(error) === "preview_changed") {
        qc.invalidateQueries({ queryKey: qk.workFamilies.schema(familyId) });
      }
    },
  });
}

/**
 * «Слить с…» у значения не из списка: строки с этим текстом получают значение списка. Отказ
 * показывает вызвавший блок подписью по коду; схема перечитывается и при отказе — состояние
 * могло уйти вперёд.
 */
export function useResolveOffList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ familyId, ...input }: { familyId: number } & ResolveOffListInput) =>
      semanticApi.resolveOffList(familyId, input),
    onSuccess: (_, { familyId }) => {
      invalidateSchema(qc, familyId);
      toast.success("Значение не из списка отнесено к значению списка.");
    },
    onError: (_error, { familyId }) => {
      qc.invalidateQueries({ queryKey: qk.workFamilies.schema(familyId) });
    },
  });
}

export function useMergeValues() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ familyId, input }: { familyId: number; input: MergeValuesInput }) =>
      semanticApi.mergeSchemaValues(familyId, input),
    onSuccess: (_, { familyId }) => {
      invalidateSchema(qc, familyId);
      toast.success("Значения слиты.");
    },
  });
}

/** Страница ленты «Журнала ИИ» (спека упрощения каталога §2.7). */
export function useJournal(params: JournalParams) {
  return useQuery({
    queryKey: qk.journal.list(params),
    queryFn: () => semanticApi.listJournal(params),
  });
}

/** Отбор «ИИ сомневается» (спека пересмотра семей §7.3): страница и общее число для счётчика кнопки. */
export function useJournalDoubts(params: JournalDoubtsParams) {
  return useQuery({
    queryKey: qk.journal.doubts(params),
    queryFn: () => semanticApi.journalDoubts(params),
  });
}

/** Запись с подробностями; грузится по id, а не из страницы ленты: записи из адреса может не быть на странице. */
export function useJournalItem(id: number | null) {
  return useQuery({
    enabled: id !== null,
    queryKey: qk.journal.item(id ?? -1),
    queryFn: () => semanticApi.journalItem(id as number),
  });
}

/**
 * Действия над записью журнала. Отказ показывает карточка подписью по коду; запись при отказе
 * перечитывается — состояние могло уйти вперёд (замок, чужая отмена).
 */
function useJournalAction<TVariables>(
  run: (variables: TVariables) => Promise<JournalItem>,
  successMessage?: string
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (item) => {
      invalidateSchema(qc, item.family.id);
      // Отмена и «вернуть автоматику» семейной записи меняют семью, закрепление и запреты
      // контекста: перечитываются его карточка и очереди предложений, «Смена семьи» в том числе.
      if (item.change !== undefined) {
        if (item.context !== null) invalidateContext(qc, item.context.id);
        invalidateAfterContextChange(qc);
      }
      if (successMessage) toast.success(successMessage);
    },
    onError: () => {
      qc.invalidateQueries({ queryKey: qk.journal.all });
    },
  });
}

export function useJournalUndo() {
  return useJournalAction((id: number) => semanticApi.undoJournal(id));
}

export function useJournalResplit() {
  return useJournalAction(
    ({ id, level }: { id: number; level: number }) => semanticApi.resplitJournal(id, level),
    "Деление отменено, новое поставлено в очередь: оно придёт отдельной записью журнала."
  );
}

export function useJournalRestore() {
  return useJournalAction((id: number) => semanticApi.restoreJournal(id));
}

export function useDiscardBatch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (batchId: number) => semanticApi.discardBatch(batchId),
    onSuccess: () => {
      invalidateQueueAndStatus(qc);
      toast.success("Пачка отброшена. Контексты можно поставить позже кнопкой единицы.");
    },
    onError: onQueueDecisionError(qc, { status: true }),
  });
}

export function useResumeWorker() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => semanticApi.resumeWorker(),
    onSuccess: () => {
      invalidateQueueAndStatus(qc);
      toast.success("Захват заданий возобновлён");
    },
    onError: onQueueDecisionError(qc, { status: true }),
  });
}

// ---- Очереди «Новая» и «Ошибки» (спека semantic-suggestions §2.9, §2.10, §2.12) ----

export function useJobs(status: JobsStatus, { poll = true }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: qk.semanticQueue.jobs(status),
    queryFn: () => semanticApi.listJobs(status),
    refetchInterval: poll ? QUEUE_STATUS_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/**
 * «Завести семью…»: новая активная семья и назначение контексту. `409 family_exists`
 * не показывается тостом — его разбирает диалог (ссылка на существующую семью).
 * После успеха единица помечается «список семей изменён» — приходит со статусом.
 */
export function useCreateFamilyFromSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      suggestionId,
      input,
    }: {
      suggestionId: number;
      input: CreateFamilyFromSuggestionInput;
    }) => semanticApi.createFamilyFromSuggestion(suggestionId, input),
    onSuccess: (_, { input }) => {
      invalidateAfterAssignment(qc);
      qc.invalidateQueries({ queryKey: qk.familyCategories.all });
      qc.invalidateQueries({ queryKey: qk.semanticQueue.status });
      toast.success(`Семья «${input.title}» активна и видна на вкладке «Семьи».`, {
        description:
          "Единица помечена сверху: перезапросите её, и остальные строки этой работы выберут новую семью.",
      });
    },
    onError: (error) => {
      if (apiErrorCode(error) === "family_exists") return;
      invalidateQueueAndStatus(qc);
      toastApiError(error);
    },
  });
}

/**
 * Решение по заданию (повтор, отправка, отказ) меняет и статус открытия семей в блоке «Открыть
 * семьи»: пока задание в `privacy_hold` или `error`, блок не опрашивается и сам не узнает.
 */
function invalidateJobDecision(qc: ReturnType<typeof useQueryClient>) {
  invalidateQueueAndStatus(qc);
  qc.invalidateQueries({ queryKey: qk.discovery.all });
}

export function useRetryJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (jobId: number) => semanticApi.retryJob(jobId),
    onSuccess: () => {
      invalidateQueue(qc);
      qc.invalidateQueries({ queryKey: qk.discovery.all });
      toast.success("Задание возвращено в очередь, бюджет попыток сброшен.", {
        description: "История прежних попыток сохранена.",
      });
    },
    onError: onJobDecisionError(qc),
  });
}

/** Отказ решения над заданием: `job_changed` — задание изменилось, экран перечитывается без повтора запроса. */
function onJobDecisionError(qc: ReturnType<typeof useQueryClient>) {
  return (error: unknown) => {
    invalidateJobDecision(qc);
    if (apiErrorCode(error) === "job_changed") {
      toast.error("Задание изменилось, обновите экран.");
      return;
    }
    toastApiError(error);
  };
}

export function usePrivacyRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, shown }: { jobId: number; shown: PrivacyMatch[] }) =>
      semanticApi.privacyRelease(jobId, shown),
    onSuccess: () => {
      invalidateJobDecision(qc);
      toast.success("Запрос отправлен: задание поставлено в очередь.");
    },
    onError: onJobDecisionError(qc),
  });
}

export function usePrivacyDecline() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, shown }: { jobId: number; shown: PrivacyMatch[] }) =>
      semanticApi.privacyDecline(jobId, shown),
    onSuccess: () => {
      invalidateJobDecision(qc);
      toast.success("Задание отменено: запрос не отправлен.");
    },
    onError: onJobDecisionError(qc),
  });
}

export function useUnitPrivacyRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ unitId, shown }: { unitId: number | null; shown: PrivacyMatch[] }) =>
      semanticApi.unitPrivacyRelease(unitId, shown),
    onSuccess: (result) => {
      invalidateJobDecision(qc);
      const n = result.confirmed.length;
      toast.success(
        `${n} ${pluralRu(n, "запрос отправлен", "запроса отправлено", "запросов отправлено")}.`,
        {
          description:
            result.skipped.length > 0
              ? `Пропущено заданий: ${result.skipped.length} — набор совпадений у них изменился, они остались в блоке.`
              : undefined,
        }
      );
    },
    onError: onJobDecisionError(qc),
  });
}

// ---------------------------------------------------------------------------
//  «Против нашей цены» (спека 4а §2.11, §2.12)
// ---------------------------------------------------------------------------

export const OUR_PRICE_POLL_MS = 5000;

/**
 * Ответ чтения «Против нашей цены» вместе с параметрами, с которыми запрос реально ушёл
 * (спека tender-controls §3.1а). Положение денег показанного ответа выводится из `sent`, а не из
 * адреса: заглушка прошлого ответа (`placeholderData`) несёт `sent` ПРОШЛОГО запроса, и экран
 * называет цифры тем, чем они посчитаны, пока новый ответ не пришёл.
 */
export interface Fetched<T> {
  response: T;
  sent: { singleRate: string | null; seriesId: number | null };
}

function fetched<T>(response: T, singleRate: string | null, seriesId: number | null): Fetched<T> {
  return { response, sent: { singleRate, seriesId } };
}

/**
 * Опрос, пока каталог ещё разбирает строки КП (`progress.in_progress`) или поток запросов
 * главного объёма включён и ждёт ответов (`section_requests.waiting`): оба сигнала — из
 * собственного ответа запроса. Задержанные и неудавшиеся запросы сами не продвинутся.
 * Погасли оба — интервала нет; в фоне не опрашиваем.
 */
function ourPricePollInterval(
  data: Fetched<{ progress: { in_progress: number }; section_requests?: SectionRequests }> | undefined
) {
  if (data === undefined) return false;
  const { progress, section_requests: requests } = data.response;
  const sectionsWaiting = requests !== undefined && requests.worker_on && requests.waiting > 0;
  return progress.in_progress > 0 || sectionsWaiting ? OUR_PRICE_POLL_MS : false;
}

/**
 * Прежние данные на время смены ряда ИПЦ, единой ставки (или ступени): запрос прошлого ключа
 * отличается от нового только хвостом — рядом и ставкой, у панели ещё и ступенью. Любое
 * другое различие (этап, участник, строка) — скелет, а не чужие цифры.
 */
function keepOurPricePrevious<T>(
  key: readonly unknown[],
  previous: T | undefined,
  previousKey: readonly unknown[] | undefined,
  volatileTail: number
): T | undefined {
  if (previousKey === undefined) return undefined;
  const stable = key.length - volatileTail;
  return key.slice(0, stable).every((part, i) => part === previousKey[i]) ? previous : undefined;
}

/** Вид договоров в запросе: номер вида или `null` - договоры без вида (слово `none` в адресе). */
export type WorkTypeKey = number | null;

/** Параметр `extra_work_types`: виды через запятую, `none` - без вида; пустой набор - `null` (параметра нет). */
export function workTypesParam(keys: readonly WorkTypeKey[]): string | null {
  if (keys.length === 0) return null;
  const tokens = keys.map((key) => (key === null ? "none" : String(key)));
  return [...new Set(tokens)].sort().join(",");
}

/**
 * Экран этапа «Против нашей цены» (спека 4а §2.12). Опрашивается, пока каталог разбирает
 * строки или ждут запросы разделов. Если новый ответ разобрал больше строк или ждёт меньше
 * запросов разделов, чем прошлый ответ ТОГО ЖЕ ключа, закешированные разборы участников
 * этого этапа инвалидируются: их числа устарели.
 */
export function useOurPriceRound(
  tenderId: number,
  roundId: number,
  seriesId: number | null,
  singleRate: string | null,
  opts?: { enabled?: boolean }
) {
  const qc = useQueryClient();
  const queryKey = qk.tenders.ourPriceRound(tenderId, roundId, seriesId, singleRate);
  const query = useQuery({
    queryKey,
    queryFn: () =>
      tendersApi
        .ourPriceRound(tenderId, roundId, seriesId, singleRate)
        .then((response) => fetched(response, singleRate, seriesId)),
    enabled: opts?.enabled ?? true,
    retry: false,
    refetchInterval: (q) => ourPricePollInterval(q.state.data),
    refetchIntervalInBackground: false,
    placeholderData: (previous, previousQuery) =>
      keepOurPricePrevious(queryKey, previous, previousQuery?.queryKey, 2),
  });

  // Число разобранных строк и ждущих запросов разделов прошлого ответа по ключу; в кеше запроса их нет.
  const parsedByKey = useRef(new Map<string, { parsed: number; waiting: number }>());
  const { data, dataUpdatedAt, isPlaceholderData } = query;
  useEffect(() => {
    if (data === undefined || isPlaceholderData) return;
    const parsed = data.response.progress.lines_total - data.response.progress.in_progress;
    const keyText = JSON.stringify(queryKey);
    const previous = parsedByKey.current.get(keyText);
    const waiting = data.response.section_requests?.waiting ?? 0;
    parsedByKey.current.set(keyText, { parsed, waiting });
    if (previous !== undefined && (parsed > previous.parsed || waiting < previous.waiting)) {
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceOffersOfRound(tenderId, roundId) });
    }
    // Новый ответ — это смена `dataUpdatedAt`; сами данные могут совпасть по значению.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataUpdatedAt, isPlaceholderData]);

  return query;
}

/**
 * Разбор участника (спека 4а §2.12). Опрашивается, пока в его строках есть
 * `in_progress`; каждый новый ответ после первого инвалидирует панели строк
 * этого участника: открытая перезапросится, закрытые неактивны.
 */
export function useOurPriceOffer(
  tenderId: number,
  roundId: number,
  offerId: number,
  seriesId: number | null,
  singleRate: string | null,
  opts?: { enabled?: boolean }
) {
  const qc = useQueryClient();
  const queryKey = qk.tenders.ourPriceOffer(tenderId, roundId, offerId, seriesId, singleRate);
  const query = useQuery({
    queryKey,
    queryFn: () =>
      tendersApi
        .ourPriceOffer(tenderId, roundId, offerId, seriesId, singleRate)
        .then((response) => fetched(response, singleRate, seriesId)),
    enabled: opts?.enabled ?? true,
    retry: false,
    refetchInterval: (q) => ourPricePollInterval(q.state.data),
    refetchIntervalInBackground: false,
    placeholderData: (previous, previousQuery) =>
      keepOurPricePrevious(queryKey, previous, previousQuery?.queryKey, 2),
  });

  const answeredKeys = useRef(new Set<string>());
  const { data, dataUpdatedAt, isPlaceholderData } = query;
  useEffect(() => {
    // Выключенный экземпляр (тот же ключ, запроса нет) ответов не ждёт: инвалидирует живой.
    if (opts?.enabled === false || data === undefined || isPlaceholderData) return;
    const keyText = JSON.stringify(queryKey);
    const isFirstAnswer = !answeredKeys.current.has(keyText);
    answeredKeys.current.add(keyText);
    if (!isFirstAnswer) {
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceLinesOfOffer(tenderId, roundId, offerId) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataUpdatedAt, isPlaceholderData]);

  return query;
}

/**
 * Панель строки и предпросмотр ступени (спека 4а §2.12). Сама не опрашивает:
 * её перезапрашивает новый ответ разбора. `rung = null` — автоматическая ступень.
 */
export function useOurPriceLine(
  tenderId: number,
  roundId: number,
  offerId: number,
  positionItemId: number | null,
  rung: { level: RungLevel; scope: RungScope } | null,
  seriesId: number | null,
  singleRate: string | null,
  ignore: number[] | null = null,
  opts?: { enabled?: boolean; extraWorkTypes?: readonly WorkTypeKey[] }
) {
  const extraWorkTypes = workTypesParam(opts?.extraWorkTypes ?? []);
  const queryKey = qk.tenders.ourPriceLine(
    tenderId,
    roundId,
    offerId,
    positionItemId ?? 0,
    rung?.level ?? null,
    rung?.scope ?? null,
    seriesId,
    ignore,
    singleRate,
    extraWorkTypes
  );
  return useQuery({
    queryKey,
    queryFn: () =>
      tendersApi
        .ourPriceLine(
          tenderId,
          roundId,
          offerId,
          positionItemId as number,
          rung,
          seriesId,
          singleRate,
          ignore,
          extraWorkTypes
        )
        .then((response) => fetched(response, singleRate, seriesId)),
    enabled: positionItemId !== null && (opts?.enabled ?? true),
    retry: false,
    // Хвост ключа - ступень, область, ряд, правило, ставка и подключённые виды: смена любого из них держит старые
    // цифры под серым слоем.
    placeholderData: (previous, previousQuery) =>
      keepOurPricePrevious(queryKey, previous, previousQuery?.queryKey, 6),
  });
}

// ---------------------------------------------------------------------------
//  Файл подрядчику (спека 4б §2.11, §2.14)
// ---------------------------------------------------------------------------

/**
 * Предпросмотр файла подрядчику: то, что лягет в ячейки книги. Ряд ИПЦ - часть ключа,
 * а запрос без ряда - предпросмотр без приведения. Предыдущий ответ на экране не
 * держим: чужой ряд под новой шапкой выдал бы себя за предпросмотр нового.
 */
export function useKpFilePreview(
  tenderId: number,
  roundId: number,
  offerId: number,
  seriesId: number | null,
  opts?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: qk.tenders.kpFilePreview(tenderId, roundId, offerId, seriesId),
    queryFn: () => tendersApi.kpFilePreview(tenderId, roundId, offerId, seriesId),
    enabled: opts?.enabled ?? true,
    retry: false,
    // Пока каталог разбирает строки, цены предпросмотра неполны: опрашиваем, пока счётчик
    // `header.in_progress_lines` не погаснет, иначе выгрузка возьмёт данные, которых не видели.
    refetchInterval: (query) =>
      (query.state.data?.header.in_progress_lines ?? 0) > 0 ? OUR_PRICE_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/** Отправленные файлы оффера, новые сверху. */
export function useKpSentFiles(tenderId: number, roundId: number, offerId: number) {
  return useQuery({
    queryKey: qk.tenders.kpSentFiles(tenderId, roundId, offerId),
    queryFn: () => tendersApi.kpSentFiles(tenderId, roundId, offerId),
    retry: false,
  });
}

/**
 * Решение по строке КП меняет разбор участника, панели его строк, этап и предпросмотр
 * этого оффера. Карточка тендера от решений не зависит и не перезапрашивается.
 */
function invalidateAfterDecision(
  qc: ReturnType<typeof useQueryClient>,
  tenderId: number,
  roundId: number,
  offerId: number
) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: qk.tenders.ourPriceLinesOfOffer(tenderId, roundId, offerId) }),
    qc.invalidateQueries({ queryKey: qk.tenders.ourPriceOfferAllSeries(tenderId, roundId, offerId) }),
    qc.invalidateQueries({ queryKey: qk.tenders.ourPriceRoundAllSeries(tenderId, roundId) }),
    qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewOfOffer(tenderId, roundId, offerId) }),
  ]);
}

/** Отказы уровня поля: их текст стоит у поля ввода, тост был бы вторым сигналом. */
const FIELD_REFUSAL_CODES: ReadonlySet<string> = new Set(["invalid_agreed", "comment_too_long"]);

export function isFieldRefusal(error: unknown): boolean {
  return FIELD_REFUSAL_CODES.has(apiErrorCode(error) ?? "");
}

/** Ключ мутаций решений оффера: по нему экран узнаёт, что решение ещё сохраняется. */
export const kpDecisionMutationKey = (tenderId: number, roundId: number, offerId: number) =>
  ["kpDecision", tenderId, roundId, offerId] as const;

/**
 * Общая оболочка шести мутаций решений: вызов, четыре префикса, тост отказа. Мутация остаётся
 * «идущей», пока перезапрошены активные запросы, - серый слой экрана закрывается вместе с
 * новыми цифрами, а не раньше. Отказ уровня поля тоста не даёт: вызывающий покажет его у поля.
 */
function useKpDecision<V>(
  tenderId: number,
  roundId: number,
  offerId: number,
  call: (variables: V) => Promise<void>
) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: kpDecisionMutationKey(tenderId, roundId, offerId),
    mutationFn: call,
    // Без сети — отказ сразу: запись на паузе не завершается, а окно ухода от строки ждёт её исхода.
    networkMode: "always",
    onSuccess: (_, variables) => {
      (variables as Written).onWritten?.();
      return invalidateAfterDecision(qc, tenderId, roundId, offerId);
    },
    onError: (error) => {
      if (!isFieldRefusal(error)) toastApiError(error);
    },
  });
}

/** Запись принята сервером, а прежние цифры ещё на экране: перезапрос не начат. */
interface Written {
  onWritten?: () => void;
}

interface PutAgreedInput extends Written {
  positionItemId: number;
  /** Цена строкой, как ввёл человек: на клиенте её не разбирают. */
  value: Decimal;
  basis: AgreedBasis;
}

export function usePutAgreed(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(tenderId, roundId, offerId, ({ positionItemId, value, basis }: PutAgreedInput) =>
    tendersApi.putAgreed(tenderId, roundId, offerId, positionItemId, { value, basis })
  );
}

export function useDeleteAgreed(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(tenderId, roundId, offerId, ({ positionItemId }: { positionItemId: number } & Written) =>
    tendersApi.deleteAgreed(tenderId, roundId, offerId, positionItemId)
  );
}

export function usePutComment(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(
    tenderId,
    roundId,
    offerId,
    ({ positionItemId, text }: { positionItemId: number; text: string } & Written) =>
      tendersApi.putComment(tenderId, roundId, offerId, positionItemId, { text })
  );
}

export function useDeleteComment(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(tenderId, roundId, offerId, ({ positionItemId }: { positionItemId: number } & Written) =>
    tendersApi.deleteComment(tenderId, roundId, offerId, positionItemId)
  );
}

export function usePutRung(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(
    tenderId,
    roundId,
    offerId,
    ({ positionItemId, level, scope }: { positionItemId: number; level: RungLevel; scope: RungScope }) =>
      tendersApi.putRung(tenderId, roundId, offerId, positionItemId, { level, scope })
  );
}

export function useDeleteRung(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(tenderId, roundId, offerId, ({ positionItemId }: { positionItemId: number }) =>
    tendersApi.deleteRung(tenderId, roundId, offerId, positionItemId)
  );
}

/** Текст тоста `422 analog_unavailable` (спека лестницы аналогов §2.20). */
export const ANALOG_UNAVAILABLE_TOAST = "Аналог больше не в остатке — обновите панель.";

export type PutTargetInput =
  | { positionItemId: number; kind: "freshest" | "contractor" }
  | { positionItemId: number; kind: "analog"; analogId: number };

/**
 * Выбор цели строки-работы. Передаёт ряд ИПЦ экрана: остаток аналогов зависит от ряда, и сервер
 * проверяет запись тем же рядом, которым читалась панель. `422 analog_unavailable` - тост и
 * перезапрос панелей: аналог уже выпал из остатка. Инвалидация и ключ мутации - как у решений 4б.
 */
export function usePutTarget(tenderId: number, roundId: number, offerId: number, seriesId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: kpDecisionMutationKey(tenderId, roundId, offerId),
    mutationFn: (input: PutTargetInput) =>
      tendersApi.putTarget(
        tenderId,
        roundId,
        offerId,
        input.positionItemId,
        input.kind === "analog" ? { kind: "analog", analog_id: input.analogId } : { kind: input.kind },
        seriesId
      ),
    onSuccess: () => invalidateAfterDecision(qc, tenderId, roundId, offerId),
    onError: (error) => {
      if (apiErrorCode(error) === "analog_unavailable") {
        toast.error(ANALOG_UNAVAILABLE_TOAST);
        void invalidateAfterDecision(qc, tenderId, roundId, offerId);
        return;
      }
      toastApiError(error);
    },
  });
}

/** Отказы `PUT …/target` справочной цели, которые решает диалог на месте: тоста у них нет. */
const REFERENCE_DIALOG_CODES: ReadonlySet<string> = new Set([
  "conversion_stale",
  "outlier_confirmation_required",
  "manual_conversion_invalid",
]);

/** Коды, после которых панель устарела: строка договора или пересчёт уже не те, что на экране. */
const REFERENCE_DRIFT_CODES: ReadonlySet<string> = new Set([
  "reference_unavailable",
  "conversion_not_needed",
  "conversion_required",
  "link_not_applicable",
  "reference_is_lump_sum",
  "reference_is_excluded",
]);

export interface PutReferenceTargetInput {
  positionItemId: number;
  analogId: number;
  origin: ReferenceOrigin;
  conversion: ReferenceConversionBody;
  confirmOutlier: boolean;
}

/**
 * Запись справочной цели (спека справочных аналогов §2.13). Ключ мутации и обновление экрана — как у
 * решений 4б, поэтому серый слой панели закрывается вместе с новыми цифрами. `conversion_stale`,
 * `outlier_confirmation_required` и `manual_conversion_invalid` объясняет диалог, остальные отказы - тост;
 * после отказа «строка больше не годится» панель перезапрашивается.
 */
export function usePutReferenceTarget(tenderId: number, roundId: number, offerId: number, seriesId: number | null) {
  const qc = useQueryClient();
  return useMutation<void, AxiosError, PutReferenceTargetInput>({
    mutationKey: kpDecisionMutationKey(tenderId, roundId, offerId),
    mutationFn: (input) =>
      tendersApi.putReferenceTarget(
        tenderId,
        roundId,
        offerId,
        input.positionItemId,
        {
          kind: "reference",
          analog_id: input.analogId,
          origin: input.origin,
          conversion: input.conversion,
          confirm_outlier: input.confirmOutlier,
        },
        seriesId
      ),
    onSuccess: () => invalidateAfterDecision(qc, tenderId, roundId, offerId),
    onError: (error) => {
      const code = apiErrorCode(error) ?? "";
      // Пересчёт по связи изменился: диалог подменит N и основание, а цену подтянет перезапрос панелей.
      if (code === "conversion_stale") void invalidateAfterDecision(qc, tenderId, roundId, offerId);
      if (REFERENCE_DIALOG_CODES.has(code)) return;
      if (REFERENCE_DRIFT_CODES.has(code)) void invalidateAfterDecision(qc, tenderId, roundId, offerId);
      toastApiError(error);
    },
  });
}

/**
 * Поиск справочных строк договоров. Запрос короче двух знаков не отправляется (спека §2.12); результат
 * лежит под префиксом панелей строки, поэтому любое решение по строке его перезапрашивает.
 */
export function useReferenceSearch(
  tenderId: number,
  roundId: number,
  offerId: number,
  positionItemId: number,
  query: string,
  units: ReferenceUnits,
  seriesId: number | null,
  singleRate: string | null,
  extraWorkTypes: readonly WorkTypeKey[] = []
) {
  const text = query.trim();
  const extra = workTypesParam(extraWorkTypes);
  return useQuery({
    queryKey: qk.tenders.ourPriceReferenceSearch(
      tenderId,
      roundId,
      offerId,
      positionItemId,
      text,
      units,
      seriesId,
      singleRate,
      extra
    ),
    queryFn: () =>
      tendersApi
        .referenceSearch(tenderId, roundId, offerId, positionItemId, text, units, seriesId, singleRate, extra)
        .then((response) => fetched(response, singleRate, seriesId)),
    enabled: text.length >= REFERENCE_QUERY_MIN,
    retry: false,
  });
}

/** Строка договора из открытых ответов панели и поиска; со связью - предпочтительнее, иначе первая найденная. */
function readReferenceRow(
  qc: ReturnType<typeof useQueryClient>,
  tenderId: number,
  roundId: number,
  offerId: number,
  positionItemId: number,
  analogId: number
): RefRow | null {
  let found: RefRow | null = null;
  const cached = qc.getQueriesData<Fetched<OurPriceLineView | ReferenceSearchResult>>({
    queryKey: qk.tenders.ourPriceLinesOfOffer(tenderId, roundId, offerId),
    type: "active",
  });
  for (const [key, entry] of cached) {
    if (entry === undefined || key[6] !== positionItemId) continue;
    const data = entry.response;
    const rows: RefRow[] =
      "reference_zones" in data
        ? [...data.reference_zones.flatMap((g) => g.rows), ...data.reference_links.flatMap((g) => g.rows)]
        : [...data.rows, ...data.other_types.flatMap((g) => g.rows)];
    for (const row of rows) {
      if (row.analog_id !== analogId) continue;
      if (row.conversion?.method === "link") return row;
      found ??= row;
    }
  }
  return found;
}

/**
 * «Запомнить для семей» в диалоге справочной цели (спека справочных аналогов §2.13): создаёт связь и
 * перечитывает открытые панели строки; результат - строка договора с пересчётом, который теперь отдаёт сервер
 * (`null` - строки в ответах нет). `N` и основание клиент не считает.
 */
export function useCreateReferenceLink(tenderId: number, roundId: number, offerId: number, positionItemId: number) {
  const qc = useQueryClient();
  return useMutation<RefRow | null, AxiosError, { body: FamilyLinkBody; analogId: number }>({
    mutationFn: async ({ body, analogId }) => {
      await semanticApi.createFamilyLink(body);
      await qc.refetchQueries({ queryKey: qk.tenders.ourPriceLinesOfOffer(tenderId, roundId, offerId), type: "active" });
      return readReferenceRow(qc, tenderId, roundId, offerId, positionItemId, analogId);
    },
    onSuccess: () => invalidateFamilyLinks(qc),
    onError: onFamilyLinkError,
  });
}

/** Наименьшая длина запроса поиска (спека справочных аналогов §2.12). */
export const REFERENCE_QUERY_MIN = 2;

export function useDeleteTarget(tenderId: number, roundId: number, offerId: number) {
  return useKpDecision(tenderId, roundId, offerId, ({ positionItemId }: { positionItemId: number }) =>
    tendersApi.deleteTarget(tenderId, roundId, offerId, positionItemId)
  );
}

/**
 * Выгрузка файла подрядчику. Ряд ИПЦ - тот же, что у показанного предпросмотра, а имя
 * файла берётся из шапки этого предпросмотра: заголовки ответа через CORS не читаются.
 * Без предпросмотра в кеше запроса нет вовсе - без него неизвестно ни имя, ни то, что
 * человек видел. Успех помечает список отправленных, отказ объясняет сервер из blob.
 */
export function useKpFileExport(
  tenderId: number,
  roundId: number,
  offerId: number,
  seriesId: number | null
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const preview = qc.getQueryData<KpFilePreview>(
        qk.tenders.kpFilePreview(tenderId, roundId, offerId, seriesId)
      );
      if (preview === undefined) {
        throw new Error("Предпросмотр не загружен: выгружать нечего.");
      }
      const blob = await tendersApi.kpFileExport(tenderId, roundId, offerId, seriesId);
      saveBlob(blob, preview.header.filename);
      return blob;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.tenders.kpSentFiles(tenderId, roundId, offerId) });
    },
    onError: toastReportError,
  });
}

/**
 * Скачивание отправленного файла. 404 значит «такого файла у оффера нет», 410 - «запись
 * жива, а файл пропал из хранилища»: второе нормальный ход событий, и человеку нужно
 * знать, что делать (выгрузить заново).
 */
export function useDownloadSentFile(tenderId: number, roundId: number, offerId: number) {
  return useMutation({
    mutationFn: async ({ fileId, filename }: { fileId: number; filename: string }) => {
      const blob = await tendersApi.kpSentFile(tenderId, roundId, offerId, fileId);
      saveBlob(blob, filename);
      return blob;
    },
    onError: (error) => {
      const status = apiErrorStatus(error);
      if (status === 410) {
        toast.error("Файл больше не хранится: он пропал из хранилища. Выгрузите файл заново.");
        return;
      }
      if (status === 404) {
        toast.error("Отправленный файл не найден.");
        return;
      }
      toastReportError(error);
    },
  });
}

/**
 * Ручная база НДС сметы КП участника. Тело - только `{base_override}` строкой. База
 * меняет «в ставке КП» у этапа, разборов, панелей и предпросмотров этого этапа; паспорт
 * договора здесь не при чём - сметы КП в нём нет.
 */
export function useSetOfferVatBase(tenderId: number, roundId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ estimateId, baseOverride }: { estimateId: ID; baseOverride: Decimal | null }) =>
      estimatesApi.setVat(estimateId, { base_override: baseOverride }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceRoundAllSeries(tenderId, roundId) });
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceOffersOfRound(tenderId, roundId) });
      qc.invalidateQueries({ queryKey: qk.tenders.ourPriceLinesOfRound(tenderId, roundId) });
      qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsOfRound(tenderId, roundId) });
      // Суммы тендера тоже считаются от этой ставки: карточка, медиана класса, свод и раскрытия статей.
      qc.invalidateQueries({ queryKey: qk.tenders.card(tenderId) });
      qc.invalidateQueries({ queryKey: qk.tenders.ourClass(tenderId) });
      qc.invalidateQueries({ queryKey: qk.tenders.stageSummaryForTender(tenderId) });
      qc.invalidateQueries({ queryKey: qk.tenders.stagePositionsForTender(tenderId) });
    },
    onError: toastApiError,
  });
}


// ========== Лестница аналогов: очереди «Зоны» и «Можно отпустить» (спека §2.17, §2.20) ==========

/** Очередь «Зоны»: фильтр, поиск и страница; при смене параметров прежняя страница остаётся на месте. */
export function useSectionChains(params: SectionChainsParams, { poll = true }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: qk.semanticQueue.zones(params),
    queryFn: () => semanticApi.listSectionChains(params),
    placeholderData: keepPreviousData,
    refetchInterval: poll ? QUEUE_STATUS_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/** Одна цепочка разделов для карточки входа по ссылке; 404 не повторяется. Поллинга нет: решение сбрасывает ключ. */
export function useSectionChain(chainId: number) {
  return useQuery({
    queryKey: qk.semanticQueue.zoneChain(chainId),
    queryFn: () => semanticApi.getSectionChain(chainId),
    retry: (failures, error) => apiErrorStatus(error) !== 404 && failures < 1,
  });
}

/** Очередь «Можно отпустить»: плоский список страницы, по семьям его раскладывает экран. */
export function useReleasableProposals(page: number, { poll = true }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: qk.semanticQueue.releasable(page),
    queryFn: () => semanticApi.listReleasableProposals(page),
    placeholderData: keepPreviousData,
    refetchInterval: poll ? QUEUE_STATUS_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/**
 * Зона и признак меняют аналоги на всех экранах «Против нашей цены» (дизайн §7 п. 7: «без
 * перезагрузки»), поэтому вместе с очередями, сводкой и схемами семей перечитывается весь
 * префикс `["tenders", "our-price"]` и все предпросмотры файла подрядчику.
 */
function invalidateAfterLadderDecision(
  qc: ReturnType<typeof useQueryClient>,
  waitFor?: "zones" | "releasable" | "zones-and-our-price",
) {
  const zones = waitFor === "zones" || waitFor === "zones-and-our-price";
  const own = zones ? qk.semanticQueue.zonesAll : qk.semanticQueue.releasableAll;
  const other = zones ? qk.semanticQueue.releasableAll : qk.semanticQueue.zonesAll;
  // Решение из панели строки ждёт и экраны «Против нашей цены»: иначе кнопки зон ожили бы на
  // старой зоне панели, и второй выбор ушёл бы без обязательного окна подтверждения.
  const awaitOurPrice = waitFor === "zones-and-our-price";
  // Серый слой очереди снимается по перечитыванию её самой: сводка статуса считается ≈ 12 с и
  // схемы с экранами «Против нашей цены» не нужны, чтобы строка ушла, — их не ждём.
  const rest = [
    qc.invalidateQueries({ queryKey: other }),
    qc.invalidateQueries({ queryKey: qk.semanticQueue.status }),
    qc.invalidateQueries({ queryKey: qk.workFamilies.schemasAll }),
    // Источник и цена в файле подрядчику считаются по тем же аналогам; отправленные не меняются.
    qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsAll }),
  ];
  // Не в `rest` при ожидании: одно перечитывание, а не два.
  const ourPrice = qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll });
  const ownRefetch = qc.invalidateQueries({ queryKey: own });
  if (!waitFor) return Promise.all([ownRefetch, ourPrice, ...rest]);
  void Promise.all(awaitOurPrice ? rest : [ourPrice, ...rest]);
  return awaitOurPrice ? Promise.all([ownRefetch, ourPrice]) : ownRefetch;
}

/**
 * Поправка «комплект или ставка» к строке сметы: `verdict = null` снимает её («как решило правило»).
 * Поправка живёт у строки сметы и меняет сравнение на всех экранах «Против нашей цены» и файл
 * подрядчику (спека комплектов §8 п. 7), поэтому перечитывается тот же префикс, что после
 * решения по зоне; мутация держится до перечитывания, а группа переключателя занята. Поправка
 * меняет пул кандидатов, сервер сбрасывает индекс подозрений, поэтому сбрасывается и префикс
 * `qk.suspicious.all` (список и счётчики) — но не для остальных решений торга.
 */
export function useSetLumpSum() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, verdict }: { id: number; verdict: LumpVerdict | null }) =>
      verdict === null ? positionItemsApi.deleteLumpSum(id) : positionItemsApi.putLumpSum(id, verdict),
    onSuccess: () =>
      Promise.all([invalidateAfterLadderDecision(qc), qc.invalidateQueries({ queryKey: qk.suspicious.all })]),
    onError: toastApiError,
  });
}

export type SetMarkVars = LineIds & { kind: MarkKind; positionItemId: number; reason: string };
export type ClearMarkVars = LineIds & { kind: MarkKind; positionItemId: number };

/**
 * Отметки меняют аналоги и цену на всех экранах «Против нашей цены» и файл подрядчику (спека «Не аналог» §8 п. 7);
 * «ошибка в цене» из панели строки КП меняет и список подозрений со счётчиками, поэтому сбрасывается `qk.suspicious.all`.
 */
function invalidateAfterMark(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: qk.suspicious.all }),
    qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll }),
    qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsAll }),
  ]);
}

/**
 * Поставить отметку на строку договора: «ошибка в цене» — на саму строку, «не аналог в этом тендере» —
 * от строки КП. Мутация держится до перечитывания экранов («Исключить» занято до ответа).
 */
export function useSetMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: SetMarkVars): Promise<void> =>
      v.kind === "price_error"
        ? positionItemsApi.putPriceError(v.positionItemId, v.reason)
        : tendersApi.putNotAnalog(v, v.positionItemId, v.reason),
    onSuccess: () => invalidateAfterMark(qc),
    onError: toastApiError,
  });
}

export function useClearMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: ClearMarkVars): Promise<void> =>
      v.kind === "price_error"
        ? positionItemsApi.deletePriceError(v.positionItemId)
        : tendersApi.deleteNotAnalog(v, v.positionItemId),
    onSuccess: () => invalidateAfterMark(qc),
    onError: toastApiError,
  });
}

// ========== Подозрительные строки договоров (спека 2026-11-24-suspicious-lines-design.md) ==========

/**
 * Список «Подозрительные строки» (раздел 3 п. 3). `enabled` — только у `admin`: у `member` запрос не
 * выполняется вовсе (маршрут отвечает 403, а вкладки у него нет).
 */
export function useSuspiciousLines(contractId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: qk.suspicious.list(contractId),
    queryFn: () => suspiciousApi.list(contractId ?? undefined),
    enabled,
  });
}

/** Счётчики вкладки и карточки договора (раздел 3 п. 4); только `admin`. */
export function useSuspiciousCounts(enabled: boolean) {
  return useQuery({ queryKey: qk.suspicious.counts, queryFn: suspiciousApi.counts, enabled });
}

/**
 * Решения по подозрительным строкам меняют список, счётчики, аналоги и цену на экранах «Против нашей
 * цены» и файл подрядчику (раздел 5 п. 7).
 */
function invalidateAfterSuspicion(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: qk.suspicious.all }),
    qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll }),
    qc.invalidateQueries({ queryKey: qk.tenders.kpFilePreviewsAll }),
  ]);
}

export const SUSPICION_CHANGED_CODE = "suspicion_changed";

export type SetNotErrorVars = { positionItemId: number; reason: string; bases: BasisKey[] };

/**
 * «Не ошибка» (раздел 3 п. 1). `409 suspicion_changed` — не тост: подозрение по строке изменилось,
 * экран перечитывается, а окно и сообщение «проверьте заново» ведёт вызывающий (`mutate(.., {onError})`).
 */
export function useSetNotError() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: SetNotErrorVars) => positionItemsApi.putNotError(v.positionItemId, v.reason, v.bases),
    onSuccess: () => invalidateAfterSuspicion(qc),
    onError: (err) => {
      if (apiErrorCode(err) === SUSPICION_CHANGED_CODE) {
        void invalidateAfterSuspicion(qc);
        return;
      }
      toastApiError(err);
    },
  });
}

/** «Вернуть» (раздел 3 п. 2): снимает все решения «не ошибка» строки. */
export function useClearNotError() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (positionItemId: number) => positionItemsApi.deleteNotError(positionItemId),
    onSuccess: () => invalidateAfterSuspicion(qc),
    onError: toastApiError,
  });
}

/** «Ошибка в цене…» из списка: без контекста КП, в отличие от `useSetMark`. */
export function useSetPriceErrorFromList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { positionItemId: number; reason: string }) =>
      positionItemsApi.putPriceError(v.positionItemId, v.reason),
    onSuccess: () => invalidateAfterSuspicion(qc),
    onError: toastApiError,
  });
}

/** «Снять во всех тендерах…» из списка («Разобраны»): `DELETE …/price-error` без контекста КП. */
export function useClearPriceErrorFromList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (positionItemId: number) => positionItemsApi.deletePriceError(positionItemId),
    onSuccess: () => invalidateAfterSuspicion(qc),
    onError: toastApiError,
  });
}

/**
 * Общий ключ решений по зонам: карточка входа и очередь «Зоны» считают «занято» по нему
 * (`useIsMutating`), чтобы цепочка, видимая в обеих, не получила два решения подряд.
 */
export const zoneDecisionMutationKey = ["zone-decision"] as const;

/**
 * Решение человека по зоне цепочки разделов (`PUT /section-chains/{id}/zone`, 204).
 * `awaitOurPrice` — решение из панели строки КП: мутация держится и до перечитывания экранов
 * «Против нашей цены», а с ними — ответа самой панели.
 */
export function useDecideChainZone(options: { awaitOurPrice?: boolean } = {}) {
  const qc = useQueryClient();
  const waitFor = options.awaitOurPrice === true ? "zones-and-our-price" : "zones";
  return useMutation({
    mutationKey: zoneDecisionMutationKey,
    mutationFn: ({ chainId, zone }: { chainId: number; zone: SectionZone }) =>
      semanticApi.decideChainZone(chainId, zone),
    onSuccess: () => invalidateAfterLadderDecision(qc, waitFor),
    onError: toastApiError,
  });
}

/** Решение человека по каждому конкретному предложению модели по зонам (`POST …/accept-all`). */
export function useAcceptAllZones() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: zoneDecisionMutationKey,
    mutationFn: () => semanticApi.acceptAllChainZones(),
    onSuccess: (result) => {
      toast.success(
        result.skipped > 0
          ? `Принято: ${result.accepted} (пропущено: ${result.skipped})`
          : `Принято: ${result.accepted}`,
      );
      return invalidateAfterLadderDecision(qc, "zones");
    },
    onError: toastApiError,
  });
}

/** Решение человека по каждому действующему предложению «можно отпустить» (`POST …/accept-all`). */
export function useAcceptAllReleasable() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => semanticApi.acceptAllReleasable(),
    onSuccess: (result) => {
      const tail = [
        result.stale > 0 ? `устарело: ${result.stale}` : null,
        result.failed > 0 ? `не принято: ${result.failed}` : null,
      ].filter((part) => part !== null);
      toast.success(
        tail.length > 0
          ? `Принято: ${result.accepted} (${tail.join(", ")})`
          : `Принято: ${result.accepted}`,
      );
      return invalidateAfterLadderDecision(qc, "releasable");
    },
    onError: toastApiError,
  });
}

/** Текст тоста `409 proposal_stale` (спека §2.20). */
export const PROPOSAL_STALE_TOAST = "Семью или её схему правили после вопроса — очередь обновлена.";

/**
 * Решение по признаку «можно отпустить» с `request_hash` предложения. `409 proposal_stale` —
 * тост и перезапрос очереди: сервер уже убрал недействующее предложение.
 */
export function useDecideReleasable() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      familyId,
      parameterId,
      releasable,
      requestHash,
    }: {
      familyId: number;
      parameterId: number;
      releasable: boolean;
      requestHash: string;
    }) => semanticApi.decideReleasable(familyId, parameterId, { releasable, request_hash: requestHash }),
    onSuccess: () => invalidateAfterLadderDecision(qc, "releasable"),
    onError: (error) => {
      if (apiErrorCode(error) === "proposal_stale") {
        toast.error(PROPOSAL_STALE_TOAST);
        void invalidateAfterLadderDecision(qc);
        return;
      }
      toastApiError(error);
    },
  });
}

// ========== «Цены работ» ==========

/**
 * Ответ раздела вместе с режимом НДС, которым он запрошен: заглушка прошлого ответа (`placeholderData`) несёт
 * режим ПРОШЛОГО запроса, и экран называет показанные цифры тем, чем они посчитаны, пока новый ответ идёт
 * (та же идея, что у `Fetched` экранов тендера). Ставка и приведение читаются из самого ответа.
 */
export interface WorkPricesFetched<T> {
  response: T;
  vatMode: ComparisonVatMode;
}

/**
 * Список семей раздела. Смена фильтра, НДС или месяца держит прежний ответ (`keepPreviousData`):
 * экран показывает его под `RecalcOverlay`, пока идёт новый. `enabled` — запрос ждёт, например,
 * список рядов индексов, когда ряд приведения ещё не выбран.
 */
export function useWorkPricesList(params: WorkPricesListParams, enabled = true) {
  return useQuery({
    queryKey: qk.workPrices.list(params),
    queryFn: (): Promise<WorkPricesFetched<WorkPricesListResponse>> =>
      workPricesApi.list(params).then((response) => ({ response, vatMode: params.vat_mode ?? "net" })),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/**
 * Карточка семьи: плита, облако, фильтры и строки вариантов одним ответом. Смена фильтра, НДС или месяца
 * держит прежний ответ (`keepPreviousData`) под `RecalcOverlay`; `vatMode` — режим показанного кадра.
 */
export function useWorkPricesFamily(familyId: number | null, params: WorkPriceCardParams, enabled = true) {
  return useQuery({
    queryKey: qk.workPrices.family(familyId ?? 0, params),
    queryFn: (): Promise<WorkPricesFetched<WorkPriceFamilyResponse>> =>
      workPricesApi
        .family(familyId as number, params)
        .then((response) => ({ response, vatMode: params.vat_mode ?? "net" })),
    placeholderData: keepPreviousData,
    enabled: enabled && familyId !== null,
  });
}

/** Контексты варианта — грузятся при раскрытии (`enabled`), прежний ответ держится при смене выбора. */
export function useWorkPricesContexts(
  familyId: number,
  variantId: number,
  params: WorkPriceCardParams,
  enabled = true
) {
  return useQuery({
    queryKey: qk.workPrices.contexts(familyId, variantId, params),
    queryFn: (): Promise<WorkPriceContextsResponse> => workPricesApi.variantContexts(familyId, variantId, params),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Строки смет контекста — при раскрытии контекста. */
export function useWorkPricesLines(familyId: number, contextId: number, params: WorkPriceCardParams, enabled = true) {
  return useQuery({
    queryKey: qk.workPrices.lines(familyId, contextId, params),
    queryFn: (): Promise<WorkPriceLinesResponse> => workPricesApi.contextLines(familyId, contextId, params),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Вкладка «Договоры» — при её открытии. */
export function useWorkPricesContracts(familyId: number, params: WorkPriceCardParams, enabled = true) {
  return useQuery({
    queryKey: qk.workPrices.contracts(familyId, params),
    queryFn: (): Promise<WorkPriceContractsResponse> => workPricesApi.contracts(familyId, params),
    placeholderData: keepPreviousData,
    enabled,
  });
}

// ========== Главный объём статьи: виды разделов и запросы модели ==========

/** Виды разделов с описаниями; не нужны ответу без разделов (`enabled`). */
export function useSectionKinds(enabled: boolean) {
  return useQuery({ queryKey: qk.sectionKinds.list, queryFn: sectionKindsApi.list, enabled });
}

/** Окно вида: сметы с объёмами. Пока поток ждёт ответов модели, окно опрашивается. */
export function useSectionKindEstimates(
  kindId: number,
  tenderId: number,
  roundId: number,
  singleRate: Decimal | null = null
) {
  return useQuery({
    queryKey: qk.sectionKinds.window(kindId, tenderId, roundId, singleRate),
    queryFn: () => sectionKindsApi.estimates(kindId, tenderId, roundId, singleRate),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.worker_on && q.state.data.estimates.some((e) => e.request_status === "pending")
        ? OUR_PRICE_POLL_MS
        : false,
    refetchIntervalInBackground: false,
  });
}

/**
 * Любая запись о разделах меняет окно, разбор, экран этапа и панели строк. Обещание держит
 * мутацию незавершённой, пока новые ответы не пришли: прежние цифры всё это время под слоем.
 */
function refreshSections(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: qk.sectionKinds.all }),
    qc.invalidateQueries({ queryKey: qk.tenders.ourPriceAll }),
  ]);
}

export function usePreviewSectionKind(kindId: number) {
  return useMutation({ mutationFn: (changes: SectionKindChanges) => sectionKindsApi.preview(kindId, changes) });
}

export function useUpdateSectionKind(kindId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: qk.sectionKinds.writes,
    mutationFn: (body: SectionKindChanges & { version: number }) => sectionKindsApi.update(kindId, body),
    onSuccess: () => refreshSections(qc),
    // Отказ 409: вид изменён — перечитать, ничего не повторяя.
    onError: (error) => (apiErrorStatus(error) === 409 ? refreshSections(qc) : undefined),
  });
}

export type SectionConfirmInput = { estimateId: number; fingerprint: string } & (
  | { subject: "volume"; source: "model" | "check" | "manual"; volume?: Decimal }
  | { subject: "price"; place: "inside" | "elsewhere" }
);

export function useConfirmSection(kindId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: qk.sectionKinds.writes,
    mutationFn: (input: SectionConfirmInput) => {
      const { estimateId, fingerprint } = input;
      return input.subject === "volume"
        ? sectionKindsApi.confirmVolume(kindId, estimateId, {
            source: input.source,
            volume: input.volume,
            fingerprint,
          })
        : sectionKindsApi.confirmPrice(kindId, estimateId, { place: input.place, fingerprint });
    },
    onSuccess: () => refreshSections(qc),
    onError: (error) => (apiErrorStatus(error) === 409 ? refreshSections(qc) : undefined),
  });
}

export function useWithdrawSection(kindId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: qk.sectionKinds.writes,
    mutationFn: ({ estimateId, subject }: { estimateId: number; subject: SectionConfirmSubject }) =>
      sectionKindsApi.withdraw(kindId, estimateId, subject),
    onSuccess: () => refreshSections(qc),
    // Подтверждение уже сняли: перечитать окно.
    onError: (error) => (apiErrorStatus(error) === 404 ? refreshSections(qc) : undefined),
  });
}

/** Запрос модели для администратора (`member` маршрут не вызывает). */
export function useSectionRequest(requestId: number) {
  return useQuery({
    queryKey: qk.sectionKinds.request(requestId),
    queryFn: () => sectionKindsApi.request(requestId),
    retry: false,
  });
}

export function useSectionRequestAction(requestId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: qk.sectionKinds.writes,
    mutationFn: (action: "retry" | "release") => sectionKindsApi.requestAction(requestId, action),
    onSuccess: () => refreshSections(qc),
    onError: (error) => (apiErrorStatus(error) === 409 ? refreshSections(qc) : undefined),
  });
}

// ========== Ведомости (проверка до рассылки) ==========

/** `staleTime: 0` — вернувшись на экран, видим свежие счётчики: их меняет и правка объекта. */
export function useSheets(objectId?: number) {
  return useQuery({
    queryKey: qk.sheets.list(objectId),
    queryFn: () => sheetsApi.list(objectId),
    staleTime: 0,
  });
}

export function useSheet(id: number) {
  return useQuery({
    queryKey: qk.sheets.one(id),
    queryFn: () => sheetsApi.get(id),
    enabled: Number.isInteger(id) && id > 0,
    staleTime: 0,
    // Опрос модели (спека §4.4) и один запрос при возврате на вкладку.
    refetchInterval: (query) => (query.state.data ? pollInterval(query.state.data.model) : false),
    refetchOnWindowFocus: true,
  });
}

/** Идущий опрос отменяется: его ответ старше ответа записи и затёр бы его. */
async function putSheet(qc: ReturnType<typeof useQueryClient>, id: number, sheet: SheetCheck) {
  await qc.cancelQueries({ queryKey: qk.sheets.one(id), exact: true });
  qc.setQueryData(qk.sheets.one(id), sheet);
  void qc.invalidateQueries({ queryKey: qk.sheets.lists });
}

/** Ответ сервера — вся проверка: кладётся в кэш, списки помечаются устаревшими. */
function useSheetWrite<Input>(id: number, write: (input: Input) => Promise<SheetCheck>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (sheet: SheetCheck) => putSheet(qc, id, sheet),
    onError: (error: unknown) => {
      const code = apiErrorCode(error);
      if (code === "sheet_changed") {
        toast.error("Файл ведомости заменили — проверка перечитана.");
      } else {
        toastApiError(error);
      }
      // Замечания уже не те, что на экране: перечитываем.
      if (code === "sheet_changed" || code === "item_not_found") {
        void qc.invalidateQueries({ queryKey: qk.sheets.one(id) });
      }
    },
  });
}

export function useDecideSheet(id: number) {
  return useSheetWrite(id, (input: SheetDecisionInput) => sheetsApi.decide(id, input));
}

export function useUndoSheet(id: number) {
  return useSheetWrite(id, ({ items, revision }: { items: string[]; revision: number }) =>
    sheetsApi.undo(id, items, revision)
  );
}

export function useSetSheetTarget(id: number) {
  const qc = useQueryClient();
  return useSheetWrite(id, async (target: SheetTarget) => {
    const sheet = await sheetsApi.setTarget(id, target);
    void qc.invalidateQueries({ queryKey: qk.sheets.estimates(id) });
    return sheet;
  });
}

/** Отказ показывает вызывающий экран: файл и форма остаются на месте. */
export function useUploadSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SheetUploadInput) => sheetsApi.upload(input),
    onSuccess: (sheet) => {
      qc.setQueryData(qk.sheets.one(sheet.id), sheet);
      void qc.invalidateQueries({ queryKey: qk.sheets.lists });
    },
    onError: () => {},
  });
}

export function useReplaceSheet(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { file: File; revision: number; sheetName?: string }) =>
      sheetsApi.replaceFile(id, input.file, input.revision, input.sheetName),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.sheets.lists });
      void qc.invalidateQueries({ queryKey: qk.sheets.estimates(id) });
      return qc.invalidateQueries({ queryKey: qk.sheets.one(id) });
    },
    onError: (error: unknown) => {
      if (apiErrorCode(error) === "sheet_changed") {
        void qc.invalidateQueries({ queryKey: qk.sheets.one(id) });
      }
    },
  });
}

export function useDeleteSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => sheetsApi.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.sheets.lists }),
    onError: toastApiError,
  });
}

/** Исправленный файл и список правок. Имя берётся из ответа сервера. */
export function useDownloadSheet() {
  return useMutation({
    mutationFn: async ({ id, what }: { id: number; what: "file" | "changes" }) =>
      what === "file" ? sheetsApi.downloadFile(id) : sheetsApi.downloadChanges(id),
    onSuccess: ({ blob, filename }) => saveBlob(blob, filename ?? "ведомость.xlsx"),
    onError: toastApiError,
  });
}

/** Что уйдёт модели. Читается при каждом открытии окна: отпечатки отправляются вместе с этим текстом. */
export function useSheetOutgoing(id: number) {
  return useQuery({
    queryKey: qk.sheets.outgoing(id),
    queryFn: () => sheetsApi.outgoing(id),
    staleTime: 0,
    gcTime: 0,
  });
}

/** Отказ окна: что изменилось — перечитывается и текст, и состояние проверки. */
function useSheetOutgoingRefresh(id: number) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: qk.sheets.outgoing(id) });
    void qc.invalidateQueries({ queryKey: qk.sheets.one(id) });
  };
}

function useOutgoingWrite<Input>(id: number, write: (input: Input) => Promise<SheetOutgoing>) {
  const qc = useQueryClient();
  const refresh = useSheetOutgoingRefresh(id);
  return useMutation({
    mutationFn: write,
    onSuccess: (outgoing: SheetOutgoing) => {
      qc.setQueryData(qk.sheets.outgoing(id), outgoing);
      void qc.invalidateQueries({ queryKey: qk.sheets.one(id) });
      void qc.invalidateQueries({ queryKey: qk.sheets.lists });
    },
    onError: (error: unknown) => {
      const code = apiErrorCode(error);
      if (code === "word_not_found") {
        toast.error("Такого текста в ведомости нет.");
        return;
      }
      if (code === "sheet_changed" || code === "text_changed" || code === "row_not_found") {
        toast.error("Ведомость изменилась — текст перечитан.");
        refresh();
        return;
      }
      toastApiError(error);
    },
  });
}

export function useChangeSheetOutgoing(id: number) {
  return useOutgoingWrite(id, (change: SheetOutgoingChange) => sheetsApi.changeOutgoing(id, change));
}

export function useReleaseSheetWord(id: number) {
  return useOutgoingWrite(id, (input: SheetEntry & { revision: number; rows_hash: string }) =>
    sheetsApi.releaseWord(id, input)
  );
}

/** Отправка показанных частей. 409 показывает окно — оно остаётся открытым. */
export function useSendSheetToModel(id: number) {
  const qc = useQueryClient();
  const refresh = useSheetOutgoingRefresh(id);
  return useMutation({
    mutationFn: (hashes: string[]) => sheetsApi.sendToModel(id, hashes),
    onSuccess: (sheet) => putSheet(qc, id, sheet),
    onError: (error: unknown) => {
      if (apiErrorCode(error) !== "text_changed") toastApiError(error);
      refresh();
    },
  });
}

export function useRetrySheetModel(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (hashes: string[]) => sheetsApi.retryModel(id, hashes),
    onSuccess: (sheet) => putSheet(qc, id, sheet),
    onError: (error: unknown) => {
      const code = apiErrorCode(error);
      if (code === "text_changed" || code === "wrong_status") toast.error("Состояние изменилось — проверка перечитана.");
      else toastApiError(error);
      void qc.invalidateQueries({ queryKey: qk.sheets.one(id) });
    },
  });
}

/** Ориентир стоимости. Смена ряда оставляет прежние числа до ответа. */
export function useSheetEstimate(id: number, seriesId: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: qk.sheets.estimate(id, seriesId),
    queryFn: () => sheetsApi.estimate(id, seriesId),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}
