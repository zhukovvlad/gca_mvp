import { formatDate, formatDecimalMoney, formatNumber, pluralRu, roundDecimal } from "@/lib/format";
import type {
  NearestParam,
  Decimal,
  LumpView,
  MarkKind,
  NoHistoryReason,
  OurPriceAnalog,
  OurPriceLine,
  OurPriceLineState,
  OurPriceParticipant,
  OtherZone,
  OurPriceTotals,
  RefRow,
  SectionReason,
  SectionUnpriced,
  SectionVolumeReason,
  SectionVolumeState,
  ResetReason,
  SectionZone,
  Zone,
  TargetResetReason,
  WorkRung,
  ZoneScope,
} from "@/types/domain";

import { SECTION_ZONES, ZONE_LABEL } from "@/pages/families/labels";

import type { GroupKey, ReasonKey } from "./breakdownModel";
import type { OfferFilter } from "./offerFilter";
import type { VatView } from "./money";
import { lowerFirst } from "./paramsCopy";

/**
 * Тексты экранов «Против нашей цены» (спека 4а §2.9, §2.11, §2.13). Компоненты
 * текстов не сочиняют: подпись состояния, причины и вида цены берётся отсюда.
 */

/** Подпись состояния строки КП: одна на каждое значение закрытого множества. */
export const LINE_STATE_LABEL: Record<OurPriceLineState, string> = {
  in_progress: "каталог ещё разбирает",
  unknown_vat_base: "база НДС КП неизвестна",
  no_price: "в КП нет цены",
  no_area: "у объекта нет площади",
  not_by_area: "комплект: в нулевом цикле цена на м² здания не сравнивается",
  no_variant: "вариант не определён",
  no_zone: "зона раздела не определена",
  no_history: "нет наших договоров для сравнения",
  unit_mismatch: "разные единицы учёта",
  lump_sum: "Похоже на комплект",
  comparable: "сопоставима",
};

export const WAITING_ADMIN_LABEL = "ждёт решения администратора";

/** Почему у участника нет ₽/м² (поле `per_sqm_reason`). */
export const PER_SQM_REASON_LABEL: Record<"no_area" | "unknown_vat_base", string> = {
  no_area: "у объекта нет площади — ₽/м² не посчитать",
  unknown_vat_base: "база НДС КП неизвестна — сравнение недоступно",
};

export const NO_ESTIMATE_LABEL = "КП не загружено";

/** Причина пустой ячейки или карточки: `per_sqm_reason` либо состояние участника. */
export type EmptyReason = "no_estimate" | "no_area" | "unknown_vat_base";

export const EMPTY_REASON_LABEL: Record<EmptyReason, string> = {
  no_estimate: NO_ESTIMATE_LABEL,
  ...PER_SQM_REASON_LABEL,
};

/** Причина, по которой у участника нет ₽/м²: поле участника, а не ветка текста. */
export function emptyReasonOf(participant: OurPriceParticipant): EmptyReason | null {
  if (participant.state === "no_estimate") return "no_estimate";
  return participant.per_sqm_reason;
}

/** Выгрузка файла подрядчику (спека 4б §2.14). */
export const KP_FILE_EXPORT_LABEL = "Файл подрядчику";
export const KP_FILE_BLOCKED_NOTE = "база НДС КП неизвестна";

/** Назначение базы НДС КП вручную (спека 4б §2.12). */
export const VAT_BASE_ASSIGN_LABEL = "Назначить базу НДС";
export const VAT_BASE_DIALOG_TITLE = "База НДС КП";
export const VAT_BASE_DIALOG_DESCRIPTION =
  "Ставка, которой соответствуют суммы КП. Файл подрядчику и сравнение строятся в этой базе.";
export const VAT_BASE_FIELD_LABEL = "Ставка НДС, %";
export const VAT_BASE_SAVE_LABEL = "Сохранить";
export const VAT_BASE_SAVE_FALLBACK = "Не удалось сохранить базу НДС.";

const PER_SQM_UNIT_TEXT = "₽/м²";

export const CHEAPEST_LABEL = "дешевле всех";
export const DETAIL_LINK_LABEL = "По строкам";

/** Ставка без хвостовых нулей и с запятой: «22.00» → «22», «16.50» → «16,5». Строка, не число. */
export function rateText(rate: Decimal): string {
  const trimmed = rate.includes(".") ? rate.replace(/\.?0+$/, "") : rate;
  return trimmed.replace(".", ",");
}

export const VAT_NET_LABEL = "без НДС";
export const VAT_UNKNOWN_LABEL = "база НДС неизвестна";
export const VAT_MIXED_RATES_LABEL = "без НДС — ставки участников разные";

export function vatShownLabel(rate: Decimal): string {
  return `с НДС ${rateText(rate)} %`;
}

export const NO_INFLATION_CAPTION = "без приведения";
export const KP_NOT_ADJUSTED_NOTE = "КП не приводится — он уже в ценах этапа";

/** Подпись приведения: предложение ответа без точки и пояснение, что приводится только история (спека 4а §2.10). */
export function inflationCaptionOf(sentence: string): string {
  return `${sentence.replace(/\.$/, "")}; ${KP_NOT_ADJUSTED_NOTE}`;
}
export const RECALC_LABEL = "Пересчитываем цены…";

/** Подпись цен под блоком управления (спека tender-controls §3.3): первая половина строки. */
export const PRICES_CAPTION_NET = "Цены без НДС";
export const PRICES_CAPTION_SHOWN_MIXED = "Цены с НДС по ставке каждого КП";
/** Ставка КП: одна ставка у всех участников этапа либо ставка участника в разборе. */
export function pricesCaptionKp(rate: Decimal): string {
  return `Цены ${vatShownLabel(rate)} — ставка КП`;
}
export function pricesCaptionSingle(rate: Decimal): string {
  return `Цены ${vatShownLabel(rate)} — единая ставка`;
}
/** Файл подрядчику: вид НДС не переключается, файл всегда в базе КП. */
export const PRICES_CAPTION_FILE = "Цены в ставке НДС КП — как в файле";

/** Подсказки недоступных режимов блока и поля «В ценах» (спека §3.2, §4). */
export const HINT_BASE_UNKNOWN = "База НДС КП неизвестна";
export const HINT_NO_BASES = "Ни у одного участника база НДС не известна";
export const HINT_FILE_ALWAYS_OWN = "Файл подрядчику всегда в ставке НДС его КП";
export const HINT_MONTH_LOCKED = "Цены приводятся к месяцу этапа";
export const PRICE_CONTROLS_LABEL = "Параметры цен";

export const ARTICLES_TITLE = "Статьи и участники";
export const ARTICLE_COLUMN_LABEL = "Статья";
export const FORK_COLUMN_LABEL = "Наши договоры класса, ₽/м²";
export const LEGEND_MISMATCH = "⚠ — строки в разных единицах";

/** Колонка наших договоров таблицы статей: один договор класса — «наш договор». */
export function oursColumnLabel(contracts: number | null): string {
  return contracts === 1 ? "Наш договор" : "Наши договоры";
}
export const MATRIX_TOTAL_LABEL = "Всё КП";
export const MATRIX_EMPTY_LABEL = "нет";
export const MATRIX_MISMATCH_LEGEND = "строки в разных единицах";
export const MATRIX_MISMATCH_TITLE = "Строк в разных единицах";
export const MATRIX_CHEAPEST_LEGEND = "дешевле всех по статье";
export const HEAT_LEGEND = [
  { step: "up1", label: "дороже наших на 5–25 %" },
  { step: "up2", label: "25–75 %" },
  { step: "up3", label: "больше 75 %" },
  { step: "down1", label: "дешевле на 5–25 %" },
  { step: "down2", label: "больше 25 %" },
] as const;
export const UNIT_GROUP_LABEL = "Что показывать";
export const UNIT_SQM_LABEL = "₽ на м²";
export const UNIT_SUM_LABEL = "Сумма, ₽";

/** Подпись таблицы статей: называет базу разницы под ценой. */
export function matrixHint(rateClass: string, contracts: { object: string; year: number }[]): string {
  const single = contracts.length === 1;
  const base = single ? "нашим договором класса" : "нижней границей наших договоров класса";
  const lead = `Под ценой разница с ${base}. Нажмите на ячейку, чтобы открыть статью в КП.`;
  if (!single) return lead;
  return `${lead} В классе «${rateClass}» у нас один договор: ${contracts[0].object}, ${contracts[0].year}.`;
}

/** Таблица участников этапа. */
export const PARTICIPANT_COLUMNS = {
  participant: "Участник",
  sum: "Сумма КП",
  perSqm: PER_SQM_UNIT_TEXT,
  line: "Цена за м²: наш договор класса → КП",
  difference: "Разница",
  overLowest: "Дороже самых низких",
  below: "Ниже самой низкой",
  unitMismatch: "Разные единицы",
  notComparable: "Не с чем сравнить",
  verdict: "Сравнимые работы к медиане",
  coverage: "Сравнено",
  actions: "Действия",
} as const;

export function oursRowTitle(contracts: number): string {
  return contracts === 1 ? "Наш договор класса" : "Медиана наших договоров класса";
}
export const OURS_NO_CLASS = "в классе нет наших договоров";
export const ON_THIS_AREA = "на эту площадь";
export function contractsCount(n: number): string {
  return `${formatNumber(n)} ${pluralForm(n, "договор", "договора", "договоров")}`;
}
export function lineStationsNote(n: number): string {
  return `Наши договоры на линии: ${formatNumber(n)}, крупная станция того же класса.`;
}
export function freshestCaption(amount: string): string {
  return `к свежим ${amount}`;
}
export function linesWords(n: number): string {
  return n === 0 ? "строк нет" : `${formatNumber(n)} ${pluralForm(n, "строка", "строки", "строк")}`;
}
export const NO_CONTRACTS_WITH_CONTRACTOR = "наших договоров с ним нет";
export const PCT_NO_BASE = "Процента нет: медиана наших договоров класса не больше нуля.";
export const MIXED_RATES_WARNING =
  "Суммы участников показаны в разных ставках НДС и между собой не вычитаются.";
export const MIXED_RATES_NET_ACTION = "Без НДС";
export const MIXED_RATES_SINGLE_ACTION = "Единая ставка";

/** Значение `?article=` для строки «Нераспределённое» (у неё нет `work_category_id`). */
export const UNALLOCATED_ARTICLE = "unallocated";

export const CARD_LABEL = {
  overLowest: "КП выше самых низких расценок",
  overFreshest: "КП выше самых свежих расценок",
  below: "Ниже самой низкой расценки",
  unitMismatch: "Разные единицы",
  notComparable: "Не с чем сравнить",
} as const;

/**
 * Подпись покрытия у суммы «КП выше самых свежих расценок» (спека лестницы аналогов §2.12):
 * самой свежей расценки может не быть у части сравнимых строк, и тогда сумма не по всем.
 * Пустое покрытие даёт `null` у суммы - «—», а не ноль; ноль значит «нигде не выше».
 */
export function freshestCoverageNote(
  totals: Pick<OurPriceTotals, "comparable_lines" | "freshest_lines">
): string | null {
  const { comparable_lines: comparable, freshest_lines: freshest } = totals;
  if (comparable === 0) return null;
  if (freshest === 0) return "у сравнимых строк нет датированных расценок";
  if (freshest < comparable) return `по ${formatNumber(freshest)} из ${formatNumber(comparable)} строк`;
  return null;
}

export function linesCount(n: number): string {
  return `${formatNumber(n)} стр.`;
}

export function contractsWithContractor(n: number): string {
  return `у нас с ним ${n} договор${pluralRu(n)}`;
}

export function participantsCount(n: number): string {
  return `${n} участник${pluralRu(n)}`;
}

/** «2026-03-10» → «10.03.2026»: перестановкой частей строки, без часовых поясов. */
export function dateRu(iso: string): string {
  return iso.split("-").reverse().join(".");
}

export function progressCaption(done: number, total: number): string {
  return `Каталог ещё разбирает строки КП: разобрано ${formatNumber(done)} из ${formatNumber(total)}`;
}

export function waitingAdminCaption(n: number): string {
  return `${linesCount(n)} ${WAITING_ADMIN_LABEL}`;
}

const ERROR_NOT_FOUND = "Этап или тендер не найден";
const ERROR_GENERIC = "Не удалось построить экран «Против нашей цены»";
export const ERROR_TITLE = "Экран не построен";
export const BACK_LABEL = "К карточке тендера";

/**
 * Подпись отказа экрана. Код у 404 этапа и ряда не приходит, поэтому — по HTTP-статусу;
 * при выбранном ряде 404 печатает сообщение сервера: оно называет, чего именно нет.
 */
export function errorLabel(
  status: number | undefined,
  seriesSelected = false,
  serverMessage?: string
): string {
  if (status === 404 && seriesSelected && serverMessage) return serverMessage;
  return status === 404 ? ERROR_NOT_FOUND : ERROR_GENERIC;
}

export const REFUSAL_REASON_UNNAMED = "Причина не названа.";
export const PROGRESS_ARIA_LABEL = "Прогресс разбора каталога";
export const ARCHIVED_SUFFIX = " (в архиве)";
export function seriesFallbackLabel(raw: unknown): string {
  return `Ряд ${String(raw)}`;
}

export const BREADCRUMB_TENDERS = "Тендеры";
export const BREADCRUMB_OUR_PRICE = "Против нашей цены";

export function roundTitle(stageNo: number): string {
  return `Этап ${stageNo} против нашей цены`;
}

interface SubtitleParts {
  heldOn: string | null;
  objectTitle: string;
  area: Decimal | null;
  /** `null` — класс объекта не учитывается и не печатается. */
  rateClass: string | null;
  /** Вид работ в конце подзаголовка: там, где класса нет. */
  workType?: string | null;
}

