/** Все тексты «Ведомостей»: правила сервер отдаёт кодом, слова — здесь (по макету). */
import { pluralRu } from "@/pages/families/labels";
import { apiErrorCode, apiErrorContext, apiErrorDetail, apiErrorStatus } from "@/services/queries";
import type {
  FindingKind,
  SheetColumn,
  SheetEntry,
  SheetFindingGroup,
  SheetListItem,
  SheetSkipReason,
  SheetWordGroup,
} from "@/types/sheets";

export const KIND_PLURAL: Record<FindingKind, string> = { question: "Вопросы", typo: "Опечатки", article: "Статьи" };
export const KIND_ONE: Record<FindingKind, string> = { question: "вопрос", typo: "опечатка", article: "статья" };
export const KIND_TITLE: Record<FindingKind, string> = { question: "Вопрос", typo: "Опечатка", article: "Статья" };

export const COLUMN_LABEL: Record<SheetColumn, string> = {
  number: "Номер раздела",
  article: "Статья",
  title: "Наименование",
  comment: "Комментарий",
  unit: "Единица",
  quantity: "Количество",
  offered_quantity: "Предлагаемое количество",
};

export const FORMULA_NOTE = "в ячейке расчёт, исправьте в Excel";

const RULES: Record<string, { headline: string; why: string }> = {
  quantity_one: {
    headline: "Объём 1 без пояснения",
    why: "Непонятно, настоящий это объём или заглушка: участники посчитают по-разному.",
  },
  quantity_zero: {
    headline: "Количество 0 без пояснения",
    why: "Один участник поставит цену, другой пропустит строку. Если работа исключена, напишите это в комментарии.",
  },
  month_one: {
    headline: "Срок 1 месяц",
    why: "Другие помесячные строки ведомости на другой срок. Участники поставят каждый свой, и суммы нельзя будет сравнить.",
  },
  quantity_in_title: {
    headline: "Объём остался в наименовании",
    why: "Площадь в названии не совпадает с количеством.",
  },
  number_repeat: {
    headline: "Номер раздела повторяется",
    why: "Участники не поймут, о каком из разделов идёт речь.",
  },
  same_neighbours: { headline: "Две одинаковые строки", why: "Возможно, вторая лишняя." },
  section_unit: {
    headline: "Единица раздела не совпадает со строками",
    why: "Ни одна строка раздела не считается в этой единице.",
  },
  area_differs: {
    headline: "Площадь расходится с объектом",
    why: "В тексте названа другая общая площадь, чем на карточке объекта.",
  },
};

const NO_ARTICLE =
  "Графа «Статья» пустая. Статьи с таким же названием в классификаторе нет, выберите её вручную.";

/** Заголовок замечания: у правил программы — суть, у остальных — название строки. */
export function headline(group: SheetFindingGroup): string {
  return RULES[group.rule]?.headline ?? group.title;
}

export function explanation(group: SheetFindingGroup): string | null {
  if (group.rule === "article_missing") return group.replacement === null ? NO_ARTICLE : null;
  const why = RULES[group.rule]?.why ?? group.why;
  // Модель иногда называет причиной сам вид замечания — он уже стоит над заголовком.
  return why?.trim().toLowerCase() === KIND_ONE[group.kind] ? null : why;
}

/** Есть ли у правила свой заголовок: тогда название строки показывается отдельно. */
export const hasOwnHeadline = (group: SheetFindingGroup): boolean => group.rule in RULES;

/** Подпись поля своего ответа. */
export function answerLabel(group: SheetFindingGroup, unit: string | null): string {
  if (group.rule === "month_one") return "Срок, мес";
  if (group.column === "quantity") return unit ? `Количество, ${unit}` : "Количество";
  if (group.column === "title") return "Наименование целиком";
  return COLUMN_LABEL[group.column];
}

export const findingsWord = (n: number) => pluralRu(n, "замечание", "замечания", "замечаний");
export const questionsWord = (n: number) => pluralRu(n, "вопрос", "вопроса", "вопросов");
export const rowsWord = (n: number) => pluralRu(n, "строка", "строки", "строк");
export const workRowsText = (n: number) => `${n} ${pluralRu(n, "строка", "строки", "строк")} работ`;
export const sectionsText = (n: number) =>
  n === 0 ? "без разделов" : `${n} ${pluralRu(n, "раздел", "раздела", "разделов")}`;

