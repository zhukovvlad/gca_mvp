import type {
  CellState,
  ChangeKind,
  StageSummaryChangeReason,
  StageSummaryContributionReason,
  StageSummaryErrorCode,
} from "@/types/domain";

/**
 * Словари подписей страницы свода по этапам (спека 2026-08-27-stage-summary-design.md
 * §2.16, задача 8 плана). Вынесены из компонентов в отдельный модуль: файл,
 * экспортирующий React-компонент, не может экспортировать что-то ещё без потери
 * fast refresh (`react-refresh/only-export-components`, включён для страниц —
 * `frontend/eslint.config.js` выключает его только для `src/components/ui/**` и
 * `src/test/**`).
 */

/** Подпись состояния ячейки — все состояния, КРОМЕ «есть сумма» (у неё подписи нет,
 *  просто печатается число). */
export const STATE_LABEL: Record<Exclude<CellState, "amount">, string> = {
  removed: "снято",
  not_evaluated: "не оценивалась",
  absent: "—",
};

/** Подпись структурного вида изменения — без «процент», «только сумма» и «нет
 *  изменения»: у первых двух своя печать числа, у третьего печатать нечего. */
export const KIND_LABEL: Record<Exclude<ChangeKind, "percent" | "abs_only" | "none">, string> = {
  appeared: "появилась",
  reappeared: "вернулась",
  removed: "снято",
  disappeared: "нет в файле",
};

/**
 * Причина, по которой сумма/сравнение/сходимость недоступны — объединение
 * ТРЁХ закрытых множеств контракта (§2.16): изменения (`Change.reason`),
 * вклада статьи (`Row.contribution.reason`) и сходимости колонки
 * (`convergence.reason`) — у последнего в `types/domain.ts` нет отдельного
 * имени типа, отсюда его литерал здесь напрямую. Открытая строка (до этой правки) прятала бы
 * будущий отвалившийся код причины от компилятора — ровно то, чего closed
 * union в домене и добивается.
 */
type StageSummaryReasonCode =
  | StageSummaryChangeReason
  | StageSummaryContributionReason
  | "file_total_unavailable";

/** Подпись причины, по которой сумма/сравнение/сходимость недоступны — коды из
 *  контракта сервера (`backend/services/stage_summary.py`), не выдуманные. */
export const REASON_LABEL: Record<StageSummaryReasonCode, string> = {
  first_column: "первая колонка",
  unknown_vat_base: "база НДС неизвестна — сравнивать нечем",
  no_amounts: "суммы нет ни на одном конце",
  unallocated: "Это перенос между статьями, а не уступка",
  absent_endpoint: "Статьи нет в файле на одном из концов: сравнивать не с чем",
  file_total_unavailable: "итог файла не единогласен",
};

/** Подпись отказа свода — коды из {@link StageSummaryErrorCode}, исчерпывающе. */
export const ERROR_LABEL: Record<StageSummaryErrorCode, string> = {
  tender_not_found: "Тендер не найден",
  offer_not_found: "Предложение не найдено в этом тендере",
  too_few_offers: "Для свода нужны хотя бы два этапа",
  one_offer_per_round: "В одном раунде — одно предложение",
  single_participant:
    "Выбранные предложения принадлежат разным участникам — свод строится по одному участнику",
  offer_has_no_estimate: "У предложения нет сметы: раунд был заменён другим файлом",
};

/** Тексты экрана свода. */
export const NOMINAL_PRICE_CAPTION = "Цены номинальные, к уровню месяца не приведены.";
export const SCREEN_TITLE = "Свод по этапам";
export const BREADCRUMB_TENDERS = "Тендеры";
export const TO_TENDER = "К тендеру";
export const openLastKp = (stageNo: number) => `Разбор КП этапа ${stageNo}`;
export const ERROR_TITLE = "Свод не построен";
export const ERROR_FALLBACK = "Не удалось построить свод";
export const RETRY_CARD = "Повторить";
export const PICK_TWO = "Отметьте хотя бы два этапа";
export const NEEDS_TWO = "Для свода нужны хотя бы два этапа";
export const LOADING = "Строим свод";

export const PARTICIPANT_LABEL = "Участник";
export const winnerName = (name: string) => `${name} (победитель)`;
export const singleKpName = (name: string) => `${name}: свод не из чего собрать, КП меньше двух`;