function subtitleOf(first: string | null, parts: SubtitleParts, separator = " · "): string {
  return [
    first,
    `объект ${parts.objectTitle}`,
    parts.area !== null ? `${formatDecimalMoney(parts.area, "", 2)} м²` : null,
    parts.rateClass === null ? null : `класс ${parts.rateClass}`,
    parts.workType ? lowerFirst(parts.workType) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(separator);
}

export function roundSubtitle(parts: SubtitleParts): string {
  return subtitleOf(parts.heldOn !== null ? dateRu(parts.heldOn) : null, parts, ", ");
}

/** Подзаголовок разбора участника: «Этап 3, 10.03.2026 · объект …». */
export function offerSubtitle(stageNo: number, parts: SubtitleParts): string {
  const stage = `Этап ${stageNo}`;
  return subtitleOf(parts.heldOn !== null ? `${stage}, ${dateRu(parts.heldOn)}` : stage, parts);
}

export const OFFER_SWITCHER_LABEL = "Участник:";

export function offerCrumbStage(stageNo: number): string {
  return `этап ${stageNo}: все участники`;
}

export function offerTitle(contractor: string): string {
  return `КП «${contractor}» против нашей цены`;
}

export const FILTER_LABEL: Record<OfferFilter, string> = {
  all: "Все строки",
  above_lowest: CARD_LABEL.overLowest,
  above_freshest: CARD_LABEL.overFreshest,
  below_lowest: CARD_LABEL.below,
  unit_mismatch: CARD_LABEL.unitMismatch,
  not_comparable: CARD_LABEL.notComparable,
};

/** Подписи плиток нейтральные: у «выше» подписи нет, только счёт строк (спека лестницы аналогов §2.12). */
export const FILTER_HINT: Partial<Record<Exclude<OfferFilter, "all">, string>> = {
  below_lowest: "риск допработ и замены",
  unit_mismatch: "вопрос подрядчику про единицу учёта",
  not_comparable: "не разобраны, нет в договорах, нет цены, похожие на комплект",
};

export const PER_SQM_TILE_LABEL = "КП на м² объекта";
export const PER_SQM_UNIT = PER_SQM_UNIT_TEXT;

/** Карточка вывода страницы участника (макет page.html: `verdict()`, `drawScale()`, `allContracts()`). */
const NBSP = "\u00A0";
export const VERDICT_LABEL = "Вывод";
export function verdictLead(rateClass: string): string {
  return `КП на м² объекта против наших договоров класса «${rateClass}»`;
}
export const VERDICT_KP_WORD = "КП на м² объекта";
export const VERDICT_NO_HISTORY = "в истории нет договоров этого вида работ";
export const VERDICT_NO_CLASS = "у класса объекта нет договоров — медианы нет";
export const VERDICT_NO_PCT = "процент к медиане не считается: медиана наших договоров класса не больше нуля";
export const VERDICT_ABOVE = "КП дороже";
export const VERDICT_BELOW = "КП ниже";
export const VERDICT_LEVEL = "КП на уровне медианы";
export function verdictMedianBase(median: string): string {
  return `к медиане наших договоров класса · ${median}${NBSP}${PER_SQM_UNIT}`;
}
export const VERDICT_PAIR_KP = "КП";
export const VERDICT_PAIR_ONE = "Наш договор класса";
export const VERDICT_PAIR_MEDIAN = "Наши договоры класса, медиана";

export const NOTE_NO_PER_SQM =
  "На весь объект — не посчитать, пока у КП нет цены за м². Наши договоры видны на шкале для ориентира.";
export const NOTE_WHOLE_LEAD = "На весь объект это";
export const NOTE_NO_MEDIAN = "К медиане класса не с чем сравнить — процент и сумма на весь объект не считаются.";
export const NOTE_WHOLE_UNAVAILABLE = "На весь объект — не посчитать.";
/** Хвост «самому дешёвому из них, N ₽/м²» опускается при одном договоре класса (дизайн §4.3). */
export function noteWholeBase(lowest: string | null, oneContract: boolean): string {
  const base = "к нижней границе наших договоров класса";
  if (oneContract || lowest === null) return base;
  return `${base} — самому дешёвому из них, ${lowest}${NBSP}${PER_SQM_UNIT}`;
}
export function noteWholeZero(lowest: string | null, oneContract: boolean): string {
  const tail = oneContract || lowest === null ? "" : ` — самым дешёвым из них, ${lowest}${NBSP}${PER_SQM_UNIT}`;
  return `На весь объект КП вровень с нижней границей наших договоров класса${tail}: разница 0${NBSP}₽.`;
}
export function noteOneContract(title: string, year: number): string {
  return `В классе он один: ${title}, ${year}.`;
}

export const SCALE_LABEL = "Шкала цены за м²: КП среди наших договоров";
export const SCALE_TITLE = "Наши договоры этого вида работ, ₽ за м²";
export const SCALE_LEGEND_CLASS = "класс объекта";
export const SCALE_LEGEND_OTHER = "другие классы";
export const SCALE_FLAG_KP = "Это КП";
export const SCALE_FLAG_MEDIAN = "медиана класса";
export const SCALE_FLAG_ONE = "наш договор класса";
export const SCALE_TIP_CLASS = "класс объекта";
export function scaleFlagEqual(n: number): string {
  return `вровень с ${n} ${pluralForm(n, "договором", "договорами", "договорами")}`;
}
export function scaleTick(value: number): string {
  return value >= 1000 ? `${String(value / 1000).replace(".", ",")}${NBSP}тыс` : String(value);
}

export const RANK_NONE = "Наших договоров этого вида работ в истории нет";
export const RANK_TOGGLE = "Все договоры по цене";
export const RANK_TOGGLE_OPEN = "Скрыть договоры";
export function contractsOfKind(n: number): string {
  return `наших ${pluralForm(n, "договора", "договоров", "договоров")} этого вида работ`;
}
export const RANK_NO_KP = "Наших договоров этого вида работ:";

export const ALL_TITLE = "Наши договоры по цене за м²";
export function allCount(n: number): string {
  return `${n} ${pluralForm(n, "договор", "договора", "договоров")} этого вида работ · КП на своём месте`;
}
export const ALL_COLUMNS = {
  object: "Объект",
  year: "Год",
  rateClass: "Класс",
  price: PER_SQM_UNIT,
  whole: "На эту площадь",
  pct: "КП к договору",
};
export function allMeRow(contractor: string): string {
  return `Это КП · ${contractor}`;
}

/** «Параметры цен» пилюлями (макет: `prices()`). */
export const PILL_VAT: Record<"own" | "net", string> = { own: "НДС: своя ставка", net: "Без НДС" };
export function pillVatSingle(rate: string | null): string {
  return rate === null ? "НДС: единая ставка" : `НДС: единая ${rateText(rate)}${NBSP}%`;
}
export const PILL_INFL_REFUSED_KEY = "Приведение";
export const PILL_INFL_REFUSED = "не выполнено";
export const PILL_INFL_NOMINAL = "Номинал";
export const PILL_INFL_NOMINAL_TAIL = ", без приведения";
const MONTH_DATIVE = [
  "январю",
  "февралю",
  "марту",
  "апрелю",
  "маю",
  "июню",
  "июлю",
  "августу",
  "сентябрю",
  "октябрю",
  "ноябрю",
  "декабрю",
];
/** «2026-03» → «Приведено к марту 2026»; месяц не разобран — просто «Приведено». */
export function pillInflAdjusted(targetMonth: string | null | undefined): string {
  const parsed = /^(\d{4})-(0[1-9]|1[0-2])/.exec(targetMonth ?? "");
  return parsed === null ? "Приведено" : `Приведено к ${MONTH_DATIVE[Number(parsed[2]) - 1]} ${parsed[1]}`;
}
export const PILL_VAT_LABEL = "НДС";
export const PILL_INFL_LABEL = "Поправка на инфляцию";

export const OFFER_ARTICLES_TITLE = "Статьи: где дороже и где ниже";
export const OFFER_COLUMN = {
  article: "Статья",
  perSqm: "КП, ₽/м²",
  whole: "Статья целиком",
  bars: "По строкам: ← ниже · дороже →",
  above: "Дороже расценки",
  below: "Ниже платили",
  none: "Не с чем / разные ед.",
} as const;
export const OFFER_TOTAL_LABEL = "Итого на м² объекта";

export const LINE_COLUMN = {
  work: "Работа в КП · вариант",
  unit: "Ед.",
  quantity: "Объём",
  kpPrice: "Цена КП",
  fork: "Наши договоры: вилка, ₽",
  ours: "Самая низкая",
  toOurs: "К самой низкой",
} as const;

export const EMPTY_LINES_LABEL = "В этой статье строк под фильтр нет.";

/** Название корня «Нераспределённое»: у него нет статьи в классификаторе, название то же, что отдаёт сервер. */
export const UNALLOCATED_TITLE = "Нераспределённое";

/** Дерево статей и разделов сметы на странице участника (спека упрощения каталога §2.10). */
export const CHAPTER_MARK = "в смете";
export const PATH_SEPARATOR = " › ";
export const TREE_RESTORE_LABEL = "Вернуть дерево";
export const NO_PRICE_FILTER_LABEL = "Строки без цены в КП";
export const NO_PRICE_FILTER_HINT = "цена 0 или пусто — «цены нет»";
export const NO_PRICE_MODE_LABEL: Record<"show" | "hide" | "only", string> = {
  show: "показывать",
  hide: "скрыть",
  only: "только они",
};
/** Порядок кнопок режима. */
export const NO_PRICE_MODES = ["hide", "show", "only"] as const;

/** «1 строка», «2 строки», «5 строк»: форма слова по числу. */
export function rowsLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${formatNumber(count)} строка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return `${formatNumber(count)} строки`;
  return `${formatNumber(count)} строк`;
}

/** «Показать 3 строки без цены»: кнопка под раскрытой статьёй, где они спрятаны. */
export function showNoPriceLabel(count: number): string {
  const one = count % 10 === 1 && count % 100 !== 11;
  return `Показать ${one ? `${count} строку` : rowsLabel(count)} без цены`;
}

export const noPriceCountLabel = (count: number): string => `${count} без цены`;
export const nodeKpLabel = (amount: string): string => `КП ${amount}`;
export const ALL_CLASSES_LABEL = "все кл.";
export const SUB_KOPECK_LABEL = "< 0,01";

export const POSITION_LABEL = {
  above: "выше всего, что платили",
  in: "в нашей вилке",
  below: "ниже всего, что платили",
} as const;

export const RUNG_LEVEL_LABEL = { v: "вариант", p: "по параметру", f: "вся семья" } as const;

/** Зона строки-работы в подписях панели. */
export const ZONE_CAPTION: Record<SectionZone, string> = {
  underground: "подземная часть",
  aboveground: "надземная часть",
  territory: "территория",
  whole: "весь объект",
};

/** Причина `no_history` у работы (спека лестницы аналогов §2.10): текстом, а не кодом. */
export const NO_HISTORY_REASON_LABEL: Record<Exclude<NoHistoryReason, "no_zone_match" | "composite">, string> = {
  no_family: "в договорах нет работ этой семьи",
  path_conflict: "нет аналога: параметры расходятся по разделам сметы",
  no_params: "нет аналога с этими параметрами",
  excluded: "Аналоги исключены вручную",
};

/** Сборная строка без сборных аналогов (спека упрощения каталога §2.8): имя параметра — из ответа строки. */
export function compositeNoHistoryLabel(parameterName: string | null): string {
  const base = "нет аналога: в строке несколько значений параметра";
  return parameterName === null ? base : `${base} «${parameterName}»`;
}

export function noZoneMatchLabel(zone: SectionZone | null): string {
  return zone === null ? "нет аналога в зоне строки" : `нет аналога в зоне «${ZONE_CAPTION[zone]}»`;
}

/** Строка без варианта или без зоны, чьё решение ждёт администратора (спека 4а §2.11, лестницы аналогов §2.10). */
export function isWaitingAdminLine(line: OurPriceLine): boolean {
  return (line.state === "no_variant" || line.state === "no_zone") && line.waiting_admin;
}

/** Подпись состояния рядом с разницей; у сопоставимой строки — её положение в вилке. */
export function lineStateLabel(line: OurPriceLine): string | null {
  if (line.state === "comparable") return line.position === null ? null : POSITION_LABEL[line.position];
  if (isWaitingAdminLine(line)) return WAITING_ADMIN_LABEL;
  if (line.state === "no_history" && line.no_history_reason !== null) {
    if (line.no_history_reason === "no_zone_match") return otherZonesLabel(line.zone, line.other_zones ?? []);
    if (line.no_history_reason === "composite") return compositeNoHistoryLabel(line.composite_parameter?.name ?? null);
    return NO_HISTORY_REASON_LABEL[line.no_history_reason];
  }
  return LINE_STATE_LABEL[line.state];
}

/** Подпись единицы в родительном падеже для мерных кодов: «а не квадратного метра» (спека комплектов §8 п. 2). */
const UNIT_GENITIVE: Record<string, string> = {
  "м": "метра",
  "м2": "квадратного метра",
  "м²": "квадратного метра",
  "м3": "кубического метра",
  "м³": "кубического метра",
  "т": "тонны",
  "кг": "килограмма",
};

/** Единица в родительном падеже; у прочих («шт», «компл») склонять нечем — «ставки за {единица}». */
export function lumpUnitGenitive(unit: string): string {
  return UNIT_GENITIVE[unit.trim().toLowerCase()] ?? `ставки за ${unit}`;
}

/** «медиана N строк»: число строк в родительном падеже («3 строк», «21 строки»), как в тексте спеки комплектов §8 п. 2. */
function lumpRowsGenitive(count: number): string {
  const one = count % 10 === 1 && count % 100 !== 11;
  return `${formatNumber(count)} ${one ? "строки" : "строк"}`;
}

/** Кратность комплекта: до целых с разделителем разрядов («16 989»). */
function lumpRatioText(ratio: Decimal): string {
  return formatNumber(Number(roundDecimal(ratio, 0)));
}

/** Подпись под меткой «Похоже на комплект» в таблице строк (спека комплектов §8 п. 1). */
export function lumpCaption(lump: LumpView): string {
  if (lump.ratio === null || lump.typical === null) return "обычной ставки нет";
  return `цена в ${lumpRatioText(lump.ratio)} раз выше обычной ставки семьи`;
}

/** Цена панели в нужном виде; нет показанной цены (база НДС неизвестна) — нетто. */
function lumpMoney(pair: { net: Decimal; shown: Decimal | null }, vat: VatView): { text: string; shown: boolean } {
  const shown = vat === "shown" && pair.shown !== null;
  return { text: formatDecimalMoney(shown ? pair.shown : pair.net, "₽", 2), shown };
}

/** Поправка у строки: «поправлено вручную: {email}, {дата}»; без поправки `null`. */
export function lumpOverrideNote(lump: LumpView): string | null {
  if (lump.override === null) return null;
  return `поправлено вручную: ${lump.override.set_by.email}, ${formatDate(lump.override.set_at)}`;
}

/**
 * Пояснение «Сравнения» строки-комплекта (спека комплектов §8 п. 2): три вида — ставка есть,
 * ставки нет, поправка «это комплект» при `rule = false`. `vatRate` — ставка КП для подписи
 * «с НДС {ставка} %»; без неё цены идут нетто.
 */
export function lumpWhy(lump: LumpView, vat: VatView, vatRate: Decimal | null = null): string {
  if (lump.override !== null && lump.override.verdict === "lump" && !lump.rule) {
    return `Поправлено вручную: ${lump.override.set_by.email}, ${formatDate(lump.override.set_at)}. Правило считает строку ставкой.`;
  }
  // Без ставки КП «с НДС» подписать нечем: цены идут нетто, а не показанными без подписи.
  const view: VatView = vat === "shown" && vatRate !== null ? "shown" : "net";
  const price = lumpMoney(lump.unit_price, view);
  if (lump.typical === null || lump.ratio === null) {
    return `В смете: 1 ${lump.unit} × ${price.text}. Обычной ставки у семьи «${lump.family}» в этой единице нет (строк с настоящим объёмом меньше трёх), а одна ${lump.unit} за такую цену — похоже на комплект.`;
  }
  const typical = lumpMoney(lump.typical, view);
  const basis = price.shown && vatRate !== null ? vatShownLabel(vatRate) : VAT_NET_LABEL;
  return `В смете: 1 ${lump.unit} × ${price.text} ${basis}. Обычная ставка семьи «${lump.family}» — ${typical.text} за ${lump.unit} (медиана ${lumpRowsGenitive(lump.typical_lines)} с настоящим объёмом). Цена строки выше в ${lumpRatioText(lump.ratio)} раз: похоже на цену комплекта, а не ${lumpUnitGenitive(lump.unit)}. Со ставками договоров её не сравнить.`;
}

