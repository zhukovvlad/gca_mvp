import { http, HttpResponse } from "msw";

import { multiplyDecimalStrings } from "@/lib/decimal";

import {
  sampleAdminUsers,
  sampleComparison,
  sampleContractCard,
  sampleContractLine,
  sampleContractLineOrigin,
  sampleContractors,
  sampleContracts,
  sampleFailedJob,
  sampleImportJobs,
  sampleRunningJob,
  sampleEstimate,
  sampleOutgoing,
  sampleSheet,
  sampleSheetList,
  sampleObjectImages,
  sampleObjects,
  sampleRateClasses,
  sampleInflationSeries,
  sampleInflationValues,
  sampleRateStandards,
  sampleReviewQueue,
  sampleAppSettings,
  sampleDashboard,
  sampleDashboardAttention,
  sampleDashboardAttentionClean,
  sampleMatrix,
  sampleMatrixCellDetail,
  sampleProjectPassport,
  sampleRoundUnallocated,
  sampleStageSummary,
  stagePositionsResponse,
  stageSummaryAllUnknown,
  stageSummaryNet,
  stageSummaryWithUnknownSecondColumn,
  sampleContractCandidates,
  sampleTenderAward,
  sampleTenderBasis,
  sampleTenderCard,
  sampleTenderOurClass,
  sampleTenders,
  sampleWorkPriceCard,
  sampleWorkPriceContexts,
  sampleWorkPriceContractsTab,
  sampleWorkPriceLines,
  sampleWorkPricesList,
  sampleWorkTypes,
  kpFilePreviewFixture,
  kpSentFilesFixture,
  ourPriceLineViewFixture,
  ourPriceOfferFixture,
  ourPriceRoundFixture,
} from "./fixtures";
import { initialJournal, initialJournalDoubts } from "./journalFixtures";
import type {
  ContractCandidate,
  FamilyLinkBody,
  FamilyLinkView,
  AvailableWorkType,
  OtherTypeLadder,
  OurPriceLineState,
  ReferenceSearchResult,
  WorkTypeRef,
  RungLevel,
  RungScope,
  TenderAward,
  TenderAwardEvent,
  Comparison,
  ComparisonBucketCell,
  ComparisonMedian,
  ContextCardData,
  ContextMemberRow,
  ContextRow,
  GroupState,
  InflationSeries,
  ComparisonVatMode,
  EstimateRow,
  ImportJobStatus,
  MemberPath,
  ProjectPassport,
  QueueStatus,
  ReleasableProposalRow,
  SectionChainRow,
  FamilySchema,
  FamilySchemaParameter,
  FamilySchemaValue,
  SchemaEditDraft,
  SchemaEditSummary,
  FamilyVariant,
  ReaskPreview,
  RoundImportJob,
  SemanticEventEntry,
  StaleGroup,
  StaleGroupTransferResult,
  JobRow,
  NewRow,
  PrivacyMatch,
  ActivateDiscoveryInput,
  ActivationOutcome,
  ChangeGroup,
  DiscoveryDraftsView,
  DiscoveryPreview,
  DiscoveryUnitRow,
  DraftView,
  FamilyCategory,
  ContextVariantData,
  PositionStandard,
  SuggestionGroup,
  UnitHoldGroup,
  TenderCard,
  JournalItem,
  JournalDoubt,
  JournalItemDetail,
  JournalKind,
  ObjectImage,
  WorkCategoryPathEntry,
  WorkType,
  WorkFamily,
  WaveRollbackPreview,
  WaveSummary,
} from "@/types/domain";

/**
 * Фикстура контекста — полная форма карточки (`ContextCardData`) плюс три
 * булевых признака ПРО ЧЛЕНСТВА, которых сама карточка не несёт
 * (`crud/semantic.py::context_card` отдаёт членства поштучно только через
 * группы, а агрегатных флагов устаревшего/конфликтного членства у контекста
 * нет — они существуют только как предикаты фильтра очереди,
 * `crud/semantic.py::ContextFilters`), и СЫРОЙ список членств
 * (`members`) — он НЕ часть ответа карточки (`members`/`members_truncated`
 * удалены спекой §2.8 п. 5), а внутренний источник данных для мокнутых
 * эндпоинтов группы (`GET .../members`, `GET .../member-ids`) и для
 * производных `member_paths`/`stale_groups`, которые строит
 * {@link buildMemberPaths}/{@link buildStaleGroups} — считать их вручную по
 * каждой фикстуре означало бы дублировать подсчёт и рано или поздно
 * разойтись с самим списком членств. Три флага и список членств вырезаются
 * перед сериализацией (`toContextRow`/`toContextCard`): наружу уходит ровно
 * форма ответа бэкенда, не более.
 */
interface SemanticContextFixture
  extends Omit<
    ContextCardData,
    "variant" | "catalog_kind" | "reopenable" | "family_pin" | "family_bans" | "family_history"
  > {
  /** Закрепление, запреты и «История семьи»; без полей — не закреплено, запретов и истории нет. */
  family_pin?: ContextCardData["family_pin"];
  family_bans?: ContextCardData["family_bans"];
  family_history?: ContextCardData["family_history"];
  /** Вид строки каталога; без поля — `POSITION`. `reopenable` считается так же, как у сервера. */
  catalog_kind?: string;
  /** Вариант, ожидание и пометка «к делению»; без поля — контекст без варианта (как у сервера без значений). */
  variant?: ContextVariantData;
  hasStaleMembers: boolean;
  hasConflictingMembers: boolean;
  hasNoMembers: boolean;
  members: SemanticMemberFixture[];
}

/**
 * Членство фикстуры — {@link ContextMemberRow} (форма, что уходит наружу
 * через `GET .../members`) плюс `chapterItemId`, нужный только мокнутым
 * эндпоинтам группы, чтобы фильтровать членства по разделу
 * (`GroupSelector`, спека §2.8 п. 3), и `staleTarget` — целевая статья
 * устаревшего членства, источник `stale_groups` (§2.8 п. 2): у не-STALE
 * членств её нет вовсе, у STALE без назначенной цели (не участвует в строке
 * внимания §2.6) её тоже нет.
 */
interface SemanticMemberFixture extends ContextMemberRow {
  chapterItemId: number | null;
  staleTarget?: { category_id: number; code: string; title: string };
}

/**
 * Фильтр членств группы (спека §2.8 п. 3, редакция 3) — тот же селектор/
 * состояние, что `GroupSelector`/`GroupState` бэкенда: `chapterItemIds` не
 * пуст — раздел ЛЮБОГО из них (группа экрана — текст пути, слитый из
 * нескольких разделов); `noChapter` — только без раздела; ни то ни другое —
 * ВЕСЬ контекст. Порядок — по `position_item_id`, тот же детерминизм, что
 * несёт бэкенд.
 */
function filterGroupMembers(
  members: SemanticMemberFixture[],
  chapterItemIds: number[],
  noChapter: boolean,
  state: GroupState
): SemanticMemberFixture[] {
  return members
    .filter((m) => {
      if (chapterItemIds.length > 0) return m.chapterItemId !== null && chapterItemIds.includes(m.chapterItemId);
      if (noChapter) return m.chapterItemId === null;
      return true;
    })
    .filter((m) => {
      if (state === "stale") return m.membership_state === "STALE";
      if (state === "conflict") return m.conflict_at !== null;
      return true;
    })
    .sort((a, b) => a.position_item_id - b.position_item_id);
}

/** Строка `GET .../members`/членство `toContextCard` — без внутренних полей фикстуры. */
function toMemberRow(m: SemanticMemberFixture): ContextMemberRow {
  return {
    position_item_id: m.position_item_id,
    job_title: m.job_title,
    estimate_id: m.estimate_id,
    membership_state: m.membership_state,
    conflict_at: m.conflict_at,
    conflict_from_context_id: m.conflict_from_context_id,
    routed_by: m.routed_by,
  };
}

/** Путь члена — `[]` у позиции без раздела, иначе путь ЕЁ раздела из карты. */
function pathOf(chapterItemId: number | null, chapterPaths: Record<number, string[]>): string[] {
  return chapterItemId === null ? [] : (chapterPaths[chapterItemId] ?? []);
}

/**
 * Порядок групп членств/устаревших групп — зеркало `_member_group_sort_key`
 * бэкенда (`crud/semantic.py`, редакция 3): по убыванию числа, затем путь
 * лексикографически, группа «без раздела» (`chapterItemIds.length === 0`) —
 * ПОСЛЕДНЕЙ при любом её размере.
 */
function memberGroupSortKey(chapterItemIds: number[], count: number, path: string[]) {
  return { noChapter: chapterItemIds.length === 0, count, path: path.join("\u0000") };
}

