/** Тексты карточки тендера. */
export const BREADCRUMB_TENDERS = "Тендеры";

export const NOT_FOUND_TITLE = "Тендер не найден";
export const NOT_FOUND_TEXT = "Возможно, он удалён.";
export const TO_LIST = "К списку тендеров";
export const LOAD_FAILED_TITLE = "Не удалось загрузить тендер";
export const LOAD_FAILED_TEXT = "Сервер не ответил. Данные на месте, попробуйте ещё раз.";
export const RETRY = "Повторить";
export const LOADING = "Загружаем тендер";

export const workTypeLine = (title: string) => `Вид работ: ${title}`;
export const notesLine = (notes: string) => `Примечание: ${notes}`;
export const CHANGES_EXPORT = "Изменения КП, Excel";
export const CHANGES_EXPORT_PENDING = "Готовлю файл…";
export const CHANGES_EXPORT_NEEDS = "Нужно хотя бы два этапа с КП";
export const NEW_ROUND = "Новый этап";
export const roundAgainstOurs = (stageNo: number) => `Этап ${stageNo} против нашей цены`;
export const TENDER_MENU = "Ещё действия с тендером";
export const EDIT_TENDER = "Изменить предмет, вид работ, примечания…";
export const DELETE_TENDER = "Удалить тендер…";
export const EMPTY_TITLE = "Этапов пока нет";
export const EMPTY_TEXT =
  "Создайте первый этап и загрузите сводную таблицу предложений. Участники и суммы появятся из файла.";
export const CREATE_FIRST_ROUND = "Создать этап 1";

export const WINNER = "Победитель";
export const cheapestOn = (stageNo: number) => `Дешевле всех на этапе ${stageNo}`;
export const VERDICT_LABEL = "Вывод по тендеру";
export const UNDETERMINED_LEAD = "Кто дешевле, не определить:";
export const undeterminedText = (stageNo: number) => `у КП этапа ${stageNo} неизвестна ставка НДС.`;
export const PLACE_UNKNOWN = "место по цене не определить";
export const PLACE_UNKNOWN_WHY = "ставка НДС этого КП неизвестна";
export const nthPrice = (rank: number, count: number, comparable: boolean) =>
  `${rank}-я цена из ${count}${comparable ? " сопоставимых" : ""}`;
export const TO_LOWEST = "к самой низкой";
export const LOWEST_PRICE = "самая низкая цена";
export const ONLY_COMPARABLE = "единственное сопоставимое КП";
export const secondDearer = (parts: string[]) =>
  parts.length > 0 ? `второй дороже на ${parts.join(", ")}` : "второй дороже";
export const BARGAIN = "за торг";
export const sinceStage = (stageNo: number) => `с этапа ${stageNo}`;
export const sinceStageNet = (stageNo: number) => `с этапа ${stageNo}, без НДС`;
export const TO_OUR_CONTRACT = "к нашему договору";
export const classMedian = (contracts: number) => (contracts > 1 ? "медиана класса" : "класса");
export const NET_SUFFIX = "без НДС";
export const NET_IMPOSSIBLE = (stageNo: number) => `без НДС не посчитать, этап ${stageNo}`;
export const grossWord = (rate: string) => `с НДС ${rate} %`;
export const FILE_TOTAL_WORD = "итог файла, ставка НДС неизвестна";
export const TOTAL_UNAVAILABLE = "итог недоступен";
export const contractLine = (number: string) => `Договор № ${number}`;
export const fromDate = (date: string) => `от ${date}`;
export const OPEN_CONTRACT = "Открыть договор";
export const NO_CONTRACT_YET = "Договора пока нет,";
export const awardedOn = (date: string) => `отмечен ${date}`;
export const CREATE_CONTRACT = "Создать договор";
export const WINNER_MENU = "Другие действия с победителем";
export const LINK_CONTRACT = "Привязать существующий договор…";
export const NOT_CONCLUDED = "Договор не заключён…";
export const REMOVE_AWARD = "Снять отметку…";
export const NO_WINNER = "Победитель не отмечен.";
export const NO_WINNER_HINT = "Отметка — в меню строки участника.";
export const historyAwarded = (name: string, active: boolean) =>
  `отмечен ${name}${active ? ", действующая отметка" : ""}`;