/** Блок поправки «Комплект или ставка» (спека комплектов §8 п. 3). */
export const LUMP_BLOCK_TITLE = "Комплект или ставка";
export const LUMP_BLOCK_HINT =
  "Поправка хранится у этой строки сметы и действует на всех экранах. «Это ставка» вернёт строку в обычное сравнение.";
export const LUMP_COMPARISON_NOTE = "не сравнивается";
export const LUMP_CHOICE_LABEL = { rule: "Как решило правило", lump: "Это комплект", rate: "Это ставка" } as const;

/** Действие в списке аналогов (спека комплектов §8 п. 4) и его подтверждение. */
export const LUMP_ANALOG_ACTION = "это комплект — убрать из сравнения";
export function lumpAnalogConfirm(title: string): string {
  return `Строка договора «${title}» перестанет служить аналогом во всех КП. Вернуть — в «Найти в договорах».`;
}
export const LUMP_ANALOG_CONFIRM_TITLE = "Убрать строку из сравнения?";
export const LUMP_ANALOG_CONFIRM_CANCEL = "Отмена";

/** Отметки «не аналог» (спека «Не аналог» §8, макет разделы 1-4): меню аналога, окна, метки, пары, причина. */
export const MARK_MENU_LABEL = "Строка договора";
export const MARK_MENU_TRIGGER = "Действия со строкой договора";
export const MARK_ACTION: Record<MarkKind, string> = {
  tender: "Не аналог в этом тендере…",
  price_error: "Ошибка в цене — не аналог нигде…",
};
export const MARK_DIALOG_TITLE: Record<MarkKind, string> = {
  tender: "Не аналог в этом тендере",
  price_error: "Ошибка в цене — не аналог нигде",
};
export const MARK_REASON_LABEL = "Причина";
export const MARK_REASON_MAX = 300;
export const MARK_SUBMIT = "Исключить";
export const MARK_CANCEL = "Отмена";
export const MARK_KIND_LABEL: Record<MarkKind, string> = {
  price_error: "ошибка в цене · во всех тендерах",
  tender: "не аналог в этом тендере",
};
export const MARK_CLEAR: Record<MarkKind, string> = {
  tender: "Снять в этом тендере",
  price_error: "Снять во всех тендерах…",
};
export const MARK_CLEAR_CONFIRM_TITLE = "Снять «ошибку в цене»?";
export const MARK_CLEAR_CONFIRM_OK = "Снять везде";
export function markReasonCounter(length: number): string {
  return `${length} / ${MARK_REASON_MAX}`;
}
/** Подпись строки формы в окне отметки (макет, раздел 2): наименование в кавычках, единица — после них. */
export function markFormLabel(title: string, unit: string | null): string {
  return unit === null ? `«${title}»` : `«${title}», ${unit}`;
}
/** Область действия окна отметки (макет, разделы 1-2): строка договора, кого и где она перестаёт быть аналогом. */
export function markScopeText(
  kind: MarkKind,
  row: { title: string; objectTitle: string },
  form: string,
  tenderId: number
): string {
  if (kind === "price_error") {
    return `Строка «${row.title}» договора ${row.objectTitle} перестанет быть аналогом во всех тендерах и выпадет из обычной ставки семьи. Отметку можно снять.`;
  }
  return `Строка «${row.title}» договора ${row.objectTitle} не будет аналогом для строки формы ${form} у всех участников и во всех этапах тендера ${tenderId}. В других тендерах она остаётся аналогом.`;
}
/** Подтверждение снятия «ошибки в цене» (макет, раздел 4): действует во всех тендерах. */
export function markClearConfirmText(
  row: { title: string; objectTitle: string },
  family: string | null,
  tenderId: number | null
): string {
  const tender = tenderId === null ? "" : `, кроме тех, где на ней стоит отметка «не аналог в этом тендере» (здесь — тендер ${tenderId})`;
  const rates = family === null ? "в обычную ставку семьи" : `в обычную ставку семьи «${family}»`;
  return `Строка «${row.title}» договора ${row.objectTitle} вернётся в аналоги во всех тендерах${tender}, и снова войдёт ${rates}.`;
}
export const EXCLUDED_HINT = "не входят в вилку и медиану";
export function excludedTitle(count: number): string {
  return `Исключены (${count})`;
}
/** Просмотр правила подбора, аналогов нет (спека А12 §5 п. 7). */
export const PREVIEW_NO_ANALOGS = "По вашему правилу аналогов тоже нет.";
export const PREVIEW_NO_ANALOGS_COMPOSITE =
  "Аналогов нет: сборное значение требует такого же набора частей. Аналоги по частям — в «Как считает система», блок «По частям».";
export const EXCLUDED_NO_COMPARE = "Найденные строки договоров отмечены «не аналог». Сравнить не с чем.";
export const ZONE_SCOPE_AREA: Record<ZoneScope, string> = { own: "своя зона", other: "другие зоны", any: "любые зоны" };
/** Область в предложном падеже: «на ступени 4 своей зоны». */
const ZONE_SCOPE_OF: Record<ZoneScope, string> = { own: "своей зоны", other: "других зон", any: "любых зон" };
/** Подпись пары следа над карточками: «ступень 4 · своя зона». */
export function excludedPairLabel(step: { rung: number; zone_scope: ZoneScope }): string {
  return `ступень ${step.rung} · ${ZONE_SCOPE_AREA[step.zone_scope]}`;
}
/** Метка карточки, стоявшей не на паре, где подбор остановился. */
export function excludedWouldBe(step: { rung: number; zone_scope: ZoneScope }): string {
  return `был бы на ступени ${step.rung} · ${ZONE_SCOPE_AREA[step.zone_scope]}`;
}
/** «Ступень 4, другие зоны: на ступени 4 своей зоны аналоги исключены вручную (1)»; пары — через «;». */
export function excludedMovedOn(
  work: { rung: number; zone_scope: ZoneScope },
  skipped: Array<{ step: { rung: number; zone_scope: ZoneScope }; count: number }>
): string {
  const parts = skipped.map(
    (s) => `на ступени ${s.step.rung} ${ZONE_SCOPE_OF[s.step.zone_scope]} аналоги исключены вручную (${s.count})`
  );
  return `Ступень ${work.rung}, ${ZONE_SCOPE_AREA[work.zone_scope]}: ${parts.join("; ")}`;
}

/** «Найти в договорах» (спека комплектов §8 п. 5): метка, пометка поправки, подсказка у «сделать целью». */
export const LUMP_SEARCH_MARK = "похоже на комплект";
export const LUMP_SEARCH_OVERRIDE = "поправлено вручную";
/** Подсказка недоступного «сделать целью» у отмеченной строки поиска (спека «Не аналог» §8 п. 5). */
export const EXCLUDED_NOT_TARGET = "Исключена из аналогов";
export const LUMP_NOT_TARGET = "Похоже на комплект — не цель для ставки";
export const LUMP_ROW_MENU = "Комплект или ставка";

/** «Как решило правило (комплект)» — ответ правила в скобках. */
export function lumpRuleChoiceLabel(lump: LumpView): string {
  return `${LUMP_CHOICE_LABEL.rule} (${lump.rule ? "комплект" : "ставка"})`;
}

function analogsCount(n: number): string {
  return `${formatNumber(n)} ${pluralForm(n, "аналог", "аналога", "аналогов")}`;
}

/**
 * Подпись ступени работы (спека лестницы аналогов §2.8, спека параметров варианта §2.6):
 * «тот же вариант», «без учёта: …», «… · другой класс».
 */
export function workRungLabel(rung: Pick<WorkRung, "no" | "released" | "other_class" | "nearest">): string {
  const base = rung.no === 1 || rung.no === 3 ? "тот же вариант" : releasedPart(rung);
  return rung.other_class ? `${base} · другой класс` : base;
}

/** Части подписи ступени 2 и 4 (спека А14 §4 п. 1): «ближайшее: …» и «без учёта: …» через « · ». */
function releasedPart(rung: Pick<WorkRung, "released" | "nearest">): string {
  const parts: string[] = [];
  if (rung.nearest.length > 0) parts.push(`ближайшее: ${rung.nearest.map(nearestItem).join(", ")}`);
  if (rung.released.length > 0) parts.push(`без учёта: ${rung.released.map(lowerFirst).join(", ")}`);
  return parts.length === 0 ? "те же значения параметров" : parts.join(" · ");
}

const NEAREST_ARROW = { up: " ↑", down: " ↓", both: " ↕" } as const;

/** «класс бетона по прочности B40 ↑»: значения — одно само, несколько «первое–последнее». */
function nearestItem(n: NearestParam): string {
  const first = n.values[0];
  const last = n.values[n.values.length - 1];
  const values = n.values.length === 0 ? "" : ` ${n.values.length === 1 ? first : `${first}–${last}`}`;
  const arrow = n.direction === null ? "" : NEAREST_ARROW[n.direction];
  return `${lowerFirst(n.name)}${values}${n.without_value ? " и без значения" : ""}${arrow}`;
}

const SHIFT_TEXT = { up: "выше, чем в КП", down: "ниже, чем в КП", both: "выше и ниже, чем в КП" } as const;

/** Сторона ближайшего значения у аналога: скрытый текст для читалок (спека А14 §4 п. 5). */
export function sideText(side: "up" | "down"): string {
  return SHIFT_TEXT[side];
}

/** Абзац «почему» панели строки (спека А14 §4 п. 3); `null` — ближайших нет. */
export function nearestWhy(nearest: NearestParam[]): string | null {
  if (nearest.length === 0) return null;
  const sentences = nearest.map(nearestSentence);
  return `${sentences.join(" ")} Цены аналогов не пересчитаны.`;
}

function nearestSentence(n: NearestParam): string {
  const quoted = n.after.map((a) => `«${lowerFirst(a)}»`).join(", ");
  const after =
    n.after.length === 0 ? "" : ` после отбора по ${n.after.length === 1 ? "параметру" : "параметрам"} ${quoted}`;
  const added = n.values.filter((v) => v !== n.kp_value);
  if (n.without_value) added.push("");
  const addedText = n.without_value
    ? added.length === 1
      ? "строки без значения"
      : `${added.slice(0, -1).join(", ")} и строки без значения`
    : added.join(", ");
  const shift = n.direction === null ? "" : `, ${SHIFT_TEXT[n.direction]}`;
  const head = `${n.name} ${n.kp_value} на этой ступени${after}`;
  if (n.kp_contracts === 0) return `${head} нет — взято ${addedText}${shift}.`;
  const contracts = `${formatNumber(n.kp_contracts)} ${pluralForm(n.kp_contracts, "договоре", "договорах", "договорах")}`;
  return `${head} — только в ${contracts}, добавлено ${addedText}${shift}.`;
}

/** Подпись под ценой в таблице строк: ступень и число аналогов; без ступени подписи нет. */
export function workRungCaption(
  line: Pick<OurPriceLine, "work_rung" | "analogs_count" | "contracts_count">
): string | null {
  if (line.work_rung === null) return null;
  const mark = zoneScopeMark(line.work_rung.zone_scope);
  const count =
    line.work_rung.nearest.length > 0
      ? analogsInContracts(line.analogs_count, line.contracts_count)
      : analogsCount(line.analogs_count);
  return `${workRungLabel(line.work_rung)} · ${count}${mark === null ? "" : ` · ${mark}`}`;
}

/** Метка области подбора по зоне (спека зоны как предпочтения §5 п. 1-2): у своей зоны её нет. */
export function zoneScopeMark(scope: ZoneScope): string | null {
  if (scope === "other") return "другая зона";
  if (scope === "any") return "зона не определена";
  return null;
}

