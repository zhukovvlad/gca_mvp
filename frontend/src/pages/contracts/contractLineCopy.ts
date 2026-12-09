import { formatDate } from "@/lib/format";
import type { ContractLine, ContractLineOrigin, ReturnTo } from "@/types/domain";

/**
 * Тексты страницы «Строка в смете договора» (спека 2026-12-04-contract-estimate-line §5).
 * Формулировки — по макету: неразрывный пробел перед «%», месяц в дательном падеже.
 */

const NBSP = "\u00a0";

export const CRUMB_LINE = "Строка сметы";
export const OPEN_IN_ESTIMATE = "Открыть в смете";
export const ORIGIN_LEAD = "Вы пришли из панели строки КП";
export const BACK_TO_PANEL = "Вернуться к панели";
export const NOTE_SAME_AS_PANEL = "Цены на странице — в том же виде, что в панели.";
export const OWN_ONLY_HINT = "База НДС строки неизвестна — цены только как в файле";

// --- скачивание исходного файла сметы ---
export const DOWNLOAD_ESTIMATE_FILE = "Скачать файл сметы";
// Копия КП победителя хранит файл ЭТАПА тендера целиком (`_create_copy_job`): в нём
// предложения всех участников, а не одно КП — поэтому «файл тендера», а не «файл КП».
export const DOWNLOAD_KP_FILE = "Скачать файл тендера";

export function downloadLabel(fromKp: boolean): string {
  return fromKp ? DOWNLOAD_KP_FILE : DOWNLOAD_ESTIMATE_FILE;
}

export function downloadHint(fromKp: boolean, filename: string): string {
  return fromKp
    ? `Смета договора взята из КП победителя. Файл — весь этап тендера, с предложениями всех участников: ${filename}`
    : `Исходный файл сметы, как его загрузили в договор: ${filename}`;
}

export function contractLineTitle(contractNumber: string): string {
  return `Строка в смете договора ${contractNumber}`;
}

// --- ошибки (спека §3.5) ---
export const ERROR_LINE_GONE_LEAD = "Этой строки нет в смете договора — возможно, смету заменили.";
export const ERROR_LINE_GONE_BACK = "Вернитесь к панели: аналоги пересчитаны";
export const ERROR_KP_LINE_GONE = "Строки КП из ссылки больше нет";
export const OPEN_WITHOUT_PANEL = "Открыть без панели";
export const TO_CONTRACT_CARD = "К карточке договора";
export const ERROR_NOT_FOUND = "Строка не найдена";
export const ERROR_NOT_FOUND_HINT = "Возможно, её или договор удалили.";
export const ERROR_LOAD_FAILED = "Не удалось загрузить строку";
export const TO_CONTRACTS_LIST = "К списку договоров";

