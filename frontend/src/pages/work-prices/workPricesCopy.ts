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
export const SORT_ASC = "По возрастанию";
export const SORT_DESC = "По убыванию";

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
  "Точка — договор; кольцо вокруг неё — в 2–3 раза от медианы, толстое кольцо — в 3 раза и больше. Узкое облако — цены договоров сходятся, широкое — в семье разные работы или не хватает параметра. Отклонения считаются без НДС при любом режиме НДС.";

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

// ---------------------------------------------------------------------------
//  Карточка семьи (макет `page.html`: шапка, плита, облако, вкладки; причины — спека §8.7)
// ---------------------------------------------------------------------------

export const CARD_ERROR_TITLE = "Не удалось получить карточку семьи";
export const CARD_ERROR_FALLBACK = "Карточка не загрузилась. Попробуйте обновить страницу.";
export const FAMILY_NOT_FOUND_TITLE = "Семья не найдена";
export const FAMILY_NOT_FOUND_TEXT = "Такой семьи работ нет в истории цен. Возможно, её удалили или ссылка устарела.";
export const BACK_TO_LIST = "К списку «Цены работ»";
export const CRUMB_ROOT = "Цены работ";
export const FAMILY_EMPTY = "В истории нет строк этой семьи";
export const NO_DATA = "В выбранных условиях договоров нет.";
/** Поиск по строке из списка остался в адресе, а выбранные виды строк по нему не содержат (спека §4.6). */
export const noRowsForQuery = (q: string) => `В выбранных видах нет строк по запросу «${q}».`;
export const CLEAR_QUERY = "Снять поиск";
export const NO_DATA_STRICT = "Данных нет: в выбранных условиях строк нет. Цены другой зоны сюда не подставляются.";

export const FILTER_TYPES = "Вид договора";
export const FILTER_TYPES_ALL = "все";
export const FILTER_TYPES_HINT = "Виды — из справочника «Виды работ». Несколько видов — рядом, медиана у каждого своя";
export const FILTER_TYPE_OFF = "договоров нет";
export const FILTER_TYPE_OFF_HINT = "В истории нет договоров этого вида";
export const FILTER_ZONE = "Зона";
export const FILTER_ZONE_ALL = "все зоны";
export const FILTER_CLASS = "Класс объекта";
export const FILTER_CLASS_ALL = "все классы";
export const FILTER_PERIOD = "Период";
export const FILTER_PERIOD_ALL = "все";
export const FILTER_PERIOD_FROM = "С месяца";
export const FILTER_PERIOD_TO = "По месяц";
export const FILTER_NO_LINES = "нет строк";

export const RECALC_CARD = "Пересчитываем карточку…";

export function pricePerUnit(unit: string | null): string {
  return unit === null ? "₽" : `₽/${unit}`;
}
export function usualLabel(title: string): string {
  return `Обычная цена, ${title.toLowerCase()}`;
}
export function contractsAndContractors(contracts: number, contractors: number): string {
  return `${contracts} ${contractsWord(contracts)}, ${contractors} ${contractorsWord(contractors)}`;
}
export function contractorsWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "подрядчиков" : mod10 === 1 ? "подрядчик" : mod10 >= 2 && mod10 <= 4 ? "подрядчика" : "подрядчиков";
}
export function linesWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "строк" : mod10 === 1 ? "строка" : mod10 >= 2 && mod10 <= 4 ? "строки" : "строк";
}
export function objectsWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "объектах" : mod10 === 1 ? "объекте" : "объектах";
}
export const MIDDLE_HALF = "средняя половина договоров";
export const SPREAD_BIG = "разброс большой: уточните параметры";
export function rangeCaption(contracts: number, lines: number): string {
  return `${contracts} ${contractsWord(contracts)}, ${lines} ${linesWord(lines)} — цены всех строк; обычная цена — от трёх договоров`;
}
export function dominantFlag(contracts: number, total: number, contractor: string): string {
  return `${contracts} из ${total} — ${contractor}`;
}