/** Пояснение к области `other`: из каких зон взяты аналоги (зоны - в порядке `SECTION_ZONES`, строки без зоны - последними). */
export function otherZonesWhy(lineZone: SectionZone, analogs: Pick<OurPriceAnalog, "zone">[]): string {
  const items: string[] = [];
  let zoned = 0;
  for (const zone of SECTION_ZONES) {
    const n = analogs.filter((a) => a.zone === zone).length;
    if (n === 0) continue;
    zoned += 1;
    items.push(`«${zoneTitle(zone)}» (${n})`);
  }
  const unzoned = analogs.filter((a) => a.zone === null).length;
  const head = zoned === 0 ? "" : zoned === 1 ? "зоны " : "зон ";
  const tail = unzoned > 0 ? [`строк без зоны (${unzoned})`] : [];
  const parts = [...items, ...tail];
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} и ${parts[parts.length - 1]}` : parts.join("");
  return `В зоне «${zoneTitle(lineZone)}» аналогов нет — взяты из ${head}${list}.`;
}

export const ANY_ZONE_WHY = "Зона раздела не определена — аналоги из всех зон. Когда зону выберут, сравнение пересчитается.";

/** Метка зоны аналога в справке панели (при области не `own`). */
export function analogZoneBadge(zone: SectionZone | null): string {
  return zone === null ? "зона: не определена" : `зона: ${ZONE_LABEL[zone]}`;
}

/** Семья с флажком «зона обязательна» (спека §5 п. 4): строка над справкой и префикс к «Сравнению». */
export function zoneRequiredNote(family: string): string {
  return `У семьи «${family}» зона обязательна: аналоги из других зон не берутся в сравнение. Они ниже — для справки.`;
}

export function zoneRequiredNoZonePrefix(family: string): string {
  return `У семьи «${family}» зона обязательна. `;
}

/** Метка цели в таблице строк, если цель — не самая низкая и не «договорились». */
export const TARGET_MARK: Partial<Record<NonNullable<OurPriceLine["target_kind"]>, string>> = {
  freshest: "цель: самая свежая",
  contractor: "цель: с этим подрядчиком",
  analog: "цель: аналог",
  reference: "цель: справочная",
};

/** Строка сравнения панели работы: «7 аналогов в 4 договорах». */
export function analogsInContracts(analogs: number, contracts: number): string {
  return `${analogsCount(analogs)} в ${formatNumber(contracts)} ${pluralForm(contracts, "договоре", "договорах", "договорах")}`;
}

/** «2025-03» → «03.2025»; перестановкой строки. */
export function periodRu(period: string | null): string {
  return period === null ? "—" : period.split("-").reverse().join(".");
}

/** Панель строки (спека 4а §2.12, §2.14): тексты. */
export const SHEET_TITLE = "Строка КП";
export const SHEET_ERROR_LABEL = "Не удалось открыть строку";
export const SHEET_DESCRIPTION = "Сравнение строки КП с нашими договорами";
export const SHEET_SECTION = {
  where: "Где строка",
  prices: "Цены",
  comparison: "Сравнение",
  analogs: "Аналоги",
  ladder: "Лестница сравнения",
  family: "Вся семья в этом КП",
  contracts: "Договоры на этой ступени",
  vatDropped: "Договоры, не попавшие в сравнение",
  parts: "По частям, для справки",
  export: "В файл подрядчику",
} as const;
/** «Другие виды договоров» (спека «Цены работ» §8.5): переключатель видов истории и блок их лестниц. */
export const OTHER_TYPES_COPY = {
  title: "Другие виды договоров",
  withoutType: "Вид не указан",
  /** Подсказка выключенного переключателя: в истории нет договоров других видов. */
  onlyOwn: (tenderType: string | null) =>
    tenderType === null ? "В истории нет договоров других видов" : `В истории только договоры вида «${tenderType}»`,
  /** Тендер без вида: свой вид — группа «без вида» (спека §2.1). */
  tenderWithoutType: "У тендера не указан вид: укажите его или подключите другие виды",
  noAnalogs: "аналогов нет",
  range: "Вилка",
  median: "медиана",
} as const;
/** Ссылка панели строки-работы на карточку семьи «Цен работ» (спека §8.5). */
export const FAMILY_HISTORY_LINK = "Вся история семьи";
export const SHEET_FIELD = {
  kpPrice: "Цена КП",
  kpTotal: "Сумма строки в КП",
  quantity: "Объём",
  toOurs: "К самой низкой",
  ours: "Самая низкая (справкой)",
} as const;

/** Карточки цифр работы (спека лестницы аналогов §2.20): подписи и подсказки. */
export const FIGURE_LABEL = { lowest: "Самая низкая расценка", freshest: "Самая свежая расценка" } as const;
export const FIGURE_NONE = "нет аналога с датой цены";
export const FIGURE_KP_ABOVE = "КП выше";
export const FIGURE_KP_BELOW = "КП ниже";
export const FIGURE_KP_EQUAL = "КП на уровне расценки";

/** Справка аналогов: не больше пяти, остальные за «ещё N аналога из M». */
export const ANALOG_FIRST = 5;
export function analogsMore(hidden: number, total: number): string {
  return `ещё ${formatNumber(hidden)} ${pluralForm(hidden, "аналог", "аналога", "аналогов")} из ${formatNumber(total)}`;
}
export const ANALOGS_LESS = "свернуть";
export const ANALOG_THIS_CONTRACTOR = "договор с этим подрядчиком";
export const ANALOG_MAKE_TARGET = "сделать целью";
export const ANALOGS_EMPTY = "Аналогов на этой ступени нет.";
export const ANALOGS_NOMINAL_TITLE = "номинал в договоре";

/** Кратность выброса: «×N к остальным — проверьте единицу учёта». */
export function analogOutlierNote(ratio: Decimal): string {
  const { text, smaller } = ratioParts(ratio);
  return `${smaller ? `в ${text} раз меньше остальных` : `×${text} к остальным`} — проверьте единицу учёта`;
}

/** Карточки цели строки-работы (спека упрощения каталога §2.9, §2.11): по стратегии, без объединения. */
export const TARGET_TEXT = {
  agreed: "договорённая цена",
  lowest: "самая низкая расценка",
  freshest: "самая свежая расценка",
  contractor: "расценка с этим подрядчиком",
  analog: "выбранный аналог",
} as const;
export const TARGET_CARD = {
  lowest: "самая низкая",
  freshest: "самая свежая",
  contractor: "с этим подрядчиком",
  pinned: "выбранный аналог",
  reference: "справочная",
  target: "цель",
  targetAuto: "цель · авто",
  choose: "сделать целью",
} as const;
export function targetSameContract(label: string): string {
  return `тот же договор, что «${label}»`;
}
export const TARGET_RESET_REASON: Record<TargetResetReason, string> = {
  kind_changed: "строка стала системой",
  not_comparable: "строка перестала быть сравнимой",
  analog_unavailable: "аналога больше нет на ступени",
  no_freshest: "самой свежей расценки больше нет",
  no_contractor: "среди аналогов больше нет договора с этим подрядчиком",
  reference_unavailable: "строка договора больше не годится как справочная",
  lump_sum: "комплект вместо ставки",
  excluded: "строка исключена из аналогов",
};
export function targetInactiveNote(reason: TargetResetReason | null): string {
  const why = reason === null ? "" : `: ${TARGET_RESET_REASON[reason]}`;
  return `Выбор не действует${why} — цель: самая низкая`;
}

/** Сборная строка без сборных аналогов (спека упрощения каталога §2.8, §2.11). */
export function COMPOSITE_NO_TARGET(parameterName: string | null): string {
  const param = parameterName === null ? "параметра" : `параметра «${parameterName}»`;
  return `Цели нет: в строке несколько значений ${param}, а строки с таким же набором одной ценой в наших договорах нет. Части — только справкой: в сборной строке своя доля каждой части, сравнивать с ценой одной из них нельзя.`;
}

/** «Где строка»: подписи блоков (спека упрощения каталога §2.11). */
export const WHERE_ARTICLE = "статья классификатора";
export const WHERE_PATH = { kp: "в смете КП", contract: "в смете договора" } as const;

/** Блок «Зона места» панели строки (спека зоны в панели строки §3): тексты. */
export const ZONE_BLOCK_TITLE = "Зона места";
export const ZONE_HINT_LABEL = "Что такое зона";
export const ZONE_HINT =
  "Зона — часть объекта, где выполняется работа: подземная, надземная, территория или весь объект. Её определяют разделы сметы, а не название работы: один и тот же дренаж бывает и над паркингом, и на кровле корпуса. Аналоги строке ищутся сначала в договорах с той же зоной; если там нет ни одного — в договорах других зон. У семей с отметкой «зона обязательна» — только в той же зоне.";
export const ZONE_UNDEFINED = "не определена";
export const ZONE_UNDEFINED_TITLE = "Не определена";
export const ZONE_QUEUE_LINK = "открыть в очереди «Зоны» →";
export const ZONE_READONLY = "Зону раздела меняет администратор.";
export const ZONE_NO_CHAIN =
  "Зона места · не определена — строка стоит вне разделов сметы, зону назначить некуда";
export const ZONE_SOURCE_RULE = "по правилу";
export const ZONE_SOURCE_RUNNING = "модель определяет";

/** Название зоны с заглавной буквы: блок и окно («Подземная часть»). */
export function zoneTitle(zone: SectionZone): string {
  const caption = ZONE_CAPTION[zone];
  return `${caption.charAt(0).toUpperCase()}${caption.slice(1)}`;
}

export function zoneSourceModel(confidence: string | null): string {
  return confidence === null ? "поставила модель" : `поставила модель · ${confidence}`;
}

export function zoneSourceHuman(date: string): string {
  return `поставил человек · ${date}`;
}

/** Охват решения: две разные вещи (спека зоны в панели строки §3 п. 4). */
export function zoneScopeRows(kp: number, contracts: number): string {
  return `Зона назначается строкам раздела во всех сметах: КП — ${kp}, договоры — ${contracts}.`;
}

export function zoneScopeContracts(contracts: number): string {
  return `Строки договоров этого раздела (${contracts}) служат аналогами для строк других КП — в первую очередь той же зоны: решение меняет и их сравнение.`;
}

/** Модель у цепочки без зоны: подпись на каждое состояние (спека §3 п. 5). */
export const ZONE_MODEL_STATE_TEXT = {
  running: "Модель определяет зону.",
  paused: "Модель ждёт сброса лимита провайдера; можно не ждать и выбрать зону.",
  stopped: "Разбор моделью остановлен до решения администратора; зону выбирает администратор.",
  failed: "Модель не ответила; решает администратор.",
  none: "Ответа модели нет; решает администратор.",
} as const;

export function zoneModelProposed(zone: SectionZone, confidence: string, reason: string, threshold: string): string {
  return `Модель предлагает: ${ZONE_CAPTION[zone]} · ${confidence} — «${reason}»; ниже порога ${threshold}, решает администратор.`;
}

export function zoneModelUnknown(reason: string): string {
  return `Модель не смогла определить зону — «${reason}»; решает администратор.`;
}

/** Модель у цепочки с зоной: что она предлагала (спека §3 п. 6). */
export function zoneModelWas(zone: SectionZone | "unknown", confidence: string, reason: string): string {
  return `Модель предлагала: ${zone === "unknown" ? "не знаю" : ZONE_CAPTION[zone]} · ${confidence} — «${reason}»`;
}

/** «Сравнение» у строки в состоянии «зона не определена» (спека §3 п. 3). */
export const NO_ZONE_COMPARE = "Не с чем сравнить: зона раздела не определена";
export const NO_ZONE_COMPARE_ADMIN_TAIL = " — выберите её выше";
export const NO_ZONE_COMPARE_NO_CHAIN = "Не с чем сравнить: строка вне разделов сметы";

/** Ответ панели не подтверждён ошибкой (спека §3 п. 9). */
export const ZONE_STALE_TEXT =
  "Панель не обновилась: зона на экране может быть устаревшей. Обновите панель, прежде чем менять зону.";
export const ZONE_STALE_REFRESH = "Обновить";
export const ZONE_REFRESHING_LABEL = "Обновляем…";

/** Окно подтверждения смены зоны (спека §3 п. 8). */
export const ZONE_DIALOG_TITLE = "Сменить зону раздела?";
export const ZONE_DIALOG_CANCEL = "Отмена";
export const ZONE_DIALOG_CONFIRM = "Сменить зону";
export function zoneDialogChange(titles: string[], from: string, to: string): string {
  return `«${titles.join(" / ")}»: ${from} → ${to}.`;
}

/** Справка «по частям» сборной строки. */
export const PARTS_NOTE = "Целью части не становятся: кнопки «сделать целью» здесь нет.";
export const PARTS_NO_ANALOGS = "аналогов нет";
export const PARTS_NO_RANGE = "вилки нет: аналоги расходятся между собой";
export const PARTS_LOWEST = "самая низкая";
export const PARTS_SAME_CLASS = "тот же класс объекта";
export const PARTS_OTHER_CLASS = "другой класс объекта";

/** Блок «В файл подрядчику»: откуда число (спека упрощения каталога §2.11). */
export const EXPORT_SOURCE = {
  ours: "наша расценка",
  target: (label: string) => `наша расценка · цель: ${label}`,
  agreedOverTarget: "договорились · перекрывает цель",
  agreedManual: "договорились · вписано вручную",
  nothing: "в файл ничего не идёт",
} as const;

/** Плашка «Разные единицы учёта?» работы: все аналоги расходятся между собой. */
export const UNIT_WARN_ALL_OUTLIERS = "Аналоги расходятся между собой — самой низкой и самой свежей расценки нет.";

/** Ссылка у `no_zone`: очередь «Зоны» с подсветкой цепочки (спека лестницы аналогов §2.10). */
export function zoneQueueHref(chainId: number): string {
  return `/families?tab=suggestions&queue=zones&chain=${chainId}`;
}

/**
 * Подпись цен панели строки. В ставке КП без ставки (база НДС неизвестна) поле «в ставке КП»
 * пусто, и называть такие цифры «без НДС» нельзя: подпись говорит, что базы нет.
 */
export function priceBasisLabel(view: "net" | "shown", rate: Decimal | null, single = false): string {
  if (view === "net") return VAT_NET_LABEL;
  // «Единая»: и цифры панели, и договоры — в одной ставке, «по ставке КП» к ним не относится.
  if (single && rate !== null) return `${vatShownLabel(rate)} — единая ставка`;
  return rate === null ? VAT_UNKNOWN_LABEL : `${vatShownLabel(rate)} (договоры — по ставке КП)`;
}

export const RUNG_SCOPE_LABEL = { cls: "класс объекта", all: "все классы" } as const;
export const RUNG_AUTO_TAG = "авто";

/** Решения человека по строке: блок «Для выгрузки» и сохраняемая ступень (спека 4б §2.3–§2.6, §2.14). */
export const EXPORT_OURS_NOTE = "считается из данных и следует за ними";
export const EXPORT_NOTHING_NOTE = "число появится, если вписать «Договорились»";
export const SAVE_LABEL = "Сохранить";
export const SAVING_LABEL = "Сохраняем…";

export const AGREED_PLACEHOLDER = "не договаривались";
export const AGREED_HINT =
  "вписываете вы, GCA это число не меняет. В файл подрядчику идёт договорённое число, если оно есть, иначе наша расценка";

/**
 * Налоговая подпись крупного числа блока «В файл подрядчику»: число стоит в базе блока, а в книгу
 * уходит цена в ставке КП, поэтому в режиме «Без НДС» подпись называет обе базы.
 */
export function exportAmountVatLabel(basis: "shown" | "net", vatRate: Decimal | null): string {
  if (basis === "shown" && vatRate !== null) return `${vatShownLabel(vatRate)} — как в файле`;
  return vatRate === null ? VAT_NET_LABEL : `${VAT_NET_LABEL} · в файле — ${vatShownLabel(vatRate)}`;
}

/** Подпись поля «Договорились»: единица строки КП и вид цены; единицы нет — без неё. */
export function agreedLabel(unit: string | null, basis: string): string {
  return unit === null ? `Договорились, ${basis}` : `Договорились, ${unit}, ${basis}`;
}

/** Метка под нашей расценкой в таблице строк. */
export function agreedCaption(value: string): string {
  return `договорились ${value}`;
}

export const COMMENT_LABEL = "Комментарий для подрядчика";
export const COMMENT_PLACEHOLDER = "комментария нет";
export const COMMENT_TAG = { template: "шаблон", custom: "свой текст" } as const;
export const COMMENT_TAG_EMPTY = "свой текст (пусто)";
export const COMMENT_TO_TEMPLATE = "к шаблону";
export const COMMENT_NO_TEMPLATE_HINT = "комментария не будет";

export const RUNG_SAVE_LABEL = "Сохранить эту ступень";
export const RUNG_BACK_TO_AUTO_LABEL = "Вернуть авто";
export const RUNG_MANUAL_TAG = "ручная";
export const RUNG_MANUAL_FAMILY_TAG = "ручная · для всей семьи в этом КП";
export const RUNG_MANUAL_INACTIVE_TAG = "ручная не действует";

/** Метка действующей ручной ступени: у ступени семьи — с пояснением, на кого она действует. */
export function manualRungTag(target: "line" | "family"): string {
  return target === "family" ? RUNG_MANUAL_FAMILY_TAG : RUNG_MANUAL_TAG;
}

/** Почему сохранённая ручная ступень не действует: по одному тексту на каждый код ответа. */
export const RUNG_RESET_REASON: Record<ResetReason, string> = {
  kind_changed: "строка стала системой, а ступень выбрана для работы",
  key_changed: "у строки сменился вариант или семья",
  rung_unavailable: "такой ступени у строки больше нет",
  rung_empty: "на этой ступени больше нет договоров",
};

/** Плашка недействующей ручной ступени; код причины может не прийти — тогда без причины. */
export function rungInactiveNote(rungLabel: string, reason: ResetReason | null): string {
  const why = reason === null ? "" : `: ${RUNG_RESET_REASON[reason]}`;
  return `Ручная ступень ${rungLabel} не действует${why} — считается автоматическая`;
}
export const RUNG_RESET_LABEL = "Вернуть автоматическую";
export const RUNG_HINT =
  "Нажмите на другую ступень, чтобы сравнить по ней: вилка, наша расценка и отклонение пересчитаются. Цифры страницы разбора при этом не меняются.";

/** Форма существительного по числу: 1 строка, 2 строки, 5 строк (11–14 — всегда «строк»). */
function pluralForm(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

export function groupLinesCaption(n: number): string {
  return `${n} ${pluralForm(n, "строка", "строки", "строк")} КП вместе`;
}
export const GROUP_THIS_LINE = "эта строка";
export const GROUP_OUTSIDE = "вне группы";
export function groupMembership(lines: number): string {
  return `группа из ${lines} стр.`;
}

export const CONTRACT_LOWER_BOUND = "нижняя граница";
export const CONTRACT_WITH_CONTRACTOR = "договор с этим подрядчиком";
export function contractNumber(number: string): string {
  return `договор ${number}`;
}
/**
 * Кратность расхождения строкой: один знак после запятой («5,3», целое без «,0»), от ста —
 * целым с разрядами («37 610»). Правило одно для всех кратностей экрана.
 */
function ratioDigits(value: string): string {
  const oneDigit = roundDecimal(value, 1);
  if (oneDigit.split(".")[0].length < 3) return oneDigit.replace(/\.0$/, "").replace(".", ",");
  return formatNumber(Number(roundDecimal(value, 0)));
}

/**
 * Кратность меньше единицы переворачивается: «0,0000769» читается как «в 13 004 раз меньше».
 * Кратность — отношение цен, а не деньги: переворот считается числом, без денег на клиенте.
 */
function ratioParts(ratio: Decimal): { text: string; smaller: boolean } {
  const value = Number(ratio);
  const smaller = value > 0 && value < 1;
  return { text: ratioDigits(smaller ? (1 / value).toFixed(6) : ratio), smaller };
}

export function formatRatio(ratio: Decimal): string {
  const { text, smaller } = ratioParts(ratio);
  return smaller ? `в ${text} раз меньше` : `×${text}`;
}
export function ratioNote(ratio: Decimal): string {
  const { text, smaller } = ratioParts(ratio);
  const subject = smaller ? `в ${text} раз меньше остальных договоров` : `×${text} к остальным договорам`;
  return `${subject} — проверьте единицу учёта`;
}
export const VAT_DROPPED_NOTE = "выпал: неизвестна база НДС";

export const UNIT_WARN_TITLE = "Разные единицы учёта?";
export function unitWarnKp(ratio: Decimal, median: string | null): string {
  const { text, smaller } = ratioParts(ratio);
  const verb = smaller ? "ниже" : "отличается от";
  return `Цена КП ${verb} медианы наших договоров${median === null ? "" : ` (${median})`} в ${text} раз.`;
}
export function unitWarnContracts(ratios: Decimal[]): string {
  return `Наши договоры расходятся с остальными: ${ratios.map(formatRatio).join(", ")}.`;
}
export const UNIT_WARN_TAIL =
  "Почти всегда это не цена, а разный способ счёта: в одном месте за единицу, в другом — за весь объём. Ничего не исключено; в суммы переплаты строка не входит. Хороший вопрос подрядчику.";

export function contractsShort(n: number): string {
  return `${n} дог.`;
}

/** Входы на экраны 4а с карточки тендера: кнопка панели этапа и пункт меню ячейки КП. */
export const OUR_PRICE_ENTRY_LABEL = "Против нашей цены";
export const OUR_PRICE_ENTRY_NO_ESTIMATES = "В этапе нет КП со сметой";

/** Страница предпросмотра файла подрядчику (спека 4б §2.9, §2.10, §2.14). */
export const KP_FILE_TITLE = "Файл подрядчику";
export const KP_FILE_DOWNLOAD_LABEL = "Скачать xlsx";
export const KP_FILE_SENT_TITLE = "Отправлено подрядчику";
export const KP_FILE_SENT_EMPTY = "Файлов ещё не отправляли";
export const KP_FILE_SENT_ERROR = "Не удалось загрузить список отправленных файлов";
export const KP_FILE_SENT_DOWNLOAD = "скачать";
/** Ссылка у участника без сметы: страница файла остаётся единственным местом списка отправленных. */
export function kpFileSentLink(n: number): string {
  return `Отправленные файлы (${n})`;
}
export const KP_FILE_YEARS_TITLE = "Коэффициенты приведения по ИПЦ";
export const KP_FILE_FORECAST_TAG = "прогноз";
export const KP_FILE_EDIT_COMMENT_LABEL = "Править комментарий";
export const KP_FILE_CANCEL_LABEL = "Отмена";
export const KP_FILE_ERROR_TITLE = "Предпросмотр не построен";

/** Столбцы листа, которые кладёт наша сторона: справа от столбцов подрядчика, выделены фоном. */
export const KP_FILE_OURS_COLUMNS: ReadonlySet<string> = new Set([
  "ours",
  "deviation_pct",
  "source",
  "inflation",
  "comment",
]);

const KP_FILE_ERROR_NOT_FOUND = "Этап, тендер или КП не найдены";
const KP_FILE_ERROR_GENERIC = "Не удалось построить предпросмотр файла";

/** Подпись отказа предпросмотра: 404 с выбранным рядом печатает сообщение сервера, оно называет, чего нет. */
export function kpFileErrorLabel(status: number | undefined, seriesSelected: boolean, serverMessage?: string): string {
  if (status === 404 && seriesSelected && serverMessage) return serverMessage;
  return status === 404 ? KP_FILE_ERROR_NOT_FOUND : KP_FILE_ERROR_GENERIC;
}

/** Плашка «каталог ещё разбирает»: у этих строк в файле не будет наших цен. */
export function kpFileInProgressNote(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const noun = mod10 === 1 && mod100 !== 11 ? "строку" : mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20) ? "строки" : "строк";
  return `Каталог ещё разбирает ${formatNumber(n)} ${noun} — в файле у них не будет наших цен`;
}

/**
 * Подпись строки без аналога в своей зоне (спека справочных аналогов §2.5): «нет аналога в зоне «Надземная» ·
 * есть в зоне «Подземная»: 3 строки, 2 договора, «Территория»: 1 строка, 1 договор». Групп нет — прежняя подпись.
 */
export function otherZonesLabel(zone: Zone | null, groups: OtherZone[]): string {
  if (groups.length === 0) return noZoneMatchLabel(zone);
  const head = zone === null ? "нет аналога в зоне строки" : `нет аналога в зоне «${ZONE_LABEL[zone]}»`;
  const found = groups.map((g, index) => {
    const size = `${formatNumber(g.lines)} ${pluralForm(g.lines, "строка", "строки", "строк")}, ${formatNumber(g.contracts)} ${pluralForm(g.contracts, "договор", "договора", "договоров")}`;
    return `${index === 0 ? "есть в зоне " : ""}«${ZONE_LABEL[g.zone]}»: ${size}`;
  });
  return `${head} · ${found.join(", ")}`;
}

// ---------------------------------------------------------------------------
//  Справочные аналоги: блоки А и Г, поиск, диалог пересчёта (спека справочных аналогов §2.4-§2.13)
// ---------------------------------------------------------------------------

export const REF_ZONES_TITLE = "Справочно: та же работа в другой зоне";
export const REF_NOTE = "Справочные строки не входят в вилку, «Самую низкую» и итоги статей. Целью становятся только по вашему выбору.";
export const REF_FIRST = 5;
export const REF_MAKE_TARGET = "сделать целью";
export const REF_THIS_CONTRACTOR = "договор с этим подрядчиком";
export const REF_LESS = "свернуть";
export const REF_OTHER_CLASS = "другой класс";

export function refMore(hidden: number): string {
  return `ещё ${formatNumber(hidden)}`;
}

/** Метка зоны группы блока А. */
export function refZoneBadge(zone: Zone): string {
  return `зона: ${ZONE_LABEL[zone]}`;
}

/** Метка свёртки: «×9». */
export function refFolded(count: number): string {
  return `×${formatNumber(count)}`;
}

/** «в 3 разделах:» — различающиеся пути свёрнутых строк. */
export function refSections(count: number): string {
  return `в ${formatNumber(count)} ${pluralForm(count, "разделе", "разделах", "разделах")}:`;
}

export const REF_LINK_KIND_TEXT: Record<"thickness" | "width" | "density", string> = {
  thickness: "через толщину",
  width: "через ширину",
  density: "через плотность",
};

/** Заголовок блока Г (спека §2.9): «Справочно: {семья} · {ед} · пересчёт …»; у постоянного — «1 {ед} = {N} {ед}». */
export function refLinkTitle(
  family: { title: string; unit: string | null },
  kind: "thickness" | "width" | "density" | "constant",
  constant: { factorShown: string; unit: string | null } | null
): string {
  const unit = family.unit === null ? "" : ` · ${family.unit}`;
  let through: string;
  if (kind === "constant") {
    through =
      constant === null
        ? "постоянный"
        : `постоянный: 1 ${family.unit ?? "ед."} = ${constant.factorShown} ${constant.unit ?? "ед."}`;
  } else {
    through = REF_LINK_KIND_TEXT[kind];
  }
  return `Справочно: ${family.title}${unit} · пересчёт ${through}`;
}

/** Пересчёт строки договора: «1 м² = 0,100 м³ — основание». */
export function refConversionText(row: Pick<RefRow, "unit" | "conversion">, kpUnit: string | null): string | null {
  const conversion = row.conversion;
  if (conversion === null) return null;
  return `1 ${row.unit ?? "ед."} = ${conversion.factor_shown} ${kpUnit ?? "ед."}`;
}

export function refDeviation(text: string): string {
  return `КП ${text.replace("%", " %")}`;
}

export const REF_PARAM_VALUE = "параметр";

export const REF_SEARCH = {
  title: "Найти в договорах",
  label: "Слова из наименования",
  hint: "ищите по корням слов",
  submit: "Найти",
  unitsAll: "все единицы",
  unitsKp: "как у строки КП",
  unitsLabel: "Единицы",
  empty: "Ничего не нашлось.",
  /** В виде договоров тендера строк нет, а в подключённых видах — есть (или отказ). */
  emptyOwnType: "В виде договоров тендера ничего не нашлось.",
  invalid: "Запрос не годится: от двух знаков, не больше шести слов.",
  failed: "Поиск не удался — повторите.",
  zoneUnknown: "зона не определена",
  linkConversion: "пересчёт по связи",
  manualNeeded: "нужен пересчёт: N вводит человек",
  loading: "Ищем…",
} as const;

export function refTruncated(limit: number): string {
  return `показаны первые ${formatNumber(limit)}, уточните запрос`;
}

export function refSearchFound(total: number): string {
  return `${formatNumber(total)} ${pluralForm(total, "строка", "строки", "строк")}`;
}

export const REF_DIALOG = {
  title: "Пересчёт в единицу строки КП",
  description: "Единицы строки договора и строки КП различны: цена пересчитывается во вторую.",
  nameLabel: "Множитель N",
  basisLabel: "Основание",
  basisPlaceholder: "Откуда взят множитель",
  linkNote: "Пересчёт по связи семей: N и основание только для просмотра.",
  manualNote: "Связи нет — N и основание вводит человек. Без основания пересчёт не сохраняется.",
  stale: "Пересчёт по связи изменился, пока диалог был открыт: проверьте новые N, основание и цену и нажмите ещё раз.",
  staleRefreshing:
    "Цена в единице строки КП обновляется. Если она не обновилась, закройте окно и выберите строку заново.",
  cancel: "Отмена",
  submit: "Сделать целью",
  saving: "Сохраняем…",
  priceInKp: "цена в единице строки КП",
  invalidManual: "N — число больше нуля (до шести знаков после запятой), основание — не пустое.",
} as const;

/** «Запомнить для семей» в диалоге пересчёта (спека справочных аналогов §2.18). */
export const REF_REMEMBER = {
  label: "Запомнить для семей",
  kind: "Вид связи",
  paramKp: "Параметр семьи строки КП",
  paramRow: "Параметр семьи строки договора",
  paramsNote: "Нужен параметр хотя бы одной стороны. Предзаполнено по названию, проверьте.",
  noFactor: "Связь заведена, но пересчёт по ней не получился.",
  saved: "Связь сохранена. Проверьте пересчёт и нажмите «Сделать целью».",
} as const;

export const REF_OUTLIER_CONFIRM = {
  title: "Строка помечена выбросом",
  confirm: "Всё равно сделать целью",
  cancel: "Отмена",
} as const;

export function refOutlierConfirmText(ratioNote: string): string {
  return `${ratioNote}. Выбрать её целью?`;
}

// ---------------------------------------------------------------------------
//  Карточка справочной цели (спека справочных аналогов §2.14, §2.15)
// ---------------------------------------------------------------------------

export const REF_TARGET = {
  title: "Цель строки",
  origin: {
    zone: "справочная · другая зона",
    search: "справочная · из поиска",
    link: "справочная · по связи",
  },
  sourcePrice: "в договоре",
  convertedPrice: "в единице строки КП",
  resetToLowest: "вернуть самую низкую",
  linkGone: "Связь удалена или не действует; цифра — по снимку.",
  ownAnalogs: "У строки появились свои аналоги.",
  rowGone: "Строка договора больше не доступна, цифры цели нет.",
} as const;

/** «пересчёт из м²» — единица строки договора, из которой цена пересчитана. */
export function refTargetConvertedFrom(unit: string | null): string {
  return `пересчёт из ${unit ?? "ед."}`;
}

/** Основание пересчёта: «1 м² = 0,1 м³ — толщина 100 мм». */
export function refTargetConversionLine(
  contractUnit: string | null,
  kpUnit: string | null,
  factorShown: string,
  basis: string
): string {
  return `1 ${contractUnit ?? "ед."} = ${factorShown} ${kpUnit ?? "ед."} — ${basis}`;
}

/** Подсказка `link_now`: связь сегодня даёт другой множитель, цифра цели прежняя. */
export function refTargetLinkNow(contractUnit: string | null, kpUnit: string | null, factorShown: string): string {
  return `По связи сейчас 1 ${contractUnit ?? "ед."} = ${factorShown} ${kpUnit ?? "ед."}; чтобы пересчитать — выберите цель заново.`;
}

export function refTargetInactive(reason: TargetResetReason | null): string {
  const why = reason === null ? "" : `: ${TARGET_RESET_REASON[reason]}`;
  return `Справочная цель не действует${why}`;
}

/**
 * Источник справочной цели в блоке «В файл подрядчику» (спека §2.15): договор, путь разделов, цитата
 * номинала в базе НДС КП и, при пересчёте, множитель с основанием и цена в единице КП.
 */
export function refExportSource(row: {
  object: string;
  number: string;
  year: number;
  path: string | null;
  quote: string | null;
  unit: string | null;
  vat: string;
  conversion: { factorShown: string; basis: string; kpUnit: string | null; converted: string | null } | null;
}): string {
  const unit = row.unit ?? "ед.";
  const path = row.path === null ? "" : ` (${row.path})`;
  const quote = row.quote === null ? "" : `, ${row.quote} ₽ за ${unit} ${row.vat}`;
  let text = `${row.object}, договор № ${row.number}, ${row.year} г.: сопоставимая работа${path}${quote}`;
  if (row.conversion !== null) {
    const kp = row.conversion.kpUnit ?? "ед.";
    const converted = row.conversion.converted === null ? "" : `: ${row.conversion.converted} ₽ за ${kp} ${row.vat}`;
    text += `; 1 ${unit} = ${row.conversion.factorShown} ${kp} (${row.conversion.basis})${converted}`;
  }
  return text;
}

// ---------------------------------------------------------------------------
//  А13 «Почему не с чем сравнить»: блок разбора участника (спека А13 §6)
// ---------------------------------------------------------------------------

/** Число доли для подписей «N % суммы КП» и «N % плитки»: одна запятая, «<0,1» у малой ненулевой. */
export function formatShareNumber(percent: number): string {
  return percent > 0 && percent < 0.1 ? "<0,1" : percent.toFixed(1).replace(".", ",");
}

/** Тексты блока «Что система сравнила и что нет» и групп причин; подписи состояний и причин — прежние. */
export const BREAKDOWN_COPY = {
  coveredBySections: (amount: string) =>
    `Из них ${amount} — железобетон, который сравнён разделом целиком, за м³ бетона.`,
  stripTitle: "Что система сравнила и что нет",
  stripTotal: (kpTotal: string): string => `Сумма КП ${kpTotal}`,
  parts: {
    compared: "Система сравнила",
    cannot: "Пока не умеет сравнить",
    ask: "Спросить подрядчика",
    unit_mismatch: "Разные единицы",
    outside: "Доп. работы — вне строк разбора",
  },
  /**
   * Доля числом: один знак через запятую, ненулевая доля меньше 0,1 — «<0,1». Нулевая часть полосы печатает «0,0 %»;
   * «без доли» — только у нулевой причины или группы (`noShare`), там эту функцию не зовут.
   */
  shareOfKp: (percent: number): string => `${formatShareNumber(percent)}\u00a0% суммы КП`,
  shareOfTile: (percent: number): string => `${formatShareNumber(percent)}\u00a0% плитки`,
  groupsTitle: "Почему не с чем сравнить",
  groups: {
    waiting: "Ждёт разбора в каталоге",
    catalog: "Каталог может поправить",
    contractor: "Вопрос подрядчику",
    object: "Данные объекта",
    no_analog: "Аналога нет",
  } satisfies Record<GroupKey, string>,
  /** Короткие названия групп для подписи «= … + …» под частью «Пока не умеет сравнить». */
  groupsShort: {
    waiting: "ждёт разбора",
    catalog: "каталог",
    contractor: "подрядчик",
    object: "данные объекта",
    no_analog: "аналога нет",
  } satisfies Record<GroupKey, string>,
  mover: {
    waiting: "Решает: администратор каталога",
    catalog: "Решает: администратор каталога",
    contractor: "Решает: менеджер тендера",
    object: "Решает: тот, кто заполняет карточку объекта",
    no_analog: "Решает: никто, нужен новый договор",
  } satisfies Record<GroupKey, string>,
  /**
   * Плашки правила долей. У полосы: `zero_total` — сумма КП равна нулю, `negative` — отрицательные суммы. У групп
   * `zero_total` модели означает «плитка не положительна», и экран пишет `tile`, а не `zero_total`.
   */
  plaque: {
    zero_total: "Доли не показываются: сумма КП равна нулю.",
    negative: "Доли не показываются: есть отрицательные суммы.",
    tile: "Доли не показываются: сумма плитки не положительна.",
  },
  noShare: "без доли",
  actions: {
    openQueue: "Открыть в очереди",
    inCatalog: "В каталоге",
    contractorComment: "комментарий подрядчику — в панели строки",
    fillArea: "заполнить площадь в карточке объекта",
  },
  listHint: "Нажмите строку — откроется её панель",
  /** Хвост заголовка списка: «<подпись причины> · …». */
  listSuffix: { flat: "по убыванию суммы", tree: "по семьям, сначала дорогие" },
  columns: { title: "Наименование", unit: "Ед.", quantity: "Кол-во", total: "Сумма" },
  /** Подпись «= ждёт разбора + каталог» под частью «Пока не умеет сравнить». */
  caption: { prefix: "= ", join: " + " },
  /** Вариант с id без главных параметров и без своей подписи. */
  noVariantLabel: "—",
  nodes: { noFamily: "семья не назначена", noVariant: "вариант не определён" },
  showMore: "Показать ещё",
  /** «Что делать» у каждой причины. */
  todo: {
    no_variant: "разобрать семью и вариант в очереди каталога",
    in_progress: "дождаться разбора или открыть очередь",
    no_zone: "решить зону раздела",
    "no_history:no_params": "добавить значение параметра в каталог семьи или разобрать строку",
    "no_history:composite": "разобрать сборную строку по значениям параметра",
    "no_history:path_conflict": "свести параметры по разделам сметы",
    lump_sum: "спросить подрядчика ставку вместо комплекта",
    no_price: "нет цены или количества — спросить подрядчика",
    unknown_vat_base: "уточнить у подрядчика базу НДС",
    no_area: "заполнить площадь объекта",
    not_by_area: "такие работы на м² здания не оцениваются",
    "no_history:no_family": "нужен новый договор",
    "no_history:no_zone_match": "нужен новый договор",
    "no_history:none": "нужен новый договор",
    "no_history:excluded": "аналоги исключены вручную — вернуть их можно в панели строки",
  } satisfies Record<ReasonKey, string>,
} as const;

/** Метки цели (макет badges.js: `MARK`) и положения цены (`POS`). */
export const TARGET_MARK_LABEL: Record<"lowest" | "freshest" | "contractor" | "target" | "pinned", string> = {
  lowest: "самая низкая",
  freshest: "самая свежая",
  contractor: "с этим подрядчиком",
  target: "цель",
  pinned: "выбранный аналог",
};
export const POSITION_MARK_LABEL: Record<"above" | "inside" | "below", string> = {
  above: "выше всего, что платили",
  inside: "в нашей вилке",
  below: "ниже всего, что платили",
};
export const FAMILY_LABEL_TITLE = "Семья каталога";
export function paramsMoreLabel(n: number): string {
  return `ещё ${n}`;
}

/** Блок «Из чего состоит КП» и разбор «Почему не с чем сравнить» (макет page.html: `composition()`, `whyBlock()`). */
export const COMPOSITION_TITLE = "Из чего состоит КП";
export const COMPOSITION_STRIP_LABEL = "Доли частей суммы КП";
export function compositionTotal(amount: string, lines: number): string {
  return `Сумма КП ${amount} · ${linesCount(lines)}`;
}
export const COMPOSITION_COMPARED_NOTE = "Из них против наших расценок:";
export const COMPOSITION_FILTER_ON = "фильтр включён";
export const COMPOSITION_NO_FRESH_NOTE = "у сравнимых строк нет датированных расценок";
export const WHY_CTA_CLOSED = "Разобрать по причинам";
export const WHY_CTA_OPEN = "Разбор по причинам открыт ниже";
export function whyCtaSummary(parts: { catalog: string; ask: string | null; object: string | null }): string {
  return [
    `${parts.catalog} может сдвинуть каталог`,
    parts.ask === null ? null : `${parts.ask} — вопрос подрядчику`,
    parts.object === null ? null : `${parts.object} — данные объекта`,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");
}
export const WHY_CLOSE_LABEL = "Свернуть";
export function whySummary(amount: string, lines: number): string {
  return `Не с чем сравнить: ${amount} · ${linesCount(lines)} Нажмите причину — ниже откроются её строки.`;
}
export const WHY_BACK_TEXT = "Строки ниже — только «не с чем сравнить». Разбор по причинам — над статьями.";
export const WHY_BACK_BUTTON = "Показать разбор ↑";
export const ARTICLES_FILTER_LABEL = "Фильтр строк";
export const PARAM_RELEASED_LABEL = "значение отпущено при подборе";

/** Панель строки в новом облике (макет `panel.html`): вывод, шкала, подвал. Подписи — дословно из макета. */
export const PANEL_CLOSE_LABEL = "Закрыть";
export const PANEL_VERDICT_LABEL = "Вывод по строке";
export const PANEL_VERDICT_TEXT = {
  up: "КП выше нашей самой низкой цены",
  down: "КП ниже нашей самой низкой цены",
  eq: "КП на уровне нашей самой низкой цены",
} as const;
/** Подпись сжатой шапки при ненулевом проценте (макет: «+8,2 % КП выше нашей самой низкой»). */
export const PANEL_VERDICT_COMPACT_TEXT = {
  up: "КП выше нашей самой низкой",
  down: "КП ниже нашей самой низкой",
  eq: PANEL_VERDICT_TEXT.eq,
} as const;
export const PANEL_DIFF_LEAD = "К самой низкой";
export const PANEL_DIFF_SYSTEM_UNIT = "м² объекта";
export function panelDiffVolume(volume: string, unit: string | null): string {
  return `на объём ${volume}${unit === null ? "" : `${NBSP}${unit}`}`;
}
export function panelDiffUnit(unit: string): string {
  return `за ${unit}`;
}
export const PANEL_PREVIEW_COMPACT = "Просмотр: ваше правило подбора";
export const PANEL_BASIS_LEAD = "Цены";
export function panelFootLine(no: number): string {
  return `Строка ${no}`;
}

/** Шкала «Наши цены и КП» (макет `scaleHtml`). */
export const PANEL_SCALE = {
  title: "Наши цены и КП",
  unitWork: (unit: string): string => `цены за ${unit}`,
  unitSystem: "цены за м² объекта",
  ariaEmpty: "Сравнивать не с чем",
  lowest: "самая низкая",
  lowerBound: "нижняя граница",
  upper: "верх вилки",
  single: "единственная цена",
  kp: "КП",
  median: "медиана",
  freshest: "самая свежая",
  contractor: "с этим подрядчиком",
  contractorSystem: "договор с этим подрядчиком",
  otherWork: "другие аналоги",
  otherSystem: "другие договоры",
  equalOneWork: "вровень с аналогом",
  equalOneSystem: "вровень с договором",
} as const;
export function panelScaleEqualMany(n: number, system: boolean): string {
  return system ? `вровень с ${n} договорами` : `вровень с ${n} аналогами`;
}
export function panelScaleAria(kp: string, min: string | null, max: string | null): string {
  return min === null || max === null ? `КП ${kp}` : `КП ${kp}; наши цены от ${min} до ${max}`;
}
/** «выброс ×3,2 правее шкалы» — выброс остаётся вне оси, но не пропадает. */
export function panelScaleOutlier(ratio: Decimal, system: boolean): string {
  const { text, smaller } = ratioParts(ratio);
  return `${system ? "договор" : "выброс"} ${smaller ? `в ${text} раз меньше` : `×${text}`} ${smaller ? "левее" : "правее"} шкалы`;
}

/* ---------- разделы: главный объём статьи ---------- */

export const SECTION_HEAD_NOTE = "раздел сравнивается целиком за свой главный объём; что не сравнить — по строкам";
export const SECTION_COLUMN = {
  kp: "КП за единицу",
  ours: "Наши договоры, за единицу",
  toMedian: "К медиане договоров",
  bars: "← ниже · дороже →",
} as const;
export const PER_SQM_BUILDING_UNIT = "₽/м² здания";
export const SECTION_BY_LINES = "по строкам";
export const SECTION_IN_TOTALS_LINES = "в итогах — строки";
export const SECTION_OTHER_CLASS = "другой класс";
export const SECTION_ONE_OBJECT_CAPTION = "к одному объекту";
export const SECTION_ONE_CONTRACT_CAPTION = "к одному договору";

export function sectionContractsCaption(n: number): string {
  return `по ${formatNumber(n)} ${pluralForm(n, "договору", "договорам", "договорам")}`;
}

export function sectionMedianCaption(value: string): string {
  return `медиана ${value}`;
}

export function sectionPriceUnit(unitLabel: string): string {
  return `₽/${unitLabel}`;
}

/** Единица объёма — первое слово подписи цены: у «м² стены» это «м²». */
export function sectionVolumeUnit(unitLabel: string): string {
  return unitLabel.split(" ")[0];
}

/** Отклонение в процентах из строки сервера: «+6,1 %», «−3,3 %», ноль без знака. */
export function sectionPct(pct: string): string {
  const text = pct.replace("-", "").replace(".", ",");
  if (/^0(,0+)?$/.test(text)) return `${text} %`;
  return `${pct.startsWith("-") ? "−" : "+"}${text} %`;
}

/** Почему раздел не сравнён целиком. */
export const SECTION_REASON_LABEL: Record<SectionReason, string> = {
  unknown_vat_base: "база НДС неизвестна",
  volume_pending: "объём считается",
  volume_failed: "модель не ответила",
  volume_none: "объём определить нельзя",
  volume_check: "объём пока не подтверждён",
  price_none: "раздел участником не оценён",
  price_check: "состав цены не проверен",
  no_history: "в истории нет такого раздела",
};

export function sectionNotComparedCaption(reason: SectionReason): string {
  return `${SECTION_REASON_LABEL[reason]}, ${SECTION_IN_TOTALS_LINES}`;
}

/** Подпись объёма под названием раздела по его состоянию; «проверьте объём» — отдельной строкой. */
export const SECTION_VOLUME_STATE_NOTE: Record<SectionVolumeState, string | null> = {
  confirmed: "по описанию, сверено",
  confirmed_by_admin: "подтверждён администратором",
  none: "объём определить нельзя",
  pending: "объём считается",
  check: null,
};

export const SECTION_VOLUME_REASON_LABEL: Record<SectionVolumeReason, string> = {
  mismatch: "модель и сверка расходятся",
  no_check: "сверить не с чем",
  not_assembled: "объём не собран",
  unclear_section: "часть работы — в разделе, вид которого не ясен",
  no_volume: "у части главных работ нет объёма",
  model_failed: "модель не ответила",
  lump: "часть стоимости стоит комплектом, „1 м³“",
  empty: "сложить нечего: у строк бетона нет объёма",
  other_rows: "часть объёма — у строк без семьи каталога или из другой семьи",
};

export function sectionVolumeWarning(
  model: string | null,
  check: string | null,
  reasons: SectionVolumeReason[]
): string {
  const values = [model === null ? null : `модель ${model}`, check === null ? null : `сверка ${check}`]
    .filter((part): part is string => part !== null)
    .join(", ");
  const why = reasons
    .filter((reason) => reason !== "mismatch")
    .map((reason) => SECTION_VOLUME_REASON_LABEL[reason])
    .join("; ");
  return ["⚠ проверьте объём", [values, why].filter((part) => part !== "").join("; ")]
    .filter((part) => part !== "")
    .join(": ");
}

const quoted = (titles: string[]) => titles.map((title) => `„${title}“`).join(", ");

/** «Проверьте состав цены»: у каких строк нет цены и у каких сумма потеряна в файле. */
export function sectionPriceWarning(unpriced: SectionUnpriced[]): string {
  const noRate = unpriced.filter((row) => row.reason === "no_rate").map((row) => row.title);
  const noTotal = unpriced.filter((row) => row.reason === "no_total").map((row) => row.title);
  const parts = [
    noRate.length === 0 ? null : `нет цены у ${quoted(noRate)}`,
    noTotal.length === 0 ? null : `нет суммы у ${quoted(noTotal)}`,
  ].filter((part): part is string => part !== null);
  return `⚠ проверьте состав цены${parts.length === 0 ? "" : `: ${parts.join("; ")}`}`;
}

/* Разделы «сумма строк»: объём складывается из строк, а торг идёт по строкам. */

export const ROWS_HEAD_NOTE = "раздел сравнивается целиком за свой объём; торг идёт по строкам";
export const ROWS_NOT_COMPARED = "раздел не сравнён, остаётся сравнение по строкам";
export const ROWS_NEED_HISTORY = "нужны договоры двух объектов";
export const ROWS_SUM_BASIS = "сумма объёмов строк";
export const ROWS_CONFIRMED_SUFFIX = ", подтвердил администратор";
export const ROWS_OWN_NUMBER = "своё число";
export const ROWS_DETAILS_NOTE =
  "Раздел отвечает, дорог ли бетон в целом. Торг идёт по строкам: их суммы стоят в «Дороже расценки» и «Ниже платили».";
export const ROWS_DETAILS_NOT_COMPARED = "Раздел целиком не сравнён.";

export const ROWS_STRUCTURES_HEAD = {
  title: "Вид конструкции",
  volume: "Объём, м³",
  share: "Доля стоимости",
  unitPrice: "КП, ₽/м³",
  contracts: "Наши договоры, ₽/м³",
  pct: "Разница",
};
export const ROWS_STRUCTURES_NONE = "не с чем сравнить";
export const ROWS_UNPRICED_HEAD = { comment: "Примечание участника", rows: "Строки без цены" };
export const ROWS_NO_COMMENT = "без примечания";

/** «Остальное» сводки — с тем, что в него свёрнуто. */
export function rowsRestTitle(titles: string[]): string {
  return `Остальное: ${titles.join(", ").toLowerCase()}`;
}

export function rowsStructureContracts(n: number): string {
  return `медиана ${sectionContractsCaption(n)}`;
}

export function rowsAllLinesToggle(n: number): string {
  return `Все строки раздела (${formatNumber(n)})`;
}

export function rowsUnpricedToggle(n: number): string {
  return `Строки без цены (${formatNumber(n)})`;
}

/** Строки сводки, которые вида конструкции не называют. */
const MIXED_STRUCTURES = ["Несколько видов одной строкой", "Вид не указан", "Другие работы"];

/** Наименование строки часто называет только корпус и бетон: вид конструкции дописывается. */
export function rowsUnpricedTitle(title: string, structure: string | null): string {
  if (structure === null || MIXED_STRUCTURES.includes(structure)) return title;
  return title.toLowerCase().includes(structure.toLowerCase().slice(0, 4)) ? title : `${structure}: ${title}`;
}

export function rowsParts(priced: string, missing: string): string {
  return `${priced} у строк с ценой и ${missing} недостающих`;
}

export function rowsPeersVolume(value: string): string {
  return `у других участников ${value}`;
}

export function rowsContractsCaption(n: number, className: string | null): string {
  return `${sectionContractsCaption(n)}${className === null ? ", все классы" : ` класса «${className}»`}`;
}

/** Причина без своих чисел в ответе берёт общую подпись. */
export function rowsVolumeWarning(
  reasons: SectionVolumeReason[],
  facts: { lumpShare: string; noVolumeShare: string; otherVolume: string } | null
): string {
  const why = reasons.map((reason) => {
    if (facts !== null && reason === "lump") return `${facts.lumpShare} стоимости стоит комплектом, „1 м³“`;
    if (facts !== null && reason === "no_volume") return `у работ на ${facts.noVolumeShare} стоимости нет объёма`;
    if (facts !== null && reason === "other_rows")
      return `${facts.otherVolume} — у строк без семьи каталога или из другой семьи`;
    return SECTION_VOLUME_REASON_LABEL[reason];
  });
  return ["⚠ проверьте объём", why.join("; ")].filter((part) => part !== "").join(": ");
}

/**
 * Строки без цены считаются числом, с недостающими кубами; потерянная сумма называется по строкам.
 * При потерянной сумме и нулевой недостаче строки без цены раздел не останавливают и не названы.
 */
export function rowsPriceWarning(unpriced: SectionUnpriced[], missing: string | null, peers: string | null): string {
  const noRate = unpriced.filter((row) => row.reason === "no_rate").length;
  const lost = unpriced.filter((row) => row.reason === "no_total").map((row) => row.title);
  const short =
    noRate === 0 || (lost.length > 0 && missing === null)
      ? null
      : [
          `${formatNumber(noRate)} ${pluralForm(noRate, "строка", "строки", "строк")} без цены`,
          missing === null ? null : `не хватает ${missing}${peers === null ? "" : `: у других участников в разделе ${peers}`}`,
        ]
          .filter((part) => part !== null)
          .join(", ");
  const parts = [short, lost.length === 0 ? null : `нет суммы у ${quoted(lost)}`].filter((part) => part !== null);
  return `⚠ проверьте состав цены${parts.length === 0 ? "" : `: ${parts.join("; ")}`}`;
}

export const SECTION_PRICE_ELSEWHERE = "цена не в разделе — подтвердил администратор";
export const SECTION_PRICE_INSIDE = "цена внутри раздела — подтвердил администратор";

export function sectionUnpricedComment(title: string, comment: string): string {
  return `Примечание участника у „${title}“: ${comment}`;
}

/** Состояние запроса главного объёма у статьи, строк-видов у которой ещё нет. */
export function sectionRequestLabel(status: "pending" | "privacy_hold" | "failed", workerOn: boolean): string {
  if (status === "privacy_hold") return "запрос задержан: в тексте имя из словаря приватности";
  if (status === "failed") return "модель не ответила";
  return workerOn ? "объём считается" : "объём не посчитан: запросы выключены";
}

export const SECTION_MAIN_VOLUME = "Главный объём:";
export const SECTION_NO_VOLUME = "не определён";
export function sectionBasisRows(parts: string): string {
  return `Сложено: ${parts}`;
}
export function sectionThickness(mm: number, from: "chapter" | "row" | null): string {
  const source = from === "chapter" ? " — из названия раздела" : from === "row" ? " — из наименования строки" : "";
  return `толщина ${formatNumber(mm)} мм${source}`;
}
export function sectionPeersVolume(value: string): string {
  return `У других участников, медиана: ${value}`;
}

export const SECTION_SIDE_LABEL = {
  kp: "Это КП",
  peers: "Другие участники этапа, медиана",
  contracts: "Наши договоры класса, медиана",
  contractsOtherClass: "Наши договоры других классов, медиана",
  contractsAnyClass: "Наши договоры, медиана",
} as const;
export const SECTION_PART_ZERO = "— у КП 0 ₽";
export function sectionMissingNote(titles: string[]): string {
  return `${quoted(titles)}: у КП этой части нет, а у других участников или в наших договорах она есть.`;
}
export const SECTION_MISSING_TITLE = "Нет части.";
export function sectionExcludedTitle(sum: string): string {
  return `Не входит в цену раздела: ${sum}.`;
}
export const SECTION_EXCLUDED_NOTE = "Эти работы сравниваются по строкам, в «Остальном статьи».";
export function sectionWithExcluded(value: string, unit: string): string {
  return `Вместе с вынесенным — ${value} ${unit}.`;
}
export const SECTION_NO_FAMILY = "без семьи";

export const SECTION_PARTS_HEAD = {
  title: "Состав раздела по семьям",
  volume: "Объём в КП",
  unitPrice: "₽ за единицу части",
  amount: "Сумма КП",
  shareKp: "Доля раздела: КП",
  sharePeers: "у других участников",
  shareContracts: "в наших договорах",
} as const;
export const SECTION_PART_VOLUME_REASON = { mixed_units: "разные единицы", no_unit: "нет единицы" } as const;

export function sectionLinesToggle(n: number): string {
  return `Строки раздела (${formatNumber(n)})`;
}
export const SECTION_REFERENCE_NOTE =
  "Отклонения по строкам — для справки: раздел сравнён целиком, в итоги строки второй раз не входят. Цели и «В файл подрядчику» работают как сейчас.";
export const SECTION_REFERENCE_COLUMN = "Отклонение, для справки";

export const SECTION_TOOLTIP_TITLE = "Договоры, с которыми сравнили";
export function sectionContractLine(number: string, objectTitle: string, year: number, rate: string): string {
  return `${number} · ${objectTitle} · ${year} · ${rate}`;
}

/** Коды единиц каталога на экране. */
const UNIT_DISPLAY: Record<string, string> = {
  M3: "м³",
  M2: "м²",
  M: "м",
  TON: "т",
  PCS: "шт",
  SET: "компл",
  MON: "мес",
};
export function unitCodeLabel(code: string | null): string {
  return code === null ? "" : (UNIT_DISPLAY[code] ?? code);
}

export function comparedSectionsCaption(n: number): string {
  return `${formatNumber(n)} ${pluralForm(n, "раздел", "раздела", "разделов")} целиком`;
}

/** Строка карточки участника и карточки вывода: сравнённые строки и разделы. */
export function comparedWithSections(lines: string, sections: number): string {
  return `Сравнено: ${lines} и ${comparedSectionsCaption(sections)}`;
}

export function sectionSheetNote(title: string | null): string {
  const name = title === null ? "Раздел" : `Раздел „${title}“`;
  return `${name} сравнён целиком; отклонение строки — для справки`;
}

/** Раздел, который подрядчик не заполнил: ни суммы, ни объёма. */
export const SECTION_NOT_FILLED = "в этом КП раздел не заполнен";

export const SECTION_REQUEST_BUTTON = "Что с запросом";

/** Окно запроса главного объёма (только администратору). */
export const SECTION_REQUEST_COPY = {
  title: "Запрос главного объёма",
  status: {
    privacy_hold: "Запрос не отправлен: в тексте имя из словаря приватности.",
    failed: "Модель не ответила.",
    pending: "Запрос ждёт отправки.",
    running: "Запрос отправлен, ждём ответа.",
    done: "Ответ получен.",
  },
  matches: "Найденные имена",
  error: "Ошибка последней попытки",
  text: "Отправляемый текст",
  release: "Отпустить",
  retry: "Спросить ещё раз",
  close: "Закрыть",
  loading: "Загрузка…",
  loadFailed: "Не удалось загрузить запрос.",
  actionFailed: "Не удалось выполнить действие.",
} as const;

/** Кнопки проверки под названием раздела. */
export const SECTION_CHECK_VOLUME = "Проверить объём";
export const SECTION_SHOW_PRICE = "Указать, где цена";
export const SECTION_ADMIN_CONFIRMS = "подтверждает администратор";
export const SECTION_CHANGE = "Изменить";
export const SECTION_CHANGE_VOLUME_LABEL = "Изменить объём";
export const SECTION_CHANGE_PRICE_LABEL = "Изменить место цены";
export const SECTION_CONFIRMED_NO_HISTORY = "объём подтверждён, аналогов пока нет";

/** Окно проверки раздела одной сметы. */
export const SECTION_CONFIRM_COPY = {
  volumeTitle: (kind: string | null) => (kind === null ? "Объём раздела" : `Объём раздела: ${lowerFirst(kind)}`),
  priceTitle: (kind: string | null) => (kind === null ? "Где цена" : `Где цена: ${lowerFirst(kind)}`),
  subtitle: (contractor: string, stageNo: number) =>
    `КП ${contractor}, этап ${stageNo}. Смета участника не меняется.`,
  volumeIntro: (reasons: SectionVolumeReason[], total: string | null) => {
    const divided = total === null ? "на него делится сумма раздела." : `на него делится сумма раздела, ${total}.`;
    if (reasons.includes("mismatch")) return `Два расчёта объёма не сходятся. Выберите верный: ${divided}`;
    const why = reasons.map((reason) => SECTION_VOLUME_REASON_LABEL[reason]).join("; ");
    return `${why === "" ? "" : `${why.charAt(0).toUpperCase()}${why.slice(1)}. `}Выберите объём: ${divided}`;
  },
  volumeGroup: "Объём раздела",
  model: (value: string) => `${value} — выбрала модель`,
  check: (value: string) => `${value} — сверка по каталогу`,
  missed: (rows: string) => `Не учтено: ${rows}.`,
  sectionPrice: (value: string) => `Цена раздела — ${value}.`,
  manualLabel: (unit: string) => `Свой объём, ${unit}`,
  peers: (value: string) => `У других участников, медиана — ${value}.`,
  contracts: (value: string) => `Наши договоры, медиана — ${value}.`,
  noContracts: "Наших договоров с таким разделом нет: объём сохранится, а сравнение появится вместе с договором.",
  priceIntro: (unpriced: SectionUnpriced[]) => {
    const what = unpriced.every((row) => row.reason === "no_total")
      ? "суммы"
      : unpriced.every((row) => row.reason === "no_rate")
        ? "цены"
        : "цены или суммы";
    const one = unpriced.length === 1;
    const rows = `${one ? "У строки" : "У строк"} ${quoted(unpriced.map((row) => row.title))}`;
    return `${rows} в КП нет ${what}. Где подрядчик ${one ? "её" : "их"} учёл?`;
  },
  priceGroup: "Где цена",
  insideText: "Стоимость этих работ сидит в ценах других строк раздела. Раздел сравнивается целиком.",
  elsewhereText:
    "Эти работы в цену раздела не входят. Раздел целиком не сравнивается, остаётся сравнение по строкам.",
  comment: (comment: string) => `Примечание участника: „${comment}“.`,
  changed: "Состав раздела изменился: показаны новые данные, выберите заново.",
  nothing: "Подтверждать пока нечего: ответа модели по этой смете нет.",
  notPriced: "Подтверждать нечего: подрядчик не оценил этот раздел.",
  allPriced: "Подтверждать нечего: строк без цены в разделе нет.",
  footer: "Описание раздела и другие сметы — в раскрытом разделе",
} as const;

/** «из 1 строки», «из 5 строк»: родительный падеж после «из». */
function rowsGenitive(n: number): string {
  return `${formatNumber(n)} ${n % 10 === 1 && n % 100 !== 11 ? "строки" : "строк"}`;
}

/** Причины суммы строк в окне объёма — предложениями; `null` у чисел — ответ их не дал. */
function rowsVolumeSentences(
  reasons: SectionVolumeReason[],
  facts: { lumpShare: string; noVolumeShare: string; otherVolume: string } | null,
  hasSum: boolean
): string[] {
  const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  return reasons.flatMap((reason) => {
    if (reason === "lump" && !hasSum) return ["Сложить нечего: стоимость раздела стоит комплектом, «1 м³»."];
    if (reason === "empty")
      return reasons.includes("lump") && !hasSum ? [] : ["Сложить нечего: у строк бетона нет объёма."];
    if (facts !== null && reason === "lump") return [`${facts.lumpShare} стоимости стоит комплектом, «1 м³».`];
    if (facts !== null && reason === "no_volume")
      return [`У работ на ${facts.noVolumeShare} стоимости нет объёма.`];
    if (facts !== null && reason === "other_rows")
      return [`В сумму строк не вошли ${facts.otherVolume}: у строк нет семьи каталога или они из другой семьи.`];
    return [sentence(SECTION_VOLUME_REASON_LABEL[reason])];
  });
}

/** Окна раздела «сумма строк»: объём, место цены и свои подписи окна вида. */
export const SECTION_ROWS_COPY = {
  volumeIntro: (
    reasons: SectionVolumeReason[],
    facts: Parameters<typeof rowsVolumeSentences>[1],
    hasSum: boolean,
    total: string | null
  ) => {
    const divided = total === null ? "на него делится сумма раздела." : `на него делится сумма раздела, ${total}.`;
    return [...rowsVolumeSentences(reasons, facts, hasSum), `Выберите объём: ${divided}`].join(" ");
  },
  sum: (value: string) => `${value} — сумма объёмов строк`,
  sumRows: (families: string[]) =>
    families.length === 0
      ? "Строки бетона с ценой."
      : `Строки ${families.map((title) => `«${title}»`).join(", ")} с ценой.`,
  sumWillAdd: (missing: string) => `Если цена окажется внутри раздела, к ним добавятся недостающие ${missing}.`,
  priceLater: "Объём сохранится, но раздел останется построчным, пока не решено, где цена строк без цены.",
  priceIntro: (unpriced: SectionUnpriced[], missing: string | null) => {
    const noRate = unpriced.filter((row) => row.reason === "no_rate");
    const lost = unpriced.filter((row) => row.reason === "no_total");
    const who = (rows: SectionUnpriced[]) =>
      rows.length === 1
        ? `У строки ${quoted([rows[0].title])}`
        : `У ${rowsGenitive(rows.length)}, в том числе ${quoted([rows[0].title])},`;
    return [
      noRate.length === 0 ? null : `${who(noRate)} в КП нет цены.`,
      lost.length === 0 ? null : `${who(lost)} в КП нет суммы.`,
      missing === null ? null : `Не хватает ${missing}.`,
      // при потерянной сумме место цены не выбирается, спрашивать нечего
      lost.length > 0 ? null : `Где подрядчик ${noRate.length === 1 ? "её" : "их"} учёл?`,
    ]
      .filter((part) => part !== null)
      .join(" ");
  },
  unpricedList: "Строки без цены",
  more: (n: number) => `ещё ${formatNumber(n)}`,
  less: "свернуть",
  andMore: (n: number) => ` и ещё ${formatNumber(n)}`,
  insideLead: "Стоимость этих работ сидит в ценах других строк раздела. Раздел сравнивается целиком",
  insideAdded: (priced: string, missing: string) =>
    `: к ${priced} строк с ценой добавятся недостающие ${missing}.`,
  insideOwn: (value: string) => `: делитель — ваше число, ${value}.`,
  volumeFirst: "Сначала подтвердите объём раздела: без него не посчитать, сколько кубов не хватает.",
  noRows: "Подтверждать нечего: строк раздела в этой смете нет.",
  prices: (vatRate: Decimal | null, net: boolean) => {
    if (net) return `Цены ${VAT_NET_LABEL}`;
    return vatRate === null ? "Цены с НДС по ставке КП" : `Цены ${vatShownLabel(vatRate)}`;
  },
  /** `targetMonth` «2026-09» → договоры приведены; `null` — приведения нет. */
  inflation: (targetMonth: string | null) => {
    const parsed = /^(\d{4})-(0[1-9]|1[0-2])/.exec(targetMonth ?? "");
    return parsed === null
      ? "договоры без приведения"
      : `договоры приведены к ${MONTH_DATIVE[Number(parsed[2]) - 1]} ${parsed[1]}`;
  },
  families: "Объём складывается по семьям",
  sumColumn: "Сумма строк",
  unpricedCount: (n: number, total: number) => `без цены ${formatNumber(n)} из ${rowsGenitive(total)}`,
  confirmedSum: "сумма строк",
} as const;

/** Окно вида раздела. */
export const SECTION_KIND_COPY = {
  edit: "Изменить описание",
  view: "Описание объёма",
  title: (kind: string) => `Главный объём: ${lowerFirst(kind)}`,
  subtitle: (code: string | null) =>
    `${code === null ? "" : `Статья ${code}. `}Описание одно на все сметы: КП и договоры.`,
  unit: "Делить на",
  unitLabel: "Подпись единицы",
  thicknessNote: "Объём бетона делится на толщину: единица — м², семьи сверки — в м³.",
  description: "Описание главного объёма",
  checkFamilies: "Сверять по семьям",
  excludedFamilies: "Вынести из цены раздела",
  noFamilies: "не заданы",
  addFamily: "Добавить семью…",
  searchFamily: "Название семьи",
  noFamilyFound: "Семья не найдена",
  removeFamily: (title: string) => `Убрать семью „${title}“`,
  head: { estimate: "Смета", model: "Модель", check: "Сверка", state: "Состояние" },
  contract: (number: string, object: string) => `Договор ${number} · ${object}`,
  noRows: "статьи в смете нет",
  state: {
    confirmed: "подтверждён",
    confirmed_by_admin: "подтверждён администратором",
    none: "объём определить нельзя",
    pending: "объём считается",
    check: "проверьте объём",
  },
  priceState: {
    none: "раздел не оценён",
    check: "проверьте состав цены",
    ok: null,
    inside: "цена внутри раздела",
  },
  confirmVolume: "Подтвердить объём",
  changeVolume: "Изменить объём",
  confirmPrice: "Где цена",
  volumeSource: { model: "Модель", check: "Сверка", manual: "Своё число" },
  manualVolume: "Объём",
  manualInvalid: "Число больше нуля: не больше триллиона и 6 знаков после запятой.",
  confirm: "Подтвердить",
  cancel: "Отмена",
  inside: "Внутри раздела",
  elsewhere: "Не в разделе",
  insideExcluded: "«Внутри раздела» недоступно: без цены вынесенная работа.",
  totalMissing: "Место цены не подтверждается: у строки потеряна сумма, нужна верная смета.",
  unpriced: (titles: string) => `Без цены: ${titles}`,
  confirmedVolume: (value: string, source: string) => `объём ${value} (${source})`,
  confirmedSource: { model: "модель", check: "сверка", manual: "своё число" },
  confirmedPrice: { inside: "цена внутри раздела", elsewhere: "цена не в разделе" },
  withdrawn: (what: string) => `снято: изменились ${what}`,
  withdraw: "Снять",
  changed: {
    request_hash: "строки или описание",
    rows: "строки раздела",
    excluded: "вынесенные строки",
    check_families: "семьи сверки",
    excluded_families: "вынесенные семьи",
    unclear_section: "разделы, вид которых не ясен",
    no_volume: "строки без объёма",
    groups: "толщины",
    model_volume: "объём модели",
    check_volume: "объём сверки",
    unpriced: "строки без цены",
    answer: "ответ модели",
    method: "способ объёма",
    families: "семьи",
    sum: "сумма объёмов строк",
    base: "объём раздела",
    missing: "недостающие кубы",
  } as Record<string, string>,
  save: "Сохранить",
  saveConfirm: "Подтвердить и сохранить",
  close: "Закрыть",
  preview: (requests: number, reserve: string) =>
    `Будет отправлено запросов: ${formatNumber(requests)}, резерв до ${reserve}`,
  workerOff: "Поток запросов выключен: запросы уйдут, когда его включат.",
  saved: "Сохранено.",
  kindChanged:
    "Вид изменён, пока вы его правили. Окно перечитано, ваши правки остались в полях: проверьте и сохраните ещё раз.",
  coverageChanged: "Состав раздела изменился. Окно перечитано: проверьте объёмы и подтвердите ещё раз.",
  loading: "Загрузка…",
  loadFailed: "Не удалось загрузить вид раздела.",
  writeFailed: "Не удалось сохранить.",
} as const;

/** Вывод по объёмам работ: вид работ, цена которого не сравнивается на м² здания. */
export const VOLUME_LEAD = "Цены работ КП против наших договоров нулевого цикла";
export const VOLUME_HEADLINE = {
  above: "Сравнимые работы дороже",
  below: "Сравнимые работы дешевле",
  level: "Сравнимые работы на уровне",
  low: "Сравнено мало, вывод по КП не делаем",
  nothing: "Не с чем сравнить: таких работ нет в наших договорах",
  no_works: "Нет работ для сравнения: в КП только корректировки со знаком минус",
} as const;
export const VOLUME_BASE = "медианы наших договоров на те же объёмы";
export const VOLUME_PAIR = {
  kp: "Сравнимые работы в КП",
  ours: "По нашим ценам, медиана",
  difference: "Разница",
} as const;
export const VOLUME_NO_SHARE = "Доля сравнённого не считается.";
export const VOLUME_COVERAGE_LEAD = "Сравнено";
export const VOLUME_COVERAGE_TAIL = "стоимости работ КП.";
export function volumeSingleContract(share: string): string {
  return `На один договор опирается ${share}.`;
}
export function volumeCorrections(negative: string, total: string): string {
  return `Корректировки со знаком минус, ${negative}, в долю не входят; сумма КП вместе с ними — ${total}.`;
}
export const VOLUME_PARTS_TITLE = "Из чего сложилась разница с медианой";
export const VOLUME_PARTS_LOW_TITLE = "Отклонения отдельных частей от медианы. Вывод по всему КП из них не следует";
export const VOLUME_PART_LOW = "мало";
export function volumePartContracts(n: number): string {
  return n === 1 ? "один договор" : `${formatNumber(n)} ${pluralForm(n, "договор", "договора", "договоров")}`;
}
export function volumeRestTitle(title: string, lines: number): string {
  return `${title}, ${formatNumber(lines)} ${pluralForm(lines, "строка", "строки", "строк")}`;
}
export function volumeRestCaption(share: string): string {
  return `по строкам; сравнено ${share} таких работ`;
}
export const VOLUME_NOTE_PRICES = "Сравниваются цены, а не объёмы: лишние объёмы здесь не видны.";
export const VOLUME_NOTE_PER_SQM_LEAD = "Справочно:";
export const VOLUME_NOTE_PER_SQM_TAIL = "на м² здания.";

/** Отклонение и доля сравнённого в карточке участника, матрице и таблице статей. */
export function volumeCompared(share: string): string {
  return `сравнено ${share}`;
}
export const VOLUME_SHORT = { low: "мало данных", nothing: "не с чем сравнить" } as const;
export const VOLUME_CARD = {
  no_works: "Нет работ для сравнения, доля не считается",
  nothing: "Не с чем сравнить",
  low: "Мало данных для вывода",
  toMedian: "сравнимые работы к медиане",
} as const;
export const VOLUME_PER_SQM_UNIT = "₽/м² здания";
export const VOLUME_MATRIX_HINT =
  "Сверху — ₽ на м² здания: по этой цене участники сравниваются между собой. Под ней — отклонение сравнимых работ от медианы наших договоров на те же объёмы и доля стоимости, которую удалось сравнить; прочерк — работ с положительной стоимостью нет. Проценты участников между собой не сравнивайте: у каждого сравнена своя часть КП.";
export const VOLUME_TOTAL_LABEL = "Итого";
export const VOLUME_OURS_COLUMN = "По нашим ценам";
export const VOLUME_PER_SQM_REFERENCE = "₽/м² здания, справочно";
export const VOLUME_SAME_VOLUMES = "за те же объёмы";
export function volumeInKp(amount: string): string {
  return `в КП ${amount}`;
}
export const VOLUME_COMPOSITION_NOTE = "Из них против самых низких и самых свежих расценок:";
export const VOLUME_CORRECTIONS_ROW = "В том числе корректировки со знаком минус";
export const VOLUME_CORRECTIONS_NOTE =
  "Уже учтены в суммах выше. Из-за них части нельзя показать долями суммы КП.";

/** Экран одного КП, схема метро: вывод, плитки состава и таблица. */
export const OFFER_SWITCHER_GROUP = "Участник";
export const OFFER_NO_SUM = "нет суммы";
export const VERDICT_SUM_LABEL = "Сумма КП";
export function verdictSumBase(amount: string, oneContract: boolean): string {
  return `${oneContract ? "наш договор класса" : "медиана наших договоров класса"} на эту площадь ${amount}`;
}
export const VERDICT_DEARER = "КП дороже на";
export const VERDICT_CHEAPER = "КП ниже на";
export const VERDICT_DIFFERENCE = "Разница";
export function verdictLevelHeadline(oneContract: boolean): string {
  return oneContract ? "КП на уровне нашего договора класса" : "КП на уровне медианы договоров класса";
}
export function verdictPctBase(oneContract: boolean): string {
  return oneContract ? "к нашему договору класса" : "к медиане наших договоров класса";
}
export function verdictLevelNote(pct: string, difference: string): string {
  return `${pct}, разница ${difference}`;
}
export function lineKpLabel(price: string): string {
  return `КП ${price}${NBSP}${PER_SQM_UNIT}`;
}
export function lineMedianLabel(price: string, oneContract: boolean): string {
  return `${oneContract ? "наш договор класса" : "медиана класса"} ${price}`;
}
export function stationTitle(object: string, year: number, rateClass: string, sameClass: boolean, price: string): string {
  return `${object} · ${year} · ${rateClass}${sameClass ? ` · ${SCALE_TIP_CLASS}` : ""} · ${price}${NBSP}${PER_SQM_UNIT}`;
}

export const TILE_LABEL: Record<OfferFilter, string> = {
  all: "Все строки",
  above_lowest: "Выше самых низких",
  above_freshest: "Выше самых свежих",
  below_lowest: "Ниже самой низкой",
  unit_mismatch: "Разные единицы",
  not_comparable: "Не с чем сравнить",
};
export const TILE_ALL_CAPTION = "всё КП";
/** Сумму дали разделы, а строк с такой разницей нет. */
export const TILE_BY_SECTIONS = "по разделам";
export const TILE_HINT: Partial<Record<OfferFilter, string>> = {
  below_lowest: "риск допработ",
  unit_mismatch: "вопрос подрядчику",
};
export function tileNoPrice(n: number): string {
  return `${formatNumber(n)} без цены`;
}
export const LEGEND_OUTSIDE = "Доп. работы";
export function legendShare(label: string, share: string | null): string {
  return share === null ? label : `${label} ${share}`;
}
export const WHY_OPEN_LABEL = "Почему не с чем сравнить";
export const WHY_HIDE_LABEL = "Скрыть причины";
export function whyLead(amount: string, lines: number): string {
  return `${amount}, ${rowsLabel(lines)}. Слева причины, справа их строки.`;
}
export const WHY_PICK_HINT = "Выберите причину слева — здесь появятся её строки.";

export const TABLE_HEADING = "Где дороже и где ниже";
export const TABLE_GROUP_UNIT = "За единицу: статья на м² объекта, строка на свою единицу";
export const TABLE_GROUP_DIFFERENCE = "Разница по строкам";
export const TABLE_COLUMN = {
  work: "Статья и работа",
  sum: "Сумма КП",
  kp: "КП",
  ours: "Наша цена",
  track: "наша цена → КП",
  diff: "Разница",
  above: "Дороже",
  below: "Ниже",
  none: "Не сравнено",
} as const;
export const TABLE_WHOLE_KP = "Всё КП";
export const TABLE_NONE = "нет";
export const TABLE_PRICE_LOWEST = "самая низкая";
export const TABLE_PRICE_MEDIAN = "медиана";
export function otherUnitsCaption(n: number): string {
  return `${formatNumber(n)} в других ед.`;
}
export function trackText(pct: string): string {
  return `наша цена → КП, ${pct}`;
}
export function forkRange(min: string, max: string): string {
  return `от ${min} до ${max}`;
}
export function contractsRange(count: number, fork: string | null): string {
  return [count > 0 ? contractsCount(count) : null, fork].filter((part) => part !== null).join(", ");
}
export const FLAT_LIST_NOTE = "Все работы одним списком, по столбцу.";


// Несохранённый текст панели строки: вопрос при уходе.
export const UNSAVED_TITLE = "Сохранить изменения в строке?";
export const UNSAVED_SAVE_LABEL = "Сохранить и перейти";
export const UNSAVED_DISCARD_LABEL = "Не сохранять";
export const UNSAVED_STAY_LABEL = "Остаться";
const UNSAVED_FIELD_NAME = { agreed: "«Договорились»", comment: "комментарий" } as const;
export const unsavedFields = (fields: readonly (keyof typeof UNSAVED_FIELD_NAME)[]) =>
  `Не сохранены: ${fields.map((field) => UNSAVED_FIELD_NAME[field]).join(", ")}.`;

// Ошибка отрисовки любого экрана.
export const ROUTE_ERROR_TITLE = "Экран не построен";
export const ROUTE_ERROR_TEXT = "При показе экрана произошла ошибка. Обновите страницу.";
export const ROUTE_ERROR_RELOAD = "Обновить";