/** «25 000,5» из десятичной строки: разряды пробелом, хвостовые нули срезаны. */
export function formatNumber(value: string): string {
  const [whole, fraction = ""] = value.split(".");
  const tail = fraction.replace(/0+$/, "");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, " ") + (tail ? `,${tail}` : "");
}

export const formatArea = (value: string) => `${formatNumber(value)} м²`;

export function formatStamp(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const BILLION = 1e9;
const MILLION = 1e6;

/** «3,6–5,4 млрд ₽». Только показ: вилку считает сервер. */
export function formatRange(low: string, high: string): string {
  const billions = Number(high) >= BILLION;
  const unit = billions ? BILLION : MILLION;
  const show = (v: string) =>
    (Number(v) / unit).toLocaleString("ru-RU", {
      minimumFractionDigits: billions ? 1 : 0,
      maximumFractionDigits: billions ? 1 : 0,
    });
  return `${show(low)}–${show(high)} ${billions ? "млрд" : "млн"} ₽`;
}

export function estimateText(estimate: SheetListItem["estimate"]): { range: string; note: string } | null {
  if (!estimate.low || !estimate.high) return null;
  return {
    range: formatRange(estimate.low.shown, estimate.high.shown),
    note: estimate.is_full
      ? "Работы по ведомости"
      : `по ${estimate.counted} ${pluralRu(estimate.counted, "статье", "статьям", "статьям")} из ${estimate.total}`,
  };
}

/** Почему файл не принят — своя фраза на каждый код. */
export function uploadErrorText(error: unknown): string {
  switch (apiErrorCode(error)) {
    case "not_xlsx":
      return "Файл не читается как книга Excel (.xlsx). Сохраните его в этом формате и загрузите снова.";
    case "too_large":
      return "Слишком большой лист: не больше 20 000 строк.";
    case "column_missing": {
      const column = apiErrorContext<{ column: string }>(error)?.column;
      return `Файл не подошёл: нет графы «${column}». Проверьте шапку ведомости и загрузите файл снова.`;
    }
    case "area_invalid":
      return "Площадь — число больше нуля. Укажите объект или площадь, но не вместе.";
    case "object_not_found":
      return "Выбранного объекта больше нет. Выберите другой.";
    case "sheet_changed":
      return "Файл ведомости уже заменили. Проверка перечитана — загрузите файл ещё раз.";
    case "sheet_choice":
      return "Подходящих листов несколько — выберите один.";
  }
  if (apiErrorStatus(error) === 413) return "Файл слишком большой.";
  return apiErrorDetail(error) ?? "Не удалось загрузить файл. Попробуйте ещё раз.";
}

/** Листы на выбор из отказа `sheet_choice`; другой отказ — `null`. */
export function sheetChoices(error: unknown): string[] | null {
  if (apiErrorCode(error) !== "sheet_choice") return null;
  return apiErrorContext<{ sheets: string[] }>(error)?.sheets ?? null;
}

export const partsText = (n: number) => `${n} ${pluralRu(n, "часть", "части", "частей")}`;
export const waitVerb = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "ждёт" : "ждут");