export const CLOUD_TITLE = "Из чего сложилась цена";
export const CLOUD_HINT = "Точка — как один договор назвал и оценил работу; наведите, чтобы увидеть, нажмите, чтобы найти в составе";
export const CLOUD_BIGGER = "больше строк — крупнее";
export const CLOUD_BAND = "средняя половина договоров";
export const CLOUD_BAND_FACET = "средняя половина договоров по фильтру";
export const CLOUD_DIM = "вне фильтра";
export const CLOUD_MEDIAN = "обычная цена";
export const CLOUD_LABEL = "Состав семьи: контексты в договорах на шкале цены";
export function cloudOverflow(n: number): string {
  return `Ещё ${n} — не поместились: смотрите в составе ниже`;
}
export function cloudFar(rub: string, times: number, above: boolean): string {
  return `${rub} ₽ — в ${times} ${timesWord(times)} ${above ? "выше" : "ниже"} медианы`;
}
export function timesWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "раз" : mod10 >= 2 && mod10 <= 4 ? "раза" : "раз";
}

export const TAB_COMPOSITION = "Состав семьи";
export const TAB_CONTRACTS = "Договоры";
export const TABS_LABEL = "Разделы семьи";
export function variantsAndContexts(variants: number, contexts: number): string {
  return `${variants} ${variantsWord(variants)}, ${contexts} ${contextsWord(contexts)}`;
}
export function variantsWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "вариантов" : mod10 === 1 ? "вариант" : mod10 >= 2 && mod10 <= 4 ? "варианта" : "вариантов";
}
export function contextsWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "контекстов" : mod10 === 1 ? "контекст" : mod10 >= 2 && mod10 <= 4 ? "контекста" : "контекстов";
}
export function contractsTabNote(n: number): string {
  return `${n} ${contractsWord(n)}: кто дороже, кто дешевле`;
}

export const SORT_CONTRACTS = "больше договоров";
export const SORT_CHEAPER = "дешевле";
export const SORT_VARIANTS_LABEL = "Порядок вариантов";
export const FACET_ALL = "все";
export const FACET_NONE = "не уточнено";
export const FACET_CONFLICT = "конфликт";
export const FACET_CONFLICT_HINT = "Значения в разных строках расходятся: в выбор не попадает";
export const SCALE_HEAD_VARIANT = "Вариант";
export const SCALE_HEAD_BASIS = "Основа";
export const VARIANT_BARE = "Без главных параметров";
export const VARIANT_UNSPECIFIED = "Главные параметры не уточнены";
export const GROUP_UNSPECIFIED = "Уточнены не все главные параметры: в смете указана только часть значений или ни одного";
export const VARIANT_RANGE_HINT = "Все строки: от самой дешёвой до самой дорогой";
export const SPREAD_BIG_SHORT = "разброс большой";
export const CONTRACTS_RANGE_HINT = "Цены договоров (медиана строк каждого договора): от самого дешёвого до самого дорогого";
export const RING_STEP_ONE = "в 2–3 раза";
export const RING_STEP_TWO = "в 3 раза и больше";
export const CLOUD_RING_ONE = "в 2–3 раза от обычной";
export const CLOUD_RING_TWO = "в 3 раза и больше";
export const RING_LEGEND = "Кольцо вокруг точки — договор в 2–3 раза от обычной цены; толстое кольцо — в 3 раза и больше";
/** Подсказка точки-выброса: во сколько раз цена договора выше или ниже обычной цены вида. */
export function outlierNote(step: 1 | 2, above: boolean): string {
  return `${step === 1 ? RING_STEP_ONE : RING_STEP_TWO} ${above ? "выше" : "ниже"} обычной цены`;
}
export const FACET_LESS = "свернуть";
export const SINGLES_COLLAPSE = "Свернуть варианты с одним договором";
export function singlesMore(n: number): { before: string; bold: string; after: string } {
  return {
    before: "Ещё ",
    bold: `${n} ${variantsWord(n)}…`,
    after: " — у каждого один договор, цена без сравнения. Показать",
  };
}
export const VARIANTS_EMPTY = "В выбранных условиях строк нет. Снимите фильтр зоны или параметра — цены другой зоны сюда не подставляются.";
export const VANISHED_NOTE = "Контекст изменился, состав обновлён";

