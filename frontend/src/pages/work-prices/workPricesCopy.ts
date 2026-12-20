/** Тексты раздела «Цены работ»: списка семей — по макету `2026-12-19-work-prices/page.html`. */
export const PAGE_TITLE = "Цены работ";
export const PAGE_SUBTITLE = "Сколько мы платим за работу по своим договорам — и из чего складывается эта цена";

export const RECALC_LABEL = "Пересчитываем цены…";
export const LIST_ERROR_TITLE = "Не удалось получить цены работ";
export const LIST_ERROR_FALLBACK = "Список семей не загрузился. Попробуйте обновить страницу.";
export const CAPTION_UNAVAILABLE_VAT = "Цены не показаны";
export const CAPTION_UNAVAILABLE_INFLATION = "причина — в сообщении ниже";
export const CAPTION_NO_INFLATION = "без приведения";

export const SEARCH_PLACEHOLDER = "Работа или наименование из сметы: «газобетон 100», «геотекстиль»…";
export const SEARCH_LABEL = "Поиск по семьям и наименованиям строк смет";
export const CATEGORY_LABEL = "Категория";
export const CATEGORY_ALL = "Все";
export const UNIT_LABEL = "Единица";
export const UNIT_ALL = "любая ед.";
export const SORT_LABEL = "Порядок";
export const SORT_LINES = "больше строк";
export const SORT_SPREAD = "больше разброс";

export const KPI_FAMILIES = "Семей с обычной ценой";
export const KPI_FAMILIES_NOTE =
  "Обычная цена — у вида договора с тремя договорами и больше; у остальных видна вилка строк";
export const KPI_LINES = "Строк смет под обычной ценой";
export const KPI_CONTRACTS = "Договоров в истории";
export const NO_PERCENT = "—";

export const COL_FAMILY = "Семья работ";
export const COL_UNIT = "Ед.";
export const COL_CONTRACTS = "Договоров";
export const COL_LINES = "Строк";
export const COL_PRICE = "Обычная цена, ₽";
export const COL_AROUND = "Договоры вокруг медианы";
export const COL_AROUND_SCALE = "⅓× … 3×";
export const COL_PERIOD = "Период цен";

export const NO_MEDIAN_EACH = "медианы нет: меньше трёх договоров у каждого вида";
export const RANGE_HINT = "Меньше трёх договоров: от самой дешёвой до самой дорогой строки";
export const NO_PERIOD = "—";
export const NO_UNIT = "—";
export const EMPTY_LIST = "Ничего не нашлось. Попробуйте часть слова: «газобет», «гидроиз».";
export const SHOW_MORE = "Показать ещё";
export const LIST_FOOT_LEGEND =
  "Точка — договор; рыжая — в два раза и больше от медианы. Узкое облако — цены договоров сходятся, широкое — в семье разные работы или не хватает параметра. Отклонения считаются без НДС при любом режиме НДС.";

export const MATCH_LINE_PREFIX = "в строке сметы: ";

export function familiesCount(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  const word = mod100 >= 11 && mod100 <= 14 ? "семей" : mod10 === 1 ? "семья" : mod10 >= 2 && mod10 <= 4 ? "семьи" : "семей";
  return `${n} ${word}`;
}

export function shownOf(shown: number, total: number): string {
  return `Показаны первые ${shown} из ${total}.`;
}

export function contractsWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "договоров" : mod10 === 1 ? "договор" : mod10 >= 2 && mod10 <= 4 ? "договора" : "договоров";
}

/** Подсказка метки вида: «Генподряд: 5 договоров». */
export function typeSwatchTitle(title: string, contracts: number): string {
  return `${title}: ${contracts} ${contractsWord(contracts)}`;
}

/** Третья плитка: кто держит большинство договоров и как договоры делятся по видам. */
export function dominantNote(contractor: string, contracts: number): string {
  return `${contracts} из них — ${contractor}. Пока «обычная цена» во многом его цена`;
}
export function byTypesNote(parts: { title: string; contracts: number }[]): string {
  return `По видам: ${parts.map((p) => `${p.contracts} — ${p.title.toLowerCase()}`).join(", ")}`;
}
export function singleTypeNote(title: string): string {
  return `Все договоры — ${title.toLowerCase()}, других видов ещё нет`;
}