const MONTHS_DATIVE = [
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

/** `2025-08` → «августу 2025»; неразбираемое отдаётся как есть. */
export function monthDative(month: string): string {
  const parsed = /^(\d{4})-(\d{2})$/.exec(month);
  if (!parsed) return month;
  const name = MONTHS_DATIVE[Number(parsed[2]) - 1];
  return name === undefined ? month : `${name} ${parsed[1]}`;
}

/** Ставка без хвостовых нулей: «22.00» → «22 %», «16.50» → «16,5 %». Строка, не `Number`. */
export function rateText(rate: string): string {
  const parsed = /^(-?\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (!parsed) return `${rate}${NBSP}%`;
  const fraction = (parsed[2] ?? "").replace(/0+$/, "");
  return `${parsed[1]}${fraction === "" ? "" : `,${fraction}`}${NBSP}%`;
}

function adjustedTail(
  inflation: ContractLine["inflation"],
  seriesName: string | undefined
): string {
  if (inflation === null) return "без приведения";
  return `приведены к ${monthDative(inflation.target_month)} по ряду «${seriesName ?? inflation.series_name}»`;
}

/**
 * Подпись цен над таблицей (спека §3.3, §5): одна строка. Отказ приведения пишется в неё
 * же — «Цены без приведения: {причина}»; режим НДС при этом читается по переключателям.
 * `isKpRate` — действующая ставка показа равна ставке КП (пометка «ставка КП»).
 */
export function pricesCaption(
  prices: ContractLine["prices"],
  inflation: ContractLine["inflation"],
  refusal: ContractLine["inflation_refusal"],
  seriesName: string | undefined,
  isKpRate: boolean
): string {
  if (refusal !== null) return `Цены без приведения: ${refusal.detail}`;
  const tail = adjustedTail(inflation, seriesName);
  if (prices.vat_mode === "net") return `Цены без НДС, ${tail}`;
  if (prices.vat_mode === "single") {
    const rate = prices.single_rate === null ? "" : ` ${rateText(prices.single_rate)}`;
    return `Цены с НДС${rate}${isKpRate ? " (ставка КП)" : ""}, ${tail}`;
  }
  // own: цены файла
  if (prices.base_rate === null) return `Цены как в файле договора, ${tail}`;
  if (inflation === null) {
    return `Цены как в файле договора: с НДС ${rateText(prices.base_rate)}, ${tail}`;
  }
  return `Цены с НДС ${rateText(prices.base_rate)} (ставка файла), ${tail}`;
}

/** Положение панели, с которым пришли на страницу (`panel_*` адреса); `null` — не известно. */
export interface PanelPosition {
  vat: "own" | "single" | "net" | null;
  /** Единая ставка адреса панели (хранится независимо от режима). */
  rate: string | null;
  /** Выбранный ряд панели (и в «Номинале»). */
  series: number | null;
  /** Ряд при «Привести»; `null` — «Номинал». */
  inflation: number | null;
}

/**
 * «Вернуться к панели» — одна функция для полосы и для ошибки `line_not_found` (спека §3.4, §3.5, tender-controls
 * §3.5): `line` всегда, остальное — ключи положения экрана тендера (`vat_mode`, `single_rate`, `series`,
 * `inflation=adjust`) из `panel_*`, каждый только если он известен. Ставка едет в любом режиме: «Единая 20 % →
 * Без НДС → … → Единая» должна вернуть 20 %, а не предвыбор.
 */
export function panelHref(returnTo: ReturnTo, panel: PanelPosition): string {
  const query = [`line=${returnTo.kp_line_id}`];
  if (panel.vat !== null) query.push(`vat_mode=${panel.vat}`);
  if (panel.rate !== null) query.push(`single_rate=${panel.rate}`);
  if (panel.series !== null) query.push(`series=${panel.series}`);
  if (panel.inflation !== null) query.push("inflation=adjust");
  return `/tenders/${returnTo.tender_id}/rounds/${returnTo.round_id}/our-price/offers/${returnTo.offer_id}?${query.join("&")}`;
}

/**
 * «В панели цены: …» — положение панели, когда страница открыта в другом. `panelSeries` —
 * название ряда панели, `null` — «Номинал».
 */
export function panelNote(
  panelVat: PanelPosition["vat"],
  origin: ContractLineOrigin,
  panelSeries: string | null,
  panelRate: string | null = null
): string {
  const vat =
    panelVat === "own"
      ? `с НДС ${origin.kp_rate === null ? "" : `${rateText(origin.kp_rate)} `}по ставке КП`
      : panelVat === "single"
        ? `с НДС ${panelRate === null ? "" : `${rateText(panelRate)} `}по единой ставке`
        : "без НДС";
  const inflation =
    panelSeries === null
      ? "без приведения"
      : origin.target_month === null
        ? `приведены по ряду «${panelSeries}»`
        : `приведены к ${monthDative(origin.target_month)} по ряду «${panelSeries}»`;
  return `В панели цены: ${vat}, ${inflation}.`;
}

/** Пометка в плашке договора у сметы, после которой загружена другая (спека §5). */
export function notLatestNote(latest: { amendment_no: number | null; loaded_on: string | null }): string {
  const what = latest.amendment_no === null ? "основная смета" : `смета ДС № ${latest.amendment_no}`;
  return `Смета не последняя: после неё загружена ${what} от ${formatDate(latest.loaded_on)}; панель теперь берёт аналоги из неё`;
}