export const CTX_HEAD_NAME = "Как названо в смете · раздел";
export const CTX_HEAD_CONTRACT = "Договор";
export const CTX_HEAD_LINES = "Строк";
export const CTX_NO_SECTION = "раздел не указан";
/** Версии частей карточки расходятся и после двух пересогласований (спека §8.3). */
export const POOL_CHANGED = "Данные раздела изменились во время загрузки — обновите страницу.";
export const CTX_LOAD_FAILED = "Контексты не загрузились.";
export const LINES_LOAD_FAILED = "Строки не загрузились.";
export function farNote(times: string, above: boolean): string {
  return `в ${times} раза ${above ? "выше" : "ниже"} медианы`;
}
export const LINE_HEAD_NAME = "Наименование в смете";
export const LINE_HEAD_CONTRACT = "Договор";
export const LINE_HEAD_SECTION = "Раздел сметы";
export const LINE_HEAD_QTY = "Объём";
export function linesSheetHead(n: number): string {
  return `${n} ${linesWord(n)} сметы`;
}

export const CONTRACTS_HEAD_CONTRACT = "Договор";
export const CONTRACTS_HEAD_SHARED = "Общих вариантов";
export const CONTRACTS_AS_OTHERS = "как у других";
export const CONTRACTS_LOAD_FAILED = "Договоры не загрузились.";
export const CONTRACTS_EMPTY = "В выбранных условиях договоров нет.";
export function contractsLead(notNet: boolean, adjusted: boolean, filterNote: string): string {
  return (
    "Дороже или дешевле других договоров того же вида в тех же вариантах работ" +
    (notNet ? ", отклонения без НДС" : "") +
    (adjusted ? ", после приведения" : "") +
    (filterNote === "" ? "" : `. Учтён фильтр состава: ${filterNote}`)
  );
}
export const EARLY_LEAD = "Сравнивать рано, меньше трёх общих вариантов: ";
export const EARLY_NONE = "общих нет";
export function sharedWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "вариантах" : mod10 === 1 ? "варианте" : "вариантах";
}
export function contractTip(who: string, shared: number, percent: string, above: boolean): string {
  return `${who}: в ${shared} общих вариантах цена ${above ? "выше" : "ниже"} медианы других договоров того же вида на ${percent}`;
}

export const EXCLUDED_REASONS: Record<string, string> = {
  price_error: "отмечена ошибка цены",
  lump: "комплект или ставка",
  no_vat_base: "нет базы НДС",
  no_unit: "нет единицы",
  below_min: "цена меньше 1 ₽",
  chapter: "глава сметы",
  no_variant: "контекст без варианта",
  archived: "архивный контекст",
  system: "система",
  no_price: "нет цены",
  no_weight: "нет объёма",
  no_chain: "нет раздела",
};
export function excludedHead(n: number): string {
  return `Не вошли в цены: ${n} ${linesWord(n)}`;
}
export const EXCLUDED_HINT = "Эти строки семьи не участвуют в ценах выше — по причинам:";

export function worksWord(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  return mod100 >= 11 && mod100 <= 14 ? "работ" : mod10 === 1 ? "работу" : mod10 >= 2 && mod10 <= 4 ? "работы" : "работ";
}

// ---- Правка состава (дизайн §6.4, макет page.html) ----
export const MENU_LABEL = "Действия с контекстом";
export const MENU_MOVE = "Перенести в другую семью…";
export const MENU_CREATE = "Перенести в новую семью…";
export const MENU_EXCLUDE = "Исключить из семьи";
export const MENU_EXCLUDE_HINT = "Исключённый контекст уходит в «Без семьи» и выпадает из цен этой семьи";
export const OPEN_IN_FAMILIES = "Открыть в «Семьях и контекстах»";