function compareGroups(
  a: ReturnType<typeof memberGroupSortKey>,
  b: ReturnType<typeof memberGroupSortKey>
): number {
  if (a.noChapter !== b.noChapter) return a.noChapter ? 1 : -1;
  if (a.count !== b.count) return b.count - a.count;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/**
 * `ContextCardData.member_paths` (спека §2.8 п. 2, редакция 3 — «сверка с
 * макетом» 27.09.2026) из сырого списка членств — группировка по ТЕКСТУ
 * ближайшего пути (не по `chapterItemId`): разделы РАЗНЫХ смет с одинаковым
 * путём-текстом сливаются в ОДНУ группу экрана, `chapter_item_ids` несёт все
 * их id по возрастанию (тот же приём, что реализация бэкенда,
 * `_member_paths_and_stale_groups`, `crud/semantic.py`). `path: []`
 * (позиции без раздела) — ОДНА группа по построению (все они делят один и
 * тот же пустой путь), всегда последняя.
 */
function buildMemberPaths(
  members: SemanticMemberFixture[],
  chapterPaths: Record<number, string[]>
): MemberPath[] {
  const groups = new Map<string, MemberPath & { chapterIdSet: Set<number> }>();
  for (const m of members) {
    const path = pathOf(m.chapterItemId, chapterPaths);
    const key = JSON.stringify(path);
    let g = groups.get(key);
    if (!g) {
      g = { chapter_item_ids: [], chapterIdSet: new Set(), path, member_count: 0, stale_count: 0, conflict_count: 0 };
      groups.set(key, g);
    }
    if (m.chapterItemId !== null) g.chapterIdSet.add(m.chapterItemId);
    g.member_count += 1;
    if (m.membership_state === "STALE") g.stale_count += 1;
    if (m.conflict_at !== null) g.conflict_count += 1;
  }
  return Array.from(groups.values())
    .map((g) => ({
      chapter_item_ids: Array.from(g.chapterIdSet).sort((a, b) => a - b),
      path: g.path,
      member_count: g.member_count,
      stale_count: g.stale_count,
      conflict_count: g.conflict_count,
    }))
    .sort((a, b) =>
      compareGroups(
        memberGroupSortKey(a.chapter_item_ids, a.member_count, a.path),
        memberGroupSortKey(b.chapter_item_ids, b.member_count, b.path)
      )
    );
}

/**
 * `ContextCardData.stale_groups` (спека §2.8 п. 2, редакция 3) — только
 * ПЕРЕНОСИМЫЕ устаревшие членства: `membership_state=STALE`, есть
 * `staleTarget` И НЕТ конфликта (`conflict_at === null`) — то же множество,
 * что берёт `POST .../stale-groups/transfer` (MAJOR-1, ревью Fable
 * 27.09.2026). Устаревшее И конфликтное членство
 * (`STALE_AND_CONFLICT_POSITION_ITEM_ID`) не входит в `count`, даже если у
 * него задан `staleTarget`: оно решается действием «Принять решение цели»,
 * не пакетным переносом группы. Ключ слияния — пара «текст пути → целевая
 * статья» (редакция 3): разделы разных смет с одинаковым путём И одной
 * целью — одна запись; тот же путь, но иная цель — разные записи.
 */
function buildStaleGroups(
  members: SemanticMemberFixture[],
  chapterPaths: Record<number, string[]>
): StaleGroup[] {
  const groups = new Map<string, StaleGroup & { chapterIdSet: Set<number> }>();
  for (const m of members) {
    if (m.membership_state !== "STALE" || !m.staleTarget || m.conflict_at !== null) continue;
    const path = pathOf(m.chapterItemId, chapterPaths);
    const key = JSON.stringify([path, m.staleTarget.category_id]);
    let g = groups.get(key);
    if (!g) {
      g = {
        chapter_item_ids: [],
        chapterIdSet: new Set(),
        path,
        count: 0,
        target_category_id: m.staleTarget.category_id,
        target_category_code: m.staleTarget.code,
        target_category_title: m.staleTarget.title,
      };
      groups.set(key, g);
    }
    if (m.chapterItemId !== null) g.chapterIdSet.add(m.chapterItemId);
    g.count += 1;
  }
  return Array.from(groups.values())
    .map((g) => ({
      chapter_item_ids: Array.from(g.chapterIdSet).sort((a, b) => a - b),
      path: g.path,
      count: g.count,
      target_category_id: g.target_category_id,
      target_category_code: g.target_category_code,
      target_category_title: g.target_category_title,
    }))
    .sort((a, b) =>
      compareGroups(
        memberGroupSortKey(a.chapter_item_ids, a.count, a.path),
        memberGroupSortKey(b.chapter_item_ids, b.count, b.path)
      )
    );
}

/**
 * Мутируемое состояние обработчиков. Сбрасывается между тестами через
 * `resetHandlerState()` (вызов — в `setup.ts`), иначе загрузка из одного теста
 * влияла бы на статус задания в другом.
 */
interface HandlerState {
  /** Параметры запросов списка «Цен работ» в порядке прихода. */
  workPricesRequests: URLSearchParams[];
  /** Запросы карточки «Цен работ» и её частей: часть (`card`, `contexts`, `lines`, `contracts`), номер и параметры. */
  workPriceCardRequests: Array<{ part: string; id: number | null; params: URLSearchParams }>;
  /** Последовательность статусов, которую отдаёт поллинг задания. */
  jobStatuses: ImportJobStatus[];
  /** Сколько раз опросили статус — по нему выбирается следующий статус. */
  jobPolls: number;
  /** Ответ следующей загрузки: 202 (обычно), 200 (идемпотентно) либо 409. */
  uploadOutcome: "created" | "idempotent" | "conflict";
  /** Была ли последняя загрузка с `replace=true`. */
  lastUploadReplace: boolean;
  /** Пакетные решения Review: что пришло последним. */
  lastBatch: { ids: number[]; kind: string } | null;
  /** Пропустить ли одну строку в пакете — проверка ветки `skipped`. */
  batchSkipsFirst: boolean;
  /** Исход скачивания исходника: файл на месте, задания нет (404), удалён (410). */
  fileOutcome: "ok" | "missing" | "purged";
  /**
   * Текущее значение `passport_top_n`. Мутируется PATCH-ем настроек. Паспорт
   * проекта (Ф6 фазы 7) от него не зависит — поле осталось ради самих
   * настроек: экран Settings и его тесты по-прежнему читают/пишут это число.
   */
  passportTopN: number;
  /**
   * Исход паспорта ПРОЕКТА (Ф6 фазы 7, задача 6) — граничные случаи спеки
   * §2.6, §2.9: не только «нет сметы», но и «нет ТЭП», «сумма неизвестна»,
   * «сумма ровно ноль», «данные повреждены».
   */
  projectPassportOutcome:
    | "full"
    | "no-estimate"
    | "no-tep"
    | "empty-total"
    | "zero-total"
    | "corrupted"
    | "error";
  /** Отдать пустую матрицу — и различить «нет договоров» от «нет работ». */
  matrixOutcome: "rows" | "no-rows" | "no-columns" | "pending-review";
  /**
   * Сколько расценённых позиций ждут ручного матчинга. Отдельно от `matrixOutcome`:
   * пустой результат ПОИСКА может сосуществовать с непустой очередью, и именно на
   * этом сочетании экран раньше называл неверную причину.
   */
  positionsPendingReview: number;
  /** Последний запрос выгрузки: по нему тест проверяет, что фильтры доехали. */
  lastReportRequest: { report: string; params: Record<string, string> } | null;
  /** Строки запросов ветки строки в смете договора (`?…`), по порядку — для утверждений об адресе. */
  contractLineRequests: string[];
  /**
   * Переопределяет `estimates[]` ответа `GET /contracts/:id`, когда задано
   * (находка ревью PR #16 — счёт решений в диалоге замены обязан быть тем,
   * что сервер держит В МОМЕНТ конфликта, а не тем, что застряло в проп-кэше
   * карточки у вызывающего). `null` — отдавать фикстуру как есть.
   */
  contractCardEstimatesOverride: EstimateRow[] | null;
  /**
   * Заваливает `GET /contracts/:id` 500-й ошибкой, когда `true` (находка
   * ревью PR #16, finding 3): рефетч карточки на 409 обязан провалиться, а не
   * молча вернуть фикстуру, — так тест видит именно ветку `isError`, а не
   * успешный ответ.
   */
  contractCardFails: boolean;
  /** Последний `POST /tenders/:id/awards/:aid/contract` (спека Б2 §2.6): тело и адрес. */
  lastAwardContract: { tenderId: number; awardId: number; body: Record<string, unknown> } | null;
  /** Договор, у которого последним снимали основание (`DELETE /contracts/:id/tender-award`). */
  lastUnlinkedContractId: number | null;
  /**
   * Отметка победителя и история карточки тендера 300 — состояние «сервера»:
   * команды отметки меняют его, и перечитанная карточка показывает уже новое
   * (обработчик, не меняющий состояние, прятал бы всё, что зависит от
   * перечитывания).
   */
  tenderAwardState: { award: TenderAward | null; history: TenderAwardEvent[] };
  /** Последняя команда отметки: вид, адрес и тело (`null` — команд не было). */
  lastAwardCommand: {
    kind: "award" | "remove" | "not_concluded" | "link";
    tenderId: number;
    awardId: number | null;
    body: Record<string, unknown> | null;
  } | null;
  /** Ответ `GET /tenders/:id/awards/:aid/contract-candidates`. */
  awardCandidates: ContractCandidate[];
  /**
   * Сколько раз запрашивали диагностики второго таба.
   *
   * Проверка ОТСУТСТВИЯ запроса требует сигнала, общего для обеих ветвей: у
   * `member` данных на экране нет ни при безусловном хуке (сервер ответит
   * `403`), ни при условном, — поэтому «ничего не видно» ничего не доказывает.
   * Доказывает счётчик вызовов и утверждение «ровно 0».
   */
  attentionRequests: number;
  /**
   * Исход приведения: числа, либо один из двух кодов отказа. Управляемый, потому
   * что при отказе экран делает ВТОРОЙ, номинальный запрос (§2.9), и различить их
   * на неуправляемом хендлере было бы нечем.
   */
  inflationOutcome: "adjusted" | "missing-years" | "amendment-date";
  /** Сколько раз запрашивалось приведение — по нему видно перезапрос после правки. */
  inflationRequests: number;
  /** Ряды индексов: состояние, потому что тесты проверяют переходы архивации. */
  inflationSeries: InflationSeries[];
  /** Последнее тело запроса рядов — по нему тест видит, что ушло ОДНИМ запросом. */
  lastInflationBody: unknown;
  inflationPatches: number;
  /** Исход диагностик: обычный набор либо «всё сходится» (макет, панель ok). */
  attentionOutcome: "issues" | "clean";
  /**
   * Граничные случаи карточки тендера (спека контура §2.13, §2.12): раунд с
   * baseline как есть в фикстуре, раунд без baseline, раунд без единого job
   * (файла нет), раунд с job, но составом, изменившимся после загрузки
   * (`current_job_id: null` при живой ячейке со сметой).
   */
  tenderRoundState:
    | "loaded"
    | "loaded-no-baseline"
    | "empty"
    | "changed"
    | "both-loaded"
    | "both-loaded-with-beta"
    | "second-round-no-estimate";
  /** Исход `DELETE .../participants/:pid` — протокол `confirmation_token` (§2.11). */
  participantDeleteOutcome: "preview" | "stale" | "deleted" | "active";
  /** Была ли последняя загрузка раунда с `replace=true`. */
  lastRoundUploadReplace: boolean;
  /**
   * Какой КОД несёт 409 загрузки раунда, когда `uploadOutcome === "conflict"`
   * (находка внешнего ревью PR #33, finding 2): `replace_required` — «раунд
   * уже загружен» (единственный код, на который панель открывает диалог
   * замены), `active_import` — «идёт чужой импорт» (тот же код, что у гонки
   * на индексе бэкенда) — эта причина ВСЕГДА побеждает `replace`, как и на
   * бэкенде: проверка активного импорта идёт раньше проверки «есть ли что
   * заменять».
   */
  roundUploadConflictCode: "replace_required" | "active_import";
  /**
   * Исход `DELETE /api/v1/tenders/:id` — зеркалит отказ, которым `DELETE
   * .../participants/:pid` уже отвечает на активный импорт (§2.11): пока
   * раунд грузится, тендер целиком удалить тоже нельзя.
   */
  tenderDeleteOutcome: "ok" | "active";
  /**
   * Исход `GET /api/v1/tenders/:id/stage-summary` (спека 2026-08-27-stage-summary-design.md
   * §2.16, Task 6): свод валовой с ставкой 20%, нетто с ставками [20, 0, 20],
   * со всеми unknown, со второй колонкой unknown, или один из кодов отказа.
   */
  stageSummaryOutcome:
    | "ok"
    | "net"
    | "unknown_vat"
    | "all_unknown"
    | "tender_not_found"
    | "offer_not_found"
    | "too_few_offers"
    | "one_offer_per_round"
    | "single_participant"
    | "offer_has_no_estimate";
  /** Последние PUT и DELETE к category-overrides — для проверки тела. */
  roundOverrideRequests: Array<{ method: string; body: Record<string, unknown> }>;
  /**
   * «Против нашей цены» (спека 4а §2.12). Отказ приведения: с `inflation_series_id`
   * в адресе все три эндпоинта отвечают `422` с этим кодом, без него — `200`
   * (номинальные цифры), как бэкенд.
   */
  ourPriceRefusal:
    | null
    | "missing_inflation_years"
    | "amendment_date_missing"
    | "inflation_target_missing";
  /**
   * Последовательности `progress.in_progress` ответов этапа и разбора: n-й запрос
   * получает n-й элемент, после конца повторяется последний (`[3, 1, 0]` —
   * опрос, у которого сигнал гаснет).
   */
  ourPriceRoundInProgress: number[];
  ourPriceOfferInProgress: number[];
  /** Последовательность состояния строки в панели (`["in_progress", "comparable"]`). */
  ourPriceLineStates: OurPriceLineState[];
  /** Вид тендера, виды истории и лестницы подключённых видов в ответе панели строки (спека «Цены работ» §2.1). */
  ourPriceTenderWorkType: WorkTypeRef | null;
  ourPriceAvailableWorkTypes: AvailableWorkType[];
  ourPriceOtherTypes: OtherTypeLadder[];
  /** Все запросы трёх эндпоинтов по порядку: вид и адрес с параметрами. */
  ourPriceRequests: Array<{ kind: "round" | "offer" | "line"; url: string }>;
  /** Запросы `GET .../lines/:pid/reference-search` по порядку (адрес с параметрами) и ответ на них. */
  referenceSearchRequests: string[];
  referenceSearchResult: ReferenceSearchResult;
  /** Связи семей по `id` семьи, как их отдаёт `GET /families/:id/links` (развёрнутые от неё). */
  familyLinks: Record<number, FamilyLinkView[]>;
  /** Записи связей по порядку: способ, `id` связи (у `POST` — `null`) и тело как пришло. */
  familyLinkRequests: Array<{ method: "POST" | "PUT" | "DELETE"; id: number | null; body: FamilyLinkBody | null }>;
  /** Отказ записи связи; отдаётся один раз следующей записи (`POST`/`PUT`). */
  familyLinkRefusal: { status: number; code: string; reason?: string } | null;
  /**
   * Исход `GET /api/v1/tenders/:id/changes-export` (спека
   * 2026-09-16-tender-changes-export-design.md §2.1, §2.11, план фичи, Task
   * 5): `ok` — книга (непустой blob с настоящим media type, тем же приёмом,
   * что у трёх выгрузок §7.6 выше); `no_comparable` — структурированный `422`
   * СЕРВЕРНЫМ текстом, которым тест проверяет, что `toastReportError` достаёт
   * сообщение из блоб-ответа, а не подменяет его строкой axios.
   */
  changesExportOutcome: "ok" | "no_comparable";
  /** Последний id тендера, для которого запрашивалась книга «Изменения КП». */
  lastChangesExportTenderId: number | null;
  /**
   * «Файл подрядчику» (спека 4б §2.11): все запросы шести решений, предпросмотра, выгрузки,
   * списка, скачивания и правки базы НДС по порядку - вид, метод, адрес и тело.
   */
  kpFileRequests: Array<{
    kind: "decision" | "preview" | "export" | "sent" | "download" | "vat";
    method: string;
    url: string;
    body: unknown;
  }>;
  /**
   * `refused` - решение отвергнуто кодом `unknown_rung` (422); `invalid_agreed` и
   * `comment_too_long` - отказы уровня поля с текстом сервера.
   */
  kpFileDecisionOutcome:
    | "ok"
    | "refused"
    | "invalid_agreed"
    | "comment_too_long"
    | "analog_unavailable"
    | "no_contractor_analog";
  /** `unknown_vat_base` - выгрузка отвечает кодированным 422 с текстом сервера. */
  kpFileExportOutcome: "ok" | "unknown_vat_base";
  /** `missing` - 404, `gone` - 410 (файл пропал из хранилища, запись жива). */
  kpFileDownloadOutcome: "ok" | "missing" | "gone";
  /** Сколько раз запрошена карточка тендера `GET /tenders/:id`. */
  tenderCardRequests: number;

  /**
   * Семьи работ (спека 2026-09-22-catalog-families-design.md §2.7, §2.10;
   * `backend/routers/semantic.py`). Мутируемый массив — CRUD-хендлеры пишут
   * в него напрямую, `resetHandlerState()` возвращает `initialWorkFamilies()`.
   */
  workFamilies: WorkFamily[];
  nextWorkFamilyId: number;
  /** Справочник категорий семей (без `family_count`: его считает обработчик по семьям); мутируемый. */
  familyCategories: Array<Omit<FamilyCategory, "family_count">>;
  nextFamilyCategoryId: number;
  /** Query-строки `GET /families` по порядку — какой фильтр реально ушёл на сервер. */
  familiesRequests: string[];
  /** «Журнал ИИ» (`/semantic/journal`): записи по форме провода, query-строки списка и тела действий. */
  journal: JournalItemDetail[];
  journalRequests: string[];
  journalActions: Array<{ id: number; action: "undo" | "resplit" | "restore-auto"; body: unknown }>;
  /** Отбор «ИИ сомневается» (`/semantic/journal/doubts`): элементы по форме провода и query-строки запросов. */
  journalDoubts: JournalDoubt[];
  journalDoubtRequests: string[];
  /** Закрепление и запреты контекста: `POST`/`DELETE` по порядку (`familyId` — у «Снять запрет»). */
  pinRequests: Array<{ method: "POST" | "DELETE"; contextId: number; familyId: number | null }>;
  /** Отказ, который получит ближайшее действие журнала (один раз). */
  journalRefusal: { action: "undo" | "resplit" | "restore-auto"; status: number; code: string } | null;
  /** Запросы справочника: `POST`/`PATCH`/`DELETE` по порядку. */
  categoryRequests: Array<{ method: string; id: number | null; body: Record<string, unknown> | null }>;
  /** Запросы `POST …/reopen` по порядку: id контекста. */
  reopenRequests: number[];
  lastCreateFamilyRequest: Record<string, unknown> | null;
  lastUpdateFamilyRequest: { id: number; body: Record<string, unknown> } | null;
  lastMergeFamiliesRequest: { id: number; targetFamilyId: number } | null;
  /** Тела `PUT /families/:id/zone-required` по порядку. */
  zoneRequiredRequests: Array<{ id: number; body: { zone_required: boolean } }>;
  /** Живые задания предложений по `unit_id` (ответ `GET /semantic/unit-busy-jobs`); нет ключа — ноль. */
  unitBusyByUnitId: Record<number, number>;
  /** Пока не `null`, ответ `GET /semantic/unit-busy-jobs` ждёт этот промис (запрос «в пути»). */
  unitBusyGate: Promise<void> | null;
  /** Сколько запросов `GET /semantic/unit-busy-jobs` дошло до сервера (в том числе задержанных). */
  unitBusyRequests: number;
  /** Ответ `GET /semantic/unit-busy-jobs` — отказ сервера. */
  unitBusyFails: boolean;

  /** Контексты каталога — очередь и карточка (спека §2.10). */
  semanticContexts: SemanticContextFixture[];
  lastConfirmKindRequest: { contextId: number; body: Record<string, unknown> } | null;
  lastSetNameRoleRequest: { contextId: number; body: Record<string, unknown> } | null;
  lastAssignFamilyRequest: { contextId: number; body: Record<string, unknown> } | null;
  /** Отказать следующему действию над контекстом ответом с кодом; срабатывает один раз и сбрасывается. */
  contextRefusal: { action: ContextAction; code: string; status: number } | null;
  /** Запросы `DELETE …/pending-family` и `POST …/not-work` по порядку: id контекста. */
  cancelPendingRequests: number[];
  /** Отпечаток запроса отмены (`expected_family_id`, `expected_at` как пришли в адресе); `null` — без отпечатка. */
  cancelPendingFingerprints: Array<{ contextId: number; expectedFamilyId: string | null; expectedAt: string | null }>;
  /** Тела `POST …/new-family` по порядку. */
  newFamilyRequests: Array<{ contextId: number; body: Record<string, unknown> }>;
  notWorkRequests: number[];
  /** Запросы глобальной пометки: строка каталога и вид. */
  positionKindRequests: Array<{ positionId: number; kind: string }>;
  /** Нормативы строк каталога (по id строки): при непустом списке пометка отказывает `409 position_has_standards`. */
  positionStandards: Record<number, PositionStandard[]>;
  /** Очередь «Смена семьи» (`queue=change`) — мутируемая, как `suggestionGroups`. */
  changeGroups: ChangeGroup[];
  lastSplitContextRequest: { contextId: number; body: Record<string, unknown> } | null;
  lastMergeContextRequest: { contextId: number; targetContextId: number } | null;
  lastArchiveContextRequest: { contextId: number; body: Record<string, unknown> } | null;
  lastMoveMembersRequest: Record<string, unknown> | null;
  lastAcceptTransferRequest: { positionItemId: number; body: Record<string, unknown> } | null;
  lastAcceptTargetDecisionRequest: number[] | null;
  /** Последний вызов `POST .../stale-groups/transfer` (спека §2.6, §2.8 п. 4, редакция 3) — для проверки входа. */
  lastTransferStaleGroupRequest: {
    contextId: number;
    body: { chapter_item_ids: number[] | null; expected_category_id: number | null };
  } | null;
  /**
   * Переопределение ответа `POST .../stale-groups/transfer` — `null`
   * (умолчание) переносит ВСЕ устаревшие членства группы; тест частичного
   * успеха (`moved=2, refused=1`) задаёт это поле явно.
   */
  staleGroupTransferOverride: StaleGroupTransferResult | null;
  /** Число вызовов `POST .../stale-groups/transfer` — «Перенести их» обязан звать его РОВНО один раз (спека §2.6). */
  transferStaleGroupCalls: number;
  /** Число `GET /contexts/:id` — перечитывание карточки после мутации наблюдаемо только так. */
  contextCardRequests: number;
  /** Query-строки `GET .../members` по порядку — какие группы и когда реально запрошены. */
  groupMembersRequests: string[];
  /** Query-строки `GET .../member-ids` по порядку — какие разделы галочка группы реально запросила (ревью задачи 9). */
  groupMemberIdsRequests: string[];

  /**
   * Экран «Предложения» (спека 2026-09-28-semantic-suggestions-design.md
   * §2.12, `backend/routers/semantic.py`). `suggestionGroups` — мутируемая
   * очередь «Семья из списка»: хендлеры решений убирают из неё строки, как
   * сервер (подтверждённая, отклонённая, назначенная другой семье строка
   * уходит из очереди, опустевшая группа исчезает).
   */
  suggestionGroups: SuggestionGroup[];
  queueStatus: QueueStatus;
  /**
   * Волны пересмотра семей (`/semantic/waves/:id`): сводки по id; обращения по порядку —
   * `summary:<id>`, `start-now:<id>`, `rollback-preview:<id>`, `rollback:<id>:<hash>`.
   */
  waveSummaries: Record<number, WaveSummary>;
  waveRequests: string[];
  waveRollbackPreview: WaveRollbackPreview;
  /** Сколько ближайших подтверждений отката получат `409 preview_changed` (хэш после этого меняется). */
  waveRollbackConflictsLeft: number;
  /** Строки запроса (`?queue=list&unit=…`) каждого `GET /suggestions`. */
  suggestionsRequests: string[];
  /** Очередь «Новая» (`queue=new`) — мутируемая: «Завести семью…» убирает строку. */
  newRows: NewRow[];
  /** Задания в `error` и `privacy_hold` (`GET /jobs`), группы единицы — как отдаёт сервер. */
  errorJobs: JobRow[];
  holdJobs: JobRow[];
  unitHoldGroups: UnitHoldGroup[];
  createFamilyRequests: Array<{
    suggestionId: number;
    body: { title: string; definition: string; family_category_id?: number };
  }>;
  /** Отказ «Завести семью…»: `exists` — `409 family_exists` со ссылкой, `exists_null` — без `family_id`. */
  createFamilyOutcome: "ok" | "exists" | "exists_null";
  retryJobRequests: number[];
  privacyReleaseRequests: Array<{ jobId: number; matches: PrivacyMatch[] }>;
  privacyDeclineRequests: Array<{ jobId: number; matches: PrivacyMatch[] }>;
  unitPrivacyReleaseRequests: Array<{ unitId: number | null; matches: PrivacyMatch[] }>;
  /** Ответить `409 job_changed` на все решения по заданиям (повтор, отправить, не отправлять, все K). */
  jobsConflict: boolean;
  /** Сколько раз сервер ответил `409 job_changed` (запросы при `jobsConflict`). */
  jobsConflictCalls: number;
  confirmSuggestionsRequests: number[][];
  /** Идентификаторы, которые сервер «пропускает» при подтверждении (перепроверка не прошла). */
  confirmSkippedIds: number[];
  rejectSuggestionRequests: number[];
  otherFamilyRequests: Array<{ suggestionId: number; familyId: number }>;
  /** Каждый preview: `unit:<id|null>` / `config` / `batch:<id>`. */
  previewRequests: string[];
  /** Число выданных preview — из него строятся `preview_hash` и резерв (второй preview отличается от первого). */
  previewCounter: number;
  previewContextCount: number;
  /** Подтверждения перезапросов и пачек: путь и тело. */
  reaskConfirmRequests: Array<{ path: string; body: Record<string, unknown> }>;
  /** Сколько ближайших подтверждений сервер отвергает `409 preview_changed`. */
  reaskConflictsLeft: number;
  discardBatchRequests: number[];
  resumeWorkerCalls: number;

  /**
   * Схемы и варианты семей (спека 2026-10-02-catalog-variants-design.md §2.12, формы
   * ответов — `backend/crud/work_variants.py`). Семья без записи отдаёт пустую схему.
   * Мутации меняют эти записи, как их менял бы сервер.
   */
  familySchemas: Record<number, FamilySchema>;
  familyVariants: Record<number, FamilyVariant[]>;
  /** Следующий выданный id значения при ручной правке схемы. */
  nextSchemaValueId: number;
  /** Отказать следующему действию над схемой ответом с кодом; срабатывает один раз и сбрасывается. */
  schemaRefusal: { action: SchemaAction; code: string; status: number } | null;
  schemaRequests: Array<{ action: SchemaAction; familyId: number; body: Record<string, unknown> | null }>;
  /**
   * Последний выданный `preview_hash` пересборки по семье: сервер сверяет подтверждение с
   * оценкой, пересчитанной под замком, — здесь с последней показанной.
   */
  schemaPreviewHashes: Record<number, string>;
  /**
   * Предпросмотр правки схемы (`POST …/schema/edit-preview`): тела запросов по порядку прихода.
   * Отдельно от `schemaRequests`: предпросмотр уходит при каждом изменении тела, а тесты считают
   * запросы действий.
   */
  schemaEditPreviews: Array<{ familyId: number; body: Record<string, unknown> }>;
  /** Поля сводки предпросмотра, которыми тест перекрывает ответ обработчика. */
  schemaEditSummary: Partial<SchemaEditSummary> | null;
  /** Ждёт перед ответом на предпросмотр: управляемый промис вместо `sleep` в тестах гонки ответов. */
  schemaEditPreviewGate: ((body: Record<string, unknown>) => Promise<void>) | null;
  /** Следующий выданный `id` параметра при добавлении в правке. */
  nextSchemaParameterId: number;

  /** Открытие семей и черновики (спека 3б §2.12): состояние сервера и журнал запросов. */
  discovery: DiscoveryFixtureState;
}

type DiscoveryAction = "launch" | "edit" | "merge" | "discard" | "restore" | "activate";

/**
 * Сервер открытия семей. `units` и `drafts` (по `String(unit_id)`) мутируют хендлеры — как сервер:
 * правка, слияние, отбрасывание, возврат и активация меняют черновики, а экран это перечитывает.
 */
export interface DiscoveryFixtureState {
  units: DiscoveryUnitRow[];
  drafts: Record<string, DiscoveryDraftsView | null>;
  unitsRequests: number;
  draftsRequests: string[];
  previewRequests: Array<number | null>;
  /** `preview_hash` последнего выданного preview: запуск с другим хэшем — `409 preview_changed`. */
  lastPreviewHash: string | null;
  previewCounter: number;
  launchRequests: Array<{ unit_id: number | null; preview_hash: string }>;
  /** Сколько ближайших запусков сервер отвергает `409 preview_changed`. */
  launchConflictsLeft: number;
  draftRequests: Array<{
    action: "edit" | "merge" | "discard" | "restore";
    draftId: number;
    body: Record<string, unknown> | null;
  }>;
  activateRequests: Array<{ jobId: number; body: ActivateDiscoveryInput }>;
  /** Ответ активации вместо вычисленного (пропущенные строки и категории). */
  activationOutcome: ActivationOutcome | null;
  /** Отказать следующему действию кодом; срабатывает один раз. `context` — ключи рядом с `code`. */
  refusal: {
    action: DiscoveryAction;
    code: string;
    status: number;
    context?: Record<string, unknown>;
  } | null;
}

export function initialDiscovery(): DiscoveryFixtureState {
  return {
    units: [],
    drafts: {},
    unitsRequests: 0,
    draftsRequests: [],
    previewRequests: [],
    lastPreviewHash: null,
    previewCounter: 0,
    launchRequests: [],
    launchConflictsLeft: 0,
    draftRequests: [],
    activateRequests: [],
    activationOutcome: null,
    refusal: null,
  };
}

/** Строка блока «Открыть семьи»: единица M3 (id 3, у неё активна семья «Кровельные работы»), 1 382 системы без семьи, открытий не было. */
export function discoveryUnitFixture(overrides: Partial<DiscoveryUnitRow> = {}): DiscoveryUnitRow {
  return {
    unit_id: 3,
    unit_code: "M3",
    systems: 1382,
    new_family: 0,
    bare: 0,
    names: 1100,
    uncategorized_families: 0,
    active_families: 2,
    reserve_usd: "0.9",
    expected_cached_usd: "0.6",
    last_discovery: null,
    ...overrides,
  };
}

/** Открытый черновик новой семьи с категорией «Работа» (id 1) и тремя примерами. */
export function draftFixture(overrides: Partial<DraftView> = {}): DraftView {
  return {
    id: 301,
    ordinal: 1,
    status: "open",
    title: "Вентиляция общеобменная",
    definition: "Система общеобменной вентиляции здания целиком.",
    family_category_id: 1,
    family_category_title: "Работа",
    similar_family_id: null,
    similar_family_title: null,
    similar_family_status: null,
    merged_into_draft_id: null,
    merged_into_family_id: null,
    merged_into_family_title: null,
    merged_into_family_status: null,
    activated_family_id: null,
    rows: 66,
    examples: ["Вентиляция — приточные установки", "Вентиляция — струйный вентилятор"],
    edited_at: null,
    ...overrides,
  };
}

/** Черновики открытия `job_id`; без переопределений — пустой экран единицы 3. */
export function draftsViewFixture(overrides: Partial<DiscoveryDraftsView> = {}): DiscoveryDraftsView {
  return {
    job_id: 500,
    unit_id: 3,
    opened_at: "2026-10-09T10:00:00",
    drafts: [],
    folded: [],
    activated: [],
    existing: [],
    not_work: null,
    rest: 0,
    category_proposals: [],
    actionable: true,
    ...overrides,
  };
}

type SchemaAction = "rebuild" | "update" | "cancel" | "merge" | "resolve";
type ContextAction = "family" | "cancel-pending" | "not-work" | "position-kind" | "reopen";

// ---------------------------------------------------------------------------
//  Семьи и контексты — фикстуры (спека 2026-09-22-catalog-families-design.md
//  §2.7, §2.10).
// ---------------------------------------------------------------------------

/**
 * `position_item_id` мембершипов, на которых завязаны действия карточки
 * контекста (`ContextCard.tsx`): строки членств фикстуры несут эти id, а
 * обработчики `transfer-proposal`/`transfer`/`accept-target-decision` отвечают
 * по ним, поэтому тесты ссылаются на те же константы.
 */
export const STALE_POSITION_ITEM_ID = 9101;
export const CURRENT_POSITION_ITEM_ID = 9102;
export const CONFLICT_POSITION_ITEM_IDS = [9201, 9202];
/** Членство разом устаревшее И конфликтное — сочетание, достижимое через
 * override категории, задевший членство, уже отмеченное слиянием в Review. */
export const STALE_AND_CONFLICT_POSITION_ITEM_ID = 9203;
/** Контекст сохранённой роли `LOCATION_ONLY` — единственный с `representative_work_title` непустым. */
export const LOCATION_ONLY_CONTEXT_ID = 607;
/** Контекст с ОДНОЙ группой членств больше страницы (520 > `MEMBER_PAGE_SIZE` 20) — галочка группы. */
export const BIG_GROUP_CONTEXT_ID = 608;
export const BIG_GROUP_CHAPTER_ITEM_ID = 8890;
export const BIG_GROUP_SIZE = 520;
/** Раздел устаревшей группы контекста 602 — вход теста «Перенести их» (спека §2.6). */
export const STALE_CHAPTER_ITEM_ID = 8802;
/** Контекст с ДВУМЯ группами — своей рабочей и «без раздела» (спека §2.5, §2.8 п. 2). */
export const MIXED_GROUPS_CONTEXT_ID = 609;
export const MIXED_GROUPS_CHAPTER_ITEM_ID = 8809;
/**
 * Контекст с ДВУМЯ разделами РАЗНЫХ смет, чей путь-текст СОВПАДАЕТ (редакция
 * 3, «сверка с макетом» 27.09.2026) — обязаны слиться в ОДНУ группу
 * `member_paths`/`stale_groups` с суммой счётчиков и `chapter_item_ids` из
 * ОБОИХ разделов, не в две строки с одинаковым текстом.
 */
export const SAME_PATH_CONTEXT_ID = 610;
export const SAME_PATH_CHAPTER_A = 8901;
export const SAME_PATH_CHAPTER_B = 8902;
/** Целевая статья устаревшей группы слитого пути (обе секции метят в неё же). */
export const SAME_PATH_TARGET_CATEGORY_ID = 91;
/**
 * Контекст с ЧЕТЫРЬМЯ группами: три делят последние ДВА звена пути
 * («Лифтовой холл МОП жилья / Потолок»), различаясь ТРЕТЬИМ звеном сверху
 * («Корпус 1/2/3»), и одна с уникальным двузвенным суффиксом («Кухня /
 * Пол») — замер на стенде 27.09.2026: фиксированные «последние два звена»
 * показывали ОДИНАКОВЫЙ текст у первых трёх.
 */
export const SUFFIX_LABELS_CONTEXT_ID = 611;
export const SUFFIX_CHAPTER_A = 8911;
export const SUFFIX_CHAPTER_B = 8912;
export const SUFFIX_CHAPTER_C = 8913;
export const SUFFIX_CHAPTER_D = 8914;
/**
 * Контекст с ДВУМЯ группами, чей уникальный суффикс несёт длинное
 * различающее звено (название секции) — подпись обязана усекаться СЛЕВА
 * браузером (`dir="rtl"` + `<bdi dir="ltr">`, `ContextCard.tsx`), сохраняя
 * хвост (последний сегмент пути) видимым, плюс третья группа с коротким
 * уникальным суффиксом — контроль «разметка та же для короткой подписи».
 */
export const LONG_LABEL_CONTEXT_ID = 612;
export const LONG_LABEL_CHAPTER_A = 8931;
export const LONG_LABEL_CHAPTER_B = 8932;
export const LONG_LABEL_CHAPTER_SHORT = 8933;

function isoNow(): string {
  return "2026-09-24T10:00:00Z";
}

// Символ по коду единицы (спека §2.8, уточнение 27.09.2026) — те же
// значения, что несёт `backend/crud/units.py::_SEED`, для мутаций семей,
// набирающих `unit_name` вручную (форма создания принимает код напрямую, без
// похода в `/api/units`).
const UNIT_SYMBOL_BY_CODE: Record<string, string> = {
  M2: "м²", M3: "м³", M: "м", PCS: "шт", SET: "компл", TON: "т", MON: "мес",
};

/**
 * 42 черновика — штатное первое состояние после seed (план задачи 7 и
 * задачи 13, «Утверждения»). `id` 1 несёт определение и две привязки (правка
 * единицы и архивирование должны отказать и назвать число); `id` 2 —
 * черновик БЕЗ определения (кнопка активации недоступна). Семьи 43-44 не
 * входят в 42: они не `draft`, и их присутствие в фикстуре доказывает, что
 * счёт «42» на экране — результат ФИЛЬТРА по статусу, а не длины массива.
 */
/**
 * Очередь «Семья из списка» (`backend/crud/semantic_queue.py::SuggestionGroup`):
 * три группы — две пары «семья + полоса» ОДНОЙ семьи («Геотекстиль»: `high` и
 * `mid`) и группа полосы `low`. Уверенность и пояснение — строки, как их отдаёт
 * сервер. Единицы групп — КОДЫ (`M2`), экран переводит их в символы.
 */
function suggestionRowFixture(
  id: number,
  title: string,
  confidence: string,
  reason: string,
  extra: Partial<SuggestionGroup["rows"][number]> = {}
): SuggestionGroup["rows"][number] {
  return {
    suggestion_id: id,
    context_id: 3000 + id,
    title,
    unit_code: "M2",
    article: "12.1 Благоустройство",
    path: ["Благоустройство", "Земляные работы", "Мульчирование"],
    confidence,
    reason,
    multi_owner: false,
    previously_rejected: null,
    semantic_kind: "WORK",
    answer_state: "current",
    pinned_at: null,
    banned_at: null,
    ...extra,
  };
}

function initialSuggestionGroups(): SuggestionGroup[] {
  return [
    {
      family_id: 501,
      family_title: "Геотекстиль",
      unit_code: "M2",
      band: "high",
      total: 3,
      rows: [
        suggestionRowFixture(1, "Геотекстиль «Дорнит-200»", "0.98", "Геотекстиль с плотностью в м² — ровно семья «Геотекстиль».", { multi_owner: true }),
        suggestionRowFixture(2, "Геотекстиль иглопробивной ТЕХНОНИКОЛЬ 400 г/м²", "0.97", "Геотекстиль в составе пирога; строка описывает только его.", {
          previously_rejected: { family_id: 501, family_title: "Геотекстиль", decided_at: "2026-09-20T10:00:00+00:00" },
        }),
        suggestionRowFixture(3, "Геомембрана ПВД 1,5 мм", "0.91", "Рулонный материал в м², ближе всего к геотекстилю."),
      ],
    },
    {
      family_id: 501,
      family_title: "Геотекстиль",
      unit_code: "M2",
      band: "mid",
      total: 1,
      rows: [suggestionRowFixture(4, "Полотно нетканое дорожное", "0.80", "Нетканое полотно, но назначение не названо.")],
    },
    {
      family_id: 43,
      family_title: "Кровельные работы",
      unit_code: "M3",
      band: "low",
      total: 2,
      rows: [
        suggestionRowFixture(5, "Шпатлёвка в 2 слоя", "0.55", "Шпатлёвка — подготовительный слой.", { unit_code: "M3", multi_owner: true }),
        suggestionRowFixture(6, "Обои с рисунком", "0.60", "Отделка по площади.", { unit_code: "M3" }),
      ],
    },
  ];
}

/**
 * Очередь «Смена семьи» (`crud/semantic_queue.py::ChangeGroup`): контексты уже с
 * семьёй, которым предложена другая. Две группы: «Кровельные работы → Геотекстиль» (полоса
 * `high`, две строки) и «Геотекстиль → Кровельные работы» (полоса `low`, одна). `suggestion_id` —
 * с 21, чтобы не пересекаться с очередью «Семья из списка».
 */
function initialChangeGroups(): ChangeGroup[] {
  return [
    {
      from_family_id: 43,
      from_family_title: "Кровельные работы",
      family_id: 501,
      family_title: "Геотекстиль",
      unit_code: "M2",
      band: "high",
      total: 2,
      rows: [
        suggestionRowFixture(21, "Геотекстиль «Дорнит-300»", "0.96", "Нетканое полотно в м², семья «Геотекстиль» подходит лучше."),
        suggestionRowFixture(22, "Геотекстиль «Тайпар»", "0.93", "Геотекстиль для дренажа, семья «Геотекстиль»."),
      ],
    },
    {
      from_family_id: 501,
      from_family_title: "Геотекстиль",
      family_id: 43,
      family_title: "Кровельные работы",
      unit_code: "M2",
      band: "low",
      total: 1,
      rows: [suggestionRowFixture(23, "Плёнка кровельная", "0.52", "Кровельная плёнка, возможно, относится к кровельным работам.")],
    },
  ];
}

function newRowFixture(id: number, title: string, extra: Partial<NewRow> = {}): NewRow {
  return {
    suggestion_id: id,
    context_id: 4000 + id,
    title,
    unit_code: "M2",
    article: "3.5 Гидроизоляция",
    path: ["Подземная часть", "Деформационные швы"],
    new_family_name: "Гидрошпонки",
    is_system: false,
    confidence: "0.87",
    reason: "Такой работы в списке нет.",
    multi_owner: false,
    answer_state: "current",
    pinned_at: null,
    banned_at: null,
    ...extra,
  };
}

/**
 * Очередь «Новая» (`crud/semantic_queue.py::NewRow`): ответ с именем, ответ
 * «СИСТЕМА» и строка единицы без активных семей (`suggestion_id: null`).
 */
function initialNewRows(): NewRow[] {
  return [
    newRowFixture(11, "Гидрошпонка ТЕХНОНИКОЛЬ Фундамент ТПС-В-140-1"),
    newRowFixture(12, "Шпатлёвка стен в 2 слоя", {
      new_family_name: "Шпатлёвка стен",
      confidence: "0.78",
      article: null,
      path: ["Отделка квартир", "Стены"],
    }),
    newRowFixture(13, "Система дымоудаления ДУ-1", {
      unit_code: "COMPL",
      // Сервер выставляет is_system по сохранённому имени (`is_system_name`):
      // у ответа «СИСТЕМА» имя не пустое, а именно «СИСТЕМА».
      new_family_name: "СИСТЕМА",
      is_system: true,
      confidence: "0.93",
    }),
    newRowFixture(0, "Аренда бытового городка", {
      suggestion_id: null,
      unit_code: "MON",
      new_family_name: null,
      confidence: null,
      reason: null,
      article: null,
      path: ["Временные здания и сооружения"],
    }),
  ];
}

function jobFixture(id: number, title: string, extra: Partial<JobRow> = {}): JobRow {
  return {
    job_id: id,
    kind: "family_suggestion",
    context_id: 6000 + id,
    names_count: null,
    title,
    unit_id: 5,
    unit_code: "M2",
    article: null,
    path: [],
    status: "error",
    last_error_class: "http_429",
    error_text: "HTTP 429: Too Many Requests",
    retry_generation: 0,
    attempts_in_generation: 5,
    matches: null,
    updated_at: "2026-09-28T10:00:00+00:00",
    ...extra,
  };
}

function initialErrorJobs(): JobRow[] {
  return [
    jobFixture(21, "Облицовка керамогранитом цоколя"),
    jobFixture(22, "Столбик оградительный индивидуальное изготовление", {
      unit_id: 7,
      unit_code: "PCS",
      last_error_class: "schema_error",
      error_text: "Ответ не разобран по схеме",
      retry_generation: 1,
      attempts_in_generation: 1,
    }),
  ];
}

/**
 * Задержанные проверкой: два задания со словом словаря в строке контекста
 * (у второго совпадение ещё и в строке семьи — оно остаётся отдельной строкой)
 * и три задания единицы м² с одним совпадением в строке семьи 501 — их несёт
 * группа единицы.
 */
function initialHoldJobs(): JobRow[] {
  const inContext: PrivacyMatch[] = [{ text: "ромашка", kind: "contractor", where: "context" }];
  const mixed: PrivacyMatch[] = [
    { text: "жк северный", kind: "object", where: "context" },
    { text: "жк северный", kind: "object", where: "family:501" },
  ];
  const inFamily: PrivacyMatch[] = [{ text: "жк северный", kind: "object", where: "family:501" }];
  return [
    jobFixture(31, "Монтаж вентиляции ООО «Ромашка» корпус 2", {
      status: "privacy_hold",
      matches: inContext,
      last_error_class: null,
      error_text: null,
    }),
    jobFixture(32, "Облицовка стен ЖК Северный, секция 3", {
      status: "privacy_hold",
      matches: mixed,
      last_error_class: null,
      error_text: null,
    }),
    ...[33, 34, 35].map((id) =>
      jobFixture(id, `Устройство покрытия, вариант ${id}`, {
        status: "privacy_hold",
        matches: inFamily,
        last_error_class: null,
        error_text: null,
      })
    ),
  ];
}

function initialUnitHoldGroups(): UnitHoldGroup[] {
  return [
    {
      unit_id: 5,
      unit_code: "M2",
      place: "family",
      family_id: 501,
      family_title: "Геотекстиль",
      matches: [{ text: "жк северный", kind: "object", where: "family:501" }],
      jobs_count: 3,
    },
  ];
}

function initialWaveRollbackPreview(): WaveRollbackPreview {
  return { undone: 19, locked_human: 1, locked_later_ai: 0, locked_state_changed: 0, preview_hash: "rollback-hash-1" };
}

function initialQueueStatus(): QueueStatus {
  return {
    spent_24h_usd: "4.2",
    daily_budget_usd: "30",
    claim_paused: null,
    budget_pause: null,
    held_batches: [],
    waves: [],
    revision_units: [],
    config_stale: null,
    catalog_to_review: 1384,
    catalog_position: 210,
    contexts_with_variant: 37,
    contexts_pending: 5,
    families_without_schema: 12,
    zones_disputed: 2,
    releasable_open: 3,
  };
}

function initialWorkFamilies(): WorkFamily[] {
  const drafts: WorkFamily[] = Array.from({ length: 42 }, (_, i) => {
    const id = i + 1;
    const linked = id === 1;
    const hasDefinition = id === 1;
    return {
      id,
      title: id === 2 ? "Устройство покрытий полов" : `Семья работ №${id}`,
      // id 5 — «Кв. метр» справочника `/api/units` (`src/test/handlers.ts`
      // ниже): фильтр по единице (P2) должен опираться на РЕАЛЬНЫЙ каталог
      // единиц, а не на произвольное число, которого там нет.
      unit_id: 5,
      unit_code: "M2",
      unit_symbol: "м²",
      definition: hasDefinition
        ? "Оштукатуривание стен и потолков цементно-песчаным раствором."
        : null,
      status: "draft",
      seed_key: `seed-${id}`,
      created_by: null,
      created_at: isoNow(),
      updated_at: isoNow(),
      activated_by: null,
      activated_at: null,
      archived_at: null,
      context_count: linked ? 2 : 0,
      // Семья 1 размечена: путь «дописать определение → активировать» проходит на ней.
      family_category_id: linked ? WORK_CATEGORY_ID : null,
      family_category_title: linked ? "Работа" : null,
      unit_busy_jobs: 0,
      zone_required: false,
      zone_required_changed_at: null,
      zone_required_changed_by: null,
    };
  });
  const active: WorkFamily = {
    id: 43,
    title: "Кровельные работы",
    // Другая единица (id 3, «Куб. метр») — фильтр по единице (P2) обязан
    // РАЗЛИЧАТЬ семьи, а не только принимать значение.
    unit_id: 3,
    unit_code: "M3",
    unit_symbol: "м³",
    definition: "Устройство кровельного покрытия.",
    status: "active",
    seed_key: null,
    created_by: 1,
    created_at: isoNow(),
    updated_at: isoNow(),
    activated_by: 1,
    activated_at: isoNow(),
    archived_at: null,
    context_count: 0,
    family_category_id: WORK_CATEGORY_ID,
    family_category_title: "Работа",
    unit_busy_jobs: 0,
    zone_required: false,
    zone_required_changed_at: null,
    zone_required_changed_by: null,
  };
  const archived: WorkFamily = {
    id: 44,
    title: "Демонтажные работы (снята)",
    unit_id: 5,
    unit_code: "M2",
    unit_symbol: "м²",
    definition: "Демонтаж конструкций.",
    status: "archived",
    seed_key: null,
    created_by: 1,
    created_at: isoNow(),
    updated_at: isoNow(),
    activated_by: 1,
    activated_at: isoNow(),
    archived_at: isoNow(),
    context_count: 0,
    family_category_id: null,
    family_category_title: null,
    unit_busy_jobs: 0,
    zone_required: false,
    zone_required_changed_at: null,
    zone_required_changed_by: null,
  };
  return [...drafts, active, archived];
}

/** Id стартовой категории «Работа» справочника. */
const WORK_CATEGORY_ID = 1;

/** Справочник категорий: три стартовых и одна заведённая человеком; `family_count` считает обработчик по семьям. */
function initialFamilyCategories(): Array<Omit<FamilyCategory, "family_count">> {
  return [
    {
      id: WORK_CATEGORY_ID,
      title: "Работа",
      definition: "Строительно-монтажная работа или материал с объёмом в своей единице.",
      seed_key: "work",
    },
    {
      id: 2,
      title: "Инженерная система",
      definition: "Инженерная система здания или её часть, оцениваемая комплектом.",
      seed_key: "engineering_system",
    },
    {
      id: 3,
      title: "Затраты и услуги",
      definition: "Не работа на объекте, а обеспечение и сопровождение: гарантии, страхование, коммунальные расходы.",
      seed_key: "costs_services",
    },
    {
      id: 4,
      title: "Проектирование",
      definition: "Проектные и изыскательские работы.",
      seed_key: null,
    },
  ];
}

function familyCategoryRows(): FamilyCategory[] {
  return handlerState.familyCategories.map((category) => ({
    ...category,
    family_count: handlerState.workFamilies.filter((f) => f.family_category_id === category.id).length,
  }));
}

/**
 * Девять контекстов, по одному на состояние, которое проверяют тесты экрана:
 * обычный, устаревшее членство (со `stale_groups`, §2.6), конфликт решений,
 * `insufficient_description` без семьи, пустой (без членств), архивный
 * (доказывает отсутствие действия восстановления), сохранённая роль
 * `LOCATION_ONLY` (§2.5, §2.8 п. 2), группа членств больше страницы (галочка
 * группы, §2.8 п. 3), контекст с ДВУМЯ группами — рабочей и «без раздела».
 */
function initialSemanticContexts(): SemanticContextFixture[] {
  const base = {
    is_default: false,
    unit_id: 11,
    unit_code: "м2",
    unit_symbol: "м²",
    work_category_id: 77,
    work_category_code: "05.02.03",
    work_category_title: "Оштукатуривание цементно-песчаным раствором",
    work_category_source: "file",
    // Путь — родители СВЕРХУ ВНИЗ, без самой статьи (спека §2.4): корень
    // "05" и раздел "05.02", статья третьего уровня — поля выше.
    work_category_path: [
      { code: "05", title: "Отделочные работы" },
      { code: "05.02", title: "Штукатурные работы" },
    ] as WorkCategoryPathEntry[],
    place_dictionary_version: 1,
    events: [] as SemanticEventEntry[],
  };
  const event = (id: number, type: string): SemanticEventEntry => ({
    id,
    event_type: type,
    payload: {},
    actor_id: 1,
    created_at: isoNow(),
  });
  /**
   * Членство поштучно — по умолчанию `CURRENT`, без конфликта и без
   * раздела; переопределения задают `STALE`/`conflict_at`/`chapterItemId`/
   * `staleTarget` там, где тест этого требует. Каждая фикстура-контекст сама
   * решает, какие членства ей нести, — список НЕ вычисляется из
   * `hasStaleMembers`/`hasConflictingMembers` (те остаются флагами ТОЛЬКО
   * для фильтра очереди, как и на бэкенде), а `member_paths`/`stale_groups`
   * строятся ИЗ него {@link buildMemberPaths}/{@link buildStaleGroups} — не
   * дублируются вручную.
   */
  const member = (
    positionItemId: number,
    jobTitle: string,
    overrides: Partial<Omit<SemanticMemberFixture, "position_item_id" | "job_title">> = {}
  ): SemanticMemberFixture => ({
    position_item_id: positionItemId,
    job_title: jobTitle,
    estimate_id: 5001,
    membership_state: "CURRENT",
    conflict_at: null,
    conflict_from_context_id: null,
    routed_by: "default",
    chapterItemId: null,
    ...overrides,
  });

  // Раздел контекста 601 — один общий рабочий раздел на все членства
  // фикстуры (спека §2.5: «сгруппированные по тексту пути ближайшего раздела сметы»).
  // Три членства (не четыре) — эту же фикстуру несут ещё
  // `ContextsTab.test.tsx`/`FamiliesPage.test.tsx`, где число закреплено;
  // сценарий «без раздела» проверяется отдельной фикстурой (`mixedGroups`).
  const ORDINARY_CHAPTER = 8801;
  const ordinaryChapterPaths = {
    [ORDINARY_CHAPTER]: ["8 Отделочные работы (паркинг, надземная часть МОП)", "8.2 Отделка надземной части"],
  };
  const ordinaryMembers = [
    member(71001, "Штукатурка стен, ось А-Б", { chapterItemId: ORDINARY_CHAPTER }),
    member(71002, "Штукатурка стен, ось Б-В", { chapterItemId: ORDINARY_CHAPTER }),
    member(71003, "Штукатурка стен, ось В-Г", { chapterItemId: ORDINARY_CHAPTER }),
  ];
  const ordinary: SemanticContextFixture = {
    ...base,
    id: 601,
    bucket_id: 701,
    archived_at: null,
    catalog_position_id: 8001,
    standard_job_title: "Штукатурка стен цементно-песчаным раствором",
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: 1,
    family_title: "Семья работ №1",
    family_source: "manual",
    family_by: 1,
    family_at: isoNow(),
    member_count: 3,
    representative_work_title: null,
    bucket_contexts: [
      { id: 601, is_default: true, archived_at: null, member_count: 3 },
      { id: 750, is_default: false, archived_at: null, member_count: 1 },
    ],
    members: ordinaryMembers,
    member_paths: buildMemberPaths(ordinaryMembers, ordinaryChapterPaths),
    stale_groups: buildStaleGroups(ordinaryMembers, ordinaryChapterPaths),
    events: [event(1, "context_created")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  // Целевая статья устаревшей группы — 88/«07.01 Электромонтажные работы»,
  // ТА ЖЕ, что несёт `transfer-proposal` STALE_POSITION_ITEM_ID
  // (`effective_category_id: 88` ниже, в обработчике маршрута) — перенос
  // ПО ГРУППЕ (§2.6) и перенос ПО СТРОКЕ (фича 1) целятся в одну статью,
  // как и на бэкенде (обе операции читают одну и ту же эффективную статью).
  const staleChapterPaths = {
    [STALE_CHAPTER_ITEM_ID]: ["8 Отделочные работы (паркинг, надземная часть МОП)", "8.2 Отделка полов"],
  };
  const staleMembers = [
    member(STALE_POSITION_ITEM_ID, "Устройство покрытий полов, ось 1", {
      membership_state: "STALE",
      chapterItemId: STALE_CHAPTER_ITEM_ID,
      staleTarget: { category_id: 88, code: "07.01", title: "Электромонтажные работы" },
    }),
    member(CURRENT_POSITION_ITEM_ID, "Устройство покрытий полов, ось 2", {
      chapterItemId: STALE_CHAPTER_ITEM_ID,
    }),
  ];
  const stale: SemanticContextFixture = {
    ...base,
    id: 602,
    bucket_id: 702,
    archived_at: null,
    catalog_position_id: 8002,
    standard_job_title: "Устройство покрытий полов из линолеума",
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: 2,
    representative_work_title: null,
    bucket_contexts: [{ id: 602, is_default: true, archived_at: null, member_count: 2 }],
    members: staleMembers,
    member_paths: buildMemberPaths(staleMembers, staleChapterPaths),
    stale_groups: buildStaleGroups(staleMembers, staleChapterPaths),
    events: [event(2, "context_created"), event(3, "members_marked_stale")],
    hasStaleMembers: true,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  const CONFLICT_CHAPTER = 8803;
  const conflictChapterPaths = {
    [CONFLICT_CHAPTER]: ["8 Отделочные работы (паркинг, надземная часть МОП)", "8.2 Отделка потолков"],
  };
  const conflictedMembers = [
    member(CONFLICT_POSITION_ITEM_IDS[0], "Отделка потолков, ось 1", {
      chapterItemId: CONFLICT_CHAPTER,
      conflict_at: isoNow(),
      conflict_from_context_id: 601,
      routed_by: "manual",
    }),
    member(CONFLICT_POSITION_ITEM_IDS[1], "Отделка потолков, ось 2", {
      chapterItemId: CONFLICT_CHAPTER,
      conflict_at: isoNow(),
      conflict_from_context_id: 601,
      routed_by: "manual",
    }),
    // Устаревшее И конфликтное разом (override категории задел членство,
    // уже отмеченное слиянием в Review) — экран обязан показать ДВА
    // конфликтных действия и НИ ОДНОГО действия переноса устаревшего. Без
    // `staleTarget` — эта фикстура строку внимания устаревших не проверяет
    // (проверяет её контекст 602), только конфликтную.
    member(STALE_AND_CONFLICT_POSITION_ITEM_ID, "Отделка потолков, ось 3", {
      chapterItemId: CONFLICT_CHAPTER,
      membership_state: "STALE",
      conflict_at: isoNow(),
      conflict_from_context_id: 601,
      routed_by: "manual",
    }),
  ];
  const conflicted: SemanticContextFixture = {
    ...base,
    id: 603,
    bucket_id: 703,
    archived_at: null,
    catalog_position_id: 8003,
    // Единственная фикстура с ручным разносом статьи (спека §2.3, §2.5:
    // «„ручной разнос“, если источник статьи `manual`») — остальные несут
    // `work_category_source: "file"` из `base`, доказывая, что подпись не
    // печатается там, где источник не ручной.
    work_category_source: "manual",
    standard_job_title: "Отделка потолков водоэмульсионным составом",
    semantic_kind: "WORK",
    semantic_kind_source: "manual",
    semantic_kind_by: 1,
    semantic_kind_at: isoNow(),
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "CONFIRMED",
    work_family_id: 1,
    family_title: "Семья работ №1",
    family_source: "manual",
    family_by: 1,
    family_at: isoNow(),
    member_count: 3,
    representative_work_title: null,
    bucket_contexts: [
      { id: 603, is_default: true, archived_at: null, member_count: 3 },
      { id: 760, is_default: false, archived_at: null, member_count: 0 },
    ],
    members: conflictedMembers,
    member_paths: buildMemberPaths(conflictedMembers, conflictChapterPaths),
    stale_groups: buildStaleGroups(conflictedMembers, conflictChapterPaths),
    events: [event(4, "context_created"), event(5, "context_merged")],
    // Членство `STALE_AND_CONFLICT_POSITION_ITEM_ID` выше — настоящее
    // `membership_state: "STALE"` этого контекста; бэкенд (`_stale_exists`,
    // `crud/semantic.py`) считает ЛЮБОЕ `STALE`-членство, независимо от
    // конфликта, и отдал бы `true` (MINOR-2, ревью Fable 27.09.2026:
    // `hasStaleMembers: false` здесь противоречило бы бэкенду).
    hasStaleMembers: true,
    hasConflictingMembers: true,
    hasNoMembers: false,
  };

  const INSUFFICIENT_CHAPTER = 8804;
  const insufficientChapterPaths = {
    [INSUFFICIENT_CHAPTER]: ["7 Инженерные сети", "7.1 Электроснабжение"],
  };
  const insufficientMembers = [
    member(74001, "Светильники, секция 1", { chapterItemId: INSUFFICIENT_CHAPTER }),
    member(74002, "Светильники, секция 2", { chapterItemId: INSUFFICIENT_CHAPTER }),
    member(74003, "Светильники, секция 3", { chapterItemId: INSUFFICIENT_CHAPTER }),
    member(74004, "Светильники, секция 4", { chapterItemId: INSUFFICIENT_CHAPTER }),
  ];
  const insufficientDescription: SemanticContextFixture = {
    ...base,
    id: 604,
    bucket_id: 704,
    archived_at: null,
    catalog_position_id: 8004,
    standard_job_title: "Светильники",
    // Другая статья, чем у остальных пяти фикстур (77/«Отделочные работы»):
    // фильтр по статье (P2) обязан РАЗЛИЧАТЬ контексты, а не только принимать значение.
    work_category_id: 88,
    work_category_code: "07.01",
    work_category_title: "Электромонтажные работы",
    // Один уровень предков (не два, как у `base`) — путь классификатора
    // разной глубины у разных строк одной выдачи (спека §2.8, DoD 8).
    work_category_path: [{ code: "07", title: "Инженерные сети" }],
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "GENERIC_WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: "insufficient_description",
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: 4,
    representative_work_title: null,
    bucket_contexts: [{ id: 604, is_default: true, archived_at: null, member_count: 4 }],
    members: insufficientMembers,
    member_paths: buildMemberPaths(insufficientMembers, insufficientChapterPaths),
    stale_groups: buildStaleGroups(insufficientMembers, insufficientChapterPaths),
    events: [event(6, "context_created")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  const empty: SemanticContextFixture = {
    ...base,
    id: 605,
    bucket_id: 705,
    archived_at: null,
    catalog_position_id: 8005,
    standard_job_title: "Разборка временных перегородок",
    semantic_kind: "SYSTEM",
    semantic_kind_source: "manual",
    semantic_kind_by: 1,
    semantic_kind_at: isoNow(),
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "CONFIRMED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: 0,
    representative_work_title: null,
    bucket_contexts: [{ id: 605, is_default: false, archived_at: null, member_count: 0 }],
    members: [],
    member_paths: [],
    stale_groups: [],
    events: [event(7, "context_created"), event(8, "members_moved")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: true,
  };

  const archivedContext: SemanticContextFixture = {
    ...base,
    id: 606,
    bucket_id: 706,
    archived_at: isoNow(),
    catalog_position_id: 8006,
    standard_job_title: "Гидроизоляция фундамента (снят)",
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: 0,
    representative_work_title: null,
    bucket_contexts: [{ id: 606, is_default: false, archived_at: isoNow(), member_count: 0 }],
    members: [],
    member_paths: [],
    stale_groups: [],
    events: [event(9, "context_created"), event(10, "context_archived")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: true,
  };

  // Контекст сохранённой роли `LOCATION_ONLY` (спека §2.5, §2.8 п. 2) —
  // единственная фикстура с непустым `representative_work_title`; путь
  // раздела представителя не участвует в `member_paths`/`stale_groups`
  // отдельно (один член — одна группа), но название рабочего раздела то же,
  // что несла бы `nearest_working_chapter` бэкенда.
  const LOCATION_ONLY_CHAPTER = 8807;
  const locationOnlyChapterPaths = {
    [LOCATION_ONLY_CHAPTER]: ["6 Перегородки", "6.3 Перегородки из ГКЛ"],
  };
  const locationOnlyMembers = [
    member(76001, "Перегородки, ось 5-6", { chapterItemId: LOCATION_ONLY_CHAPTER }),
  ];
  const locationOnly: SemanticContextFixture = {
    ...base,
    id: LOCATION_ONLY_CONTEXT_ID,
    bucket_id: 707,
    archived_at: null,
    catalog_position_id: 8007,
    standard_job_title: "Устройство перегородок (по месту)",
    work_category_id: 77,
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "LOCATION_ONLY",
    name_role_source: "manual",
    name_role_by: 1,
    name_role_at: isoNow(),
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: 1,
    representative_work_title: "Устройство перегородок из ГКЛ",
    bucket_contexts: [{ id: LOCATION_ONLY_CONTEXT_ID, is_default: true, archived_at: null, member_count: 1 }],
    members: locationOnlyMembers,
    member_paths: buildMemberPaths(locationOnlyMembers, locationOnlyChapterPaths),
    stale_groups: buildStaleGroups(locationOnlyMembers, locationOnlyChapterPaths),
    events: [event(11, "context_created"), event(12, "name_role_set")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  // Контекст с ОДНОЙ группой членств больше страницы (галочка группы
  // обязана взять ВСЕ 520 id `groupMemberIds`, а не только загруженные 20,
  // спека §2.5, §2.8 п. 3).
  const bigGroupChapterPaths = {
    [BIG_GROUP_CHAPTER_ITEM_ID]: ["9 Инженерные системы", "9.4 Вентиляция"],
  };
  const bigGroupMembers = Array.from({ length: BIG_GROUP_SIZE }, (_, i) =>
    member(80001 + i, `Вентканал, узел ${i + 1}`, { chapterItemId: BIG_GROUP_CHAPTER_ITEM_ID })
  );
  const bigGroup: SemanticContextFixture = {
    ...base,
    id: BIG_GROUP_CONTEXT_ID,
    bucket_id: 708,
    archived_at: null,
    catalog_position_id: 8008,
    standard_job_title: "Устройство вентиляционных каналов",
    work_category_id: 77,
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: BIG_GROUP_SIZE,
    representative_work_title: null,
    bucket_contexts: [
      { id: BIG_GROUP_CONTEXT_ID, is_default: true, archived_at: null, member_count: BIG_GROUP_SIZE },
    ],
    members: bigGroupMembers,
    member_paths: buildMemberPaths(bigGroupMembers, bigGroupChapterPaths),
    stale_groups: buildStaleGroups(bigGroupMembers, bigGroupChapterPaths),
    events: [event(13, "context_created")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  // Контекст с ДВУМЯ группами членств — своей рабочей (2 позиции) и «без
  // раздела» (1 позиция, `chapterItemId: null`, схемой допустимо) — группа
  // «без раздела» НАРОЧНО МЕНЬШЕ и всё равно обязана идти последней (спека
  // §2.5, §2.8 п. 2: «группа `null` — всегда последней», а не «когда она
  // самая маленькая»).
  const mixedGroupsChapterPaths = {
    [MIXED_GROUPS_CHAPTER_ITEM_ID]: ["8 Отделочные работы (паркинг, надземная часть МОП)", "8.3 Полы по грунту"],
  };
  const mixedGroupsMembers = [
    member(78001, "Стяжка пола, ось А-Б", { chapterItemId: MIXED_GROUPS_CHAPTER_ITEM_ID }),
    member(78002, "Стяжка пола, ось Б-В", { chapterItemId: MIXED_GROUPS_CHAPTER_ITEM_ID }),
    member(78003, "Стяжка пола, вне структуры", { chapterItemId: null }),
  ];
  const mixedGroups: SemanticContextFixture = {
    ...base,
    id: MIXED_GROUPS_CONTEXT_ID,
    bucket_id: 709,
    archived_at: null,
    catalog_position_id: 8009,
    standard_job_title: "Устройство стяжки пола",
    work_category_id: 77,
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: 3,
    representative_work_title: null,
    bucket_contexts: [{ id: MIXED_GROUPS_CONTEXT_ID, is_default: true, archived_at: null, member_count: 3 }],
    members: mixedGroupsMembers,
    member_paths: buildMemberPaths(mixedGroupsMembers, mixedGroupsChapterPaths),
    stale_groups: buildStaleGroups(mixedGroupsMembers, mixedGroupsChapterPaths),
    events: [event(14, "context_created")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  // Контекст с ДВУМЯ разделами РАЗНЫХ смет, чей путь-текст СОВПАДАЕТ
  // (редакция 3): 2 членства под разделом A, 3 под разделом B — обязаны
  // слиться в ОДНУ группу `member_paths` с `member_count: 5` и
  // `chapter_item_ids: [SAME_PATH_CHAPTER_A, SAME_PATH_CHAPTER_B]`. По
  // одному устаревшему переносимому членству под КАЖДЫМ разделом, с ОДНОЙ и
  // той же целевой статьёй — тот же слитый ключ обязан дать ОДНУ запись
  // `stale_groups` с `count: 2` и разделами обоих.
  const samePathText = [
    "8 Отделочные работы (паркинг, надземная часть МОП)",
    "8.2 Отделка надземной части",
    "8.2.3 Лифтовые холлы и коридоры",
  ];
  const samePathChapterPaths = {
    [SAME_PATH_CHAPTER_A]: samePathText,
    [SAME_PATH_CHAPTER_B]: samePathText,
  };
  const samePathStaleTarget = {
    category_id: SAME_PATH_TARGET_CATEGORY_ID,
    code: "09.01",
    title: "Тестовая статья слияния путей",
  };
  const samePathMembers = [
    member(79001, "Плитка, корпус 1", { chapterItemId: SAME_PATH_CHAPTER_A }),
    member(79002, "Плитка, корпус 1, ось 2", {
      chapterItemId: SAME_PATH_CHAPTER_A,
      membership_state: "STALE",
      staleTarget: samePathStaleTarget,
    }),
    member(79003, "Плитка, корпус 2", { chapterItemId: SAME_PATH_CHAPTER_B }),
    member(79004, "Плитка, корпус 2, ось 2", {
      chapterItemId: SAME_PATH_CHAPTER_B,
      membership_state: "STALE",
      staleTarget: samePathStaleTarget,
    }),
    member(79005, "Плитка, корпус 2, ось 3", { chapterItemId: SAME_PATH_CHAPTER_B }),
  ];
  const samePath: SemanticContextFixture = {
    ...base,
    id: SAME_PATH_CONTEXT_ID,
    bucket_id: 710,
    archived_at: null,
    catalog_position_id: 8010,
    standard_job_title: "Облицовка плиткой",
    work_category_id: 77,
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: samePathMembers.length,
    representative_work_title: null,
    bucket_contexts: [{ id: SAME_PATH_CONTEXT_ID, is_default: true, archived_at: null, member_count: samePathMembers.length }],
    members: samePathMembers,
    member_paths: buildMemberPaths(samePathMembers, samePathChapterPaths),
    stale_groups: buildStaleGroups(samePathMembers, samePathChapterPaths),
    events: [event(15, "context_created")],
    hasStaleMembers: true,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  // Контекст с четырьмя группами для проверки уникального суффикса подписи
  // (см. докстроку `SUFFIX_LABELS_CONTEXT_ID`): по одному членству под
  // каждым из четырёх разделов, пути различной глубины.
  const suffixChapterPaths = {
    [SUFFIX_CHAPTER_A]: ["Корпус 1", "Лифтовой холл МОП жилья", "Потолок"],
    [SUFFIX_CHAPTER_B]: ["Корпус 2", "Лифтовой холл МОП жилья", "Потолок"],
    [SUFFIX_CHAPTER_C]: ["Корпус 3", "Лифтовой холл МОП жилья", "Потолок"],
    [SUFFIX_CHAPTER_D]: ["Кухня", "Пол"],
  };
  const suffixMembers = [
    member(79101, "Плитка, корпус 1", { chapterItemId: SUFFIX_CHAPTER_A }),
    member(79102, "Плитка, корпус 2", { chapterItemId: SUFFIX_CHAPTER_B }),
    member(79103, "Плитка, корпус 3", { chapterItemId: SUFFIX_CHAPTER_C }),
    member(79104, "Плитка, кухня", { chapterItemId: SUFFIX_CHAPTER_D }),
  ];
  const suffixLabels: SemanticContextFixture = {
    ...base,
    id: SUFFIX_LABELS_CONTEXT_ID,
    bucket_id: 711,
    archived_at: null,
    catalog_position_id: 8011,
    standard_job_title: "Облицовка плиткой (проверка подписи пути)",
    work_category_id: 77,
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: suffixMembers.length,
    representative_work_title: null,
    bucket_contexts: [{ id: SUFFIX_LABELS_CONTEXT_ID, is_default: true, archived_at: null, member_count: suffixMembers.length }],
    members: suffixMembers,
    member_paths: buildMemberPaths(suffixMembers, suffixChapterPaths),
    stale_groups: buildStaleGroups(suffixMembers, suffixChapterPaths),
    events: [event(16, "context_created")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  // Контекст с длинным уникальным суффиксом (см. докстроку
  // `LONG_LABEL_CONTEXT_ID`) — различающее звено само по себе длиннее
  // лимита подписи, поэтому итоговая подпись («звено / Лифтовой холл МОП
  // жилья / Потолок») обязана обрезаться СЛЕВА, а не справа.
  const longLabelChapterPaths = {
    [LONG_LABEL_CHAPTER_A]: [
      "Секция общественных пространств входной группы жилого дома, корпус 1",
      "Лифтовой холл МОП жилья",
      "Потолок",
    ],
    [LONG_LABEL_CHAPTER_B]: [
      "Секция общественных пространств входной группы жилого дома, корпус 2",
      "Лифтовой холл МОП жилья",
      "Потолок",
    ],
    [LONG_LABEL_CHAPTER_SHORT]: ["Кухня", "Пол"],
  };
  const longLabelMembers = [
    member(79201, "Плитка, корпус 1", { chapterItemId: LONG_LABEL_CHAPTER_A }),
    member(79202, "Плитка, корпус 2", { chapterItemId: LONG_LABEL_CHAPTER_B }),
    member(79203, "Плитка, кухня", { chapterItemId: LONG_LABEL_CHAPTER_SHORT }),
  ];
  const longLabel: SemanticContextFixture = {
    ...base,
    id: LONG_LABEL_CONTEXT_ID,
    bucket_id: 712,
    archived_at: null,
    catalog_position_id: 8012,
    standard_job_title: "Облицовка плиткой (проверка обрезки длинной подписи)",
    work_category_id: 77,
    semantic_kind: "WORK",
    semantic_kind_source: "rule",
    semantic_kind_by: null,
    semantic_kind_at: null,
    name_role: "WORK",
    name_role_source: "rule",
    name_role_by: null,
    name_role_at: null,
    comparability_reason: null,
    semantic_state: "SUGGESTED",
    work_family_id: null,
    family_title: null,
    family_source: null,
    family_by: null,
    family_at: null,
    member_count: longLabelMembers.length,
    representative_work_title: null,
    bucket_contexts: [{ id: LONG_LABEL_CONTEXT_ID, is_default: true, archived_at: null, member_count: longLabelMembers.length }],
    members: longLabelMembers,
    member_paths: buildMemberPaths(longLabelMembers, longLabelChapterPaths),
    stale_groups: buildStaleGroups(longLabelMembers, longLabelChapterPaths),
    events: [event(17, "context_created")],
    hasStaleMembers: false,
    hasConflictingMembers: false,
    hasNoMembers: false,
  };

  return [
    ordinary,
    stale,
    conflicted,
    insufficientDescription,
    empty,
    archivedContext,
    locationOnly,
    bigGroup,
    mixedGroups,
    samePath,
    suffixLabels,
    longLabel,
  ];
}

/** Проекция фикстуры в форму ответа `GET /v1/semantic/contexts` — ровно поля `ContextRow`, три служебных флага не уходят наружу. */
function toContextRow(fixture: SemanticContextFixture): ContextRow {
  return {
    id: fixture.id,
    bucket_id: fixture.bucket_id,
    is_default: fixture.is_default,
    semantic_kind: fixture.semantic_kind,
    semantic_kind_source: fixture.semantic_kind_source,
    name_role: fixture.name_role,
    name_role_source: fixture.name_role_source,
    semantic_state: fixture.semantic_state,
    comparability_reason: fixture.comparability_reason,
    work_family_id: fixture.work_family_id,
    family_title: fixture.family_title,
    work_category_id: fixture.work_category_id,
    work_category_code: fixture.work_category_code,
    work_category_title: fixture.work_category_title,
    catalog_position_id: fixture.catalog_position_id,
    standard_job_title: fixture.standard_job_title,
    unit_code: fixture.unit_code,
    unit_symbol: fixture.unit_symbol,
    archived_at: fixture.archived_at,
    member_count: fixture.member_count,
    has_stale_members: fixture.hasStaleMembers,
    has_conflicting_members: fixture.hasConflictingMembers,
    work_category_path: fixture.work_category_path,
  };
}

/** Проекция фикстуры в форму ответа `GET /v1/semantic/contexts/:id` — ровно поля `ContextCardData`, три служебных флага не уходят наружу. */
function toContextCard(fixture: SemanticContextFixture): ContextCardData {
  return {
    id: fixture.id,
    bucket_id: fixture.bucket_id,
    is_default: fixture.is_default,
    archived_at: fixture.archived_at,
    catalog_position_id: fixture.catalog_position_id,
    standard_job_title: fixture.standard_job_title,
    unit_id: fixture.unit_id,
    unit_code: fixture.unit_code,
    unit_symbol: fixture.unit_symbol,
    work_category_id: fixture.work_category_id,
    work_category_code: fixture.work_category_code,
    work_category_title: fixture.work_category_title,
    work_category_source: fixture.work_category_source,
    semantic_kind: fixture.semantic_kind,
    semantic_kind_source: fixture.semantic_kind_source,
    semantic_kind_by: fixture.semantic_kind_by,
    semantic_kind_at: fixture.semantic_kind_at,
    name_role: fixture.name_role,
    name_role_source: fixture.name_role_source,
    name_role_by: fixture.name_role_by,
    name_role_at: fixture.name_role_at,
    place_dictionary_version: fixture.place_dictionary_version,
    comparability_reason: fixture.comparability_reason,
    semantic_state: fixture.semantic_state,
    catalog_kind: fixture.catalog_kind ?? "POSITION",
    reopenable:
      fixture.archived_at === null &&
      fixture.semantic_state === "NOT_APPLICABLE" &&
      !["HEADER", "LOT_HEADER", "TRASH"].includes(fixture.catalog_kind ?? "POSITION"),
    work_family_id: fixture.work_family_id,
    family_title: fixture.family_title,
    family_source: fixture.family_source,
    family_by: fixture.family_by,
    family_at: fixture.family_at,
    family_pin: fixture.family_pin ?? null,
    family_bans: fixture.family_bans ?? [],
    family_history: fixture.family_history ?? [],
    variant: fixture.variant ?? { variant_id: null, values: [], split_hint: false, pending: null, values_job_status: null },
    member_count: fixture.member_count,
    work_category_path: fixture.work_category_path,
    representative_work_title: fixture.representative_work_title,
    member_paths: fixture.member_paths,
    stale_groups: fixture.stale_groups,
    bucket_contexts: fixture.bucket_contexts,
    events: fixture.events,
  };
}

/** Активная семья «Кровельные работы» со схемой в фикстуре. */
export const SCHEMA_FAMILY_ID = 43;

/** `index`-й элемент последовательности; после конца повторяется последний. */
function nthOf<T>(sequence: T[], index: number): T {
  return sequence[Math.min(index, sequence.length - 1)];
}

/** Отказ приведения: `422` с рядом в адресе, `null` (ответ `200`) без него. */
function ourPriceRefusalResponse(request: Request): Response | null {
  const code = handlerState.ourPriceRefusal;
  if (code === null || !new URL(request.url).searchParams.has("inflation_series_id")) return null;
  const messages = {
    missing_inflation_years: "В ряду нет значений за 2024 год.",
    amendment_date_missing: "У допсоглашения договора 1 нет даты подготовки сметы.",
    inflation_target_missing:
      "У этапа нет даты проведения, и у КП нет даты подготовки — приведение по ИПЦ не к чему привязать.",
  } as const;
  const context =
    code === "missing_inflation_years"
      ? { missing_years: [2024] }
      : code === "amendment_date_missing"
        ? { estimate_ids: [9001] }
        : {};
  return HttpResponse.json({ detail: { code, message: messages[code], ...context } }, { status: 422 });
}

/**
 * Решение по строке КП (`PUT`/`DELETE .../lines/:pid/{agreed|comment|rung}`): `204`, а при
 * `kpFileDecisionOutcome = "refused"` - кодированный `422` с текстом сервера.
 */
async function kpDecision({ request }: { request: Request }): Promise<Response> {
  const text = await request.text();
  handlerState.kpFileRequests.push({
    kind: "decision",
    method: request.method,
    url: request.url,
    body: text === "" ? null : JSON.parse(text),
  });
  const refusals = {
    refused: { code: "unknown_rung", message: "Такой ступени у строки нет." },
    invalid_agreed: { code: "invalid_agreed", message: "Цена должна быть числом больше нуля." },
    comment_too_long: { code: "comment_too_long", message: "Комментарий длиннее 2000 символов." },
    analog_unavailable: {
      code: "analog_unavailable",
      message: "Этот аналог не входит в остаток ступени строки: выбрать его нельзя.",
    },
    no_contractor_analog: {
      code: "no_contractor_analog",
      message: "Среди аналогов остатка нет договора с этим подрядчиком.",
    },
  } as const;
  const outcome = handlerState.kpFileDecisionOutcome;
  if (outcome !== "ok") {
    return HttpResponse.json({ detail: refusals[outcome] }, { status: 422 });
  }
  return new HttpResponse(null, { status: 204 });
}

export const handlerState: HandlerState = {
  workPricesRequests: [],
  workPriceCardRequests: [],
  jobStatuses: ["done"],
  jobPolls: 0,
  uploadOutcome: "created",
  lastUploadReplace: false,
  lastBatch: null,
  batchSkipsFirst: false,
  fileOutcome: "ok",
  passportTopN: sampleAppSettings.passport_top_n,
  projectPassportOutcome: "full",
  matrixOutcome: "rows",
  positionsPendingReview: 0,
  lastReportRequest: null,
  contractLineRequests: [],
  contractCardEstimatesOverride: null,
  lastAwardContract: null,
  lastUnlinkedContractId: null,
  tenderAwardState: { award: null, history: [] },
  lastAwardCommand: null,
  awardCandidates: sampleContractCandidates,
  contractCardFails: false,
  attentionRequests: 0,
  attentionOutcome: "issues",
  inflationOutcome: "adjusted",
  inflationRequests: 0,
  inflationSeries: sampleInflationSeries,
  lastInflationBody: null,
  inflationPatches: 0,
  tenderRoundState: "loaded",
  participantDeleteOutcome: "preview",
  lastRoundUploadReplace: false,
  roundUploadConflictCode: "replace_required",
  tenderDeleteOutcome: "ok",
  stageSummaryOutcome: "ok",
  ourPriceRefusal: null,
  ourPriceRoundInProgress: [0],
  ourPriceOfferInProgress: [0],
  ourPriceLineStates: ["comparable"],
  ourPriceTenderWorkType: null,
  ourPriceAvailableWorkTypes: [],
  ourPriceOtherTypes: [],
  ourPriceRequests: [],
  referenceSearchRequests: [],
  referenceSearchResult: { rows: [], total_lines: 0, truncated: false, single_rate: null, other_types: [] },
  familyLinks: {},
  familyLinkRequests: [],
  familyLinkRefusal: null,
  roundOverrideRequests: [],
  changesExportOutcome: "ok",
  lastChangesExportTenderId: null,
  kpFileRequests: [],
  kpFileDecisionOutcome: "ok",
  kpFileExportOutcome: "ok",
  kpFileDownloadOutcome: "ok",
  tenderCardRequests: 0,
  workFamilies: initialWorkFamilies(),
  nextWorkFamilyId: 1000,
  familyCategories: initialFamilyCategories(),
  nextFamilyCategoryId: 100,
  familiesRequests: [],
  journal: initialJournal(),
  journalRequests: [],
  journalActions: [],
  journalDoubts: initialJournalDoubts(),
  journalDoubtRequests: [],
  pinRequests: [],
  journalRefusal: null,
  categoryRequests: [],
  reopenRequests: [],
  lastCreateFamilyRequest: null,
  lastUpdateFamilyRequest: null,
  lastMergeFamiliesRequest: null,
  zoneRequiredRequests: [],
  unitBusyByUnitId: {},
  unitBusyGate: null,
  unitBusyRequests: 0,
  unitBusyFails: false,
  semanticContexts: initialSemanticContexts(),
  lastConfirmKindRequest: null,
  lastSetNameRoleRequest: null,
  lastAssignFamilyRequest: null,
  contextRefusal: null,
  cancelPendingRequests: [],
  cancelPendingFingerprints: [],
  newFamilyRequests: [],
  notWorkRequests: [],
  positionKindRequests: [],
  positionStandards: {},
  changeGroups: initialChangeGroups(),
  lastSplitContextRequest: null,
  lastMergeContextRequest: null,
  lastArchiveContextRequest: null,
  lastMoveMembersRequest: null,
  lastAcceptTransferRequest: null,
  lastAcceptTargetDecisionRequest: null,
  lastTransferStaleGroupRequest: null,
  staleGroupTransferOverride: null,
  transferStaleGroupCalls: 0,
  contextCardRequests: 0,
  groupMembersRequests: [],
  groupMemberIdsRequests: [],
  suggestionGroups: initialSuggestionGroups(),
  queueStatus: initialQueueStatus(),
  waveSummaries: {},
  waveRequests: [],
  waveRollbackPreview: initialWaveRollbackPreview(),
  waveRollbackConflictsLeft: 0,
  suggestionsRequests: [],
  newRows: initialNewRows(),
  errorJobs: initialErrorJobs(),
  holdJobs: initialHoldJobs(),
  unitHoldGroups: initialUnitHoldGroups(),
  createFamilyRequests: [],
  createFamilyOutcome: "ok",
  retryJobRequests: [],
  privacyReleaseRequests: [],
  privacyDeclineRequests: [],
  unitPrivacyReleaseRequests: [],
  jobsConflict: false,
  jobsConflictCalls: 0,
  confirmSuggestionsRequests: [],
  confirmSkippedIds: [],
  rejectSuggestionRequests: [],
  otherFamilyRequests: [],
  previewRequests: [],
  previewCounter: 0,
  previewContextCount: 214,
  reaskConfirmRequests: [],
  reaskConflictsLeft: 0,
  discardBatchRequests: [],
  resumeWorkerCalls: 0,
  familySchemas: initialFamilySchemas(),
  familyVariants: initialFamilyVariants(),
  nextSchemaValueId: 2000,
  schemaRefusal: null,
  schemaRequests: [],
  schemaPreviewHashes: {},
  schemaEditPreviews: [],
  schemaEditSummary: null,
  schemaEditPreviewGate: null,
  nextSchemaParameterId: 900,
  discovery: initialDiscovery(),
};

/** Значение параметра схемы: поля расширенного ответа по умолчанию нулевые (`crud/work_variants.py::ValueOut`). */
export function schemaValue(
  id: number,
  value: string,
  origin: FamilySchemaValue["origin"] = "schema",
  extra: Partial<FamilySchemaValue> = {}
): FamilySchemaValue {
  return {
    id,
    value,
    origin,
    merged_into_id: null,
    range_lo: null,
    range_hi: null,
    composite: null,
    retired: false,
    contexts: 0,
    rows: 0,
    ...extra,
  };
}

/** Параметр схемы: главный, точный, параметр модели (`crud/work_variants.py::ParameterOut`). */
export function schemaParameter(
  id: number,
  ordinal: number,
  name: string,
  values: FamilySchemaValue[],
  extra: Partial<FamilySchemaParameter> = {}
): FamilySchemaParameter {
  return {
    id,
    ordinal,
    name,
    values,
    role: "main",
    value_kind: "exact",
    closed: false,
    range: null,
    origin: "model",
    off_list: [],
    refreshing: 0,
    releasable: null,
    releasable_proposal: null,
    scale: false,
    ...extra,
  };
}

/** Схемы и варианты фикстуры: у активной семьи «Кровельные работы» (`SCHEMA_FAMILY_ID`) схема из двух параметров, у прочих схемы нет. */
function emptySchema(familyId: number): FamilySchema {
  return {
    family_id: familyId,
    status: null,
    version: null,
    ready_to_build: true,
    build_wait: null,
    building: false,
    values_jobs_live: 0,
    parameters: [],
    revision: 0,
  };
}

function initialFamilySchemas(): Record<number, FamilySchema> {
  return {
    [SCHEMA_FAMILY_ID]: {
      family_id: SCHEMA_FAMILY_ID,
      status: "frozen",
      version: 2,
      ready_to_build: true,
      build_wait: null,
      building: false,
      values_jobs_live: 0,
      revision: 1,
      parameters: [
        schemaParameter(101, 1, "Материал", [
          schemaValue(1001, "профнастил", "schema", { contexts: 3, rows: 40 }),
          schemaValue(1002, "металлочерепица", "schema", { contexts: 1, rows: 9 }),
          schemaValue(1003, "металло-черепица", "extension"),
        ]),
        schemaParameter(102, 2, "Толщина", [
          schemaValue(1004, "0,5 мм", "schema", { contexts: 2, rows: 12 }),
          schemaValue(1005, "0,7 мм", "manual"),
        ]),
      ],
    },
  };
}

function initialFamilyVariants(): Record<number, FamilyVariant[]> {
  return {
    [SCHEMA_FAMILY_ID]: [
      { id: 1, values: ["профнастил", "0,5 мм"], contexts: 3, status: "active" },
      { id: 2, values: ["металлочерепица", null], contexts: 1, status: "active" },
      { id: 3, values: [null, null], contexts: 0, status: "archived" },
    ],
  };
}

/** Отказ записи связи (`409 link_exists`, `422 link_invalid` с `reason`), один раз. */
function takeFamilyLinkRefusal() {
  const refusal = handlerState.familyLinkRefusal;
  if (refusal === null) return null;
  handlerState.familyLinkRefusal = null;
  return HttpResponse.json(
    {
      detail: {
        code: refusal.code,
        message: "server text must not reach the screen",
        ...(refusal.reason === undefined ? {} : { reason: refusal.reason }),
      },
    },
    { status: refusal.status }
  );
}

/** Ответ-отказ с кодом (форма `detail.code`); отдаётся один раз — действию, которому адресован. */
function takeSchemaRefusal(action: SchemaAction) {
  const refusal = handlerState.schemaRefusal;
  if (refusal === null || refusal.action !== action) return null;
  handlerState.schemaRefusal = null;
  return HttpResponse.json(
    { detail: { code: refusal.code, message: "server text must not reach the screen" } },
    { status: refusal.status }
  );
}

function schemaRefusalResponse(code: string, status: number) {
  return HttpResponse.json(
    { detail: { code, message: "server text must not reach the screen" } },
    { status }
  );
}

/** Отказ журнала в форме `detail.code`; текст сервера на экран попасть не должен. */
function journalRefusalResponse(code: string, status: number, extra: Record<string, unknown> = {}) {
  return HttpResponse.json(
    { detail: { code, message: "server text must not reach the screen", ...extra } },
    { status }
  );
}

/** Порядок сервера: `created_at DESC, id DESC`. */
function journalOrdered(): JournalItemDetail[] {
  return [...handlerState.journal].sort(
    (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id
  );
}

function journalListItem(item: JournalItemDetail): JournalItem {
  const { details: _details, ...listItem } = item;
  void _details;
  return listItem;
}

/** Отборы журнала, кроме вида (общие для страницы и счётчиков), как `crud/ai_journal.py::_conditions`. */
function journalMatches(item: JournalItemDetail, params: URLSearchParams): boolean {
  const familyId = params.get("family_id");
  if (familyId !== null && String(item.family.id) !== familyId) return false;
  const state = params.get("state");
  if (state !== null && item.state !== state) return false;
  const waveId = params.get("wave_id");
  if (waveId !== null && String(item.wave?.wave_id) !== waveId) return false;
  const q = (params.get("q") ?? "").toLowerCase();
  if (q !== "") {
    const haystack = [item.text ?? "", item.family.title, ...item.summary_values].join(" ").toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

function journalAction(
  action: "undo" | "resplit" | "restore-auto",
  id: number,
  body: unknown
): Response | JournalItemDetail {
  handlerState.journalActions.push({ id, action, body });
  const refusal = handlerState.journalRefusal;
  if (refusal !== null && refusal.action === action) {
    handlerState.journalRefusal = null;
    return journalRefusalResponse(refusal.code, refusal.status);
  }
  const item = handlerState.journal.find((entry) => entry.id === id);
  if (!item) return journalRefusalResponse("journal_not_found", 404);
  if (action === "restore-auto") {
    if (item.state !== "undone") return journalRefusalResponse("journal_not_undone", 409);
    if (item.undone?.by === "auto_resplit") return journalRefusalResponse("journal_undo_not_applicable", 409);
    if (item.restored_at !== null) return journalRefusalResponse("journal_already_restored", 409);
    item.restored_at = "2026-09-11T13:00:00+00:00";
    return item;
  }
  if (item.state === "undone") return journalRefusalResponse("journal_already_undone", 409);
  if (item.state === "locked") {
    return journalRefusalResponse("journal_undo_locked", 409, { locked_by: item.undo.locked_by });
  }
  item.state = "undone";
  item.undo = { available: false, locked_by: null };
  item.undone = { at: "2026-09-11T12:59:00+00:00", by_email: "test@example.com", by: "user", action_id: null };
  if (item.change !== undefined) {
    // Решение отмены, как его пишет сервер (спека пересмотра семей §7.2): прежняя семья закреплена или назначенной поставлен запрет.
    item.change.undo_decision =
      item.kind === "family_changed" && item.change.from_family !== null
        ? { pinned_family_id: item.change.from_family.id }
        : { ban_family_id: item.change.to_family.id };
  }
  return item;
}

function schemaOf(familyId: number): FamilySchema {
  return handlerState.familySchemas[familyId] ?? emptySchema(familyId);
}

function normalizeValue(text: string): string {
  return text.trim().toLowerCase();
}

function schemaFamilyOf(familyId: number): WorkFamily | undefined {
  return handlerState.workFamilies.find((f) => f.id === familyId);
}

/** Предел активных параметров схемы (`schema_edit.MAX_ACTIVE_PARAMETERS`). */
const MAX_SCHEMA_PARAMETERS_SERVER = 10;
/** Предел внутренних диапазонов (`schema_edit`: «больше 28 внутренних» — отказ). */
const MAX_RANGE_INNER_SERVER = 28;
/** Контекстов у семьи в сводке предпросмотра: число условное, тесты сверяют его с экраном. */
export const SCHEMA_PREVIEW_CONTEXTS = 12;

function decimalOf(text: string): number | null {
  const trimmed = String(text).trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  return Number(trimmed);
}

/** Запись числа в подписи диапазона: десятичная запятая, без лишних нулей. */
function rangeNumber(value: number): string {
  return String(Math.round(value * 1e6) / 1e6).replace(".", ",");
}

/** Подписи значений диапазона: «до A», «A–B» с шагом, «Z и более» (спека 3в §2.6). */
function rangeLabels(start: number, stop: number, step: number): string[] {
  const labels = [`до ${rangeNumber(start)}`];
  const inner = Math.round((stop - start) / step);
  for (let i = 0; i < inner; i += 1) {
    labels.push(`${rangeNumber(start + i * step)}–${rangeNumber(start + (i + 1) * step)}`);
  }
  labels.push(`${rangeNumber(stop)} и более`);
  return labels;
}

/** Границы диапазона из тела; "bad" — не числа или неверны (`schema_bad_range`), "many" — больше 28 внутренних. */
function rangeBounds(draft: SchemaEditDraft): { start: number; stop: number; step: number } | "bad" | "many" {
  const start = draft.range ? decimalOf(draft.range.start) : null;
  const stop = draft.range ? decimalOf(draft.range.stop) : null;
  const step = draft.range ? decimalOf(draft.range.step) : null;
  if (start === null || stop === null || step === null || start >= stop || step <= 0) return "bad";
  const inner = Math.round(((stop - start) / step) * 1e6) / 1e6;
  if (!Number.isInteger(inner)) return "bad";
  if (inner > MAX_RANGE_INNER_SERVER) return "many";
  return { start, stop, step };
}

/** Отказы проверки правки по порядку сервиса: код и статус, либо `null`. */
function schemaEditRefusalOf(
  drafts: SchemaEditDraft[],
  current: FamilySchema
): { code: string; status: number } | null {
  if (drafts.length > MAX_SCHEMA_PARAMETERS_SERVER) return { code: "schema_too_many_parameters", status: 422 };
  if (drafts.some((d) => !normalizeValue(d.name) || d.values.some((v) => !normalizeValue(v)))) {
    return { code: "schema_blank", status: 422 };
  }
  const names = drafts.map((d) => normalizeValue(d.name));
  if (new Set(names).size !== names.length) return { code: "schema_duplicate_parameter", status: 422 };
  for (const draft of drafts) {
    if (draft.ordinal === null) continue;
    const existing = current.parameters.find((p) => p.ordinal === draft.ordinal);
    if (!existing) return { code: "schema_bad_ordinals", status: 422 };
    if (normalizeValue(existing.name) !== normalizeValue(draft.name)) {
      return { code: "schema_parameter_renamed", status: 422 };
    }
    if (draft.value_kind === "exact" && existing.value_kind === "exact") {
      const sent = new Set(draft.values.map(normalizeValue));
      const removed = existing.values.some((v) => v.merged_into_id === null && !sent.has(normalizeValue(v.value)));
      if (removed) return { code: "schema_value_removed", status: 422 };
    }
  }
  for (const draft of drafts) {
    if (draft.value_kind !== "range") continue;
    const bounds = rangeBounds(draft);
    if (bounds === "bad") return { code: "schema_bad_range", status: 422 };
    if (bounds === "many") return { code: "schema_range_too_many_values", status: 422 };
  }
  return null;
}

/** `preview_hash` предпросмотра: тело, действующая версия и её `revision` (спека 3в §2.5). */
function schemaEditHash(familyId: number, current: FamilySchema, drafts: SchemaEditDraft[]): string {
  return `edit-${familyId}-${current.version}-r${current.revision}-${JSON.stringify(drafts)}`;
}

/** Сводка правки: варианты не меняются, пока не добавлен главный параметр; запрашивается только новый параметр. */
function schemaEditSummaryOf(
  familyId: number,
  current: FamilySchema,
  drafts: SchemaEditDraft[]
): SchemaEditSummary {
  const variants = handlerState.familyVariants[familyId] ?? [];
  const before = variants.filter((v) => v.status === "active").length;
  const addedMain = drafts.some((d) => d.ordinal === null && d.role === "main");
  let nextOrdinal = Math.max(0, ...current.parameters.map((p) => p.ordinal));
  const asked = drafts
    .filter((d) => d.ordinal === null)
    .map((d) => {
      nextOrdinal += 1;
      return { ordinal: nextOrdinal, name: d.name.trim(), contexts: SCHEMA_PREVIEW_CONTEXTS };
    });
  const moves: SchemaEditSummary["value_moves"] = [];
  const retired: SchemaEditSummary["retired"] = [];
  for (const draft of drafts) {
    const existing = draft.ordinal === null ? undefined : current.parameters.find((p) => p.ordinal === draft.ordinal);
    if (!existing || existing.value_kind !== "exact" || draft.value_kind !== "range") continue;
    const bounds = rangeBounds(draft);
    if (bounds === "bad" || bounds === "many") continue;
    const labels = rangeLabels(bounds.start, bounds.stop, bounds.step);
    for (const value of existing.values.filter((v) => v.merged_into_id === null)) {
      const number = decimalOf(value.value.replace(",", "."));
      if (number === null) continue;
      const index =
        number < bounds.start
          ? 0
          : number >= bounds.stop
            ? labels.length - 1
            : 1 + Math.floor((number - bounds.start) / bounds.step);
      moves.push({ parameter: existing.name, from_value: value.value, to_value: labels[index], contexts: value.contexts });
      retired.push({ parameter: existing.name, value: value.value, contexts: value.contexts });
    }
  }
  return {
    variants_before: before,
    variants_after_now: before,
    variants_pending_answers: addedMain,
    asked_by_parameter: asked,
    reserve_usd: asked.length > 0 ? "0.4200" : "0",
    expected_cached_usd: asked.length > 0 ? "0.0600" : "0",
    value_moves: moves,
    retired,
    refreshing_contexts: 0,
    repriced_pending_jobs: 0,
    preview_hash: schemaEditHash(familyId, current, drafts),
    ...handlerState.schemaEditSummary,
  };
}

/** Применение правки на месте: параметры по номерам, затронутый параметр модели становится человеческим, `revision` растёт. */
function applySchemaEdit(current: FamilySchema, drafts: SchemaEditDraft[]): FamilySchema {
  let nextOrdinal = Math.max(0, ...current.parameters.map((p) => p.ordinal));
  const parameters: FamilySchemaParameter[] = drafts.map((draft) => {
    const existing = draft.ordinal === null ? undefined : current.parameters.find((p) => p.ordinal === draft.ordinal);
    const ordinal = existing?.ordinal ?? (nextOrdinal += 1);
    const merged = (existing?.values ?? []).filter((v) => v.merged_into_id !== null);
    let values: FamilySchemaValue[];
    let range: FamilySchemaParameter["range"] = null;
    if (draft.value_kind === "range") {
      const bounds = rangeBounds(draft) as { start: number; stop: number; step: number };
      range = { start: String(bounds.start), stop: String(bounds.stop), step: String(bounds.step) };
      values = rangeLabels(bounds.start, bounds.stop, bounds.step).map((label) => {
        const found = existing?.values.find((v) => v.merged_into_id === null && v.value === label);
        if (found) return found;
        handlerState.nextSchemaValueId += 1;
        return schemaValue(handlerState.nextSchemaValueId, label, "manual");
      });
    } else {
      values = draft.values.map((text) => {
        const found = existing?.values.find(
          (v) => v.merged_into_id === null && normalizeValue(v.value) === normalizeValue(text)
        );
        if (found) return { ...found, value: text.trim() };
        handlerState.nextSchemaValueId += 1;
        return schemaValue(handlerState.nextSchemaValueId, text.trim(), "manual");
      });
    }
    const shapeOf = (p: { name: string; role: string; value_kind: string; closed: boolean }, texts: string[]) =>
      JSON.stringify([p.name, p.role, p.value_kind, p.closed, texts]);
    const touched =
      !existing ||
      shapeOf(existing, existing.values.filter((v) => v.merged_into_id === null).map((v) => v.value)) !==
        shapeOf(
          { name: draft.name.trim(), role: draft.role, value_kind: draft.value_kind, closed: draft.value_kind === "range" ? true : draft.closed },
          values.map((v) => v.value)
        );
    return schemaParameter(
      existing?.id ?? (handlerState.nextSchemaParameterId += 1),
      ordinal,
      draft.name.trim(),
      [...values, ...merged],
      {
        role: draft.role,
        value_kind: draft.value_kind,
        closed: draft.value_kind === "range" ? true : draft.closed,
        range,
        origin: touched ? "human" : (existing?.origin ?? "human"),
        off_list: existing?.off_list ?? [],
        refreshing: existing?.refreshing ?? 0,
        // `schema_edit`: не прислано - текущий признак; у неглавного он сбрасывается.
        releasable:
          draft.role !== "main"
            ? null
            : draft.releasable === undefined
              ? (existing?.releasable ?? null)
              : draft.releasable,
        releasable_proposal: existing?.releasable_proposal ?? null,
      }
    );
  });
  return { ...current, parameters, revision: current.revision + 1 };
}

/** Каноническое значение по цепочке `merged_into_id` (`canonical_value_id` сервиса). */
function canonicalSchemaValueId(values: FamilySchemaValue[], valueId: number): number {
  let current = valueId;
  for (let guard = 0; guard < values.length + 1; guard += 1) {
    const next = values.find((v) => v.id === current)?.merged_into_id ?? null;
    if (next === null) return current;
    current = next;
  }
  return current;
}

/** Отказ следующему действию открытия, если тест его задал (один раз). */
function takeDiscoveryRefusal(action: DiscoveryAction) {
  const refusal = handlerState.discovery.refusal;
  if (!refusal || refusal.action !== action) return null;
  handlerState.discovery.refusal = null;
  return HttpResponse.json(
    { detail: { code: refusal.code, message: refusal.code, ...refusal.context } },
    { status: refusal.status }
  );
}

/** Ищет черновик по id среди всех открытий вместе с видом, которому он принадлежит. */
function findDraft(draftId: number): { view: DiscoveryDraftsView; draft: DraftView } | null {
  for (const view of Object.values(handlerState.discovery.drafts)) {
    if (!view) continue;
    const draft = [...view.drafts, ...view.folded].find((d) => d.id === draftId);
    if (draft) return { view, draft };
  }
  return null;
}

/** Число открытых черновиков единицы в строке блока — как `_last_discovery`. */
function syncOpenDrafts(view: DiscoveryDraftsView) {
  const unit = handlerState.discovery.units.find((u) => u.unit_id === view.unit_id);
  // Как `_actionable`: черновик (открытый или возвращаемый), предложение категорий или «Не работа».
  view.actionable =
    view.drafts.length > 0 ||
    view.folded.length > 0 ||
    view.category_proposals.length > 0 ||
    (view.not_work?.names.length ?? 0) > 0;
  if (unit?.last_discovery) {
    unit.last_discovery.open_drafts = view.drafts.length;
    unit.last_discovery.actionable = view.actionable;
  }
}

function draftNotFound(draftId: number) {
  return HttpResponse.json({ detail: `Черновик ${draftId} не найден.` }, { status: 404 });
}

/** Ответ действия над черновиком: ключи `_serialize_draft`. */
/** Решение по заданию (отправить, повторить, отказаться) меняет статус открытия в строке блока — как сервер. */
function syncDiscoveryJobStatus(jobIds: number[], status: string) {
  for (const unit of handlerState.discovery.units) {
    if (unit.last_discovery && jobIds.includes(unit.last_discovery.job_id)) {
      unit.last_discovery.status = status;
    }
  }
}

function draftActionResponse(draft: DraftView, view: DiscoveryDraftsView) {
  return HttpResponse.json({
    id: draft.id,
    job_id: view.job_id,
    unit_id: view.unit_id,
    grp: "new",
    status: draft.status,
    title: draft.title,
    definition: draft.definition,
    family_category_id: draft.family_category_id,
    merged_into_draft_id: draft.merged_into_draft_id,
    merged_into_family_id: draft.merged_into_family_id,
  });
}

function nextDiscoveryPreview(unitId: number | null): DiscoveryPreview {
  const state = handlerState.discovery;
  state.previewCounter += 1;
  const hash = `discovery-hash-${state.previewCounter}`;
  state.lastPreviewHash = hash;
  const row = state.units.find((u) => u.unit_id === unitId) ?? discoveryUnitFixture({ unit_id: unitId });
  return {
    unit_id: unitId,
    counts: {
      systems: row.systems,
      new_family: row.new_family,
      bare: row.bare,
      names: row.names,
      uncategorized_families: row.uncategorized_families,
    },
    active_families: row.active_families,
    reserve_usd: row.reserve_usd,
    expected_cached_usd: row.expected_cached_usd,
    preview_hash: hash,
  };
}

/** Следующий preview: `preview_hash` и резерв меняются с каждым запросом — как при движении токенных наблюдений. */
function nextPreview(): ReaskPreview {
  handlerState.previewCounter += 1;
  const n = handlerState.previewCounter;
  return {
    context_count: handlerState.previewContextCount,
    reserve_usd: `${n}.90`,
    expected_cached_usd: "0.34",
    preview_hash: `preview-hash-${n}`,
  };
}

/** Кодированный отказ волны: поля контекста лежат рядом с `code` (как у прочих отказов `semantic`). */
function waveRefusal(code: string, status: number, context: Record<string, unknown> = {}) {
  return HttpResponse.json({ detail: { code, message: code, ...context } }, { status });
}

function reaskConfirmResponse(path: string, body: Record<string, unknown>) {
  handlerState.reaskConfirmRequests.push({ path, body });
  if (handlerState.reaskConflictsLeft > 0) {
    handlerState.reaskConflictsLeft -= 1;
    return HttpResponse.json(
      { detail: { code: "preview_changed", message: "Оценка изменилась, откройте preview заново." } },
      { status: 409 }
    );
  }
  // Форма ответа ревизии (`unit-reask`); прочие подтверждения форму не разбирают.
  return HttpResponse.json({ created: 1, revived: 0, cancelled: 0, republished: 0, unpublished: 0, held_batch_id: null, wave_id: 31, enqueued: 1 });
}

/** Отказ `409 job_changed`; каждый такой ответ считается — повтор запроса виден тесту. */
function jobChangedResponse() {
  handlerState.jobsConflictCalls += 1;
  return HttpResponse.json(
    { detail: { code: "job_changed", message: "job_changed" } },
    { status: 409 }
  );
}

/** Отказ следующему действию над контекстом, если тест его задал (один раз). */
function takeContextRefusal(action: ContextAction) {
  const refusal = handlerState.contextRefusal;
  if (!refusal || refusal.action !== action) return null;
  handlerState.contextRefusal = null;
  return HttpResponse.json(
    { detail: { code: refusal.code, message: refusal.code } },
    { status: refusal.status }
  );
}

/** «Не работа»: семья, вариант и ожидание сняты, состояние — «не применяется» (как `mark_context_not_work`). */
function markNotWork(context: SemanticContextFixture) {
  context.semantic_state = "NOT_APPLICABLE";
  context.work_family_id = null;
  context.family_title = null;
  context.family_source = null;
  context.family_by = null;
  context.family_at = null;
  context.variant = { variant_id: null, values: [], split_hint: false, pending: null, values_job_status: null };
}

/** Убирает строки очереди по предикату; опустевшая группа исчезает — как на сервере. */
function removeSuggestionRows(shouldRemove: (suggestionId: number) => boolean) {
  for (const g of handlerState.suggestionGroups) {
    g.rows = g.rows.filter((r) => !shouldRemove(r.suggestion_id));
    g.total = g.rows.length;
  }
  handlerState.suggestionGroups = handlerState.suggestionGroups.filter((g) => g.rows.length > 0);
  for (const g of handlerState.changeGroups) {
    g.rows = g.rows.filter((r) => !shouldRemove(r.suggestion_id));
    g.total = g.rows.length;
  }
  handlerState.changeGroups = handlerState.changeGroups.filter((g) => g.rows.length > 0);
}

export function resetHandlerState() {
  handlerState.workPricesRequests = [];
  handlerState.workPriceCardRequests = [];
  resetObjectFirstState();
  handlerState.jobStatuses = ["done"];
  handlerState.jobPolls = 0;
  handlerState.uploadOutcome = "created";
  handlerState.lastUploadReplace = false;
  handlerState.lastBatch = null;
  handlerState.batchSkipsFirst = false;
  handlerState.fileOutcome = "ok";
  handlerState.passportTopN = sampleAppSettings.passport_top_n;
  handlerState.projectPassportOutcome = "full";
  handlerState.matrixOutcome = "rows";
  handlerState.positionsPendingReview = 0;
  handlerState.lastReportRequest = null;
  handlerState.contractLineRequests = [];
  handlerState.contractCardEstimatesOverride = null;
  handlerState.contractCardFails = false;
  handlerState.lastAwardContract = null;
  handlerState.lastUnlinkedContractId = null;
  handlerState.tenderAwardState = { award: null, history: [] };
  handlerState.lastAwardCommand = null;
  handlerState.awardCandidates = sampleContractCandidates;
  handlerState.attentionRequests = 0;
  handlerState.attentionOutcome = "issues";
  handlerState.tenderRoundState = "loaded";
  handlerState.participantDeleteOutcome = "preview";
  handlerState.lastRoundUploadReplace = false;
  handlerState.roundUploadConflictCode = "replace_required";
  handlerState.tenderDeleteOutcome = "ok";
  handlerState.stageSummaryOutcome = "ok";
  handlerState.ourPriceRefusal = null;
  handlerState.ourPriceRoundInProgress = [0];
  handlerState.ourPriceOfferInProgress = [0];
  handlerState.ourPriceLineStates = ["comparable"];
  handlerState.ourPriceTenderWorkType = null;
  handlerState.ourPriceAvailableWorkTypes = [];
  handlerState.ourPriceOtherTypes = [];
  handlerState.ourPriceRequests = [];
  handlerState.referenceSearchRequests = [];
  handlerState.referenceSearchResult = { rows: [], total_lines: 0, truncated: false, single_rate: null, other_types: [] };
  handlerState.familyLinks = {};
  handlerState.familyLinkRequests = [];
  handlerState.familyLinkRefusal = null;
  handlerState.roundOverrideRequests = [];
  handlerState.changesExportOutcome = "ok";
  handlerState.lastChangesExportTenderId = null;
  handlerState.kpFileRequests = [];
  handlerState.kpFileDecisionOutcome = "ok";
  handlerState.kpFileExportOutcome = "ok";
  handlerState.kpFileDownloadOutcome = "ok";
  handlerState.tenderCardRequests = 0;
  handlerState.workFamilies = initialWorkFamilies();
  handlerState.nextWorkFamilyId = 1000;
  handlerState.familyCategories = initialFamilyCategories();
  handlerState.nextFamilyCategoryId = 100;
  handlerState.familiesRequests = [];
  handlerState.journal = initialJournal();
  handlerState.journalRequests = [];
  handlerState.journalActions = [];
  handlerState.journalDoubts = initialJournalDoubts();
  handlerState.journalDoubtRequests = [];
  handlerState.pinRequests = [];
  handlerState.journalRefusal = null;
  handlerState.categoryRequests = [];
  handlerState.reopenRequests = [];
  handlerState.lastCreateFamilyRequest = null;
  handlerState.lastUpdateFamilyRequest = null;
  handlerState.lastMergeFamiliesRequest = null;
  handlerState.zoneRequiredRequests = [];
  handlerState.unitBusyByUnitId = {};
  handlerState.unitBusyGate = null;
  handlerState.unitBusyRequests = 0;
  handlerState.unitBusyFails = false;
  handlerState.semanticContexts = initialSemanticContexts();
  handlerState.lastConfirmKindRequest = null;
  handlerState.lastSetNameRoleRequest = null;
  handlerState.lastAssignFamilyRequest = null;
  handlerState.contextRefusal = null;
  handlerState.cancelPendingRequests = [];
  handlerState.cancelPendingFingerprints = [];
  handlerState.newFamilyRequests = [];
  handlerState.notWorkRequests = [];
  handlerState.positionKindRequests = [];
  handlerState.positionStandards = {};
  handlerState.changeGroups = initialChangeGroups();
  handlerState.lastSplitContextRequest = null;
  handlerState.lastMergeContextRequest = null;
  handlerState.lastArchiveContextRequest = null;
  handlerState.lastMoveMembersRequest = null;
  handlerState.lastAcceptTransferRequest = null;
  handlerState.lastAcceptTargetDecisionRequest = null;
  handlerState.lastTransferStaleGroupRequest = null;
  handlerState.staleGroupTransferOverride = null;
  handlerState.transferStaleGroupCalls = 0;
  handlerState.contextCardRequests = 0;
  handlerState.groupMembersRequests = [];
  handlerState.groupMemberIdsRequests = [];
  handlerState.suggestionGroups = initialSuggestionGroups();
  handlerState.queueStatus = initialQueueStatus();
  handlerState.waveSummaries = {};
  handlerState.waveRequests = [];
  handlerState.waveRollbackPreview = initialWaveRollbackPreview();
  handlerState.waveRollbackConflictsLeft = 0;
  handlerState.suggestionsRequests = [];
  handlerState.newRows = initialNewRows();
  handlerState.errorJobs = initialErrorJobs();
  handlerState.holdJobs = initialHoldJobs();
  handlerState.unitHoldGroups = initialUnitHoldGroups();
  resetLadderQueues();
  handlerState.createFamilyRequests = [];
  handlerState.createFamilyOutcome = "ok";
  handlerState.retryJobRequests = [];
  handlerState.privacyReleaseRequests = [];
  handlerState.privacyDeclineRequests = [];
  handlerState.unitPrivacyReleaseRequests = [];
  handlerState.jobsConflict = false;
  handlerState.jobsConflictCalls = 0;
  handlerState.confirmSuggestionsRequests = [];
  handlerState.confirmSkippedIds = [];
  handlerState.rejectSuggestionRequests = [];
  handlerState.otherFamilyRequests = [];
  handlerState.previewRequests = [];
  handlerState.previewCounter = 0;
  handlerState.previewContextCount = 214;
  handlerState.reaskConfirmRequests = [];
  handlerState.reaskConflictsLeft = 0;
  handlerState.discardBatchRequests = [];
  handlerState.resumeWorkerCalls = 0;
  handlerState.familySchemas = initialFamilySchemas();
  handlerState.familyVariants = initialFamilyVariants();
  handlerState.nextSchemaValueId = 2000;
  handlerState.schemaRefusal = null;
  handlerState.schemaRequests = [];
  handlerState.schemaEditPreviews = [];
  handlerState.schemaEditSummary = null;
  handlerState.schemaEditPreviewGate = null;
  handlerState.nextSchemaParameterId = 900;
  handlerState.schemaPreviewHashes = {};
  handlerState.discovery = initialDiscovery();
}

function page<T>(items: T[]) {
  return { items, total: items.length, page: 1, page_size: 20 };
}

/**
 * Паспорт проекта, приведённый к одному из граничных случаев `HandlerState.
 * projectPassportOutcome` (спека §2.6, §2.9). Возвращает НОВЫЙ объект — не
 * мутирует `sampleProjectPassport`, иначе один тест испортил бы фикстуру для
 * следующего.
 */
function projectPassportForOutcome(
  outcome: HandlerState["projectPassportOutcome"]
): ProjectPassport {
  const base = sampleProjectPassport;
  switch (outcome) {
    case "full":
      return base;

    case "no-estimate":
      // Договор без сметы (правило 8 CRUD) — карточка есть, файла ещё нет:
      // дерево статей остаётся полным скелетом, но без единой суммы. Без
      // сметы нет ни строк дерева разноса, ни действующих ручных решений —
      // сервер отдаёт их пустыми списками явно (не наследует из `base`,
      // иначе этот вариант описывал бы состояние, которого бэкенд не может
      // произвести: договор без сметы с деревом «Нераспределённого» и живым
      // ручным решением внутри него). `category_options` — справочник
      // классификатора целиком, от сметы не зависит и остаётся полным.
      return {
        ...base,
        estimate: null,
        totals: { ...base.totals, amount: null, per_sqm: null, delta_to_file_total: null },
        categories: base.categories.map((c) => ({
          ...c,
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
        })),
        unallocated: {
          ...base.unallocated,
          amount: null,
          rows: 0,
          rows_priced: 0,
          rows_not_finite: 0,
          share_pct: null,
          per_sqm: null,
          chapters: 0,
          rows_outside_structure: 0,
          extras: [],
          sections: [],
        },
        manual_assignments: [],
      };

    case "no-tep":
      // ТЭП объекта не заведены (спека §2.3 фазы 5) — площадей нет, и `per_sqm`
      // обязан стать `null` ВЕЗДЕ, а не только у объекта: делить на
      // отсутствующую площадь нельзя нигде (правило 6).
      return {
        ...base,
        object: {
          ...base.object,
          area_aboveground_sp: null,
          area_underground_sp: null,
          area_total_sp: null,
          // Полезная тоже `null`: имя исхода означает «ТЭП НЕ ЗАВЕДЕНЫ», то
          // есть ни одной площади. С появлением четвёртой колонки (спека
          // 2026-08-15) исход, унаследовавший полезную из `base`, описывал бы
          // ДРУГОЕ состояние — «заведена одна полезная», у которого свой,
          // отличный текст.
          area_useful_sp: null,
        },
        totals: { ...base.totals, per_sqm: null },
        categories: base.categories.map((c) => ({ ...c, per_sqm: null })),
        unallocated: { ...base.unallocated, per_sqm: null },
      };

    case "empty-total":
      // Сумма НЕИЗВЕСТНА (не ноль!), хотя файловый итог известен — сверка
      // (правило 12) требует ДВА известных операнда, поэтому дельта тоже
      // `null`. Статьи, у которых есть строки, показывают `total: null`, а не
      // ноль: строки есть, их сумма просто не сложилась.
      return {
        ...base,
        totals: {
          ...base.totals,
          amount: null,
          per_sqm: null,
          delta_to_file_total: null,
        },
        categories: base.categories.map((c) =>
          c.rows > 0
            ? { ...c, total: null, per_sqm: null, share_pct: null }
            : { ...c, share_pct: null }
        ),
        unallocated: { ...base.unallocated, amount: null, per_sqm: null, share_pct: null },
      };

    case "zero-total":
      // Сумма РОВНО ноль — знаменатель непригоден для доли (правило `_share_
      // pct`: `grand_total == 0` даёт `None` точно так же, как `None`), и это
      // ОТЛИЧИМО от «сумма неизвестна» выше: там `amount: null`, здесь —
      // настоящий `"0.00"`.
      return {
        ...base,
        totals: { ...base.totals, amount: "0.00" },
        categories: base.categories.map((c) => ({ ...c, share_pct: null })),
        unallocated: { ...base.unallocated, share_pct: null },
      };

    case "corrupted":
      // Мусор в исходных числах (открытый хвост Ф4, спека §1.11): часть строк
      // не `is_finite()`, и сверка с файлом расходится — обе аномалии видны
      // одновременно, третья причина «непонятно, что не так» не годится.
      return {
        ...base,
        totals: {
          ...base.totals,
          positions_rows_not_finite: 5,
          file_total_including_vat: "4750000.00",
          delta_to_file_total: "-50000.00",
        },
      };

    case "error":
      // Обрабатывается отдельной веткой хендлера ниже — сюда не доходит.
      return base;
  }
}

export function jobPayload(status: ImportJobStatus) {
  return {
    ...sampleImportJobs[0],
    status,
    // Счётчики и смета появляются только у завершённого задания: до `done`
    // смета в БД ещё не лежит (§5).
    estimate_id: status === "done" ? 500 : null,
    error_text: status === "error" ? "Не удалось разобрать файл." : null,
  };
}

/** Карточка тендера с текущей «серверной» отметкой победителя и историей (спека Б2 §2.6). */
function tenderCardWithAward(): TenderCard {
  const { award, history } = handlerState.tenderAwardState;
  const card = tenderCardFor(handlerState.tenderRoundState);
  // С действующей отметкой вывод сервера — о победителе на его этапе.
  const verdict =
    award === null || card.verdict === null
      ? card.verdict
      : { ...card.verdict, kind: "winner" as const, round_id: award.round_id, package_id: award.package_id, second: null };
  return { ...card, verdict, award, award_history: history };
}

/** Деньги ячейки, где смета появилась по состоянию: брутто — итог файла, ставка 20 %. */
const stateCell = (offerId: number, estimateId: number, net: string, shown: string) => ({
  offer_id: offerId,
  estimate_id: estimateId,
  total_including_vat: shown,
  kp_total: { net, shown },
  vat_rate: "20",
});

/**
 * Карточка тендера, приведённая к одному из граничных случаев `HandlerState.
 * tenderRoundState` (спека контура §2.12, §2.13). Возвращает НОВЫЙ объект —
 * не мутирует `sampleTenderCard`, иначе один тест испортил бы фикстуру для
 * следующего.
 */
function tenderCardFor(state: HandlerState["tenderRoundState"]): TenderCard {
  const [round1, round2] = sampleTenderCard.rounds;
  switch (state) {
    case "loaded":
      return sampleTenderCard;

    case "loaded-no-baseline":
      return {
        ...sampleTenderCard,
        rounds: [{ ...round1, baseline_estimate_id: null, baseline_total_including_vat: null }, round2],
      };

    case "empty":
      // Раунд без единого job (файла нет) — латест job и текущий job тоже null,
      // и все ячейки раунда 3001 обязаны стать «не участвовал» (offer_id null).
      // Разнос (§2.6): у раунда без offer-смет счётчик обязан стать null.
      return {
        ...sampleTenderCard,
        rounds: [{ ...round1, latest_job: null, current_job_id: null, unallocated_pending_sections: null }, round2],
        cells: sampleTenderCard.cells.map((cell) =>
          cell.round_id === round1.id
            ? { ...cell, offer_id: null, estimate_id: null, total_including_vat: null }
            : cell
        ),
      };

    case "changed":
      // Состав после загрузки изменился (например участника удалили): job есть,
      // но он больше не "текущий" — а ячейка (3001, 501) со сметой остаётся как
      // была в фикстуре (её никто не трогал).
      return {
        ...sampleTenderCard,
        rounds: [{ ...round1, current_job_id: null }, round2],
      };

    case "both-loaded":
      // Плитки выбора для свода (спека свода §2.1, задача 7): у Альфы смета в
      // ОБОИХ раундах, а не только в первом — иначе клик по имени участника
      // выбирал бы одну плитку и тест не отличил бы «выбрать все сметы» от
      // «выбрать единственную».
      return {
        ...sampleTenderCard,
        rounds: [round1, { ...round2, unallocated_pending_sections: 0 }],
        cells: sampleTenderCard.cells.map((cell) =>
          cell.round_id === round2.id && cell.package_id === 501
            ? { ...cell, ...stateCell(7003, 8003, "916.67", "1100.00") }
            : cell
        ),
        verdict: { kind: "lowest", round_id: round2.id, package_id: 501, ranked: 1, unranked: 0, second: null },
      };

    case "both-loaded-with-beta":
      // То же самое плюс у Беты тоже смета во втором раунде (была только
      // offer_id без estimate_id) — доказывает, что чужая плитка недоступна
      // именно потому, что выбор уже сделан по другому участнику, а не потому,
      // что у Беты вообще нет плиток.
      return {
        ...sampleTenderCard,
        rounds: [round1, { ...round2, unallocated_pending_sections: 0 }],
        cells: sampleTenderCard.cells.map((cell) => {
          if (cell.round_id === round2.id && cell.package_id === 501) {
            return { ...cell, ...stateCell(7003, 8003, "916.67", "1100.00") };
          }
          if (cell.round_id === round2.id && cell.package_id === 502) {
            return { ...cell, ...stateCell(7002, 8002, "1083.33", "1300.00") };
          }
          return cell;
        }),
        participants: sampleTenderCard.participants.map((participant) => ({
          ...participant,
          final:
            participant.package_id === 501
              ? { rank: 1, to_lowest: { pct: "0.0", amount: { net: "0.00", shown: "0.00" } } }
              : { rank: 2, to_lowest: { pct: "18.2", amount: { net: "166.66", shown: "200.00" } } },
        })),
        verdict: {
          kind: "lowest",
          round_id: round2.id,
          package_id: 501,
          ranked: 2,
          unranked: 0,
          second: { package_id: 502, rank: 2, pct: "18.2", amount: { net: "166.66", shown: "200.00" } },
        },
      };

    case "second-round-no-estimate":
      // Альфа участвовала во втором раунде (offer_id есть), но смета туда не
      // загрузилась (estimate_id остаётся null — "нет сметы"). Клик по имени
      // участника обязан взять только первую смету (задача 7, находка ревью):
      // фильтр по обоим id — не только по offer_id — иначе предложение без
      // сметы попало бы в выбор молча, без единой плитки на экране.
      return {
        ...sampleTenderCard,
        rounds: [round1, { ...round2, unallocated_pending_sections: null }],
        cells: sampleTenderCard.cells.map((cell) =>
          cell.round_id === round2.id && cell.package_id === 501 ? { ...cell, offer_id: 7003 } : cell
        ),
      };
  }
}

/**
 * Значение линии `shown_per_sqm` медианы «Итого» в режиме `single` — заранее
 * посчитанная строка-константа (Global Constraint 1 плана: денежная
 * арифметика в JS, включая `Number()` над деньгами, запрещена).
 *
 * Посчитано ВРУЧНУЮ для value медианы фикстуры `sampleComparison.totals_medians`
 * ("1501.88") при ЭФФЕКТИВНОЙ ставке показа `rate_preselected` ("20.00" —
 * подставляется обработчиком, когда запрос не задал `single_rate` своим
 * значением): `net_to_gross(net, target) = net * (100 + target) / 100`
 * (`backend/money/vat.py`), то есть 1501.88 * 120 / 100 = 180225.60 / 100 =
 * 1802.2560.
 *
 * Годится ТОЛЬКО для этого значения медианы: если фикстура когда-нибудь
 * изменит "1501.88", константу нужно пересчитать вручную ещё раз — здесь
 * нет обратной проверки.
 */
const TOTALS_MEDIAN_SINGLE_SHOWN_PER_SQM = "1802.2560";

/**
 * Добавляет `shown_per_sqm` медиане «Итого» по правилу присутствия спеки
 * диаграммы §2.8 (DoD 22б): ключ ЕСТЬ при `net` и `single`, ЕГО НЕТ при `own`.
 * В режиме `net` значение равно самому `value` (сервер отражает нетто без
 * пересчёта — `_shown_per_sqm_value`); в режиме `single` — заранее посчитанная
 * константа выше, `null`, если `value` сам `null` (правило самосогласованности
 * задачи: «значение `null`, только если `value` равно `null`»).
 */
function totalsMedianWithShownPerSqm(
  median: ComparisonMedian,
  vatMode: ComparisonVatMode
): ComparisonMedian {
  if (vatMode === "own") return median;
  const shownPerSqm =
    median.value === null
      ? null
      : vatMode === "net"
        ? median.value
        : TOTALS_MEDIAN_SINGLE_SHOWN_PER_SQM;
  return { ...median, shown_per_sqm: shownPerSqm };
}

/** `totalsMedianWithShownPerSqm` над ВСЕМИ трёх корзинами `totals_medians`. */
export function totalsMediansWithMode(
  medians: Comparison["totals_medians"],
  vatMode: ComparisonVatMode
): Comparison["totals_medians"] {
  return {
    base: totalsMedianWithShownPerSqm(medians.base, vatMode),
    amendments: totalsMedianWithShownPerSqm(medians.amendments, vatMode),
    total: totalsMedianWithShownPerSqm(medians.total, vatMode),
  };
}

/**
 * Приведённый агрегат сравнения — из номинального, УМНОЖЕНИЕМ (спека §2.5).
 *
 * Множители у двух рядов РАЗНЫЕ намеренно: одинаковые означали бы, что селектор
 * меняет подпись, не меняя чисел, — та же ложь, только незаметнее (дефект макета,
 * §7 спеки). Поэтому тест «смена ряда меняет и подпись, и числа» на этой фикстуре
 * доказуем.
 *
 * Первая колонка получает РАСХОЖДЕНИЕ множителей (`inflation_coefficient: null`
 * плюс `inflation_factors`): случай «в договоре ДГП 2024 года и ДС 2026-го» на
 * стенде не воспроизводится вовсе — допсоглашений там ноль, — и без фикстуры чип
 * «разные» остался бы непроверенным.
 *
 * **Номинал (спека §2.8, §2.10, DoD 13/17)** приезжает ТОЛЬКО здесь — это
 * единственный путь, где приведение вообще посчитано (`seriesId` задан). У
 * `totals[]` номинал — денежное подмножество ИСХОДНОЙ (нескаленной) ячейки
 * `base.totals[]`, БЕЗ `state`/`deviation_pct` (`_nominal_bucket_cell_dict`);
 * строки дерева (`rows[].cells[]`) номинала не получают вовсе (DoD 17), и
 * `scaleCells` их сериализатор НЕ трогает. У `totals_medians[bucket]` номинал —
 * `{value, shown_per_sqm?}` той же, ДОНОМИНАЛЬНОЙ, медианы (`base.totals_medians`,
 * которая уже несёт `shown_per_sqm` по правилу присутствия выше).
 *
 * **`totals_medians` ОБЯЗАН масштабироваться тем же `factor`, что и `totals`**
 * (смежный дефект, найденный ревью: до этой правки медиана приезжала
 * номинальной, то есть равной самой себе после приведения — столбцы сдвигались,
 * линия медианы нет, что противоречит DoD 16 и обесценивает DoD 23). Множитель
 * применяется к `value` И к `shown_per_sqm` одинаково: `net_to_gross` линеен по
 * нетто (`net_to_gross(net·k, ставка) = net_to_gross(net, ставка)·k`), поэтому
 * масштабирование обеих величин ОДНИМ И ТЕМ ЖЕ точным умножением строк
 * (`multiplyDecimalStrings`, тот же приём, что у `scaleCell` ниже) даёт то же
 * число, что дал бы пересчёт `net_to_gross` от уже приведённого нетто — без
 * повторного деления и без второй захардкоженной константы.
 */
function adjustedComparison(
  base: Comparison,
  seriesId: number,
  targetMonth: string | null
): Comparison {
  const factor = seriesId === 2 ? "1.2670" : "1.1744";
  const seriesName =
    sampleInflationSeries.find((row) => row.id === seriesId)?.name ?? "неизвестный ряд";
  const month = targetMonth ?? "2026-08";

  const scale = (value: string | null): string | null =>
    value === null ? null : multiplyDecimalStrings(value, factor);

  const scaleCell = (cell: ComparisonBucketCell): ComparisonBucketCell => ({
    ...cell,
    net: scale(cell.net),
    shown: scale(cell.shown),
    net_per_sqm: scale(cell.net_per_sqm),
    shown_per_sqm: scale(cell.shown_per_sqm),
  });

  const scaleCells = (cells: Comparison["totals"]): Comparison["totals"] =>
    cells.map((cell) => ({
      ...cell,
      base: scaleCell(cell.base),
      amendments: scaleCell(cell.amendments),
      total: scaleCell(cell.total),
    }));

  /** Денежное подмножество НОМИНАЛЬНОЙ ячейки — вход `nominal` у `totals[]`. */
  const nominalCellDict = (cell: ComparisonBucketCell) => ({
    net: cell.net,
    shown: cell.shown,
    net_per_sqm: cell.net_per_sqm,
    shown_per_sqm: cell.shown_per_sqm,
  });

  /** `scaleCell` ПЛЮС `nominal` — ТОЛЬКО для `totals[]` (DoD 17: строки его не несут). */
  const scaleCellWithNominal = (cell: ComparisonBucketCell): ComparisonBucketCell => ({
    ...scaleCell(cell),
    nominal: nominalCellDict(cell),
  });

  const scaleTotalsCells = (cells: Comparison["totals"]): Comparison["totals"] =>
    cells.map((cell) => ({
      ...cell,
      base: scaleCellWithNominal(cell.base),
      amendments: scaleCellWithNominal(cell.amendments),
      total: scaleCellWithNominal(cell.total),
    }));

  /** Денежное подмножество НОМИНАЛЬНОЙ медианы — вход `nominal` у `totals_medians`. */
  const nominalMedianDict = (median: ComparisonMedian): { value: string | null; shown_per_sqm?: string | null } => {
    const out: { value: string | null; shown_per_sqm?: string | null } = { value: median.value };
    if (median.shown_per_sqm !== undefined) out.shown_per_sqm = median.shown_per_sqm;
    return out;
  };

  /** Медиана «Итого» масштабированная ПЛЮС `nominal` доскаленной (см. докстроку выше). */
  const scaleTotalsMedian = (median: ComparisonMedian): ComparisonMedian => ({
    ...median,
    value: scale(median.value),
    ...(median.shown_per_sqm !== undefined ? { shown_per_sqm: scale(median.shown_per_sqm) } : {}),
    nominal: nominalMedianDict(median),
  });

  return {
    ...base,
    caption: `${base.caption} Цены приведены к августу 2026 по ряду «${seriesName}».`,
    columns: base.columns.map((column, index) =>
      index === 0
        ? {
            ...column,
            inflation_coefficient: null,
            inflation_factors: [
              { label: "ДГП", coefficient: factor },
              { label: "ДС №1", coefficient: "1.0000" },
            ],
          }
        : { ...column, inflation_coefficient: factor }
    ),
    rows: base.rows.map((row) => ({
      ...row,
      cells: scaleCells(row.cells),
      medians: {
        base: { ...row.medians.base, value: scale(row.medians.base.value) },
        amendments: { ...row.medians.amendments, value: scale(row.medians.amendments.value) },
        total: { ...row.medians.total, value: scale(row.medians.total.value) },
      },
    })),
    totals: scaleTotalsCells(base.totals),
    totals_medians: {
      base: scaleTotalsMedian(base.totals_medians.base),
      amendments: scaleTotalsMedian(base.totals_medians.amendments),
      total: scaleTotalsMedian(base.totals_medians.total),
    },
    inflation: {
      series_id: seriesId,
      series_name: seriesName,
      series_note: sampleInflationSeries.find((row) => row.id === seriesId)?.note ?? null,
      series_updated_at: "2026-01-12T10:00:00+03:00",
      target_month: month,
      has_forecast: true,
      used_years: sampleInflationValues[seriesId] ?? [],
    },
  };
}


// ========== Лестница аналогов: очереди «Зоны» и «Можно отпустить» (спека 2026-11-07-analog-ladder §2.17) ==========
// Формы ответов — `crud/section_chains.py::list_chains` и `routers/semantic.py` (`/releasable-proposals`).

/** Размер страницы очередей (`section_chains.PAGE_SIZE`, `releasable.PAGE_SIZE`). */
export const LADDER_PAGE_SIZE = 50;

export interface LadderQueuesState {
  chains: SectionChainRow[];
  proposals: ReleasableProposalRow[];
  /** Query-строки `GET /section-chains` по порядку. */
  chainRequests: string[];
  /** Решения зон: `PUT /section-chains/:id/zone`. */
  zoneDecisions: Array<{ chainId: number; zone: string }>;
  /** Решения признака: `PUT …/releasable`. */
  releasableDecisions: Array<{ familyId: number; parameterId: number; body: Record<string, unknown> }>;
  /** Сколько раз вызваны `POST …/accept-all` очередей. */
  acceptAllCalls: { zones: number; releasable: number };
  /** Отпечаток, который сервер считает действующим по параметру; нет записи — отпечаток строки очереди. */
  currentHash: Record<number, string>;
}

export const ladderQueues: LadderQueuesState = {
  chains: [],
  proposals: [],
  chainRequests: [],
  zoneDecisions: [],
  releasableDecisions: [],
  acceptAllCalls: { zones: 0, releasable: 0 },
  currentHash: {},
};

export function chainRow(id: number, extra: Partial<SectionChainRow> = {}): SectionChainRow {
  return {
    id,
    titles: [`Корпус ${id}`, "Прочие работы"],
    zone: null,
    zone_source: null,
    proposed_zone: "aboveground",
    proposed_confidence: "0.62",
    proposed_reason: "раздел смешанный",
    job_status: null,
    rows_kp: 412,
    rows_contracts: 0,
    sample_titles: ["Монтаж ограждения кровли", "Устройство приямков"],
    ...extra,
  };
}

export function releasableRow(
  familyId: number,
  familyTitle: string,
  parameterId: number,
  parameterName: string,
  extra: Partial<ReleasableProposalRow> = {}
): ReleasableProposalRow {
  return {
    family: { id: familyId, title: familyTitle },
    parameter: { id: parameterId, name: parameterName },
    values: ["2 мм", "3 мм"],
    releasable: true,
    confidence: "0.71",
    reason: "цена за единицу близка",
    request_hash: `hash-${parameterId}`,
    ...extra,
  };
}

function initialChains(): SectionChainRow[] {
  return [
    chainRow(1, { titles: ["Корпус 2", "Раздел 7", "Прочие работы"], proposed_zone: "aboveground" }),
    chainRow(2, {
      titles: ["Общестроительные работы", "Временные сети"],
      proposed_zone: "whole",
      proposed_confidence: "0.81",
      rows_kp: 96,
      rows_contracts: 14,
    }),
    chainRow(3, { titles: ["Секция 3", "Этаж -1 и кровля"], proposed_zone: "unknown", proposed_confidence: "0.35", proposed_reason: "этажи под и над землёй" }),
    chainRow(4, { titles: ["Фундаменты"], zone: "underground", zone_source: "rule", proposed_zone: null, proposed_confidence: null, proposed_reason: null }),
    chainRow(5, { titles: ["Благоустройство"], zone: "territory", zone_source: "model", proposed_zone: null, proposed_confidence: null, proposed_reason: null }),
    chainRow(6, { titles: ["Прочие затраты"], proposed_zone: null, proposed_confidence: null, proposed_reason: null, job_status: "error" }),
  ];
}

function initialProposals(): ReleasableProposalRow[] {
  return [
    releasableRow(1, "Гидроизоляция фундаментов", 11, "Толщина"),
    releasableRow(1, "Гидроизоляция фундаментов", 12, "Тип материала", { releasable: false, confidence: "0.88", reason: "разные технологии" }),
    releasableRow(2, "Устройство жб конструкций", 21, "Тип конструкции", { releasable: false, confidence: "0.93", reason: "" }),
  ];
}

/** Вызывается из `resetHandlerState`. */
export function resetLadderQueues() {
  ladderQueues.chains = initialChains();
  ladderQueues.proposals = initialProposals();
  ladderQueues.chainRequests = [];
  ladderQueues.zoneDecisions = [];
  ladderQueues.releasableDecisions = [];
  ladderQueues.acceptAllCalls = { zones: 0, releasable: 0 };
  ladderQueues.currentHash = {};
}
resetLadderQueues();

function chainMatchesFilter(chain: SectionChainRow, filter: string): boolean {
  switch (filter) {
    case "disputed":
      return chain.zone === null && chain.proposed_zone !== null;
    case "undetermined":
      return chain.zone === null && chain.proposed_zone === null;
    case "rule":
    case "model":
    case "human":
      return chain.zone_source === filter;
    default:
      return true;
  }
}

/** Спорная цепочка с конкретным ответом модели: её принимает «Принять все» (без «не знаю»). */
function isAcceptableChain(chain: SectionChainRow): boolean {
  return chain.zone === null && chain.proposed_zone !== null && chain.proposed_zone !== "unknown";
}

const ladderHandlers = [
  http.get("/api/v1/semantic/section-chains", ({ request }) => {
    const url = new URL(request.url);
    ladderQueues.chainRequests.push(url.search);
    const filter = url.searchParams.get("filter") ?? "disputed";
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const page = Number(url.searchParams.get("page") ?? "1");
    const matched = ladderQueues.chains.filter(
      (c) => chainMatchesFilter(c, filter) && (q === "" || c.titles.join(" / ").toLowerCase().includes(q))
    );
    const start = (page - 1) * LADDER_PAGE_SIZE;
    return HttpResponse.json({
      items: matched.slice(start, start + LADDER_PAGE_SIZE),
      total: matched.length,
      acceptable_total: ladderQueues.chains.filter(isAcceptableChain).length,
    });
  }),
  http.get("/api/v1/semantic/section-chains/:id", ({ params }) => {
    const chain = ladderQueues.chains.find((c) => c.id === Number(params.id));
    if (!chain)
      return HttpResponse.json({ detail: { code: "not_found", message: "нет цепочки" } }, { status: 404 });
    return HttpResponse.json(chain);
  }),
  http.post("/api/v1/semantic/section-chains/accept-all", () => {
    ladderQueues.acceptAllCalls.zones += 1;
    const targets = ladderQueues.chains.filter(isAcceptableChain);
    for (const chain of targets) {
      chain.zone = chain.proposed_zone as SectionChainRow["zone"];
      chain.zone_source = "human";
      chain.proposed_zone = null;
      chain.proposed_confidence = null;
      chain.proposed_reason = null;
    }
    return HttpResponse.json({ accepted: targets.length, skipped: 0 });
  }),
  http.post("/api/v1/semantic/releasable-proposals/accept-all", () => {
    ladderQueues.acceptAllCalls.releasable += 1;
    const accepted = ladderQueues.proposals.length;
    ladderQueues.proposals = [];
    return HttpResponse.json({ accepted, stale: 0, failed: 0 });
  }),
  http.put("/api/v1/semantic/section-chains/:id/zone", async ({ params, request }) => {
    const chainId = Number(params.id);
    const body = (await request.json()) as { zone: string };
    ladderQueues.zoneDecisions.push({ chainId, zone: body.zone });
    if (!["underground", "aboveground", "territory", "whole"].includes(body.zone)) {
      return HttpResponse.json({ detail: { code: "invalid_zone", message: "invalid_zone" } }, { status: 422 });
    }
    const chain = ladderQueues.chains.find((c) => c.id === chainId);
    if (!chain) return HttpResponse.json({ detail: { code: "not_found", message: "нет цепочки" } }, { status: 404 });
    chain.zone = body.zone as SectionChainRow["zone"];
    chain.zone_source = "human";
    chain.proposed_zone = null;
    chain.proposed_confidence = null;
    chain.proposed_reason = null;
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("/api/v1/semantic/releasable-proposals", ({ request }) => {
    const page = Number(new URL(request.url).searchParams.get("page") ?? "1");
    const start = (page - 1) * LADDER_PAGE_SIZE;
    return HttpResponse.json({
      items: ladderQueues.proposals.slice(start, start + LADDER_PAGE_SIZE),
      total: ladderQueues.proposals.length,
    });
  }),
  http.put("/api/v1/semantic/families/:fid/parameters/:pid/releasable", async ({ params, request }) => {
    const familyId = Number(params.fid);
    const parameterId = Number(params.pid);
    const body = (await request.json()) as { releasable: boolean; request_hash?: string };
    ladderQueues.releasableDecisions.push({ familyId, parameterId, body });
    const row = ladderQueues.proposals.find((p) => p.parameter.id === parameterId);
    const expected = ladderQueues.currentHash[parameterId] ?? row?.request_hash;
    // Сервер при устаревшем отпечатке коммитит удаление предложения и отвечает отказом.
    ladderQueues.proposals = ladderQueues.proposals.filter((p) => p.parameter.id !== parameterId);
    if (body.request_hash !== undefined && body.request_hash !== expected) {
      return HttpResponse.json({ detail: { code: "proposal_stale", message: "proposal_stale" } }, { status: 409 });
    }
    return new HttpResponse(null, { status: 204 });
  }),
];

/**
 * Состояние «сервера» для «Объект первым»: виды работ и библиотека картинок.
 * Мутируется командами, чтобы перечитанный список показывал уже новое (иначе
 * обработчик, не меняющий список, прятал бы поведение, зависящее от перечитывания).
 * Сбрасывается в `resetHandlerState()`.
 */
export const objectFirstState: { workTypes: WorkType[]; objectImages: ObjectImage[] } = {
  workTypes: sampleWorkTypes.map((w) => ({ ...w })),
  objectImages: sampleObjectImages.map((i) => ({ ...i, objects: [...i.objects] })),
};

function resetObjectFirstState() {
  objectFirstState.workTypes = sampleWorkTypes.map((w) => ({ ...w }));
  objectFirstState.objectImages = sampleObjectImages.map((i) => ({ ...i, objects: [...i.objects] }));
}

function workTypeRef(id: unknown): { id: number; title: string } | null {
  const found = objectFirstState.workTypes.find((w) => w.id === Number(id));
  return found ? { id: found.id, title: found.title } : null;
}

function imageRef(id: unknown): { id: number; title: string; width: number; height: number } | null {
  const found = objectFirstState.objectImages.find((i) => i.id === Number(id));
  return found ? { id: found.id, title: found.title, width: found.width, height: found.height } : null;
}

export const handlers = [
  // Ведомости: список (с отбором по объекту) и одна проверка.
  http.get("/api/v1/sheets", ({ request }) => {
    const objectId = new URL(request.url).searchParams.get("object_id");
    const list = sampleSheetList();
    return HttpResponse.json(objectId === null ? list : list.filter((s) => String(s.object?.id) === objectId));
  }),
  http.get("/api/v1/sheets/:id", ({ params }) =>
    params.id === "1"
      ? HttpResponse.json(sampleSheet())
      : HttpResponse.json({ detail: { code: "not_found", message: "Ведомость не найдена." } }, { status: 404 })
  ),
  http.get("/api/v1/sheets/:id/outgoing", () => HttpResponse.json(sampleOutgoing())),
  http.get("/api/v1/sheets/:id/estimate", () => HttpResponse.json(sampleEstimate())),
  // Виды разделов: по умолчанию их нет, описание в раскрытии раздела не показывается.
  http.get("/api/v1/section-kinds", () => HttpResponse.json([])),
  ...ladderHandlers,
  http.get("/api/health", () => HttpResponse.json({ status: "ok" })),

  // Auth
  http.get("/api/auth/me", () =>
    HttpResponse.json({ id: 1, email: "test@example.com", role: "admin" })
  ),
  http.post("/api/auth/login", () => HttpResponse.json({ status: "ok" })),
  http.post("/api/auth/logout", () => HttpResponse.json({ status: "ok" })),
  http.post("/api/auth/refresh", () => HttpResponse.json({ status: "ok" })),

  // Units
  http.get("/api/units", () =>
    HttpResponse.json([
      { id: 1, code: "TON", name: "Тонна", symbol: "т", dimension: "mass", base_unit_id: null },
      { id: 3, code: "M3", name: "Куб. метр", symbol: "м³", dimension: "volume", base_unit_id: null },
      { id: 5, code: "M2", name: "Кв. метр", symbol: "м²", dimension: "area", base_unit_id: null },
    ])
  ),

  // Admin: пользователи
  http.get("/api/admin/users", ({ request }) => {
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const pageNo = Number(url.searchParams.get("page") ?? 1) || 1;
    const page_size = Number(url.searchParams.get("page_size") ?? 20) || 20;
    const filtered = q
      ? sampleAdminUsers.filter((u) => u.email.toLowerCase().includes(q))
      : sampleAdminUsers;
    const start = (pageNo - 1) * page_size;
    return HttpResponse.json({
      items: filtered.slice(start, start + page_size),
      total: filtered.length,
      page: pageNo,
      page_size,
    });
  }),
  http.post("/api/admin/users", async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return HttpResponse.json(
      {
        id: 100,
        email: body.email ?? "new@example.com",
        role: body.role ?? "member",
        is_active: body.is_active ?? true,
      },
      { status: 201 }
    );
  }),
  http.patch("/api/admin/users/:id", async ({ params, request }) => {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(body, "role") && body.role === null) {
      return HttpResponse.json({ detail: "Поле role не может быть null" }, { status: 422 });
    }
    if (Object.prototype.hasOwnProperty.call(body, "is_active") && body.is_active === null) {
      return HttpResponse.json({ detail: "Поле is_active не может быть null" }, { status: 422 });
    }
    return HttpResponse.json({
      id: Number(params.id),
      email: "a.petrov@example.com",
      role: (body.role as string) ?? "admin",
      is_active: (body.is_active as boolean) ?? true,
    });
  }),
  http.post("/api/admin/users/:id/reset-password", ({ params }) =>
    HttpResponse.json({ id: Number(params.id), email: "a.petrov@example.com", password: "Xk7m-Pq9L-vf2Z" })
  ),

  // --- Справочники (фаза 5) ---
  http.get("/api/v1/rate-classes", () => HttpResponse.json(sampleRateClasses)),
  http.post("/api/v1/rate-classes", async ({ request }) => {
    const body = (await request.json()) as { title: string; description?: string | null };
    if (sampleRateClasses.some((c) => c.title === body.title)) {
      return HttpResponse.json(
        { detail: "Класс объектов с таким названием уже есть." },
        { status: 409 }
      );
    }
    return HttpResponse.json(
      {
        id: 3,
        title: body.title,
        description: body.description ?? null,
        contracts_count: 0,
        objects_count: 0,
        standards_count: 0,
        created_at: null,
        updated_at: null,
      },
      { status: 201 }
    );
  }),
  http.delete("/api/v1/rate-classes/:id", ({ params }) => {
    const rateClass = sampleRateClasses.find((c) => c.id === Number(params.id));
    if (rateClass && (rateClass.objects_count > 0 || rateClass.standards_count > 0)) {
      return HttpResponse.json(
        {
          detail: {
            code: "rate_class_in_use",
            message: `Класс задан у объектов (${rateClass.objects_count}) и нормативов (${rateClass.standards_count}) — удалить нельзя.`,
          },
        },
        { status: 409 }
      );
    }
    return new HttpResponse(null, { status: 204 });
  }),

  http.get("/api/v1/objects", ({ request }) => {
    const q = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
    const items = q
      ? sampleObjects.filter((o) =>
          `${o.title} ${o.address}`.toLowerCase().includes(q)
        )
      : sampleObjects;
    return HttpResponse.json(page(items));
  }),
  http.get("/api/v1/objects/:id", ({ params }) => {
    const found = sampleObjects.find((o) => o.id === Number(params.id));
    if (!found) {
      return HttpResponse.json({ detail: `Объект ${params.id} не найден.` }, { status: 404 });
    }
    return HttpResponse.json(found);
  }),
  http.post("/api/v1/objects", async ({ request }) => {
    const body = (await request.json()) as { title: string; image_id?: number | null };
    return HttpResponse.json(
      {
        id: 11,
        title: body.title,
        address: "",
        rate_class_id: null,
        rate_class_title: null,
        area_aboveground_sp: null,
        area_underground_sp: null,
        area_total_sp: null,
        area_useful_sp: null,
        contracts_count: 0,
        tenders_count: 0,
        image: body.image_id == null ? null : imageRef(body.image_id),
        can_delete: true,
        created_at: null,
        updated_at: null,
      },
      { status: 201 }
    );
  }),
  http.patch("/api/v1/objects/:id", async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    const found = sampleObjects.find((o) => o.id === Number(params.id));
    const merged: Record<string, unknown> = {
      ...(found ?? sampleObjects[0]),
      ...body,
      id: Number(params.id),
    };
    if (Object.prototype.hasOwnProperty.call(body, "image_id")) {
      merged.image = body.image_id == null ? null : imageRef(body.image_id);
    }
    return HttpResponse.json(merged);
  }),
  // Карточка объекта (спека «Объект первым» §3.4): запись объекта и по одной строке
  // тендера и договора, достаточно для проверки формы заголовка и ссылок.
  http.get("/api/v1/objects/:id/card", ({ params }) => {
    const found = sampleObjects.find((o) => o.id === Number(params.id));
    if (!found) {
      return HttpResponse.json({ detail: `Объект ${params.id} не найден.` }, { status: 404 });
    }
    return HttpResponse.json({ object: found, tenders: [], contracts: [] });
  }),
  http.delete("/api/v1/objects/:id", ({ params }) => {
    const found = sampleObjects.find((o) => o.id === Number(params.id));
    if (found && !found.can_delete) {
      return HttpResponse.json(
        {
          detail: `Объект «${found.title}» удалить нельзя: на него ссылаются договоры (${found.contracts_count}) и тендеры (${found.tenders_count}).`,
        },
        { status: 409 }
      );
    }
    return new HttpResponse(null, { status: 204 });
  }),

  // --- Виды работ (спека «Объект первым» §3.1) ---
  http.get("/api/v1/work-types", () => HttpResponse.json(objectFirstState.workTypes)),
  http.post("/api/v1/work-types", async ({ request }) => {
    const body = (await request.json()) as { title: string };
    const title = body.title.trim();
    if (objectFirstState.workTypes.some((w) => w.title.toLowerCase() === title.toLowerCase())) {
      return HttpResponse.json({ detail: "Вид работ с таким названием уже есть." }, { status: 409 });
    }
    const created: WorkType = {
      id: Math.max(0, ...objectFirstState.workTypes.map((w) => w.id)) + 1,
      title,
      tenders_count: 0,
      contracts_count: 0,
      created_at: "2026-12-01T12:00:00Z",
      updated_at: "2026-12-01T12:00:00Z",
    };
    objectFirstState.workTypes.push(created);
    return HttpResponse.json(created, { status: 201 });
  }),
  http.patch("/api/v1/work-types/:id", async ({ params, request }) => {
    const body = (await request.json()) as { title: string };
    const found = objectFirstState.workTypes.find((w) => w.id === Number(params.id));
    if (!found) {
      return HttpResponse.json({ detail: `Вид работ ${params.id} не найден.` }, { status: 404 });
    }
    found.title = body.title.trim();
    return HttpResponse.json(found);
  }),
  http.delete("/api/v1/work-types/:id", ({ params }) => {
    const found = objectFirstState.workTypes.find((w) => w.id === Number(params.id));
    if (!found) {
      return HttpResponse.json({ detail: `Вид работ ${params.id} не найден.` }, { status: 404 });
    }
    if (found.tenders_count > 0 || found.contracts_count > 0) {
      return HttpResponse.json(
        {
          detail: `Вид работ «${found.title}» удалить нельзя: на него ссылаются тендеры (${found.tenders_count}) и договоры (${found.contracts_count}).`,
        },
        { status: 409 }
      );
    }
    objectFirstState.workTypes = objectFirstState.workTypes.filter((w) => w.id !== found.id);
    return new HttpResponse(null, { status: 204 });
  }),

  // --- Библиотека картинок объектов (спека «Объект первым» §3.6) ---
  http.get("/api/v1/object-images", () => HttpResponse.json(objectFirstState.objectImages)),
  http.post("/api/v1/object-images", async ({ request }) => {
    // Имя файла из тела не достать: под jsdom `File` не тот, что признаёт undici внутри
    // msw, и в multipart приходит `filename="blob"` (см. обработчик загрузки сметы).
    // Сервер при пустом имени называет картинку «Картинка» (спека §3.6, п. 8) — так и здесь.
    await request.text();
    const created: ObjectImage = {
      id: Math.max(0, ...objectFirstState.objectImages.map((i) => i.id)) + 1,
      title: "Картинка",
      width: 1600,
      height: 900,
      cover_bytes: 150000,
      uploaded_by_email: "test@example.com",
      created_at: "2026-12-01T12:00:00Z",
      objects: [],
    };
    objectFirstState.objectImages.push(created);
    return HttpResponse.json({ image: created, existing: false }, { status: 201 });
  }),
  http.patch("/api/v1/object-images/:id", async ({ params, request }) => {
    const body = (await request.json()) as { title: string };
    const found = objectFirstState.objectImages.find((i) => i.id === Number(params.id));
    if (!found) {
      return HttpResponse.json({ detail: `Картинка ${params.id} не найдена.` }, { status: 404 });
    }
    found.title = body.title.trim();
    return HttpResponse.json(found);
  }),
  http.delete("/api/v1/object-images/:id", ({ params }) => {
    const found = objectFirstState.objectImages.find((i) => i.id === Number(params.id));
    if (!found) {
      return HttpResponse.json({ detail: `Картинка ${params.id} не найдена.` }, { status: 404 });
    }
    if (found.objects.length > 0) {
      return HttpResponse.json(
        {
          detail: {
            code: "image_in_use",
            message: `Картинку используют объекты: ${found.objects.map((o) => o.title).join(", ")}.`,
            objects: found.objects,
          },
        },
        { status: 409 }
      );
    }
    objectFirstState.objectImages = objectFirstState.objectImages.filter((i) => i.id !== found.id);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get("/api/v1/contractors", ({ request }) => {
    const q = (new URL(request.url).searchParams.get("q") ?? "").trim().toLowerCase();
    const items = q
      ? sampleContractors.filter((c) => `${c.title} ${c.inn}`.toLowerCase().includes(q))
      : sampleContractors;
    return HttpResponse.json(page(items));
  }),
  http.post("/api/v1/contractors", async ({ request }) => {
    const body = (await request.json()) as { title: string; inn: string };
    return HttpResponse.json(
      {
        id: 21,
        title: body.title,
        inn: body.inn,
        address: "",
        accreditation: "",
        contracts_count: 0,
        created_at: null,
        updated_at: null,
      },
      { status: 201 }
    );
  }),

  // --- Подозрительные строки: по умолчанию пусто, тест подставляет свой ответ через `server.use` ---
  http.get("/api/v1/suspicious-lines/counts", () => HttpResponse.json({ total: 0, by_contract: {} })),
  http.get("/api/v1/suspicious-lines", () =>
    HttpResponse.json({ unresolved: [], resolved: [], contracts: [] })
  ),

  // --- Договоры ---
  http.get("/api/v1/contracts", ({ request }) => {
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const rateClassId = url.searchParams.get("rate_class_id");
    let items = sampleContracts;
    if (q) {
      items = items.filter((c) =>
        [c.contract_number, c.title ?? "", c.object_title, c.contractor_title]
          .join(" ")
          .toLowerCase()
          .includes(q)
      );
    }
    if (rateClassId) {
      items = items.filter((c) => c.rate_class_id === Number(rateClassId));
    }
    return HttpResponse.json(page(items));
  }),
  http.get("/api/v1/contracts/:id/import-jobs", () =>
    HttpResponse.json([...sampleImportJobs, sampleFailedJob, sampleRunningJob])
  ),
  /**
   * Ветка строки в смете договора. Режим, ставка, ряд и месяц отражаются в ответе эхом —
   * без этого тест не отличил бы «страница прочитала адрес» от «пришёл один и тот же
   * ответ»; цены от режима не пересчитываются (их считает сервер, крестики — в его тестах).
   * Месяц без `target_month` — по этапу строки КП, иначе «2025-08».
   */
  http.get("/api/v1/contracts/:contractId/lines/:positionItemId", ({ params, request }) => {
    const url = new URL(request.url);
    handlerState.contractLineRequests.push(url.search);
    if (Number(params.contractId) !== sampleContractLine.contract.id) {
      return HttpResponse.json({ detail: "Договор не найден." }, { status: 404 });
    }
    if (Number(params.positionItemId) !== sampleContractLine.line_id) {
      return HttpResponse.json(
        { detail: { code: "line_not_found", message: "Строки нет в смете договора." } },
        { status: 404 }
      );
    }
    const kpLine = url.searchParams.get("kp_line");
    if (kpLine !== null && Number(kpLine) !== sampleContractLineOrigin.kp_line_id) {
      return HttpResponse.json(
        { detail: { code: "kp_line_not_found", message: "Строки КП нет." } },
        { status: 404 }
      );
    }
    const vatMode = (url.searchParams.get("vat_mode") ?? "own") as ComparisonVatMode;
    const seriesId = url.searchParams.get("inflation_series_id");
    const series = sampleInflationSeries.find((row) => String(row.id) === seriesId);
    const origin = kpLine === null ? null : sampleContractLineOrigin;
    return HttpResponse.json({
      ...sampleContractLine,
      prices: {
        ...sampleContractLine.prices,
        vat_mode: vatMode,
        single_rate:
          vatMode === "single" ? (url.searchParams.get("single_rate") ?? origin?.kp_rate ?? "20") : null,
      },
      inflation: series
        ? {
            series_id: series.id,
            series_name: series.name,
            target_month: url.searchParams.get("target_month") ?? origin?.target_month ?? "2025-08",
            factor: "1.1307",
          }
        : null,
      origin,
    });
  }),
  http.get("/api/v1/contracts/:id", ({ params }) => {
    if (Number(params.id) !== sampleContractCard.id) {
      return HttpResponse.json({ detail: "Договор не найден." }, { status: 404 });
    }
    if (handlerState.contractCardFails) {
      return HttpResponse.json(
        { detail: "Не удалось загрузить карточку договора." },
        { status: 500 }
      );
    }
    if (handlerState.contractCardEstimatesOverride === null) {
      return HttpResponse.json(sampleContractCard);
    }
    return HttpResponse.json({
      ...sampleContractCard,
      estimates: handlerState.contractCardEstimatesOverride,
    });
  }),
  http.post("/api/v1/contracts", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        ...sampleContractCard,
        id: 102,
        contract_number: body.contract_number,
        work_type: workTypeRef(body.work_type_id),
      },
      { status: 201 }
    );
  }),
  http.patch("/api/v1/contracts/:id", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...sampleContractCard, ...body };
    if (body.work_type_id !== undefined) merged.work_type = workTypeRef(body.work_type_id);
    return HttpResponse.json(merged);
  }),
  // «Взять смету из КП победителя» (спека «Объект первым» §3.5): 202 с заданием.
  http.post("/api/v1/contracts/:id/estimate-from-award", ({ params }) =>
    HttpResponse.json(
      { job: { ...jobPayload("pending"), id: 513, contract_id: Number(params.id) } },
      { status: 202 }
    )
  ),
  http.delete("/api/v1/contracts/:id", () => new HttpResponse(null, { status: 204 })),
  http.delete("/api/v1/contracts/:id/tender-award", ({ params }) => {
    handlerState.lastUnlinkedContractId = Number(params.id);
    return HttpResponse.json({ ...sampleContractCard, tender_basis: null, estimate_origin: null });
  }),

  // --- Загрузка сметы и поллинг ---
  http.post("/api/v1/estimates/upload", async ({ request }) => {
    // `request.formData()` здесь неприменим: под jsdom `File` не тот, который
    // признаёт undici внутри msw, и парсер multipart падает на ассерте
    // (`webidl.is.File`). Тело читается текстом, а нужное поле — по имени: это
    // дефект окружения, и обходить его в обработчике правильнее, чем менять
    // боевой транспорт под тест.
    const body = await request.text();
    handlerState.lastUploadReplace = /name="replace"[\s\S]*?\btrue\b/.test(body);

    if (handlerState.uploadOutcome === "conflict" && !handlerState.lastUploadReplace) {
      return HttpResponse.json(
        {
          detail:
            "Смета уже загружена (estimate_id=500); для замены повторите запрос с replace=true.",
        },
        { status: 409 }
      );
    }
    if (handlerState.uploadOutcome === "idempotent") {
      // 200, а не 202: ничего не создано и ничего не запущено (§5, правило 1).
      return HttpResponse.json(jobPayload("done"), { status: 200 });
    }
    return HttpResponse.json(jobPayload(handlerState.jobStatuses[0] ?? "pending"), {
      status: 202,
    });
  }),
  http.get("/api/v1/import-jobs/:id/file", () => {
    if (handlerState.fileOutcome === "missing") {
      return HttpResponse.json({ detail: "Задание импорта не найдено." }, { status: 404 });
    }
    if (handlerState.fileOutcome === "purged") {
      // 410: запись задания жива (это аудит), а файл удалён ретенцией (§8).
      return HttpResponse.json(
        { detail: "Файл задания удалён при очистке хранилища." },
        { status: 410 }
      );
    }
    return new HttpResponse("PK-fake-xlsx", {
      headers: { "Content-Type": "application/octet-stream" },
    });
  }),
  http.get("/api/v1/import-jobs/:id", () => {
    const index = Math.min(handlerState.jobPolls, handlerState.jobStatuses.length - 1);
    handlerState.jobPolls += 1;
    return HttpResponse.json(jobPayload(handlerState.jobStatuses[index]));
  }),

  // --- Каталог и Review ---
  http.get("/api/v1/catalog-positions", () =>
    HttpResponse.json([
      { id: 800, standard_job_title: "Кладка кирпичная", unit_id: 3, unit_code: "M3", unit_name: "Куб. метр" },
    ])
  ),
  http.get("/api/v1/review/queue", ({ request }) => {
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const withoutUnit = url.searchParams.get("without_unit") === "true";
    const sort = url.searchParams.get("sort") ?? "positions";

    let items = [...sampleReviewQueue];
    if (q) items = items.filter((i) => i.standard_job_title.toLowerCase().includes(q));
    if (withoutUnit) items = items.filter((i) => i.unit_id === null);
    items.sort((a, b) =>
      sort === "title"
        ? a.standard_job_title.localeCompare(b.standard_job_title)
        : b.position_count - a.position_count
    );
    return HttpResponse.json({ items, total: items.length, page: 1, page_size: 50 });
  }),
  http.get("/api/v1/review/targets", () =>
    HttpResponse.json([
      { id: 801, standard_job_title: "Стяжка цементная", unit_id: 5, unit_code: "M2", unit_name: "Кв. метр" },
    ])
  ),
  http.post("/api/v1/review/:id/merge", async ({ params, request }) => {
    const body = (await request.json()) as { target_id: number };
    return HttpResponse.json({
      to_review_id: Number(params.id),
      target: {
        id: body.target_id,
        standard_job_title: "Стяжка цементная",
        normalized_job_title: "стяжка цементный",
        kind: "POSITION",
        unit_id: 5,
        unit_code: "M2",
        unit_name: "Кв. метр",
      },
      moved_positions: 42,
      warnings: [],
    });
  }),
  http.post("/api/v1/review/:id/kind", async ({ params, request }) => {
    const body = (await request.json()) as { kind: string };
    return HttpResponse.json({
      id: Number(params.id),
      standard_job_title: "Стяжка неведомая",
      normalized_job_title: "стяжка неведомый",
      kind: body.kind,
      unit_id: 5,
      unit_code: "M2",
      unit_name: "Кв. метр",
    });
  }),
  http.post("/api/v1/review/batch-kind", async ({ request }) => {
    const body = (await request.json()) as { ids: number[]; kind: string };
    handlerState.lastBatch = body;
    const ids = [...body.ids].sort((a, b) => a - b);
    if (handlerState.batchSkipsFirst && ids.length > 0) {
      return HttpResponse.json({
        kind: body.kind,
        applied: ids.slice(1),
        skipped: [
          {
            id: ids[0],
            reason: `Каталожная строка ${ids[0]} имеет kind=POSITION, а операция применима к TO_REVIEW.`,
          },
        ],
      });
    }
    return HttpResponse.json({ kind: body.kind, applied: ids, skipped: [] });
  }),

  // --- Нормативы ---
  // --- Ряды индексов инфляции (спека 2026-08-18 §2.12) ----------------------
  //
  // Состояние живёт в `handlerState.inflationSeries`, потому что тесты вкладки
  // проверяют ПЕРЕХОДЫ: «В архив» обязан увести ряд из активных, а «Вернуть в
  // активные» — вернуть. На неизменяемой фикстуре второй шаг был бы недоказуем.
  http.get("/api/v1/inflation-series", ({ request }) => {
    const includeArchived = new URL(request.url).searchParams.get("include_archived");
    const rows = handlerState.inflationSeries;
    return HttpResponse.json(includeArchived ? rows : rows.filter((row) => row.is_active));
  }),

  http.get("/api/v1/inflation-series/:id/values", ({ params }) =>
    HttpResponse.json(sampleInflationValues[Number(params.id)] ?? [])
  ),

  http.post("/api/v1/inflation-series", async ({ request }) => {
    const body = (await request.json()) as {
      name: string;
      note: string | null;
      values: { year: number }[];
    };
    handlerState.lastInflationBody = body;
    const years = body.values.map((value) => value.year);
    const created: InflationSeries = {
      id: 90 + handlerState.inflationSeries.length,
      name: body.name,
      note: body.note,
      is_active: true,
      year_from: years.length > 0 ? Math.min(...years) : null,
      year_to: years.length > 0 ? Math.max(...years) : null,
      value_count: years.length,
      created_at: "2026-08-19T12:00:00+03:00",
      updated_at: "2026-08-19T12:00:00+03:00",
    };
    handlerState.inflationSeries = [...handlerState.inflationSeries, created];
    return HttpResponse.json(created, { status: 201 });
  }),

  http.patch("/api/v1/inflation-series/:id", async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastInflationBody = body;
    handlerState.inflationPatches += 1;
    const id = Number(params.id);
    const target = handlerState.inflationSeries.find((row) => row.id === id);
    if (!target) return new HttpResponse(null, { status: 404 });
    // Архивный ряд правится ТОЛЬКО телом `{is_active: true}` в одиночку (§2.10):
    // хендлер повторяет это правило, иначе тест двух шагов проходил бы и на
    // клиенте, который шлёт разморозку вместе с правкой.
    const unfreezeOnly =
      body.is_active === true && Object.keys(body).length === 1;
    if (!target.is_active && !unfreezeOnly) {
      return HttpResponse.json(
        { detail: `Ряд «${target.name}» в архиве и не правится.` },
        { status: 409 }
      );
    }
    const updated: InflationSeries = {
      ...target,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...("note" in body ? { note: (body.note as string | null) ?? null } : {}),
      ...(typeof body.is_active === "boolean" ? { is_active: body.is_active } : {}),
    };
    handlerState.inflationSeries = handlerState.inflationSeries.map((row) =>
      row.id === id ? updated : row
    );
    return HttpResponse.json(updated);
  }),

  http.get("/api/v1/rate-standards", ({ request }) => {
    const url = new URL(request.url);
    const onDate = url.searchParams.get("on_date");
    let items = sampleRateStandards;
    if (onDate) {
      // Тот же полуинтервал [valid_from, valid_to), что у EXCLUDE и VIEW.
      items = items.filter(
        (s) => s.valid_from <= onDate && (s.valid_to === null || s.valid_to > onDate)
      );
    }
    return HttpResponse.json(page(items));
  }),
  http.post("/api/v1/rate-standards", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json({ ...sampleRateStandards[0], id: 302, ...body }, { status: 201 });
  }),
  http.post("/api/v1/rate-standards/:id/reapprove", async ({ params, request }) => {
    const body = (await request.json()) as { valid_from: string; standard_unit_rate?: string };
    const previous = sampleRateStandards.find((s) => s.id === Number(params.id));
    return HttpResponse.json({
      previous: { ...previous, valid_to: body.valid_from },
      current: {
        ...previous,
        id: 303,
        standard_unit_rate: body.standard_unit_rate ?? "1075.35475",
        valid_from: body.valid_from,
        valid_to: null,
      },
    });
  }),
  http.delete("/api/v1/rate-standards/:id", () => new HttpResponse(null, { status: 204 })),

  // --- Настройки (фаза 6, §7.4) ---
  http.get("/api/v1/settings", () =>
    HttpResponse.json({ ...sampleAppSettings, passport_top_n: handlerState.passportTopN })
  ),
  http.patch("/api/v1/settings", async ({ request }) => {
    const body = (await request.json()) as { passport_top_n: number };
    // Диапазон проверяет сервер, и его отказ объясняет причину (раскладка экрана
    // паспорта фазы 6). Обработчик воспроизводит именно это поведение, а не
    // «принимает всё».
    if (
      !Number.isInteger(body.passport_top_n) ||
      body.passport_top_n < sampleAppSettings.passport_top_n_min ||
      body.passport_top_n > sampleAppSettings.passport_top_n_max
    ) {
      return HttpResponse.json(
        {
          detail:
            `Число ключевых расценок должно быть от ${sampleAppSettings.passport_top_n_min} до ` +
            `${sampleAppSettings.passport_top_n_max}. Верхняя граница — не прихоть: она ` +
            "подобрана под раскладку экрана паспорта фазы 6, а не взята произвольно.",
        },
        { status: 422 }
      );
    }
    handlerState.passportTopN = body.passport_top_n;
    return HttpResponse.json({ ...sampleAppSettings, passport_top_n: body.passport_top_n });
  }),

  // --- Аналитика (фаза 6, §6, §7.4–§7.5) ---
  // Паспорт проекта по статьям классификатора (Ф6 фазы 7, задача 6).
  http.get("/api/v1/analytics/project-passport/:contractId", () => {
    if (handlerState.projectPassportOutcome === "error") {
      return HttpResponse.json(
        { detail: "Не удалось построить паспорт проекта." },
        { status: 500 }
      );
    }
    return HttpResponse.json(projectPassportForOutcome(handlerState.projectPassportOutcome));
  }),

  // Ручной разнос разделов по статьям (спека разноса §2.6). Ответ — сводка
  // изменений, НЕ паспорт (форма паспорта объявлена ровно один раз в фикстуре).
  http.put(
    "/api/v1/estimates/:estimateId/category-overrides/:positionItemId",
    async ({ request }) => {
      const body = (await request.json().catch(() => ({}))) as {
        work_category_id?: unknown;
        note?: string | null;
      };
      if (typeof body.work_category_id !== "number") {
        return HttpResponse.json(
          { detail: "Поле work_category_id обязательно." },
          { status: 422 }
        );
      }
      return HttpResponse.json({
        chapters_updated: 1,
        additional_works_updated: 0,
        chapters_manual: 1,
      });
    }
  ),
  http.delete("/api/v1/estimates/:estimateId/category-overrides/:positionItemId", () =>
    HttpResponse.json({ chapters_updated: 1, additional_works_updated: 0, chapters_manual: 0 })
  ),

  http.get("/api/v1/analytics/dashboard", () => HttpResponse.json(sampleDashboard)),

  /**
   * Диагностики второго таба. Счётчик вызовов инкрементируется ДО ветвления по
   * исходу: тест «`member` не отправляет ни одного запроса» смотрит именно на
   * него, а не на содержимое ответа.
   */
  http.get("/api/v1/analytics/dashboard/attention", () => {
    handlerState.attentionRequests += 1;
    return HttpResponse.json(
      handlerState.attentionOutcome === "clean"
        ? sampleDashboardAttentionClean
        : sampleDashboardAttention
    );
  }),

  http.get("/api/v1/analytics/matrix", ({ request }) => {
    const url = new URL(request.url);
    if (handlerState.matrixOutcome === "no-columns") {
      return HttpResponse.json({ ...sampleMatrix, columns: [], rows: [], total: 0 });
    }
    if (handlerState.matrixOutcome === "no-rows") {
      return HttpResponse.json({ ...sampleMatrix, rows: [], total: 0 });
    }
    if (handlerState.matrixOutcome === "pending-review") {
      // Сметы загружены и расценены, но каталог ещё не разобран — состояние,
      // которое нашёл прогон стенда фазы 6.
      return HttpResponse.json({
        ...sampleMatrix,
        rows: [],
        total: 0,
        positions_pending_review: 1830,
      });
    }
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const rows = q
      ? sampleMatrix.rows.filter((r) => r.job_title.toLowerCase().includes(q))
      : sampleMatrix.rows;
    return HttpResponse.json({
      ...sampleMatrix,
      rows,
      total: rows.length,
      page: Number(url.searchParams.get("page") ?? 1),
      // Счётчик очереди НЕ зависит от `q`: он про выборку, а не про поиск.
      positions_pending_review: handlerState.positionsPendingReview,
    });
  }),

  http.get("/api/v1/analytics/matrix/cell", () => HttpResponse.json(sampleMatrixCellDetail)),

  /**
   * Сравнение договоров (спека 2026-08-17, задача 8). Выборка (`ids`/`all` +
   * фильтры) игнорируется намеренно — фикстура одна и та же, тест страницы
   * проверяет клиентское поведение (дерево, переключатели, URL), а не то,
   * что сервер умеет фильтровать (это покрыто `test_comparison_api.py`).
   * `vat_mode`/`single_rate` эхом отражаются в ответе — иначе тест
   * восстановления режима из URL не смог бы отличить «страница прочитала
   * URL» от «страница показывает то, что всегда приходит с сервера».
   */
  http.get("/api/v1/analytics/comparison", ({ request }) => {
    const url = new URL(request.url);
    const vatMode = (url.searchParams.get("vat_mode") ?? "own") as ComparisonVatMode;
    const singleRateParam = url.searchParams.get("single_rate");
    const singleRate =
      vatMode === "single" ? (singleRateParam ?? sampleComparison.rate_preselected) : null;

    const seriesId = url.searchParams.get("inflation_series_id");
    const base: Comparison = {
      ...sampleComparison,
      vat_mode: vatMode,
      single_rate: singleRate,
      // Правило присутствия §2.8/DoD 22б не зависит от приведения: ключ
      // `shown_per_sqm` обязан появляться в `net`/`single` и без него — сам
      // факт запроса приведения тут ни при чём (см. докстроку хелпера).
      totals_medians: totalsMediansWithMode(sampleComparison.totals_medians, vatMode),
    };
    if (!seriesId) return HttpResponse.json(base);

    handlerState.inflationRequests += 1;

    // Отказ приведения — структурированный `422` с кодом и контекстом (§2.12).
    // Управляется `handlerState.inflationOutcome`, потому что экран обязан
    // показать НОМИНАЛЬНЫЙ вариант с баннером, а это второй запрос: на
    // неуправляемом хендлере отличить его от первого было бы нечем.
    if (handlerState.inflationOutcome === "missing-years") {
      return HttpResponse.json(
        {
          detail: {
            code: "missing_inflation_years",
            message: "Не заданы коэффициенты за годы: 2024, 2026.",
            missing_years: [2024, 2026],
          },
        },
        { status: 422 }
      );
    }
    if (handlerState.inflationOutcome === "amendment-date") {
      return HttpResponse.json(
        {
          detail: {
            code: "amendment_date_missing",
            message: "У допсоглашений нет собственной даты подготовки: ГП-0007 ДС №1.",
            estimate_ids: [7],
          },
        },
        { status: 422 }
      );
    }

    return HttpResponse.json(
      adjustedComparison(base, Number(seriesId), url.searchParams.get("target_month"))
    );
  }),

  // --- Выгрузки §7.6 ---
  //
  // Отдаём непустой blob с настоящим media type: экран не разбирает содержимое, но
  // разбирает отказы, а `responseType: "blob"` меняет форму ответа axios — на
  // JSON-заглушке этого пути было бы не видно. Параметры запроса сохраняются в
  // состоянии, чтобы тест мог проверить, что фильтры доехали до сервера.
  http.get("/api/v1/reports/contract-summary", ({ request }) => {
    const url = new URL(request.url);
    handlerState.lastReportRequest = {
      report: "contract-summary",
      params: Object.fromEntries(url.searchParams),
    };
    return new HttpResponse(new Blob(["xlsx-stub"]), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    });
  }),
  /**
   * Третий файл §7.6 (`AGENTS.md` v6.8) — выгрузка сравнения. Параметры
   * сохраняются тем же способом, что у двух других: тест страницы сравнения
   * проверяет, что лист запрошен с ТЕМ ЖЕ режимом НДС, что открыт на экране,
   * иначе числа файла и экрана разошлись бы (спека §2.7).
   */
  http.get("/api/v1/reports/comparison", ({ request }) => {
    const url = new URL(request.url);
    handlerState.lastReportRequest = {
      report: "comparison",
      params: Object.fromEntries(url.searchParams),
    };
    return new HttpResponse(new Blob(["xlsx-stub"]), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    });
  }),
  http.get("/api/v1/reports/bank-comparison", ({ request }) => {
    const url = new URL(request.url);
    handlerState.lastReportRequest = {
      report: "bank-comparison",
      params: Object.fromEntries(url.searchParams),
    };
    return new HttpResponse(new Blob(["xlsx-stub"]), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    });
  }),

  // --- Тендерный контур (спека 2026-08-26-tenders-contour-design.md §2.13, §2.14) ---
  http.get("/api/v1/tenders", ({ request }) => {
    const q = (new URL(request.url).searchParams.get("q") ?? "").toLowerCase();
    const items = q
      ? sampleTenders.filter((t) =>
          `${t.tender_number} ${t.title} ${t.object_title}`.toLowerCase().includes(q)
        )
      : sampleTenders;
    return HttpResponse.json(page(items));
  }),
  http.get("/api/v1/tenders/:id", ({ params }) => {
    handlerState.tenderCardRequests += 1;
    if (Number(params.id) !== sampleTenderCard.id) {
      return HttpResponse.json({ detail: "Тендер не найден." }, { status: 404 });
    }
    return HttpResponse.json(tenderCardWithAward());
  }),
  http.get("/api/v1/tenders/:id/our-class", ({ params }) => {
    if (Number(params.id) !== sampleTenderCard.id) {
      return HttpResponse.json({ detail: "Тендер не найден." }, { status: 404 });
    }
    return HttpResponse.json(sampleTenderOurClass);
  }),
  // Команды отметки победителя (спека Б2 §2.6): отвечают карточкой тендера и
  // меняют состояние «сервера», как менял бы он сам.
  http.post("/api/v1/tenders/:id/awards", async ({ params, request }) => {
    const body = (await request.json()) as { offer_id: number };
    handlerState.lastAwardCommand = { kind: "award", tenderId: Number(params.id), awardId: null, body };
    const base = tenderCardFor(handlerState.tenderRoundState);
    const cell = base.cells.find((c) => c.offer_id === body.offer_id);
    const round = base.rounds.find((r) => r.id === cell?.round_id);
    const participant = base.participants.find((p) => p.package_id === cell?.package_id);
    if (!cell || !round || !participant) {
      return HttpResponse.json({ detail: "У участника нет КП в этом этапе." }, { status: 422 });
    }
    const award: TenderAward = {
      ...sampleTenderAward,
      offer_id: body.offer_id,
      package_id: participant.package_id,
      contractor_id: participant.contractor_id,
      contractor_title: participant.title,
      contractor_inn: participant.inn,
      round_id: round.id,
      stage_no: round.stage_no,
      estimate_id: cell.estimate_id as number,
      total_including_vat: cell.total_including_vat,
      contract: null,
    };
    const event: TenderAwardEvent = {
      award_id: award.id,
      kind: "awarded",
      package_id: award.package_id,
      contractor_title: award.contractor_title,
      round_id: award.round_id,
      stage_no: award.stage_no,
      awarded_at: award.awarded_at,
      not_concluded_on: null,
      note: null,
      by_email: award.awarded_by_email,
      is_active: true,
    };
    handlerState.tenderAwardState = {
      award,
      history: [...handlerState.tenderAwardState.history, event],
    };
    return HttpResponse.json(tenderCardWithAward(), { status: 201 });
  }),
  http.delete("/api/v1/tenders/:id/awards/:aid", ({ params }) => {
    handlerState.lastAwardCommand = {
      kind: "remove",
      tenderId: Number(params.id),
      awardId: Number(params.aid),
      body: null,
    };
    // Снятая отметка следа не оставляет.
    const { history } = handlerState.tenderAwardState;
    handlerState.tenderAwardState = {
      award: null,
      history: history.filter((e) => e.award_id !== Number(params.aid)),
    };
    return HttpResponse.json(tenderCardWithAward());
  }),
  http.post("/api/v1/tenders/:id/awards/:aid/not-concluded", async ({ params, request }) => {
    const body = (await request.json()) as { not_concluded_on: string; note: string | null };
    handlerState.lastAwardCommand = {
      kind: "not_concluded",
      tenderId: Number(params.id),
      awardId: Number(params.aid),
      body,
    };
    const { award, history } = handlerState.tenderAwardState;
    handlerState.tenderAwardState = {
      award: null,
      history: [
        ...history.map((e) => ({ ...e, is_active: false })),
        {
          award_id: Number(params.aid),
          kind: "not_concluded",
          package_id: award?.package_id ?? 0,
          contractor_title: award?.contractor_title ?? "",
          round_id: award?.round_id ?? 0,
          stage_no: award?.stage_no ?? 0,
          awarded_at: null,
          not_concluded_on: body.not_concluded_on,
          note: body.note,
          by_email: "admin@example.com",
          is_active: false,
        },
      ],
    };
    return HttpResponse.json(tenderCardWithAward());
  }),
  http.get("/api/v1/tenders/:id/awards/:aid/contract-candidates", () =>
    HttpResponse.json(handlerState.awardCandidates)
  ),
  http.post("/api/v1/tenders/:id/awards/:aid/link", async ({ params, request }) => {
    const body = (await request.json()) as { contract_id: number };
    handlerState.lastAwardCommand = {
      kind: "link",
      tenderId: Number(params.id),
      awardId: Number(params.aid),
      body,
    };
    const candidate = handlerState.awardCandidates.find((c) => c.id === body.contract_id);
    const { award, history } = handlerState.tenderAwardState;
    handlerState.tenderAwardState = {
      award: award
        ? {
            ...award,
            contract: {
              id: body.contract_id,
              contract_number: candidate?.contract_number ?? "",
              signed_date: candidate?.signed_date ?? "",
            },
          }
        : null,
      history,
    };
    return HttpResponse.json(tenderCardWithAward());
  }),
  // 202: договор создан, копия КП ещё импортируется (спека Б2 §2.5, §2.6).
  http.post("/api/v1/tenders/:id/awards/:aid/contract", async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastAwardContract = {
      tenderId: Number(params.id),
      awardId: Number(params.aid),
      body,
    };
    return HttpResponse.json(
      {
        contract: {
          ...sampleContractCard,
          id: 102,
          contract_number: body.contract_number,
          tender_basis: { ...sampleTenderBasis, award_id: Number(params.aid) },
          estimate_origin: "no_estimate",
          estimates: [],
        },
        job: { ...jobPayload("pending"), id: 512, contract_id: 102 },
      },
      { status: 202 }
    );
  }),
  http.post("/api/v1/tenders", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return HttpResponse.json(
      {
        ...sampleTenderCard,
        id: 301,
        tender_number: body.tender_number,
        work_type: workTypeRef(body.work_type_id),
      },
      { status: 201 }
    );
  }),
  /**
   * Правка тендера (`useUpdateTender` — только `title`/`notes`). Отвечает
   * ПРИМЕНЁННОЙ карточкой, а не фикстурой как есть, — иначе тест не отличил бы
   * применённую правку от проигнорированной (находка ревью задачи 10).
   */
  http.patch("/api/v1/tenders/:id", async ({ params, request }) => {
    if (Number(params.id) !== sampleTenderCard.id) {
      return HttpResponse.json({ detail: "Тендер не найден." }, { status: 404 });
    }
    const body = (await request.json()) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...tenderCardFor(handlerState.tenderRoundState), ...body };
    if (body.work_type_id !== undefined) merged.work_type = workTypeRef(body.work_type_id);
    return HttpResponse.json(merged);
  }),
  /**
   * Удаление тендера (`useDeleteTender`). Как и удаление участника, отказывает
   * ПОКА идёт импорт раунда (`handlerState.tenderDeleteOutcome`) — тот же код
   * отказа `active_import`, что у `DELETE .../participants/:pid` ниже, потому
   * что причина отказа буквально та же самая (спека §2.11).
   */
  http.delete("/api/v1/tenders/:id", () => {
    if (handlerState.tenderDeleteOutcome === "active") {
      return HttpResponse.json(
        {
          detail: {
            code: "active_import",
            message: "Импорт раунда выполняется.",
            job_id: 9102,
          },
        },
        { status: 409 }
      );
    }
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/tenders/:id/rounds", () => HttpResponse.json(sampleTenderCard, { status: 201 })),
  /**
   * Правка раунда (`useUpdateRound` — `label`/`held_on`, не `stage_no`).
   * Отвечает карточкой тендера с ИМЕННО этим раундом обновлённым — та же
   * логика «применённое, а не фиксированное», что у PATCH тендера выше.
   */
  http.patch("/api/v1/tenders/:id/rounds/:rid", async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    const card = tenderCardFor(handlerState.tenderRoundState);
    const roundId = Number(params.rid);
    return HttpResponse.json({
      ...card,
      rounds: card.rounds.map((round) => (round.id === roundId ? { ...round, ...body } : round)),
    });
  }),
  http.delete("/api/v1/tenders/:id/rounds/:rid", () => new HttpResponse(null, { status: 204 })),
  /**
   * История задний импорта раунда (`useRoundImportJobs`). Два элемента — как у
   * истории договора (`sampleImportJobs`) — чтобы компонент мог отрисовать и
   * ТЕКУЩЕЕ задание (`is_current: true`), и вытесненное им.
   */
  http.get("/api/v1/tenders/:id/rounds/:rid/import-jobs", ({ params }) => {
    const tenderId = Number(params.id);
    const roundId = Number(params.rid);
    const counters = {
      positions_total: 0,
      matched_cache: 0,
      matched_exact: 0,
      matched_nonposition: 0,
      to_review: 0,
    };
    const jobs: RoundImportJob[] = [
      {
        id: 9101,
        owner_type: "round",
        tender_id: tenderId,
        round_id: roundId,
        estimate_ids: [8001, 8002],
        estimates_created: 2,
        filename: "r1.xlsx",
        file_sha256: "b".repeat(64),
        status: "done",
        error_text: null,
        warnings: [],
        warning_groups: [],
        counters,
        created_at: "2026-06-02T09:00:00Z",
        started_at: "2026-06-02T09:00:01Z",
        finished_at: "2026-06-02T10:00:00Z",
        is_current: true,
      },
      {
        id: 9100,
        owner_type: "round",
        tender_id: tenderId,
        round_id: roundId,
        estimate_ids: [7999],
        estimates_created: 1,
        filename: "r1-первая-попытка.xlsx",
        file_sha256: "c".repeat(64),
        status: "done",
        error_text: null,
        warnings: [],
        warning_groups: [],
        counters,
        created_at: "2026-06-01T09:00:00Z",
        started_at: "2026-06-01T09:00:01Z",
        finished_at: "2026-06-01T09:30:00Z",
        is_current: false,
      },
    ];
    return HttpResponse.json(jobs);
  }),
  http.post("/api/v1/tenders/:id/rounds/:rid/upload", async ({ request, params }) => {
    // Тот же обход jsdom/undici multipart, что у загрузки сметы договора выше:
    // `request.formData()` падает под jsdom, тело читается текстом.
    const body = await request.text();
    handlerState.lastRoundUploadReplace = /name="replace"[\s\S]*?\btrue\b/.test(body);
    if (handlerState.uploadOutcome === "conflict") {
      // `active_import` побеждает `replace` — та же причина, что на бэкенде
      // отдаёт эту причину РАНЬШЕ проверки «есть ли что заменять» (§2.14).
      if (handlerState.roundUploadConflictCode === "active_import") {
        return HttpResponse.json(
          {
            detail: {
              code: "active_import",
              message: "Импорт этого раунда уже выполняется (задание 999, статус «parsing»).",
            },
          },
          { status: 409 }
        );
      }
      if (!handlerState.lastRoundUploadReplace) {
        return HttpResponse.json(
          {
            detail: {
              code: "replace_required",
              message:
                "Раунд уже загружен; для замены всех его смет повторите запрос с replace=true.",
            },
          },
          { status: 409 }
        );
      }
    }
    const job = {
      ...jobPayload(handlerState.jobStatuses[0] ?? "pending"),
      owner_type: "round",
      tender_id: Number(params.id),
      round_id: Number(params.rid),
      estimate_ids: [8001, 8002],
      estimates_created: 2,
    };
    // Задание-владелец "round" сметы ТЕКУЩЕЙ пары не несёт — только `estimate_ids`
    // (спека контура §2.13). Оставлять унаследованное поле смысла "contract"-пути
    // значило бы утверждать то, чего у раундового job нет.
    delete (job as { estimate_id?: unknown }).estimate_id;
    return HttpResponse.json(job, {
      status: handlerState.uploadOutcome === "idempotent" ? 200 : 202,
    });
  }),
  http.delete("/api/v1/tenders/:id/participants/:pid", ({ request }) => {
    const token = new URL(request.url).searchParams.get("confirmation_token");
    if (handlerState.participantDeleteOutcome === "active") {
      return HttpResponse.json(
        {
          detail: {
            code: "active_import",
            message: "Импорт раунда выполняется.",
            job_id: 9102,
          },
        },
        { status: 409 }
      );
    }
    if (!token || handlerState.participantDeleteOutcome === "stale") {
      // Без токена — ВСЕГДА preview (протокол §2.11): сервер отвечает 409 со
      // свежим `confirmation_token`, а не молча требует «пришлите токен».
      // "stale" отличим тем, что даже пришедший токен не совпал — сервер
      // отвечает 409 заново с ДРУГИМ токеном вместо 204.
      return HttpResponse.json(
        {
          detail: {
            code: "confirmation_required",
            message: "Удаление участника требует подтверждения состава.",
            rounds_count: 2,
            estimates_count: 2,
            positions_count: 1830,
            overrides_count: 3,
            confirmation_token: token ? "fresh-token" : "token-1",
          },
        },
        { status: 409 }
      );
    }
    return new HttpResponse(null, { status: 204 });
  }),
  /**
   * Свод по этапам одного участника (спека 2026-08-27-stage-summary-design.md §2.16, Task 6).
   * Ответ выбирается по `handlerState.stageSummaryOutcome`.
   */
  http.get("/api/v1/tenders/:id/stage-summary", ({ request }) => {
    const offers = new URL(request.url).searchParams.getAll("offers").map(Number);
    const refuse = (status: number, code: string) =>
      HttpResponse.json(
        { detail: { code, message: `Отказ ${code}`, offers } },
        { status }
      );

    switch (handlerState.stageSummaryOutcome) {
      case "tender_not_found":
        return refuse(404, "tender_not_found");
      case "offer_not_found":
        return refuse(404, "offer_not_found");
      case "too_few_offers":
        return refuse(422, "too_few_offers");
      case "one_offer_per_round":
        return refuse(422, "one_offer_per_round");
      case "single_participant":
        return refuse(422, "single_participant");
      case "offer_has_no_estimate":
        return refuse(422, "offer_has_no_estimate");
      case "net":
        return HttpResponse.json(stageSummaryNet());
      case "unknown_vat":
        return HttpResponse.json(stageSummaryWithUnknownSecondColumn());
      case "all_unknown":
        return HttpResponse.json(stageSummaryAllUnknown());
      default:
        return HttpResponse.json(sampleStageSummary);
    }
  }),
  /**
   * «Против нашей цены» (спека 4а §2.12): этап, разбор участника и панель строки.
   * Ответ выбирается по `handlerState.ourPrice*`; каждый запрос записывается в
   * `ourPriceRequests`, а n-й ответ опроса берёт n-й элемент последовательности.
   */
  http.get("/api/v1/tenders/:id/rounds/:roundId/our-price", ({ request }) => {
    const refusal = ourPriceRefusalResponse(request);
    const index = handlerState.ourPriceRequests.filter((r) => r.kind === "round").length;
    handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
    if (refusal) return refusal;
    return HttpResponse.json(
      ourPriceRoundFixture({
        inProgress: nthOf(handlerState.ourPriceRoundInProgress, index),
        withInflation: new URL(request.url).searchParams.has("inflation_series_id"),
        // Единая ставка — эхом, как пришла: сервер отдаёт `vat_options.single_rate` ненормализованным.
        singleRate: new URL(request.url).searchParams.get("single_rate"),
      })
    );
  }),
  http.get("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId", ({ request }) => {
    const refusal = ourPriceRefusalResponse(request);
    const index = handlerState.ourPriceRequests.filter((r) => r.kind === "offer").length;
    handlerState.ourPriceRequests.push({ kind: "offer", url: request.url });
    if (refusal) return refusal;
    return HttpResponse.json(
      ourPriceOfferFixture({
        inProgress: nthOf(handlerState.ourPriceOfferInProgress, index),
        withInflation: new URL(request.url).searchParams.has("inflation_series_id"),
        singleRate: new URL(request.url).searchParams.get("single_rate"),
      })
    );
  }),
  http.get(
    "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId",
    ({ request }) => {
      const refusal = ourPriceRefusalResponse(request);
      const index = handlerState.ourPriceRequests.filter((r) => r.kind === "line").length;
      handlerState.ourPriceRequests.push({ kind: "line", url: request.url });
      if (refusal) return refusal;
      const params = new URL(request.url).searchParams;
      const level = params.get("level") as RungLevel | null;
      const scope = params.get("scope") as RungScope | null;
      return HttpResponse.json(
        ourPriceLineViewFixture({
          lineState: nthOf(handlerState.ourPriceLineStates, index),
          rung: level && scope ? { level, scope } : null,
          singleRate: params.get("single_rate"),
          tenderWorkType: handlerState.ourPriceTenderWorkType,
          availableWorkTypes: handlerState.ourPriceAvailableWorkTypes,
          // Лестницы приходят только на запрос с `extra_work_types`, как у сервера.
          otherTypes: params.has("extra_work_types") ? handlerState.ourPriceOtherTypes : [],
        })
      );
    }
  ),
  http.get(
    "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId/reference-search",
    ({ request }) => {
      handlerState.referenceSearchRequests.push(request.url);
      return HttpResponse.json({
        ...handlerState.referenceSearchResult,
        single_rate: new URL(request.url).searchParams.get("single_rate"),
      });
    }
  ),
  /**
   * «Файл подрядчику» (спека 4б §2.11): шесть решений по строке, предпросмотр, выгрузка,
   * список и скачивание отправленных, правка базы НДС сметы. Каждый запрос пишется в
   * `kpFileRequests`; исходы - `handlerState.kpFile*`.
   */
  http.put("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId/:decision", kpDecision),
  http.delete("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId/:decision", kpDecision),
  http.get("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/export-preview", ({ request }) => {
    handlerState.kpFileRequests.push({ kind: "preview", method: "GET", url: request.url, body: null });
    return HttpResponse.json(
      kpFilePreviewFixture({ withInflation: new URL(request.url).searchParams.has("inflation_series_id") })
    );
  }),
  http.post("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/export", ({ request }) => {
    handlerState.kpFileRequests.push({ kind: "export", method: "POST", url: request.url, body: null });
    if (handlerState.kpFileExportOutcome === "unknown_vat_base") {
      return HttpResponse.json(
        { detail: { code: "unknown_vat_base", message: "У КП неизвестна база НДС: файл не построить." } },
        { status: 422 }
      );
    }
    return new HttpResponse(new Blob(["xlsx-stub"]), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    });
  }),
  http.get("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/sent-files", ({ request }) => {
    handlerState.kpFileRequests.push({ kind: "sent", method: "GET", url: request.url, body: null });
    return HttpResponse.json(kpSentFilesFixture());
  }),
  http.get("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/sent-files/:fileId/file", ({ request }) => {
    handlerState.kpFileRequests.push({ kind: "download", method: "GET", url: request.url, body: null });
    if (handlerState.kpFileDownloadOutcome === "missing") {
      return HttpResponse.json({ detail: "Файл 11 не найден у оффера 7001." }, { status: 404 });
    }
    if (handlerState.kpFileDownloadOutcome === "gone") {
      return HttpResponse.json({ detail: "Файл больше не хранится: он пропал из хранилища." }, { status: 410 });
    }
    return new HttpResponse(new Blob(["xlsx-stub"]), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    });
  }),
  http.patch("/api/v1/estimates/:estimateId/vat", async ({ request, params }) => {
    const body = (await request.json()) as { base_override?: string | null };
    handlerState.kpFileRequests.push({ kind: "vat", method: "PATCH", url: request.url, body });
    return HttpResponse.json({
      estimate_id: Number(params.estimateId),
      vat_rate_base_override: body.base_override ?? null,
      vat_rate_target: null,
      vat_rate_updated_at: "2026-03-15T10:00:00+00:00",
    });
  }),
  /**
   * Книга «Изменения КП» (спека 2026-09-16-tender-changes-export-design.md
   * §2.1, §2.11, план фичи, Task 5). Тот же приём блоб-ответа, что у выгрузок
   * §7.6 выше: настоящий media type xlsx на успехе, структурированный `422`
   * СЕРВЕРНЫМ текстом на отказе — им тест `useTenderChangesExport` проверяет,
   * что `toastReportError` достаёт сообщение из блоба, а не из `err.message`.
   */
  http.get("/api/v1/tenders/:id/changes-export", ({ params }) => {
    handlerState.lastChangesExportTenderId = Number(params.id);
    if (handlerState.changesExportOutcome === "no_comparable") {
      return HttpResponse.json(
        {
          detail: {
            code: "no_comparable_participants",
            message: "В тендере нет участников с двумя и более сметами — сравнивать нечего.",
          },
        },
        { status: 422 }
      );
    }
    return new HttpResponse(new Blob(["xlsx-stub"]), {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
    });
  }),
  /**
   * Разложение статьи свода (спека 2026-08-30-position-drilldown-design.md
   * §2.11, Task 8): минимальная валидная фикстура, `work_category.id` — из
   * параметра пути. Отдельного `handlerState` под неё пока не заведено —
   * компоненты (Task 9-11) заведут переключатель исходов, когда он им
   * понадобится; здесь только транспорт.
   *
   * Путь на сегмент длиннее хендлера свода выше — совпасть друг с другом они
   * не могут (`:workCategoryId` — ровно один сегмент, не префикс), порядок
   * объявления на матчинг не влияет.
   */
  http.get("/api/v1/tenders/:tenderId/stage-summary/:workCategoryId", ({ params }) => {
    return HttpResponse.json(stagePositionsResponse(Number(params.workCategoryId)));
  }),
  http.get("/api/v1/tenders/:id/rounds/:rid/unallocated", ({ params }) => {
    if (Number(params.rid) === 3001) {
      return HttpResponse.json(sampleRoundUnallocated);
    }
    return HttpResponse.json({ detail: { code: "round_has_no_offer_estimates", message: "Раунд или его сметы больше недоступны." } }, { status: 404 });
  }),
  http.put("/api/v1/tenders/:id/rounds/:rid/category-overrides", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.roundOverrideRequests.push({ method: "PUT", body });
    return HttpResponse.json({ chapters_updated: 3, additional_works_updated: 1, chapters_manual: 3 });
  }),
  http.delete("/api/v1/tenders/:id/rounds/:rid/category-overrides", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.roundOverrideRequests.push({ method: "DELETE", body });
    return HttpResponse.json({ chapters_updated: 3, additional_works_updated: 1, chapters_manual: 3 });
  }),

  // ---------------------------------------------------------------------
  //  Семьи и контексты (спека 2026-09-22-catalog-families-design.md §2.10,
  //  `backend/routers/semantic.py`) — двадцать один маршрут под `admin`.
  // ---------------------------------------------------------------------

  http.get("/api/v1/semantic/families", ({ request }) => {
    const url = new URL(request.url);
    handlerState.familiesRequests.push(url.search);
    const status = url.searchParams.get("status");
    const unitId = url.searchParams.get("unit_id");
    const categoryId = url.searchParams.get("family_category_id");
    const items = handlerState.workFamilies.filter((family) => {
      if (status && family.status !== status) return false;
      if (unitId && String(family.unit_id) !== unitId) return false;
      // `none` — семьи без категории, как у сервера.
      if (categoryId === "none" && family.family_category_id !== null) return false;
      if (categoryId && categoryId !== "none" && String(family.family_category_id) !== categoryId) return false;
      return true;
    });
    return HttpResponse.json({ items });
  }),

  // «Журнал ИИ» (спека упрощения каталога §2.7; `routers/semantic.py::list_journal_route`).
  http.get("/api/v1/semantic/journal", ({ request }) => {
    const url = new URL(request.url);
    handlerState.journalRequests.push(url.search);
    const params = url.searchParams;
    const kinds = params.getAll("kind");
    const limit = Number(params.get("limit") ?? 50);
    const offset = Number(params.get("offset") ?? 0);
    const common = journalOrdered().filter((item) => journalMatches(item, params));
    const selected = common.filter((item) => kinds.length === 0 || kinds.includes(item.kind));
    const counts: Record<JournalKind, number> = {
      split: 0,
      value_added: 0,
      composite: 0,
      equated: 0,
      family_assigned: 0,
      family_changed: 0,
      merge_back: 0,
    };
    for (const item of common) counts[item.kind] += 1;
    return HttpResponse.json({
      items: selected.slice(offset, offset + limit).map(journalListItem),
      total: selected.length,
      counts,
    });
  }),
  // Раньше `/journal/:id`: иначе «doubts» разобрался бы как id записи.
  http.get("/api/v1/semantic/journal/doubts", ({ request }) => {
    const url = new URL(request.url);
    handlerState.journalDoubtRequests.push(url.search);
    const params = url.searchParams;
    const limit = Number(params.get("limit") ?? 50);
    const offset = Number(params.get("offset") ?? 0);
    const familyId = params.get("family_id");
    const q = (params.get("q") ?? "").toLowerCase();
    const matched = handlerState.journalDoubts.filter(
      (item) =>
        (familyId === null ||
          String(item.current_family.id) === familyId ||
          String(item.suggested_family?.id) === familyId) &&
        (q === "" || [item.context.title, item.current_family.title].join(" ").toLowerCase().includes(q))
    );
    return HttpResponse.json({ items: matched.slice(offset, offset + limit), total: matched.length });
  }),
  http.get("/api/v1/semantic/journal/:id", ({ params }) => {
    const item = handlerState.journal.find((entry) => entry.id === Number(params.id));
    if (!item) return journalRefusalResponse("journal_not_found", 404);
    return HttpResponse.json(item);
  }),
  http.post("/api/v1/semantic/journal/:id/undo", ({ params }) => {
    const result = journalAction("undo", Number(params.id), null);
    return result instanceof Response ? result : HttpResponse.json(result);
  }),
  http.post("/api/v1/semantic/journal/:id/resplit", async ({ params, request }) => {
    const result = journalAction("resplit", Number(params.id), await request.json());
    return result instanceof Response ? result : HttpResponse.json(result);
  }),
  http.post("/api/v1/semantic/journal/:id/restore-auto", ({ params }) => {
    const result = journalAction("restore-auto", Number(params.id), null);
    return result instanceof Response ? result : HttpResponse.json(result);
  }),

  // Справочник категорий семей (спека 3б §2.9, §2.12).
  http.get("/api/v1/semantic/family-categories", () =>
    HttpResponse.json({ items: familyCategoryRows() })
  ),

  http.post("/api/v1/semantic/family-categories", async ({ request }) => {
    const body = (await request.json()) as { title: string; definition: string };
    handlerState.categoryRequests.push({ method: "POST", id: null, body });
    if (handlerState.familyCategories.some((c) => c.title.toLowerCase() === body.title.trim().toLowerCase())) {
      return HttpResponse.json(
        { detail: { code: "category_duplicate", message: `Категория «${body.title}» уже есть.`, title: body.title } },
        { status: 409 }
      );
    }
    const category = {
      id: handlerState.nextFamilyCategoryId++,
      title: body.title.trim(),
      definition: body.definition.trim(),
      seed_key: null,
    };
    handlerState.familyCategories.push(category);
    return HttpResponse.json({ ...category, family_count: 0 }, { status: 201 });
  }),

  http.patch("/api/v1/semantic/family-categories/:id", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as { title?: string; definition?: string };
    handlerState.categoryRequests.push({ method: "PATCH", id, body });
    const category = handlerState.familyCategories.find((c) => c.id === id);
    if (!category) {
      return HttpResponse.json(
        { detail: { code: "category_not_found", message: `Категории «№ ${id}» больше нет — её удалили. Выберите другую.`, category_id: id } },
        { status: 409 }
      );
    }
    if (body.title !== undefined && !body.title.trim()) {
      return HttpResponse.json(
        { detail: { code: "category_blank_title", message: "У категории должно быть имя — по определению модель выбирает категорию." } },
        { status: 422 }
      );
    }
    if (body.title !== undefined) {
      category.title = body.title.trim();
      // Имя категории денормализовано в строку семьи.
      for (const family of handlerState.workFamilies) {
        if (family.family_category_id === id) family.family_category_title = category.title;
      }
    }
    if (body.definition !== undefined) category.definition = body.definition.trim();
    return HttpResponse.json(familyCategoryRows().find((c) => c.id === id));
  }),

  http.delete("/api/v1/semantic/family-categories/:id", ({ params }) => {
    const id = Number(params.id);
    handlerState.categoryRequests.push({ method: "DELETE", id, body: null });
    const category = familyCategoryRows().find((c) => c.id === id);
    if (!category) {
      return HttpResponse.json(
        { detail: { code: "category_not_found", message: `Категории «№ ${id}» больше нет — её удалили. Выберите другую.`, category_id: id } },
        { status: 409 }
      );
    }
    if (category.family_count > 0) {
      return HttpResponse.json(
        {
          detail: {
            code: "category_in_use",
            message: `Категорию «${category.title}» носят ${category.family_count} семей — удалить можно только пустую.`,
            category_id: id,
            family_count: category.family_count,
          },
        },
        { status: 409 }
      );
    }
    handlerState.familyCategories = handlerState.familyCategories.filter((c) => c.id !== id);
    return new HttpResponse(null, { status: 204 });
  }),

  http.post("/api/v1/semantic/families", async ({ request }) => {
    const body = (await request.json()) as {
      title: string;
      unit_name?: string | null;
      definition?: string | null;
      family_category_id?: number | null;
    };
    handlerState.lastCreateFamilyRequest = body;
    const category = handlerState.familyCategories.find((c) => c.id === body.family_category_id);
    const id = handlerState.nextWorkFamilyId++;
    const family: WorkFamily = {
      id,
      title: body.title,
      unit_id: body.unit_name ? 11 : null,
      unit_code: body.unit_name ?? null,
      unit_symbol: body.unit_name ? (UNIT_SYMBOL_BY_CODE[body.unit_name] ?? body.unit_name) : null,
      definition: body.definition ?? null,
      status: "draft",
      seed_key: null,
      created_by: 1,
      created_at: isoNow(),
      updated_at: isoNow(),
      activated_by: null,
      activated_at: null,
      archived_at: null,
      context_count: 0,
      family_category_id: category?.id ?? null,
      family_category_title: category?.title ?? null,
      unit_busy_jobs: 0,
      zone_required: false,
      zone_required_changed_at: null,
      zone_required_changed_by: null,
    };
    handlerState.workFamilies.push(family);
    return HttpResponse.json(family, { status: 201 });
  }),

  // Разбор имени единицы, как `UnitResolver`: код, символ или алиас одной единицы дают один `unit_id`
  // (M2 → 5, M3 → 3); пустое имя — «единицы нет»; прочее — не распознано.
  http.get("/api/v1/semantic/unit-busy-jobs", async ({ request }) => {
    handlerState.unitBusyRequests += 1;
    if (handlerState.unitBusyGate) await handlerState.unitBusyGate;
    if (handlerState.unitBusyFails) {
      return HttpResponse.json({ detail: "сбой проверки" }, { status: 500 });
    }
    const name = (new URL(request.url).searchParams.get("unit_name") ?? "").trim().toLowerCase();
    const known: Record<string, { id: number; code: string; symbol: string }> = {
      m2: { id: 5, code: "M2", symbol: "м²" },
      "м²": { id: 5, code: "M2", symbol: "м²" },
      "кв.м": { id: 5, code: "M2", symbol: "м²" },
      m3: { id: 3, code: "M3", symbol: "м³" },
      "м³": { id: 3, code: "M3", symbol: "м³" },
      "куб.м": { id: 3, code: "M3", symbol: "м³" },
    };
    if (name === "") {
      return HttpResponse.json({
        resolved: true, unit_id: null, unit_code: null, unit_symbol: null,
        busy_jobs: handlerState.unitBusyByUnitId[0] ?? 0,
      });
    }
    const unit = known[name];
    if (!unit) {
      return HttpResponse.json({
        resolved: false, unit_id: null, unit_code: null, unit_symbol: null, busy_jobs: 0,
      });
    }
    return HttpResponse.json({
      resolved: true, unit_id: unit.id, unit_code: unit.code, unit_symbol: unit.symbol,
      busy_jobs: handlerState.unitBusyByUnitId[unit.id] ?? 0,
    });
  }),

  http.patch("/api/v1/semantic/families/:id", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastUpdateFamilyRequest = { id, body };
    const family = handlerState.workFamilies.find((f) => f.id === id);
    if (!family) {
      return HttpResponse.json({ detail: `семья ${id} не найдена` }, { status: 404 });
    }
    if ("unit_name" in body && family.context_count > 0) {
      return HttpResponse.json(
        {
          detail: {
            code: "unit_change_with_links",
            message: `у семьи ${id} есть привязанные контексты: ${family.context_count}`,
            family_id: id,
            count: family.context_count,
          },
        },
        { status: 409 }
      );
    }
    if (typeof body.title === "string") family.title = body.title;
    if ("definition" in body) family.definition = (body.definition as string | null) ?? null;
    if ("family_category_id" in body) {
      if (body.family_category_id === null && family.status === "active") {
        return HttpResponse.json(
          { detail: { code: "clear_category_active", message: "У активной семьи категорию можно сменить, но не снять.", family_id: id } },
          { status: 422 }
        );
      }
      const category = handlerState.familyCategories.find((c) => c.id === body.family_category_id);
      if (body.family_category_id !== null && !category) {
        return HttpResponse.json(
          { detail: { code: "category_not_found", message: `Категории «№ ${String(body.family_category_id)}» больше нет — её удалили. Выберите другую.`, category_id: body.family_category_id } },
          { status: 409 }
        );
      }
      family.family_category_id = category?.id ?? null;
      family.family_category_title = category?.title ?? null;
    }
    if ("unit_name" in body) {
      const unitName = body.unit_name as string | null;
      family.unit_code = unitName;
      family.unit_id = unitName ? 11 : null;
      family.unit_symbol = unitName ? (UNIT_SYMBOL_BY_CODE[unitName] ?? unitName) : null;
    }
    family.updated_at = isoNow();
    return HttpResponse.json(family);
  }),

  http.post("/api/v1/semantic/families/:id/activate", ({ params }) => {
    const id = Number(params.id);
    const family = handlerState.workFamilies.find((f) => f.id === id);
    if (!family) {
      return HttpResponse.json({ detail: `семья ${id} не найдена` }, { status: 404 });
    }
    if (!family.definition || !family.definition.trim()) {
      return HttpResponse.json(
        {
          detail: {
            code: "activate_without_definition",
            message: `семья ${id} не может быть активирована без определения`,
            family_id: id,
          },
        },
        { status: 409 }
      );
    }
    if (family.family_category_id === null) {
      return HttpResponse.json(
        { detail: { code: "activate_without_category", message: "Сначала выберите категорию семьи.", family_id: id } },
        { status: 422 }
      );
    }
    family.status = "active";
    family.activated_by = 1;
    family.activated_at = isoNow();
    return HttpResponse.json(family);
  }),

  http.post("/api/v1/semantic/families/:id/archive", ({ params }) => {
    const id = Number(params.id);
    const family = handlerState.workFamilies.find((f) => f.id === id);
    if (!family) {
      return HttpResponse.json({ detail: `семья ${id} не найдена` }, { status: 404 });
    }
    if (family.context_count > 0) {
      return HttpResponse.json(
        {
          detail: {
            code: "archive_with_links",
            message: `у семьи ${id} есть привязанные контексты: ${family.context_count}`,
            family_id: id,
            count: family.context_count,
          },
        },
        { status: 409 }
      );
    }
    family.status = "archived";
    family.archived_at = isoNow();
    return HttpResponse.json(family);
  }),

  http.put("/api/v1/semantic/families/:id/zone-required", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as { zone_required: boolean };
    handlerState.zoneRequiredRequests.push({ id, body });
    const family = handlerState.workFamilies.find((f) => f.id === id);
    if (!family) {
      return HttpResponse.json({ detail: `семья ${id} не найдена` }, { status: 404 });
    }
    if (family.status === "archived") {
      return HttpResponse.json({ detail: { code: "family_archived" } }, { status: 409 });
    }
    family.zone_required = body.zone_required;
    family.zone_required_changed_at = isoNow();
    family.zone_required_changed_by = { id: 1, email: "admin@example.com" };
    return HttpResponse.json(family);
  }),

  http.post("/api/v1/semantic/families/:id/merge", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as { target_family_id: number };
    handlerState.lastMergeFamiliesRequest = { id, targetFamilyId: body.target_family_id };
    const source = handlerState.workFamilies.find((f) => f.id === id);
    if (source) source.status = "archived";
    const target = handlerState.workFamilies.find((f) => f.id === body.target_family_id);
    if (!target) {
      return HttpResponse.json({ detail: `семья ${body.target_family_id} не найдена` }, { status: 404 });
    }
    // Ответ — строка ЦЕЛЕВОЙ семьи (форма списка), как у остальных мутаций.
    target.context_count += 1;
    return HttpResponse.json(target);
  }),

  http.get("/api/v1/semantic/contexts", ({ request }) => {
    const url = new URL(request.url);
    const params = url.searchParams;
    const catalogQuery = (params.get("catalog_query") ?? "").trim().toLowerCase();
    const workCategoryId = params.get("work_category_id");
    const workFamilyId = params.get("work_family_id");
    const semanticKind = params.get("semantic_kind");
    const nameRole = params.get("name_role");
    const semanticState = params.get("semantic_state");
    const hasStale = params.get("has_stale_members");
    const hasConflicting = params.get("has_conflicting_members");
    const hasNoMembers = params.get("has_no_members");
    const variantState = params.get("variant_state");
    const pending = params.get("pending");
    const splitHint = params.get("split_hint");
    const limit = Number(params.get("limit") ?? 50);
    const offset = Number(params.get("offset") ?? 0);

    const filtered = handlerState.semanticContexts.filter((c) => {
      if (catalogQuery && !c.standard_job_title.toLowerCase().includes(catalogQuery)) return false;
      if (workCategoryId && String(c.work_category_id) !== workCategoryId) return false;
      // Назначенная семья, как её считает сервер (`crud/semantic.py::_context_query`).
      if (workFamilyId && String(c.work_family_id) !== workFamilyId) return false;
      if (semanticKind && c.semantic_kind !== semanticKind) return false;
      if (nameRole && c.name_role !== nameRole) return false;
      if (semanticState && c.semantic_state !== semanticState) return false;
      if (hasStale !== null && c.hasStaleMembers !== (hasStale === "true")) return false;
      if (hasConflicting !== null && c.hasConflictingMembers !== (hasConflicting === "true")) return false;
      if (hasNoMembers !== null && c.hasNoMembers !== (hasNoMembers === "true")) return false;
      // Предикаты вариантов, как их считает сервер (`crud/semantic.py::list_contexts`).
      const variant = c.variant ?? { variant_id: null, values: [], split_hint: false, pending: null, values_job_status: null };
      if (variantState === "with" && variant.variant_id === null) return false;
      if (variantState === "without" && variant.variant_id !== null) return false;
      if (pending !== null && (variant.pending !== null) !== (pending === "true")) return false;
      if (splitHint !== null && variant.split_hint !== (splitHint === "true")) return false;
      return true;
    });

    const page = filtered.slice(offset, offset + limit).map(toContextRow);
    return HttpResponse.json({ items: page, total: filtered.length, limit, offset });
  }),

  http.get("/api/v1/semantic/contexts/:id", ({ params }) => {
    handlerState.contextCardRequests += 1;
    const id = Number(params.id);
    const context = handlerState.semanticContexts.find((c) => c.id === id);
    if (!context) {
      return HttpResponse.json({ detail: `Контекст ${id} не найден.` }, { status: 404 });
    }
    return HttpResponse.json(toContextCard(context));
  }),

  http.post("/api/v1/semantic/contexts/:id/kind", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastConfirmKindRequest = { contextId, body };
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    if (context.semantic_state === "NOT_APPLICABLE") {
      return HttpResponse.json(
        { detail: { code: "context_not_applicable", message: "контекст неприменим", context_id: contextId } },
        { status: 409 }
      );
    }
    if (body.unconfirm === true) {
      context.semantic_kind_source = "rule";
      context.semantic_kind_by = null;
      context.semantic_kind_at = isoNow();
      context.semantic_state = "SUGGESTED";
      return HttpResponse.json(toContextCard(context));
    }
    if (typeof body.kind === "string") context.semantic_kind = body.kind as ContextCardData["semantic_kind"];
    context.semantic_kind_source = "manual";
    context.semantic_kind_by = 1;
    context.semantic_kind_at = isoNow();
    context.semantic_state = "CONFIRMED";
    return HttpResponse.json(toContextCard(context));
  }),

  http.post("/api/v1/semantic/contexts/:id/name-role", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastSetNameRoleRequest = { contextId, body };
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    context.name_role = body.role as ContextCardData["name_role"];
    context.name_role_source = "manual";
    context.name_role_by = 1;
    context.name_role_at = isoNow();
    return HttpResponse.json(toContextCard(context));
  }),

  http.post("/api/v1/semantic/contexts/:id/family", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as { family_id: number | null };
    handlerState.lastAssignFamilyRequest = { contextId, body };
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    const refused = takeContextRefusal("family");
    if (refused) return refused;
    // Исход, как у `family_change.request_family_change`: снятие и назначение контексту без
    // варианта — `assigned`, с вариантом — `pending` (ожидание), та же семья — `unchanged`.
    const variant = context.variant ?? { variant_id: null, values: [], split_hint: false, pending: null, values_job_status: null };
    if (body.family_id === null) {
      context.work_family_id = null;
      context.family_title = null;
      context.family_source = null;
      context.family_by = null;
      context.family_at = null;
      context.variant = { variant_id: null, values: [], split_hint: false, pending: null, values_job_status: null };
      return HttpResponse.json({ outcome: "assigned", context_id: contextId, family_id: null, superseded_suggestion_id: null, pending_at: null });
    }
    const family = handlerState.workFamilies.find((f) => f.id === body.family_id);
    if (!family) {
      return HttpResponse.json(
        { detail: { code: "family_not_found", message: `семья ${body.family_id} не найдена`, family_id: body.family_id } },
        { status: 404 }
      );
    }
    if (context.work_family_id === family.id) {
      // Та же семья вытесняет ожидание другой семьи (`request_family_change`, путь `unchanged`).
      if (variant.pending !== null) context.variant = { ...variant, pending: null };
      return HttpResponse.json({ outcome: "unchanged", context_id: contextId, family_id: family.id, superseded_suggestion_id: null, pending_at: null });
    }
    if (variant.variant_id !== null) {
      context.variant = {
        ...variant,
        pending: {
          family_id: family.id,
          family_title: family.title,
          source: "manual",
          by: 1,
          at: isoNow(),
          threshold: null,
          suggestion_id: null,
        },
      };
      return HttpResponse.json({
        outcome: "pending",
        context_id: contextId,
        family_id: family.id,
        superseded_suggestion_id: null,
        pending_at: "2026-12-20T10:15:30.123456+00:00",
      });
    }
    context.work_family_id = family.id;
    context.family_title = family.title;
    context.family_source = "manual";
    context.family_by = 1;
    context.family_at = isoNow();
    return HttpResponse.json({ outcome: "assigned", context_id: contextId, family_id: family.id, superseded_suggestion_id: null, pending_at: null });
  }),

  // Перенос в новую семью (спека «Цены работ» §7.2): отвечает, как контекст с вариантом, — ожиданием.
  http.post("/api/v1/semantic/contexts/:id/new-family", async ({ params, request }) => {
    const contextId = Number(params.id);
    handlerState.newFamilyRequests.push({ contextId, body: (await request.json()) as Record<string, unknown> });
    const refused = takeContextRefusal("family");
    if (refused) return refused;
    return HttpResponse.json({ family_id: 9001, outcome: "pending", pending_at: "2026-12-20T10:20:00.000001+00:00" });
  }),

  // Закрепление назначения и запреты (спека пересмотра семей §5.2, §5.4): ответ — карточка контекста.
  http.post("/api/v1/semantic/contexts/:id/pin", ({ params }) => {
    const contextId = Number(params.id);
    handlerState.pinRequests.push({ method: "POST", contextId, familyId: null });
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    if (context.work_family_id === null) {
      return HttpResponse.json(
        { detail: { code: "pin_no_family", message: "server text must not reach the screen" } },
        { status: 409 }
      );
    }
    context.family_pin ??= { pinned_at: "2026-12-07T09:00:00+00:00", pinned_by: 1, reason: "button" };
    return HttpResponse.json(toContextCard(context));
  }),
  http.delete("/api/v1/semantic/contexts/:id/pin", ({ params }) => {
    const contextId = Number(params.id);
    handlerState.pinRequests.push({ method: "DELETE", contextId, familyId: null });
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    context.family_pin = null;
    return HttpResponse.json(toContextCard(context));
  }),
  http.delete("/api/v1/semantic/contexts/:id/family-bans/:familyId", ({ params }) => {
    const contextId = Number(params.id);
    const familyId = Number(params.familyId);
    handlerState.pinRequests.push({ method: "DELETE", contextId, familyId });
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    context.family_bans = (context.family_bans ?? []).filter((ban) => ban.family_id !== familyId);
    return HttpResponse.json(toContextCard(context));
  }),

  http.delete("/api/v1/semantic/contexts/:id/pending-family", ({ params, request }) => {
    const contextId = Number(params.id);
    handlerState.cancelPendingRequests.push(contextId);
    const query = new URL(request.url).searchParams;
    handlerState.cancelPendingFingerprints.push({
      contextId,
      expectedFamilyId: query.get("expected_family_id"),
      expectedAt: query.get("expected_at"),
    });
    const refused = takeContextRefusal("cancel-pending");
    if (refused) return refused;
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    if (context.variant) context.variant = { ...context.variant, pending: null };
    return HttpResponse.json(toContextCard(context));
  }),

  http.post("/api/v1/semantic/contexts/:id/not-work", ({ params }) => {
    const contextId = Number(params.id);
    handlerState.notWorkRequests.push(contextId);
    const refused = takeContextRefusal("not-work");
    if (refused) return refused;
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    if (context.archived_at !== null) {
      return HttpResponse.json(
        { detail: { code: "context_archived", message: "контекст архивирован", context_id: contextId } },
        { status: 409 }
      );
    }
    if (context.semantic_state === "NOT_APPLICABLE") {
      return HttpResponse.json(
        { detail: { code: "context_not_applicable", message: "контекст уже помечен как не работа", context_id: contextId } },
        { status: 409 }
      );
    }
    markNotWork(context);
    return HttpResponse.json(toContextCard(context));
  }),

  http.post("/api/v1/semantic/contexts/:id/reopen", ({ params }) => {
    const contextId = Number(params.id);
    handlerState.reopenRequests.push(contextId);
    const refused = takeContextRefusal("reopen");
    if (refused) return refused;
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    if (context.semantic_state !== "NOT_APPLICABLE") {
      return HttpResponse.json(
        { detail: { code: "context_not_reopenable_state", message: "Контекст не отмечен «не работа» — возвращать нечего.", context_id: contextId } },
        { status: 409 }
      );
    }
    // Как `reopen_context`: состояние по источнику вида; семья, вариант и значения остаются пустыми.
    context.semantic_state = context.semantic_kind_source === "manual" ? "CONFIRMED" : "SUGGESTED";
    return HttpResponse.json(toContextCard(context));
  }),

  http.post("/api/v1/semantic/positions/:id/kind", async ({ params, request }) => {
    const positionId = Number(params.id);
    const body = (await request.json()) as { kind: string };
    handlerState.positionKindRequests.push({ positionId, kind: body.kind });
    const refused = takeContextRefusal("position-kind");
    if (refused) return refused;
    const standards = handlerState.positionStandards[positionId] ?? [];
    if (standards.length > 0) {
      // Форма отказа сервера: ключи контекста лежат рядом с `code` и `message`.
      return HttpResponse.json(
        { detail: { code: "position_has_standards", message: "у строки есть нормативы", position_id: positionId, standards } },
        { status: 409 }
      );
    }
    for (const context of handlerState.semanticContexts) {
      if (context.catalog_position_id === positionId) markNotWork(context);
    }
    return HttpResponse.json({ position_id: positionId, kind: body.kind });
  }),

  http.post("/api/v1/semantic/contexts/:id/split", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as { position_item_ids: number[]; rule?: unknown };
    handlerState.lastSplitContextRequest = { contextId, body };
    return HttpResponse.json({
      new_context_id: 9999,
      moved_members: body.position_item_ids.length,
      rule_id: body.rule ? 1 : null,
      default_replaced: !body.rule,
    });
  }),

  http.post("/api/v1/semantic/contexts/:id/merge", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as { target_context_id: number };
    handlerState.lastMergeContextRequest = { contextId, targetContextId: body.target_context_id };
    return HttpResponse.json({ source_context_id: contextId, target_context_id: body.target_context_id, moved_members: 1 });
  }),

  http.post("/api/v1/semantic/contexts/:id/archive", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastArchiveContextRequest = { contextId, body };
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    if (context.member_count > 0) {
      return HttpResponse.json(
        { detail: { code: "context_not_empty", message: "в контексте есть членства", context_id: contextId, member_count: context.member_count } },
        { status: 409 }
      );
    }
    context.archived_at = isoNow();
    return HttpResponse.json({ context_id: contextId, archived: true });
  }),

  http.post("/api/v1/semantic/members/move", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastMoveMembersRequest = body;
    // Настоящий сервис допускает на этом маршруте только "manual" — оператор
    // не вправе подписать перенос чужой причиной журнала (review_merge,
    // stale_accepted — они пишутся автоматом другими операциями).
    if (body.reason !== "manual") {
      return HttpResponse.json(
        {
          detail: {
            code: "invalid_reason",
            message: `недопустимая причина переноса: ${JSON.stringify(body.reason)}`,
            reason: body.reason,
          },
        },
        { status: 422 }
      );
    }
    const ids = body.position_item_ids as number[];
    return HttpResponse.json({ target_context_id: body.target_context_id, moved_members: ids.length });
  }),

  http.get("/api/v1/semantic/members/:id/transfer-proposal", ({ params }) => {
    const positionItemId = Number(params.id);
    if (positionItemId === STALE_POSITION_ITEM_ID) {
      return HttpResponse.json({
        position_item_id: positionItemId,
        proposal: {
          position_item_id: positionItemId,
          current_context_id: 602,
          proposed_bucket_id: 750,
          proposed_context_id: 751,
          effective_category_id: 88,
        },
      });
    }
    return HttpResponse.json({ position_item_id: positionItemId, proposal: null });
  }),

  http.post("/api/v1/semantic/members/:id/transfer", async ({ params, request }) => {
    const positionItemId = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.lastAcceptTransferRequest = { positionItemId, body };
    if (positionItemId !== STALE_POSITION_ITEM_ID) {
      return HttpResponse.json(
        { detail: { code: "not_stale", message: `членство ${positionItemId} не устарело`, position_item_id: positionItemId } },
        { status: 409 }
      );
    }
    return HttpResponse.json({ position_item_id: positionItemId, moved_members: 1 });
  }),

  http.post("/api/v1/semantic/members/accept-target-decision", async ({ request }) => {
    const body = (await request.json()) as { position_item_ids: number[] };
    handlerState.lastAcceptTargetDecisionRequest = body.position_item_ids;
    // Множество конфликтных id читается из фикстур, а не из одного захардкоженного
    // списка (`CONFLICT_POSITION_ITEM_IDS`) — «Принять решение цели» строки внимания
    // (§2.6) берёт id ВСЕХ конфликтных членств контекста, включая устаревшее И
    // конфликтное разом (`STALE_AND_CONFLICT_POSITION_ITEM_ID`), которого в том
    // списке нет.
    const conflictedIds = new Set(
      handlerState.semanticContexts.flatMap((c) =>
        c.members.filter((m) => m.conflict_at !== null).map((m) => m.position_item_id)
      )
    );
    const allConflicted = body.position_item_ids.every((id) => conflictedIds.has(id));
    if (!allConflicted) {
      return HttpResponse.json(
        { detail: { code: "not_conflicted", message: "членство не в конфликте", position_item_ids: body.position_item_ids } },
        { status: 409 }
      );
    }
    return HttpResponse.json({ updated_members: body.position_item_ids.length });
  }),

  // -------------------------------------------------------------------------
  //  Членства группы и пакетный перенос устаревшей группы (спека §2.8 п. 3-4)
  // -------------------------------------------------------------------------

  http.get("/api/v1/semantic/contexts/:id/members", ({ params, request }) => {
    // Пишется ДО ответа 404: запрос свёрнутой группы с любым id — тоже запрос.
    handlerState.groupMembersRequests.push(new URL(request.url).search);
    const contextId = Number(params.id);
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    const url = new URL(request.url);
    // `chapter_item_id` ПОВТОРЯЕТСЯ (редакция 3, спека §2.8 п. 2, 3) — группа
    // экрана слита из нескольких разделов, `getAll` берёт их все.
    const chapterItemIds = url.searchParams.getAll("chapter_item_id").map(Number);
    const noChapter = url.searchParams.get("no_chapter") === "true";
    if (chapterItemIds.length > 0 && noChapter) {
      return HttpResponse.json(
        { detail: "chapter_item_id и no_chapter=true нельзя передавать одновременно." },
        { status: 422 }
      );
    }
    const state = (url.searchParams.get("state") ?? "all") as GroupState;
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const filtered = filterGroupMembers(context.members, chapterItemIds, noChapter, state);
    const items = filtered.slice(offset, offset + limit).map(toMemberRow);
    return HttpResponse.json({ items, total: filtered.length, limit, offset });
  }),

  http.get("/api/v1/semantic/contexts/:id/member-ids", ({ params, request }) => {
    handlerState.groupMemberIdsRequests.push(new URL(request.url).search);
    const contextId = Number(params.id);
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });
    const url = new URL(request.url);
    const chapterItemIds = url.searchParams.getAll("chapter_item_id").map(Number);
    const noChapter = url.searchParams.get("no_chapter") === "true";
    if (chapterItemIds.length > 0 && noChapter) {
      return HttpResponse.json(
        { detail: "chapter_item_id и no_chapter=true нельзя передавать одновременно." },
        { status: 422 }
      );
    }
    const state = (url.searchParams.get("state") ?? "all") as GroupState;
    const filtered = filterGroupMembers(context.members, chapterItemIds, noChapter, state);
    return HttpResponse.json({
      position_item_ids: filtered.map((m) => m.position_item_id),
      total: filtered.length,
    });
  }),

  http.post("/api/v1/semantic/contexts/:id/stale-groups/transfer", async ({ params, request }) => {
    const contextId = Number(params.id);
    const body = (await request.json()) as { chapter_item_ids: number[] | null; expected_category_id: number | null };
    handlerState.lastTransferStaleGroupRequest = { contextId, body };
    handlerState.transferStaleGroupCalls += 1;
    const context = handlerState.semanticContexts.find((c) => c.id === contextId);
    if (!context) return HttpResponse.json({ detail: `Контекст ${contextId} не найден.` }, { status: 404 });

    if (handlerState.staleGroupTransferOverride) {
      return HttpResponse.json(handlerState.staleGroupTransferOverride);
    }
    // Умолчание — ВСЕ ПЕРЕНОСИМЫЕ устаревшие членства группы перенесены
    // (пачка не атомарна, но по умолчанию отказов нет, спека §2.8 п. 4);
    // частичный успех задаётся тестом через
    // `handlerState.staleGroupTransferOverride`. Конфликтные STALE-членства
    // исключены — тот же фильтр, что берёт бэкенд
    // (`transfer_stale_group`, `services/context_operations.py`:
    // `membership_state=STALE AND conflict_at IS NULL`, MAJOR-1/MINOR-2,
    // ревью Fable 27.09.2026). `chapter_item_ids: null` — группа «без
    // раздела»; иначе — раздел ЛЮБОГО из перечисленных id (редакция 3).
    const staleInGroup = context.members.filter(
      (m) =>
        m.membership_state === "STALE" &&
        m.conflict_at === null &&
        (body.chapter_item_ids === null
          ? m.chapterItemId === null
          : m.chapterItemId !== null && body.chapter_item_ids.includes(m.chapterItemId))
    );
    return HttpResponse.json({
      results: staleInGroup.map((m) => ({
        position_item_id: m.position_item_id,
        outcome: "moved" as const,
        target_context_id: 9999,
        error_code: null,
        message: null,
      })),
      moved: staleInGroup.length,
      refused: 0,
    });
  }),

  // ---------------------------------------------------------------------
  //  Экран «Предложения» (спека 2026-09-28-semantic-suggestions-design.md
  //  §2.12): очередь, шапка, решения, preview и подтверждения.
  // ---------------------------------------------------------------------

  http.get("/api/v1/semantic/suggestions", ({ request }) => {
    const url = new URL(request.url);
    handlerState.suggestionsRequests.push(url.search);
    const unit = url.searchParams.get("unit");
    const band = url.searchParams.get("band");
    const multiOwner = url.searchParams.get("multi_owner") === "true";
    const codeById: Record<string, string> = { "1": "TON", "3": "M3", "5": "M2" };
    const groups = handlerState.suggestionGroups
      .filter((g) => {
        if (unit === "none") return g.unit_code === null;
        if (unit) return g.unit_code === codeById[unit];
        return true;
      })
      .filter((g) => !band || g.band === band)
      .map((g) => {
        const rows = multiOwner ? g.rows.filter((r) => r.multi_owner) : g.rows;
        return { ...g, rows, total: rows.length };
      })
      .filter((g) => g.rows.length > 0);
    if (url.searchParams.get("queue") === "new") {
      const items = handlerState.newRows.filter((r) => {
        if (unit === "none") return r.unit_code === null;
        if (unit) return r.unit_code === codeById[unit];
        return true;
      });
      return HttpResponse.json({ queue: "new", groups: [], items });
    }
    if (url.searchParams.get("queue") === "change") {
      const changeGroups = handlerState.changeGroups
        .filter((g) => {
          if (unit === "none") return g.unit_code === null;
          if (unit) return g.unit_code === codeById[unit];
          return true;
        })
        .filter((g) => !band || g.band === band)
        // `multi_owner` сервер применяет и к этой очереди (`_change_queue`, `multi_owner_only`).
        .map((g) => {
          const rows = multiOwner ? g.rows.filter((r) => r.multi_owner) : g.rows;
          return { ...g, rows, total: rows.length };
        })
        .filter((g) => g.rows.length > 0);
      return HttpResponse.json({ queue: "change", groups: changeGroups, items: [] });
    }
    return HttpResponse.json({ queue: url.searchParams.get("queue") ?? "list", groups, items: [] });
  }),

  http.get("/api/v1/semantic/jobs", ({ request }) => {
    const status = new URL(request.url).searchParams.get("status");
    if (status === "privacy_hold") {
      return HttpResponse.json({
        status,
        items: handlerState.holdJobs,
        unit_groups: handlerState.unitHoldGroups,
      });
    }
    return HttpResponse.json({ status: "error", items: handlerState.errorJobs, unit_groups: [] });
  }),

  http.post("/api/v1/semantic/suggestions/:id/create-family", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as {
      title: string;
      definition: string;
      family_category_id?: number;
    };
    handlerState.createFamilyRequests.push({ suggestionId: id, body });
    if (handlerState.createFamilyOutcome !== "ok") {
      return HttpResponse.json(
        {
          detail: {
            code: "family_exists",
            message: "такая семья уже есть",
            family_id: handlerState.createFamilyOutcome === "exists" ? 43 : null,
          },
        },
        { status: 409 }
      );
    }
    handlerState.newRows = handlerState.newRows.filter((r) => r.suggestion_id !== id);
    return HttpResponse.json({ suggestion_id: id, decision: "family_created", family_id: 900 });
  }),

  http.post("/api/v1/semantic/jobs/:id/retry", ({ params }) => {
    if (handlerState.jobsConflict) return jobChangedResponse();
    const id = Number(params.id);
    handlerState.retryJobRequests.push(id);
    handlerState.errorJobs = handlerState.errorJobs.filter((j) => j.job_id !== id);
    syncDiscoveryJobStatus([id], "pending");
    return HttpResponse.json({ job_id: id, status: "pending" });
  }),
  http.post("/api/v1/semantic/jobs/:id/privacy-release", async ({ params, request }) => {
    if (handlerState.jobsConflict) return jobChangedResponse();
    const id = Number(params.id);
    const body = (await request.json()) as { shown_matches: PrivacyMatch[] };
    handlerState.privacyReleaseRequests.push({ jobId: id, matches: body.shown_matches });
    handlerState.holdJobs = handlerState.holdJobs.filter((j) => j.job_id !== id);
    syncDiscoveryJobStatus([id], "pending");
    return HttpResponse.json({ job_id: id, status: "pending" });
  }),
  http.post("/api/v1/semantic/jobs/:id/privacy-decline", async ({ params, request }) => {
    if (handlerState.jobsConflict) return jobChangedResponse();
    const id = Number(params.id);
    const body = (await request.json()) as { shown_matches: PrivacyMatch[] };
    handlerState.privacyDeclineRequests.push({ jobId: id, matches: body.shown_matches });
    handlerState.holdJobs = handlerState.holdJobs.filter((j) => j.job_id !== id);
    syncDiscoveryJobStatus([id], "cancelled");
    return HttpResponse.json({ job_id: id, status: "cancelled" });
  }),
  http.post("/api/v1/semantic/unit-privacy-release", async ({ request }) => {
    if (handlerState.jobsConflict) return jobChangedResponse();
    const body = (await request.json()) as { unit_id: number | null; shown_matches: PrivacyMatch[] };
    handlerState.unitPrivacyReleaseRequests.push({ unitId: body.unit_id, matches: body.shown_matches });
    const released = handlerState.holdJobs.filter(
      (j) => j.unit_id === body.unit_id && (j.matches ?? []).every((m) => m.where !== "context")
    );
    handlerState.holdJobs = handlerState.holdJobs.filter((j) => !released.includes(j));
    syncDiscoveryJobStatus(
      released.map((j) => j.job_id),
      "pending"
    );
    handlerState.unitHoldGroups = handlerState.unitHoldGroups.filter((g) => g.unit_id !== body.unit_id);
    return HttpResponse.json({ confirmed: released.map((j) => j.job_id), skipped: [] });
  }),

  http.get("/api/v1/semantic/status", () => HttpResponse.json(handlerState.queueStatus)),

  http.post("/api/v1/semantic/suggestions/confirm", async ({ request }) => {
    const body = (await request.json()) as { suggestion_ids: number[] };
    handlerState.confirmSuggestionsRequests.push(body.suggestion_ids);
    const skipped = body.suggestion_ids.filter((id) => handlerState.confirmSkippedIds.includes(id));
    const confirmed = body.suggestion_ids.filter((id) => !skipped.includes(id));
    removeSuggestionRows((id) => confirmed.includes(id));
    return HttpResponse.json({ confirmed, skipped });
  }),

  http.post("/api/v1/semantic/suggestions/:id/reject", ({ params }) => {
    const id = Number(params.id);
    handlerState.rejectSuggestionRequests.push(id);
    removeSuggestionRows((rowId) => rowId === id);
    return HttpResponse.json({ suggestion_id: id, decision: "rejected" });
  }),

  http.post("/api/v1/semantic/suggestions/:id/other-family", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as { family_id: number };
    handlerState.otherFamilyRequests.push({ suggestionId: id, familyId: body.family_id });
    removeSuggestionRows((rowId) => rowId === id);
    return HttpResponse.json({ suggestion_id: id, decision: "other_family", family_id: body.family_id });
  }),

  // Открытие семей (`routers/semantic.py`, спека 3б §2.12): блок, preview, запуск, черновики, активация.
  http.get("/api/v1/semantic/discovery/units", () => {
    handlerState.discovery.unitsRequests += 1;
    return HttpResponse.json({ units: handlerState.discovery.units });
  }),
  http.post("/api/v1/semantic/discovery/preview", async ({ request }) => {
    const body = (await request.json()) as { unit_id: number | null };
    handlerState.discovery.previewRequests.push(body.unit_id);
    return HttpResponse.json(nextDiscoveryPreview(body.unit_id));
  }),
  http.post("/api/v1/semantic/discovery", async ({ request }) => {
    const body = (await request.json()) as { unit_id: number | null; preview_hash: string };
    const state = handlerState.discovery;
    state.launchRequests.push(body);
    const refused = takeDiscoveryRefusal("launch");
    if (refused) return refused;
    if (state.launchConflictsLeft > 0 || body.preview_hash !== state.lastPreviewHash) {
      if (state.launchConflictsLeft > 0) state.launchConflictsLeft -= 1;
      return HttpResponse.json(
        { detail: { code: "preview_changed", message: "Оценка устарела: охват единицы изменился после показа." } },
        { status: 409 }
      );
    }
    const unit = state.units.find((u) => u.unit_id === body.unit_id);
    if (unit) {
      unit.last_discovery = {
        job_id: 500,
        status: "pending",
        at: isoNow(),
        // Выполненное открытие прежнее, пока новое не завершится: экран черновиков на месте.
        open_drafts: unit.last_discovery?.open_drafts ?? 0,
        drafts_job_id: unit.last_discovery?.drafts_job_id ?? null,
        actionable: unit.last_discovery?.actionable ?? false,
      };
    }
    return HttpResponse.json({ job_id: 500, status: "pending", unit_id: body.unit_id });
  }),
  http.get("/api/v1/semantic/discovery/drafts", ({ request }) => {
    const raw = new URL(request.url).searchParams.get("unit_id");
    handlerState.discovery.draftsRequests.push(raw ?? "none");
    const unitId = raw === null ? null : Number(raw);
    return HttpResponse.json({
      unit_id: unitId,
      drafts: handlerState.discovery.drafts[String(unitId)] ?? null,
    });
  }),
  http.patch("/api/v1/semantic/discovery/drafts/:id", async ({ params, request }) => {
    const draftId = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.discovery.draftRequests.push({ action: "edit", draftId, body });
    const refused = takeDiscoveryRefusal("edit");
    if (refused) return refused;
    const found = findDraft(draftId);
    if (!found) return draftNotFound(draftId);
    const { draft, view } = found;
    if (typeof body.title === "string") draft.title = body.title;
    if (typeof body.definition === "string") draft.definition = body.definition;
    if (typeof body.family_category_id === "number") {
      draft.family_category_id = body.family_category_id;
      draft.family_category_title =
        handlerState.familyCategories.find((c) => c.id === body.family_category_id)?.title ?? null;
    }
    return draftActionResponse(draft, view);
  }),
  http.post("/api/v1/semantic/discovery/drafts/:id/merge", async ({ params, request }) => {
    const draftId = Number(params.id);
    const body = (await request.json()) as { target_draft_id?: number; target_family_id?: number };
    handlerState.discovery.draftRequests.push({ action: "merge", draftId, body });
    const refused = takeDiscoveryRefusal("merge");
    if (refused) return refused;
    const found = findDraft(draftId);
    if (!found) return draftNotFound(draftId);
    const { draft, view } = found;
    draft.status = "merged";
    if (body.target_draft_id !== undefined) draft.merged_into_draft_id = body.target_draft_id;
    if (body.target_family_id !== undefined) {
      const family = handlerState.workFamilies.find((f) => f.id === body.target_family_id);
      draft.merged_into_family_id = body.target_family_id;
      draft.merged_into_family_title = family?.title ?? null;
      draft.merged_into_family_status = family?.status ?? null;
    }
    view.drafts = view.drafts.filter((d) => d.id !== draftId);
    view.folded.push(draft);
    syncOpenDrafts(view);
    return draftActionResponse(draft, view);
  }),
  http.post("/api/v1/semantic/discovery/drafts/:id/discard", ({ params }) => {
    const draftId = Number(params.id);
    handlerState.discovery.draftRequests.push({ action: "discard", draftId, body: null });
    const refused = takeDiscoveryRefusal("discard");
    if (refused) return refused;
    const found = findDraft(draftId);
    if (!found) return draftNotFound(draftId);
    const { draft, view } = found;
    draft.status = "discarded";
    view.drafts = view.drafts.filter((d) => d.id !== draftId);
    view.folded.push(draft);
    syncOpenDrafts(view);
    return draftActionResponse(draft, view);
  }),
  http.post("/api/v1/semantic/discovery/drafts/:id/restore", ({ params }) => {
    const draftId = Number(params.id);
    handlerState.discovery.draftRequests.push({ action: "restore", draftId, body: null });
    const refused = takeDiscoveryRefusal("restore");
    if (refused) return refused;
    const found = findDraft(draftId);
    if (!found) return draftNotFound(draftId);
    const { draft, view } = found;
    draft.status = "open";
    draft.merged_into_draft_id = null;
    draft.merged_into_family_id = null;
    draft.merged_into_family_title = null;
    draft.merged_into_family_status = null;
    view.folded = view.folded.filter((d) => d.id !== draftId);
    view.drafts.push(draft);
    syncOpenDrafts(view);
    return draftActionResponse(draft, view);
  }),
  http.post("/api/v1/semantic/discovery/:jobId/activate", async ({ params, request }) => {
    const jobId = Number(params.jobId);
    const body = (await request.json()) as ActivateDiscoveryInput;
    const state = handlerState.discovery;
    state.activateRequests.push({ jobId, body });
    const refused = takeDiscoveryRefusal("activate");
    if (refused) return refused;
    const view = Object.values(state.drafts).find((v) => v?.job_id === jobId) ?? null;
    const outcome: ActivationOutcome = state.activationOutcome ?? {
      created_family_ids: body.draft_ids.map((id) => 900 + id),
      categories_applied: body.family_categories.map((p) => p.family_id),
      categories_skipped: [],
      not_work_applied: body.not_work_context_ids,
      not_work_skipped: [],
    };
    if (view) {
      // Как сервер: активированные черновики уходят в «активированные», применённые строки и пары
      // выходят из группы «Не работа» и из предложений категорий.
      const activated = view.drafts.filter((d) => body.draft_ids.includes(d.id));
      activated.forEach((d, index) => {
        d.status = "activated";
        d.activated_family_id = outcome.created_family_ids[index] ?? null;
      });
      view.activated.push(...activated);
      view.drafts = view.drafts.filter((d) => !body.draft_ids.includes(d.id));
      if (view.not_work) {
        view.not_work.names = view.not_work.names.filter(
          (n) => !n.context_ids.every((id) => outcome.not_work_applied.includes(id))
        );
      }
      view.category_proposals = view.category_proposals.filter(
        (p) => !outcome.categories_applied.includes(p.family_id)
      );
      syncOpenDrafts(view);
    }
    return HttpResponse.json(outcome);
  }),

  http.post("/api/v1/semantic/unit-reask/preview", async ({ request }) => {
    const body = (await request.json()) as { unit_id: number | null };
    handlerState.previewRequests.push(`unit:${body.unit_id}`);
    return HttpResponse.json(nextPreview());
  }),
  http.get("/api/v1/semantic/waves/:id", ({ params }) => {
    const id = Number(params.id);
    handlerState.waveRequests.push(`summary:${id}`);
    const summary = handlerState.waveSummaries[id];
    if (!summary) return waveRefusal("wave_not_found", 404);
    return HttpResponse.json(summary);
  }),
  http.post("/api/v1/semantic/waves/:id/start-now", ({ params }) => {
    const id = Number(params.id);
    handlerState.waveRequests.push(`start-now:${id}`);
    const summary = handlerState.waveSummaries[id];
    if (!summary) return waveRefusal("wave_not_found", 404);
    if (summary.state !== "waiting") return waveRefusal("wave_not_waiting", 409);
    // Как сервер: ждущая волна становится идущей, статус перечитывается уже с ней.
    summary.state = "running";
    summary.started_at = new Date().toISOString();
    const inStatus = handlerState.queueStatus.waves.find((w) => w.wave_id === id);
    if (inStatus) {
      inStatus.state = "running";
      inStatus.started_at = summary.started_at;
    }
    return HttpResponse.json(summary);
  }),
  http.post("/api/v1/semantic/waves/:id/rollback/preview", ({ params }) => {
    const id = Number(params.id);
    handlerState.waveRequests.push(`rollback-preview:${id}`);
    const summary = handlerState.waveSummaries[id];
    if (!summary) return waveRefusal("wave_not_found", 404);
    if (!summary.rollback.allowed) {
      return waveRefusal("wave_rollback_busy", 409, {
        reason: summary.rollback.reason,
        count: summary.rollback.count,
      });
    }
    return HttpResponse.json(handlerState.waveRollbackPreview);
  }),
  http.post("/api/v1/semantic/waves/:id/rollback", async ({ params, request }) => {
    const id = Number(params.id);
    const body = (await request.json()) as { preview_hash: string };
    handlerState.waveRequests.push(`rollback:${id}:${body.preview_hash}`);
    if (!handlerState.waveSummaries[id]) return waveRefusal("wave_not_found", 404);
    if (handlerState.waveRollbackConflictsLeft > 0) {
      handlerState.waveRollbackConflictsLeft -= 1;
      handlerState.waveRollbackPreview = {
        ...handlerState.waveRollbackPreview,
        undone: handlerState.waveRollbackPreview.undone - 1,
        preview_hash: `${handlerState.waveRollbackPreview.preview_hash}-next`,
      };
      return waveRefusal("preview_changed", 409);
    }
    const { preview_hash: _hash, ...result } = handlerState.waveRollbackPreview;
    void _hash;
    return HttpResponse.json(result);
  }),
  http.post("/api/v1/semantic/reask-all/preview", () => {
    handlerState.previewRequests.push("config");
    return HttpResponse.json(nextPreview());
  }),
  http.post("/api/v1/semantic/batches/:id/preview", ({ params }) => {
    handlerState.previewRequests.push(`batch:${params.id}`);
    return HttpResponse.json(nextPreview());
  }),

  http.post("/api/v1/semantic/unit-reask", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return reaskConfirmResponse("/unit-reask", body);
  }),
  http.post("/api/v1/semantic/reask-all", async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return reaskConfirmResponse("/reask-all", body);
  }),
  http.post("/api/v1/semantic/batches/:id/approve", async ({ params, request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    return reaskConfirmResponse(`/batches/${params.id}/approve`, body);
  }),
  http.post("/api/v1/semantic/batches/:id/discard", ({ params }) => {
    const id = Number(params.id);
    handlerState.discardBatchRequests.push(id);
    handlerState.queueStatus.held_batches = handlerState.queueStatus.held_batches.filter(
      (b) => b.batch_id !== id
    );
    return HttpResponse.json({ batch_id: id, status: "discarded" });
  }),
  // Маршруты схемы и вариантов (`routers/semantic.py`): отказы — те же коды, статусы и порядок
  // проверок, что у сервера (`services/work_variants.py`), иначе тест экрана проверял бы
  // отказ, которого сервер не даёт, или успех там, где сервер отказывает.
  http.get("/api/v1/semantic/families/:id/schema", ({ params }) => {
    const familyId = Number(params.id);
    if (!schemaFamilyOf(familyId)) return schemaRefusalResponse("family_not_found", 404);
    return HttpResponse.json(schemaOf(familyId));
  }),
  // Связи семей (`routers/semantic.py`, спека справочных аналогов §2.16): список — обёрнут в `items`.
  http.get("/api/v1/semantic/families/:id/links", ({ params }) =>
    HttpResponse.json({ items: handlerState.familyLinks[Number(params.id)] ?? [] })
  ),
  http.post("/api/v1/semantic/family-links", async ({ request }) => {
    const body = (await request.json()) as FamilyLinkBody;
    handlerState.familyLinkRequests.push({ method: "POST", id: null, body });
    const refusal = takeFamilyLinkRefusal();
    if (refusal !== null) return refusal;
    return HttpResponse.json({ id: 900 }, { status: 201 });
  }),
  http.put("/api/v1/semantic/family-links/:id", async ({ params, request }) => {
    const body = (await request.json()) as FamilyLinkBody;
    const id = Number(params.id);
    handlerState.familyLinkRequests.push({ method: "PUT", id, body });
    const refusal = takeFamilyLinkRefusal();
    if (refusal !== null) return refusal;
    return HttpResponse.json({ id });
  }),
  http.delete("/api/v1/semantic/family-links/:id", ({ params }) => {
    handlerState.familyLinkRequests.push({ method: "DELETE", id: Number(params.id), body: null });
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("/api/v1/semantic/families/:id/variants", ({ params }) => {
    const familyId = Number(params.id);
    if (!schemaFamilyOf(familyId)) return schemaRefusalResponse("family_not_found", 404);
    return HttpResponse.json(handlerState.familyVariants[familyId] ?? []);
  }),
  http.post("/api/v1/semantic/families/:id/schema/rebuild/preview", ({ params }) => {
    const familyId = Number(params.id);
    if (!schemaFamilyOf(familyId)) return schemaRefusalResponse("family_not_found", 404);
    handlerState.previewRequests.push(`schema:${familyId}`);
    const preview = nextPreview();
    handlerState.schemaPreviewHashes[familyId] = preview.preview_hash;
    return HttpResponse.json({
      ...preview,
      // Оценка неполна, пока у семьи нет текущей схемы (`crud/work_variants.py::rebuild_preview`).
      values_included: schemaOf(familyId).version !== null,
      // Значения оцениваются по нынешним параметрам модели, пока они вошли в оценку (спека 3в §2.8).
      values_approximate: schemaOf(familyId).version !== null,
    });
  }),
  http.post("/api/v1/semantic/families/:id/schema/rebuild", async ({ params, request }) => {
    const familyId = Number(params.id);
    const body = (await request.json()) as Record<string, unknown>;
    handlerState.schemaRequests.push({ action: "rebuild", familyId, body });
    const refusal = takeSchemaRefusal("rebuild");
    if (refusal) return refusal;
    // Порядок `rebuild_schema_route`: семья под замком, сверка оценки, затем `rebuild_schema`
    // (активность семьи). Идущая пересборка не отказ: сервер возвращает ту же версию.
    const family = schemaFamilyOf(familyId);
    if (!family) return schemaRefusalResponse("family_not_found", 404);
    if (body.preview_hash !== handlerState.schemaPreviewHashes[familyId]) {
      return schemaRefusalResponse("preview_changed", 409);
    }
    if (family.status !== "active") return schemaRefusalResponse("family_not_active", 409);
    const current = schemaOf(familyId);
    handlerState.familySchemas[familyId] = { ...current, building: true };
    return HttpResponse.json({
      family_id: familyId,
      schema_id: 77,
      version: (current.version ?? 0) + 1,
      status: "building",
    });
  }),
  http.post("/api/v1/semantic/families/:id/schema/edit-preview", async ({ params, request }) => {
    const familyId = Number(params.id);
    const body = (await request.json()) as { parameters: SchemaEditDraft[] };
    handlerState.schemaEditPreviews.push({ familyId, body });
    if (handlerState.schemaEditPreviewGate) await handlerState.schemaEditPreviewGate(body);
    // Порядок сервиса: семья есть и активна, версия есть и не `building`, затем проверки тела.
    const family = schemaFamilyOf(familyId);
    if (!family) return schemaRefusalResponse("family_not_found", 404);
    if (family.status !== "active") return schemaRefusalResponse("family_not_active", 409);
    const current = schemaOf(familyId);
    if (current.building) return schemaRefusalResponse("schema_building", 409);
    if (current.version === null) return schemaRefusalResponse("schema_no_current", 409);
    const refusal = schemaEditRefusalOf(body.parameters, current);
    if (refusal) return schemaRefusalResponse(refusal.code, refusal.status);
    return HttpResponse.json(schemaEditSummaryOf(familyId, current, body.parameters));
  }),
  http.patch("/api/v1/semantic/families/:id/schema", async ({ params, request }) => {
    const familyId = Number(params.id);
    const body = (await request.json()) as { parameters: SchemaEditDraft[]; preview_hash: string };
    handlerState.schemaRequests.push({ action: "update", familyId, body });
    const refusal = takeSchemaRefusal("update");
    if (refusal) return refusal;
    const family = schemaFamilyOf(familyId);
    if (!family) return schemaRefusalResponse("family_not_found", 404);
    if (family.status !== "active") return schemaRefusalResponse("family_not_active", 409);
    const current = schemaOf(familyId);
    if (current.building) return schemaRefusalResponse("schema_building", 409);
    if (current.version === null) return schemaRefusalResponse("schema_no_current", 409);
    const invalid = schemaEditRefusalOf(body.parameters, current);
    if (invalid) return schemaRefusalResponse(invalid.code, invalid.status);
    // Сверка под замком семьи: хэш пересчитывается по телу и нынешней `revision`.
    if (body.preview_hash !== schemaEditHash(familyId, current, body.parameters)) {
      return schemaRefusalResponse("preview_changed", 409);
    }
    const next = applySchemaEdit(current, body.parameters);
    handlerState.familySchemas[familyId] = next;
    return HttpResponse.json(next);
  }),
  http.post("/api/v1/semantic/families/:id/schema/off-list/resolve", async ({ params, request }) => {
    const familyId = Number(params.id);
    const body = (await request.json()) as { parameter_id: number; text_norm: string; target_value_id: number };
    handlerState.schemaRequests.push({ action: "resolve", familyId, body });
    const refusal = takeSchemaRefusal("resolve");
    if (refusal) return refusal;
    const current = schemaOf(familyId);
    const parameter = current.parameters.find((p) => p.id === body.parameter_id);
    if (!schemaFamilyOf(familyId) || !parameter) return schemaRefusalResponse("parameter_not_found", 404);
    const entry = parameter.off_list.find((e) => e.text_norm === body.text_norm);
    if (!entry) return schemaRefusalResponse("off_list_not_found", 404);
    const target = parameter.values.find((v) => v.id === body.target_value_id);
    if (!target || target.merged_into_id !== null) return schemaRefusalResponse("off_list_target_invalid", 422);
    const next: FamilySchema = {
      ...current,
      revision: current.revision + 1,
      parameters: current.parameters.map((p) =>
        p.id !== parameter.id
          ? p
          : {
              ...p,
              off_list: p.off_list.filter((e) => e.text_norm !== body.text_norm),
              values: p.values.map((v) =>
                v.id === target.id ? { ...v, contexts: v.contexts + entry.contexts, rows: v.rows + entry.rows } : v
              ),
            }
      ),
    };
    handlerState.familySchemas[familyId] = next;
    return HttpResponse.json(next);
  }),
  http.post("/api/v1/semantic/families/:id/schema/cancel", ({ params }) => {
    const familyId = Number(params.id);
    handlerState.schemaRequests.push({ action: "cancel", familyId, body: null });
    const refusal = takeSchemaRefusal("cancel");
    if (refusal) return refusal;
    // `cancel_schema_build`: активность не требуется; без пересборки — отказ.
    if (!schemaFamilyOf(familyId)) return schemaRefusalResponse("family_not_found", 404);
    const current = schemaOf(familyId);
    if (!current.building) return schemaRefusalResponse("schema_no_building", 409);
    const next = { ...current, building: false };
    handlerState.familySchemas[familyId] = next;
    return HttpResponse.json(next);
  }),
  http.post("/api/v1/semantic/families/:id/schema/values/merge", async ({ params, request }) => {
    const familyId = Number(params.id);
    const body = (await request.json()) as {
      parameter_id: number;
      source_value_id: number;
      target_value_id: number;
    };
    handlerState.schemaRequests.push({ action: "merge", familyId, body });
    const refusal = takeSchemaRefusal("merge");
    if (refusal) return refusal;
    // `merge_values_route` + `merge_parameter_values`: параметр чужой семьи — 404; значения
    // есть и из этого параметра; источник не слит; каноническая цель — не источник.
    const current = schemaOf(familyId);
    const parameterIndex = current.parameters.findIndex((p) => p.id === body.parameter_id);
    if (!schemaFamilyOf(familyId) || parameterIndex < 0) {
      return schemaRefusalResponse("parameter_not_found", 404);
    }
    const parameter = current.parameters[parameterIndex];
    const allValues = current.parameters.flatMap((p) => p.values);
    for (const valueId of [body.source_value_id, body.target_value_id]) {
      if (!allValues.some((v) => v.id === valueId)) return schemaRefusalResponse("value_not_found", 404);
      if (!parameter.values.some((v) => v.id === valueId)) {
        return schemaRefusalResponse("merge_values_other_parameter", 422);
      }
    }
    const source = parameter.values.find((v) => v.id === body.source_value_id)!;
    if (source.merged_into_id !== null) return schemaRefusalResponse("merge_source_merged", 409);
    const canonicalId = canonicalSchemaValueId(parameter.values, body.target_value_id);
    if (canonicalId === body.source_value_id) return schemaRefusalResponse("merge_value_cycle", 422);
    const target = parameter.values.find((v) => v.id === canonicalId)!;

    handlerState.familySchemas[familyId] = {
      ...current,
      // Слияние — писатель действующей версии на месте: `revision` растёт (спека 3в §2.2).
      revision: current.revision + 1,
      parameters: current.parameters.map((p) =>
        p.id !== parameter.id
          ? p
          : {
              ...p,
              values: p.values.map((v) => (v.id === source.id ? { ...v, merged_into_id: canonicalId } : v)),
            }
      ),
    };
    // Варианты (§2.8): набор с целью уже есть — контексты переезжают к нему, источник
    // архивируется (архивная цель возвращается в `active`); иначе набор переписывается на месте.
    // Набор варианта — значения ГЛАВНЫХ параметров (спека 3в §2.3): позиция — среди главных,
    // у второстепенного параметра варианты не меняются.
    const mainIndex = current.parameters.filter((p) => p.role === "main").findIndex((p) => p.id === parameter.id);
    const variants = (handlerState.familyVariants[familyId] ?? []).map((v) => ({ ...v, values: [...v.values] }));
    const mergedVariants: Array<{ source_variant_id: number; target_variant_id: number }> = [];
    for (const variant of variants) {
      if (mainIndex < 0 || variant.values[mainIndex] !== source.value) continue;
      const wanted = variant.values.map((text, i) => (i === mainIndex ? target.value : text));
      const existing = variants.find(
        (other) => other.id !== variant.id && other.values.every((text, i) => text === wanted[i])
      );
      if (existing) {
        existing.contexts += variant.contexts;
        if (existing.contexts > 0) existing.status = "active";
        variant.contexts = 0;
        variant.status = "archived";
        mergedVariants.push({ source_variant_id: variant.id, target_variant_id: existing.id });
      } else {
        variant.values = wanted;
      }
    }
    handlerState.familyVariants[familyId] = variants;
    return HttpResponse.json({ merged_variants: mergedVariants });
  }),
  http.post("/api/v1/semantic/worker/resume", () => {
    handlerState.resumeWorkerCalls += 1;
    handlerState.queueStatus.claim_paused = null;
    return HttpResponse.json({ claim_paused: false });
  }),

  // --- «Цены работ» (спека work-prices §6): список семей. Отбор — как у сервера по смыслу, не по числам. ---
  http.get("/api/v1/work-prices/families", ({ request }) => {
    const params = new URL(request.url).searchParams;
    handlerState.workPricesRequests.push(params);
    const q = params.get("q")?.trim().toLowerCase() ?? "";
    const category = params.get("category_id");
    const unit = params.get("unit_id");
    const rows = sampleWorkPricesList.families
      .filter((row) => category === null || String(row.category_id) === category)
      .filter((row) =>
        unit === null ? true : unit === "other" ? row.unit_id === null : String(row.unit_id) === unit
      )
      .filter((row) => q === "" || row.title.toLowerCase().includes(q) || row.family_id === 702)
      .map((row) =>
        q === ""
          ? row
          : row.title.toLowerCase().includes(q)
            ? { ...row, match: { kind: "family" as const, title: row.title } }
            : { ...row, match: { kind: "line" as const, title: `Кладка по контуру, ${q} D500` } }
      );
    return HttpResponse.json({ ...sampleWorkPricesList, families: rows });
  }),

  // --- «Цены работ»: карточка семьи и её части. Ответы — фиксированные выдуманные, фильтры не применяются. ---
  http.get("/api/v1/work-prices/families/:familyId", ({ request, params }) => {
    handlerState.workPriceCardRequests.push({
      part: "card",
      id: Number(params.familyId),
      params: new URL(request.url).searchParams,
    });
    if (Number(params.familyId) === 999) {
      return HttpResponse.json(
        { detail: { code: "family_not_found", message: "Семья 999 не найдена." } },
        { status: 404 }
      );
    }
    return HttpResponse.json(sampleWorkPriceCard);
  }),
  http.get("/api/v1/work-prices/families/:familyId/variants/:variantId/contexts", ({ request, params }) => {
    handlerState.workPriceCardRequests.push({
      part: "contexts",
      id: Number(params.variantId),
      params: new URL(request.url).searchParams,
    });
    const contexts = sampleWorkPriceContexts[Number(params.variantId)] ?? [];
    return HttpResponse.json({
      pool_version: sampleWorkPriceCard.pool_version,
      caption: sampleWorkPriceCard.caption,
      inflation: sampleWorkPriceCard.inflation,
      target_month: null,
      single_rate: null,
      rate_options: sampleWorkPriceCard.rate_options,
      contexts,
    });
  }),
  http.get("/api/v1/work-prices/families/:familyId/contexts/:contextId/lines", ({ request, params }) => {
    handlerState.workPriceCardRequests.push({
      part: "lines",
      id: Number(params.contextId),
      params: new URL(request.url).searchParams,
    });
    return HttpResponse.json({
      pool_version: sampleWorkPriceCard.pool_version,
      caption: sampleWorkPriceCard.caption,
      inflation: sampleWorkPriceCard.inflation,
      target_month: null,
      single_rate: null,
      rate_options: sampleWorkPriceCard.rate_options,
      lines: sampleWorkPriceLines[Number(params.contextId)] ?? [],
    });
  }),
  http.get("/api/v1/work-prices/families/:familyId/contracts", ({ request, params }) => {
    handlerState.workPriceCardRequests.push({
      part: "contracts",
      id: Number(params.familyId),
      params: new URL(request.url).searchParams,
    });
    return HttpResponse.json({
      pool_version: sampleWorkPriceCard.pool_version,
      caption: sampleWorkPriceCard.caption,
      inflation: sampleWorkPriceCard.inflation,
      target_month: null,
      single_rate: null,
      rate_options: sampleWorkPriceCard.rate_options,
      ...sampleWorkPriceContractsTab,
    });
  }),
];