export const TOTALS_LABEL = "Итог по этапам";
export const stageName = (stageNo: number) => `Этап ${stageNo}`;
export const noDate = "дата не указана";
export const NO_OFFER = "КП нет";
export const NO_ESTIMATE = "нет сметы";
export const NOT_IN_SUMMARY = "не в своде";
export const COUNT_FROM_HERE = "отсюда считаем";
export const NOTHING_TO_COMPARE = "сравнить не с чем";
export const toStage = (pct: string, stageNo: number) => `${pct} к этапу ${stageNo}`;
export const NO_VAT_BASE = "нет базы НДС";

export const bargainTitle = (from: number, to: number) => `За торг, с этапа ${from} по ${to}`;
export const NOT_COUNTABLE = "не посчитать";
export const NOT_COUNTABLE_WHY = "база НДС этапа неизвестна";
export const noPercent = (stageNo: number) => `процента нет: сумма этапа ${stageNo} нулевая или отрицательная`;
export const grossCaption = (rate: string | null) => (rate === null ? "с НДС" : `с НДС ${rate}\u00a0%`);
export const NET_CAPTION = "без НДС";
export const mixedCaption = (rates: string[]) => `без НДС: ставка менялась, ${rates.join(" и ")}\u00a0%`;
export const TOP_DOWN = "Сильнее всего снизили";
export const TOP_UP = "Сильнее всего подняли";

export const ARTICLES_TITLE = "По статьям";
export const onlyChanged = (changed: number, total: number) => `Только изменившиеся (${changed} из ${total})`;
export const ORDER_LABEL = "Порядок статей";
export const ORDER_CATALOG = "По порядку статей";
export const ORDER_CONTRIBUTION = "По вкладу";
export const VAT_LABEL = "НДС";
export const VAT_NET = "Без НДС";
export const VAT_GROSS = "С НДС";
export const GROSS_BLOCKED = {
  mixed_rates: "Ставка НДС между этапами менялась: суммы с НДС нельзя сравнивать",
  no_known_rates: "База НДС неизвестна у всех выбранных этапов: суммы с НДС не посчитать",
} as const;

export const ARTICLE_HEAD = "Статья";
export const manualOverrides = (count: number, date: string) => `разнесено вручную: ${count}, ${date}`;
export const CHANGE_HEAD = "Изменение";
export const changeHeadSub = (from: number, to: number) => `этап ${from} → ${to}`;
export const CONTRIBUTION_HEAD = "Вклад в итог";
export const CONTRIBUTION_HEAD_SUB = "на сколько статья сдвинула сумму";
export const TOTAL_ROW = "Итого по КП";
export const UNALLOCATED_TITLE = "Без статьи";
export const UNALLOCATED_SUB = "разделы, которым не нашлась статья классификатора";
export const NO_UNALLOCATED = "нет";
export const ALLOCATE = "разнести";
export const NO_PERCENT_UNALLOCATED = "без %";
export const ABSENT_TITLE = "Статьи нет в файле этапа";
export const expandLabel = (open: boolean, title: string) => `${open ? "Свернуть" : "Раскрыть"}: ${title}`;
export const withoutPct = (amount: string) => `${amount}, без %`;

export const incomplete = (withAmount: number, total: number) =>
  `Сумма неполна: учтено ${withAmount} из ${total} строк`;
export const notFinite = (count: number) => `неконечных значений: ${count}`;

export const diverged = (amount: string) => `не сходится с файлом: ${amount}`;
export const CANNOT_VERIFY = "сверка невозможна";
export const ALL_CONVERGED = "Сумма статей на каждом этапе сходится с итогом файла.";
export const divergedNote = (stageNo: number, amount: string) =>
  `Этап ${stageNo}: сумма статей не сходится с итогом файла на ${amount}. Сверяем в исходных суммах файла, с НДС, при любом виде таблицы.`;
export const cannotVerifyNote = (stageNo: number) =>
  `Этап ${stageNo}: сверка невозможна, итог файла не указан или разный в частях КП.`;

export const remainderNote = (amount: string, unallocated: string | null) =>
  `Ещё ${amount} изменения итога дают статьи, которые появились или исчезли между этапами${
    unallocated === null ? "" : `, и строка «${UNALLOCATED_TITLE}» (${unallocated})`
  }: вклад у них не считаем.`;
export const countsNote = (lines: string, withAmount: number, total: number) =>
  `Строк в последнем КП: ${lines}, суммы есть у ${withAmount} статей из ${total}.`;
export const noAmountsNote = (titles: string[]) => `Нет сумм: ${titles.join(", ")}.`;