export const DIALOG_CANCEL = "Отмена";
export const MOVE_TITLE = "Перенести в другую семью";
export const MOVE_CONFIRM = "Перенести";
export const MOVE_FAMILY_LABEL = "Семья";
export const MOVE_PLACEHOLDER = "Выбрать семью";
export const MOVE_SEARCH = "Найти семью…";
export const MOVE_NO_SAME_UNIT = "Нет других действующих семей этой единицы";
export const MOVE_NOT_FOUND = "Ничего не найдено";
export const MOVE_CREATE_LABEL = "Создать семью";
export const MOVE_HINT =
  "У контекста есть вариант, поэтому перенос сначала ждёт разбора значений по схеме новой семьи — так же, как на экране «Семьи и контексты». Назначение ручное: автоматика его не перебьёт.";

export const NEW_TITLE = "Перенести в новую семью";
export const NEW_CONFIRM = "Создать и перенести";
export const NEW_NAME = "Название семьи";
export const NEW_NAME_PLACEHOLDER = "Например: Светопрозрачные перегородки";
export const NEW_UNIT = "Единица";
export const NEW_UNIT_HINT = "Единица новой семьи — единица контекста";
export const NEW_CATEGORY = "Категория";
export const NEW_CATEGORY_PLACEHOLDER = "Выбрать категорию";
export const NEW_DEFINITION = "Определение";
export const NEW_DEFINITION_PLACEHOLDER = "Что входит в семью и чем она отличается от соседних";
export const NEW_HINT =
  "Семья создаётся и сразу становится действующей — одной операцией с переносом: если что-то не получится, не останется ни семьи, ни переноса. У контекста есть вариант, поэтому перенос ждёт: каталог построит схему новой семьи и разберёт значения, до тех пор строки считаются здесь. Пока перенос ждёт, его можно отменить; семья при этом останется.";
export const FAMILY_EXISTS = "Такая семья уже есть: название и единица совпали с действующей семьёй.";
export const FAMILY_EXISTS_MOVE = "Перенести в неё";
export const NEW_INPUT_FALLBACK = "Проверьте название, определение и категорию.";
export const CHANGE_FALLBACK = "Не удалось выполнить правку состава.";

export const EXCLUDE_TITLE = "Исключить контекст из семьи?";
export const EXCLUDE_CONFIRM = "Исключить";
export const EXCLUDE_BODY =
  "Контекст уйдёт в «Без семьи» вместе с вариантом и значениями параметров, его строки выпадут из цен этой семьи.";
export const EXCLUDE_IRREVERSIBLE = "Отменить нельзя.";
export const EXCLUDE_IRREVERSIBLE_TAIL =
  " Вернуть контекст можно только новым переносом в семью — значения параметров тогда будут разобраны заново, и до разбора его строки в ценах не участвуют.";

export const SESSION_TITLE = "Правки состава в этой сессии";
export const SESSION_UNDO = "Отменить перенос";
export const SESSION_NO_UNDO = "вернуть — только новым переносом";
export const SESSION_EXCLUDED = "исключён из семьи, строки ушли в «Без семьи»";
export const sessionMoved = (to: string, created: boolean, pending: boolean): string =>
  created ? `перенесён в новую семью «${to}»` : pending ? `переносится в «${to}»` : `перенесён в «${to}»`;
export const UNDO_REFUSED_APPLIED = "Отменить нельзя: перенос уже применён";
export const UNDO_REFUSED_REPLACED = "Отменить нельзя: перенос заменён другим";

export const ROW_EXCLUDED = "Исключён из семьи";
export const rowMoved = (to: string): string => `Перенесён в «${to}»`;
export const rowPending = (to: string): string =>
  `Переносится в «${to}»: ждёт разбора значений по её схеме. До тех пор строки считаются здесь.`;

export const toastMovePending = (to: string): string =>
  `Перенос в «${to}» поставлен: ждёт разбора значений. До разбора его можно отменить.`;
export const toastMoveApplied = (to: string): string => `Контекст перенесён в «${to}».`;
export const toastCreatedPending = (to: string): string =>
  `Семья «${to}» создана, перенос в неё поставлен: ждёт схемы и разбора значений. До разбора его можно отменить.`;
export const toastCreatedApplied = (to: string): string => `Семья «${to}» создана, контекст перенесён в неё.`;
export const TOAST_EXCLUDED = "Контекст исключён из семьи: его строки ушли в «Без семьи».";