/** «0,33 $» из десятичной строки. */
export const usdText = (value: string) =>
  `${Number(value).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

/** «, около 0,06 $» на кнопке; цены нет — ничего. */
export const priceSuffix = (value: string | null) => (value === null ? "" : `, около ${usdText(value)}`);

const MARK_LABEL: Record<string, string> = {
  email: "почта",
  link: "ссылка",
  phone: "телефон",
  inn: "ИНН или КПП",
  ogrn: "ОГРН",
  account: "номер счёта",
  address: "адрес",
  organization: "организация",
  money: "сумма в рублях",
  tender_number: "номер тендера",
};

export const marksText = (codes: string[]) => codes.map((c) => MARK_LABEL[c] ?? "реквизиты").join(", ");

const ENTRY_LABEL: Record<string, string> = {
  object: "объект",
  contractor: "подрядчика",
  contract: "номер договора",
  tender: "номер тендера",
};

export const entryText = (entry: SheetEntry) => `похоже на ${ENTRY_LABEL[entry.kind] ?? "запись базы"} «${entry.text}»`;

/** Откуда взята замена: по метке, которой заменили. */
/** Без названий имя компании ушло бы в тексте, и сервер не отправляет ничего. */
export const NO_CUSTOMER_NAMES =
  "Отправка закрыта: в настройках приложения не заданы названия заказчика. Их вносит администратор.";

export const MASK_SOURCE: Record<string, string> = {
  "[объект]": "название объекта",
  "[адрес]": "адрес объекта",
  "[заказчик]": "компания заказчика",
};

export const SKIP_REASON: Record<SheetSkipReason, string> = {
  no_area: "нет общей площади",
  no_vat_base: "нет базы НДС",
  no_date: "нет даты допсоглашения",
  no_index: "нет индекса инфляции",
  no_estimate: "нет сметы",
};

/** «нет индекса инфляции за 2026 и 2027 годы». */
export function missingIndexText(years: number[]): string {
  const listed = years.length > 1 ? `${years.slice(0, -1).join(", ")} и ${years.at(-1)}` : String(years[0]);
  return `${SKIP_REASON.no_index} за ${listed} ${years.length > 1 ? "годы" : "год"}`;
}

export const NO_ESTIMATE_REASON: Record<"no_work_type" | "no_series", string> = {
  no_work_type: "Не заведён вид работ «Генеральный подряд», сравнить не с чем.",
  no_series: "Нет ряда инфляции: цены договоров не к чему привести.",
};

const MONTHS_DATIVE =
  "январю февралю марту апрелю маю июню июлю августу сентябрю октябрю ноябрю декабрю".split(" ");

/** «декабрю 2026» из «2026-12». */
export function monthDative(month: string): string {
  const [year, number] = month.split("-");
  return `${MONTHS_DATIVE[Number(number) - 1]} ${year}`;
}

const fixed = (value: number, digits: number) =>
  value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Показ готовой суммы в тысячах, миллионах или миллиардах. Складывать здесь нечего. */
export const thousands = (value: string, digits = 1) => fixed(Number(value) / 1e3, digits);
export const millions = (value: string) => fixed(Number(value) / 1e6, 0);
export const moneyText = (value: string) =>
  Number(value) >= BILLION ? `${fixed(Number(value) / BILLION, 1)} млрд ₽` : `${millions(value)} млн ₽`;

/** «+29 %», «−36 %»; у самого предела — с десятыми, чтобы не печатать сам предел. */
export function errorText(error: string, limit: string): string {
  const percent = Math.abs(Number(error)) * 100;
  const atLimit = Math.abs(Number(error)) > Number(limit) && Math.round(percent) <= Number(limit) * 100;
  return `${Number(error) < 0 ? "−" : "+"}${fixed(percent, atLimit ? 1 : 0)} %`;
}

// --- Незнакомые слова ---

export const WORDS_INTRO =
  "Слова с большой буквы и латиницей, которых нет в других наших ведомостях. Просмотрите их подряд и нажмите на то, что похоже на имя: откроются его строки. Цифра у слова — сколько строк.";

export const WORD_GROUP: Record<SheetWordGroup, { title: string; hint?: string }> = {
  name: {
    title: "Похожи на имена и места",
    hint: "Имена, фамилии, города, слова на «-ский». Чаще это сорта и марки, но начните отсюда.",
  },
  other: { title: "Остальные русские слова" },
  latin: { title: "Латиницей" },
  plain: { title: "Обычные слова в начале фразы" },
};

export const PLAIN_INVITE = "Просмотрите и их: среди них может быть фамилия.";
export const PICK_WORD = "Раскройте группу или выберите слово";
export const NO_WORDS = "Незнакомых слов не осталось. Проверьте вкладку «Весь текст».";

export const skipRowsText = (n: number) => (n > 1 ? `Не отправлять строки (${n})` : "Не отправлять строку");
export const allRowsText = (n: number) => `Показать все строки (${n})`;