export const historyNotConcluded = (name: string, note: string | null) =>
  `договор с ${name} не заключён${note !== null ? `: «${note}»` : ""}`;

export const TABLE_TITLE = "Ход торга";
export const VAT_LABEL = "НДС";
export const VAT_NET = "Без НДС";
export const VAT_GROSS = "С НДС";
export const PARTICIPANT_HEAD = "Участник";
export const participantHeadSub = (gross: boolean) => `в этапах — сумма КП ${gross ? "с НДС" : "без НДС"}`;
export const stageTitle = (stageNo: number) => `Этап ${stageNo}`;
export const SHOW_STAGE_FILE = "Показать файл этапа";
export const stageRate = (rate: string) => `НДС ${rate} %`;
export const GAP_HEAD = "К самой низкой";
export const BARGAIN_HEAD = "За торг";
export const BARGAIN_HEAD_SUB = "от первого КП";
export const OUR_HEAD = "К нашему договору";
export const ACTIONS_HEAD = "Действия";
export const onStage = (stageNo: number) => `этап ${stageNo}`;
export const UNKNOWN_GROUP = "Место по цене не определить: ставка НДС неизвестна";
export const absentGroup = (stageNo: number) => `Нет КП на этапе ${stageNo}`;
export const OUR_ROW = "Наш договор класса";
export const ourRowSub = (contracts: number, area: string) =>
  `${contracts > 1 ? `медиана ${contracts} договоров` : "один договор"} на ${area} м²`;
export const OUR_ROW_FAILED = "не удалось посчитать";
export const OUR_LOADING = "Считаем";
export const BASELINE_ROW = "Расчётная стоимость";
export const BASELINE_ROW_SUB = "из файла этапа";

export const inn = (value: string) => `ИНН ${value}`;
export const WINNER_TAG = "победитель";
export const SELECT_ALL_STAGES = "Отметить все этапы участника для свода";
export const NOT_PARTICIPATED = "Не участвовал в этапе";
export const NO_ESTIMATE = "нет сметы";
export const NO_VAT_BASE = "нет базы НДС";
export const NO_VAT_BASE_TITLE = "Ставка НДС этого КП неизвестна. Открыть разбор КП";
export const OPEN_KP = "Открыть разбор КП";
export const openKpLabel = (name: string, stageNo: number, amount: string) =>
  `${name}, этап ${stageNo}: ${amount}, открыть разбор КП`;
export const takeToSummary = (stageNo: number) => `Взять этап ${stageNo} в свод`;
export const takeToSummaryLabel = (name: string, stageNo: number) => `В свод: ${name}, этап ${stageNo}`;
export const VAT_UNKNOWN = "НДС неизвестен";
export const inFile = (amount: string) => `в файле ${amount} с НДС`;
export const IN_FILE_TITLE = "Сумма статей не сходится с «Итого с НДС» файла";
export const LOWEST = "самая низкая";
export const NOT_COUNTABLE = "не посчитать";
export const SINGLE_OFFER = "одно КП";
export const SAME_PRICE = "та же цена";
export const SAME_NET_PRICE = "та же цена без НДС";
export const NO_PCT_BASE =
  "Процент не считается: сумма, с которой сравниваем, нулевая или отрицательная";
export const NO_PCT_NO_AMOUNT = `${NO_PCT_BASE}, а ставки НДС у этих КП разные`;
export const NO_GROSS_AMOUNT = "Разницу в рублях с НДС не посчитать: ставки НДС у этих КП разные";

export const PICK_HINT = "Отметьте этапы одного участника, чтобы собрать свод";
export const pickedStages = (stages: number[]) =>
  `${stages.length > 1 ? "этапы" : "этап"} ${stages.join(", ")}`;
export const PICK_ONE_MORE = "Отметьте ещё хотя бы один";
export const PICK_CLEAR = "Снять выбор";
export const summaryButton = (count: number) => `Свод по этапам (${count})`;
export const SUMMARY_NEEDS = "Отметьте хотя бы два этапа одного участника";

export const NO_FILE_TAG = "нет файла";
export const UPLOADING_TAG = "загружается";
export const REJECTED_TAG = "файл не принят";

export const stageMenu = (stageNo: number) => `Действия с этапом ${stageNo}`;
export const STAGE_AGAINST_OURS = "Этап против нашей цены";
export const STAGE_UNALLOCATED = "Ручной разнос разделов";
export const STAGE_FILE = "Файл и замечания";
export const STAGE_REPLACE = "Заменить файл…";
export const STAGE_DELETE = "Удалить этап…";
export const FILE_NOT_LOADED = "Файл этапа не загружен";
export const NOTHING_TO_REPLACE = "Файл ещё не загружен";

export const participantMenu = (name: string) => `Действия: ${name}`;
export const offerAgainstOurs = (stageNo: number) => `Разбор КП этапа ${stageNo} против нашей цены`;
export const SUMMARY_ALL = "Свод по всем этапам";
export const SUMMARY_ALL_NEEDS = "Нужны КП хотя бы двух этапов";
export const MARK_WINNER = "Отметить победителем…";
export const DELETE_PARTICIPANT = "Удалить участника…";

export const mixedRatesNote = (rates: string[], gross: boolean, withScheme: boolean) =>
  `Ставки НДС у КП разные: ${rates.join(" и ")} %. Проценты${gross && withScheme ? " и схема" : ""} посчитаны без НДС, чтобы налог не попал в ход цены.${gross ? " Разница в рублях есть только там, где ставки двух КП одинаковы." : ""}`;
export const BY_VOLUME_NOTE =
  "Нулевой цикл: КП сравнивают между собой и по работам, общей «нашей цены» за м² у таких тендеров нет.";
export const NO_CONTRACTS_NOTE = "«Наш договор класса» не показан: в классе нет наших договоров.";
export const NO_AREA_NOTE = "«Наш договор класса» не показан: у объекта нет площади.";
export const OPEN_KP_HINT = "Нажмите на сумму, чтобы открыть разбор КП.";

export const AWARD_TITLE = "Отметить победителем?";
export const AWARD_SUBMIT = "Отметить победителем";
export const CANCEL = "Отмена";
export const awardAmountUnknown = "сумма без НДС неизвестна";
export const awardFileAmount = (amount: string) => `${amount}, ставка НДС неизвестна`;
export const awardPlaceUnknown =
  "Место по цене не определить: ставка НДС этого КП неизвестна. Отметить победителя можно.";
export const awardPlace = (rank: number, count: number) => `Это ${rank}-я цена из ${count}, `;
export const awardPlaceTail = " к самой низкой.";
export const AWARD_LOWEST = "Это самая низкая цена этапа.";
export const awardConsequences = (stageNo: number) => [
  "новый этап добавить будет нельзя;",
  `файл этапа ${stageNo} закрепится;`,
  "отметку можно снять, пока нет договора.",
];

export const LOCK = {
  newRound: "Отмечен победитель. Снимите отметку или запишите, что договор не заключён",
  replaceActive: "По этому файлу выбран победитель",
  replaceClosed: "По этому файлу выбирали победителя. Для переторжки добавьте новый этап",
  history: "В истории тендера есть отметка победителя, она удаляется только вместе с тендером",
  roundSigned: "По этапу отмечен победитель, есть договор",
  roundMarked: "По этапу отмечен победитель: сначала снимите отметку",
  participantSigned: "Это победитель, по нему есть договор",
  participantMarked: "Это победитель: сначала снимите отметку",
  tenderSigned: "По тендеру есть договор",
  awarded: "Победитель уже отмечен",
  notFinal: "Отмечают по КП последнего этапа",
} as const;
