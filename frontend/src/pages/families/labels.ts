import { formatConfidence, formatDate } from "@/lib/format";
import type {
  SectionChainFilter,
  SectionChainRow,
  SectionZone,
  BatchSource,
  BuildWait,
  ComparabilityReason,
  ContextValueSource,
  DecisionSource,
  FamilyChangeKind,
  FamilySource,
  FamilyVariantStatus,
  LinkInactiveReason,
  LinkInvalidReason,
  LinkKind,
  JournalKind,
  JournalDoubt,
  JournalFamilyLock,
  JournalLockedBy,
  JournalState,
  NameRole,
  ParameterOrigin,
  ParameterRole,
  ParameterValueKind,
  SchemaValueOrigin,
  SemanticKind,
  SemanticState,
  SuggestionBand,
  VariantState,
  WorkFamily,
  WorkFamilyStatus,
} from "@/types/domain";

/**
 * Словарь подписей экрана «Семьи и контексты» (спека
 * `2026-09-25-families-screen-design.md` §2.2). Коды полей не печатаются
 * нигде на экране, кроме подсказки журнала (спека §2.2, Global Constraints
 * ветки) — эта таблица единственное место, где код превращается в текст, и
 * тесты читают именно её, а не компонент.
 *
 * Каждый `Record<T, string>` объявлен по типу из `types/domain.ts`: забытое
 * значение не компилируется (`tsc` требует все ключи), и та же дисциплина
 * действует у `EVENT_LABEL` ниже — только там закрытый список не в
 * `domain.ts`, а в `backend/models.py::SEMANTIC_EVENT_TYPES`, и сверяет его
 * `backend/tests/unit/test_event_labels_sync.py`.
 */

export const NAME_ROLE_LABEL: Record<NameRole, string> = {
  WORK: "работу",
  LOCATION_ONLY: "место",
  GENERIC_WORK: "род изделия без состава",
};

export const SEMANTIC_KIND_LABEL: Record<SemanticKind, string> = {
  WORK: "работа",
  SYSTEM: "система",
  UNKNOWN: "не определён",
};

export const SEMANTIC_STATE_LABEL: Record<SemanticState, string> = {
  SUGGESTED: "предложен правилом",
  CONFIRMED: "подтверждён",
  NOT_APPLICABLE: "не применяется",
};

/** `*_source` — общий словарь `rule`/`manual` для видов и ролей имени. */
export const DECISION_SOURCE_LABEL: Record<DecisionSource, string> = {
  rule: "правило",
  manual: "оператор",
};

export const FAMILY_SOURCE_LABEL: Record<FamilySource, string> = {
  manual: "оператор",
  suggestion: "из предложения",
  auto_suggestion: "принято автоматически",
};

/**
 * Источник значения параметра у варианта контекста (`context_parameter_values.source`).
 * `none` и `path_conflict` значения не несут — экран печатает «не уточнено», а `path_conflict`
 * дополнительно называет причину.
 */
export const VARIANT_VALUE_SOURCE_LABEL: Record<ContextValueSource, string> = {
  name: "по наименованию",
  path: "по разделам",
  manual: "вручную",
  path_conflict: "разделы расходятся",
  none: "не уточнено",
  off_list: "не из списка",
};

/** Пометки строки значения карточки контекста (спека 3в §2.11). */
export const VALUE_REFRESHING_LABEL = "уточняется";
export function valueOffListLabel(text: string): string {
  return `не из списка: «${text}»`;
}

/** Фильтр очереди контекстов по наличию варианта. */
export const VARIANT_STATE_LABEL: Record<VariantState, string> = {
  with: "С вариантом",
  without: "Без варианта",
};

/** Исход смены семьи контексту, `family_id = null` у `assigned` значит снятие семьи. */
export const FAMILY_CHANGE_OUTCOME_LABEL: Record<FamilyChangeKind, string> = {
  assigned: "Семья назначена.",
  pending: "Семья будет назначена после значений по схеме новой семьи.",
  unchanged: "Семья та же.",
};

export const FAMILY_REMOVED_LABEL = "Семья снята.";

/**
 * Отказы действий над контекстом и строкой каталога (`services/work_families.py`,
 * `services/family_change.py`, `services/review.py`): код ответа превращается в подпись, сам код
 * и текст сервера на экран не выходят. Неизвестный код — общая подпись.
 */
export const CONTEXT_REFUSAL_LABEL: Record<string, string> = {
  context_not_found: "Контекст не найден: обновите экран.",
  context_archived: "Контекст в архиве: менять его нельзя.",
  context_not_applicable: "Вид неприменим: контекст не работа.",
  family_not_found: "Семья не найдена: обновите экран.",
  family_not_active: "Семья не активна: назначать можно только активную семью.",
  unit_mismatch: "Единица семьи не совпадает с единицей контекста.",
  family_lock_mismatch: "Состояние изменилось, пока шло действие. Обновите экран и повторите.",
  position_not_found: "Строка каталога не найдена: обновите экран.",
  position_not_position: "Строка уже не ждёт решения: обновите экран.",
  position_has_standards: "У строки есть нормативы: пометить её нельзя, пока они действуют.",
  invalid_kind: "Такую пометку поставить нельзя.",
};

export function contextRefusalLabel(code: string | undefined): string {
  return (code !== undefined && CONTEXT_REFUSAL_LABEL[code]) || SCHEMA_REFUSAL_FALLBACK;
}

/**
 * Вид строки каталога, размеченный в Review (`catalog_positions.kind`), для подписи
 * «Размечено в Review как …». Строка «позиция» неприменимости не даёт — подписи ей нет.
 */
export const CATALOG_REVIEW_KIND_LABEL: Record<string, string> = {
  HEADER: "заголовок",
  LOT_HEADER: "заголовок лота",
  TRASH: "мусор",
};

/**
 * Тексты отказов открытия семей, категорий и «Вернуть в разбор» (спека 3б §2.12) —
 * дословно, с `{name}`, `{unit}`, `{count}`, `{limit}` на месте «…», «N», «M».
 * Код на экран не выходит: подпись берётся отсюда; когда у экрана нет значения для подстановки,
 * вместо неё печатается текст сервера (в нём то же предложение с именем) —
 * см. {@link discoveryRefusalLabel}.
 */
export const DISCOVERY_REFUSAL_TEMPLATE: Record<string, string> = {
  discovery_in_progress:
    "Открытие семей для единицы «{unit}» уже идёт — дождитесь результата или разберите задержанное.",
  discovery_unit_busy:
    "В единице «{unit}» идёт перезапрос: {count} заданий предложений ещё не выполнены. Откройте семьи, когда он закончится, — иначе черновики устареют до прихода.",
  discovery_nothing_to_do:
    "В единице «{unit}» нет строк без семьи и семей без категории — открывать нечего.",
  discovery_too_many_names:
    "В единице «{unit}» {count} различных наименований без семьи — больше предела {limit} одного открытия.",
  discovery_input_unchanged:
    "С прошлого открытия единицы «{unit}» ничего не изменилось — его черновики и есть ответ. Правьте, сливайте или отбрасывайте их.",
  discovery_run_superseded: "Эти черновики устарели: единица открыта заново. Обновите экран.",
  draft_not_open:
    "Черновик «{name}» уже активирован, слит, отброшен или устарел. Слитый и отброшенный можно вернуть.",
  draft_not_restorable:
    "Черновик «{name}» вернуть нельзя: он уже стал семьёй (её архивируют на вкладке «Семьи») или единица открыта заново.",
  category_not_found: "Категории «{name}» больше нет — её удалили. Выберите другую.",
  family_not_active: "Семья «{name}» больше не активна — слить с ней черновик нельзя.",
  draft_without_category: "У черновика «{name}» не выбрана категория.",
  context_not_in_group: "Строка не входит в группу «Не работа» этого открытия.",
  category_not_proposed:
    "Семье «{name}» категорию в этом открытии не предлагали — смените её на карточке семьи.",
  duplicate_active_family:
    "Активная семья «{name}» в единице «{unit}» уже есть — переименуйте черновик или слейте его с ней.",
  activate_without_category: "Сначала выберите категорию семьи.",
  clear_category_active: "У активной семьи категорию можно сменить, но не снять.",
  category_in_use: "Категорию «{name}» носят {count} семей — удалить можно только пустую.",
  category_blank_title: "У категории должно быть имя — по определению модель выбирает категорию.",
  category_blank_definition:
    "У категории должно быть определение — по определению модель выбирает категорию.",
  category_duplicate: "Категория «{name}» уже есть.",
  draft_blank_title: "У черновика должно быть имя.",
  draft_blank_definition: "У черновика должно быть определение.",
  context_not_reopenable_state: "Контекст не отмечен «не работа» — возвращать нечего.",
  context_not_applicable_by_position:
    "Строка каталога размечена в Review как «{name}» — её вид решается там.",
};

/**
 * Подпись отказа из {@link DISCOVERY_REFUSAL_TEMPLATE}: `{…}` подставляются из значений
 * экрана; нет значения — текст сервера (в нём то же предложение с именем), нет и его — шаблон
 * с «…» на месте пропущенного. Код вне таблицы — общая подпись.
 */
export function discoveryRefusalLabel(
  code: string | undefined,
  values: Record<string, string | number | null | undefined> = {},
  serverMessage?: string
): string {
  const template = code === undefined ? undefined : DISCOVERY_REFUSAL_TEMPLATE[code];
  if (template === undefined) return SCHEMA_REFUSAL_FALLBACK;
  const placeholders = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  const missing = placeholders.some((key) => values[key] === undefined || values[key] === null);
  if (missing && serverMessage) return serverMessage;
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? "…"));
}

/**
 * Предупреждение окна правки, архивирования и слияния семьи, когда в её единице идёт
 * перезапрос: список семей входит в тело каждого запроса предложения, и изменение
 * отменит ещё не выполненные задания, а полученные, но не разобранные предложения скроются.
 */
export function rerunResetWarningLabel(unit: string, count: number): string {
  return `В единице «${unit}» идёт перезапрос: ${count} заданий предложений ещё не выполнены. Это изменение отменит их, а уже полученные, но не разобранные предложения скроются — единицу придётся перезапросить заново.`;
}

/** Проверка перезапроса целевой единицы не удалась — сохранение может сбросить его. */
export function unitCheckFailedLabel(unit: string): string {
  return `Не удалось проверить, идёт ли перезапрос в единице «${unit}». Сохранение может сбросить её перезапрос.`;
}

/** То же при смене единицы, когда перезапрос идёт в обеих: прежней и новой. */
export function rerunResetWarningBothLabel(
  from: { unit: string; count: number },
  to: { unit: string; count: number }
): string {
  return `В единицах «${from.unit}» и «${to.unit}» идёт перезапрос: ${from.count} и ${to.count} заданий предложений ещё не выполнены. Это изменение отменит их, а уже полученные, но не разобранные предложения скроются — обе единицы придётся перезапросить заново.`;
}

/**
 * Статус семьи (`WorkFamily.status`, сверка с макетом 27.09.2026, спека §2.8):
 * печатается словом, код `draft`/`active`/`archived` на экран не выходит —
 * тот же список подписей, что несёт цветной `Badge` строки/панели
 * (`FamiliesTab.tsx`) и фильтр статуса.
 */
export const FAMILY_STATUS_LABEL: Record<WorkFamilyStatus, string> = {
  draft: "черновик",
  active: "активна",
  archived: "в архиве",
};

/** Происхождение значения параметра схемы (`family_parameter_values.origin`). */
export const SCHEMA_VALUE_ORIGIN_LABEL: Record<SchemaValueOrigin, string> = {
  schema: "из схемы",
  extension: "добавлено при разборе",
  manual: "вручную",
};

/** Статус варианта семьи (`work_variants.status`): печатается словом, не кодом. */
export const VARIANT_STATUS_LABEL: Record<FamilyVariantStatus, string> = {
  active: "активен",
  archived: "в архиве",
};

/** Значение параметра, которого у варианта нет (значение «не уточнено»). */
export const VARIANT_VALUE_UNSPECIFIED = "не уточнено";

/** Пометка блока схемы, пока идут задания значений: счётчики таблицы вариантов ещё меняются. */
export function valuesRecountLabel(live: number): string {
  return `значения пересчитываются: ${live}`;
}

const SCHEMA_REFUSAL_FALLBACK = "Не удалось выполнить действие. Обновите экран и повторите.";

/**
 * Отказы схемы, вариантов и пересборки (`services/work_variants.py`,
 * `routers/semantic.py`): код ответа превращается в подпись, сам код и текст
 * сервера на экран не выходят. Неизвестный код — общая подпись.
 */
export const SCHEMA_REFUSAL_LABEL: Record<string, string> = {
  schema_parameter_renamed:
    "Параметр нельзя переименовать по смыслу: это новый параметр. Допустима только правка написания.",
  schema_value_removed: "Значение нельзя удалить — только слить с другим.",
  schema_blank: "Имя параметра и его значения не должны быть пустыми.",
  schema_bad_ordinals: "Параметра с таким номером среди действующих нет: обновите экран.",
  schema_too_many_parameters: "Параметров может быть не больше десяти.",
  schema_ordinals_exhausted: "У схемы кончились номера параметров: пересоберите схему.",
  schema_duplicate_parameter: "Два параметра называются одинаково: имена должны различаться.",
  schema_bad_range:
    "Границы диапазона неверны: нижняя должна быть меньше верхней, шаг больше нуля, а число шагов целым.",
  schema_range_too_many_values: "В диапазоне слишком много значений: увеличьте шаг или сузьте границы.",
  off_list_not_found: "Такого значения не из списка больше нет: обновите экран.",
  off_list_target_invalid:
    "Целью может быть только действующее значение этого же параметра: слитое или выведенное не подходит.",
  merge_value_retired: "Значение выведено из списка: его нельзя слить и нельзя выбрать целью слияния.",
  schema_building: "У семьи идёт пересборка схемы: сначала отмените её.",
  schema_no_building: "Пересборка уже не идёт: отменять нечего.",
  schema_no_current: "У семьи ещё нет схемы.",
  merge_values_other_parameter: "Источник и цель должны быть значениями одного параметра.",
  merge_source_merged: "Источник уже слит с другим значением.",
  merge_value_cycle: "Это слияние замкнуло бы цепочку синонимов: выберите другую цель.",
  parameter_not_found: "Параметр не найден: обновите экран.",
  value_not_found: "Значение не найдено: обновите экран.",
  family_not_found: "Семья не найдена: обновите экран.",
  family_not_active: "Семья не активна: схему можно менять только у активной семьи.",
  preview_changed: "Состояние изменилось, откройте предпросмотр заново.",
  merge_values_composite_mismatch:
    "Составное значение можно слить только с составным того же вида, простое — только с простым.",
  schema_composite_text: "Текст составного значения собирается из его частей: править его нельзя.",
};

export function schemaRefusalLabel(code: string | undefined): string {
  return (code !== undefined && SCHEMA_REFUSAL_LABEL[code]) || SCHEMA_REFUSAL_FALLBACK;
}

/** Вид записи «Журнала ИИ»: метка в ленте и в шапке карточки. */
export const JOURNAL_KIND_LABEL: Record<JournalKind, string> = {
  split: "Деление",
  composite: "Склейка → составное",
  value_added: "Новое значение",
  equated: "Приравнено",
  family_assigned: "Семья назначена",
  family_changed: "Семья сменена",
  merge_back: "Части слиты",
};

/** Те же виды во множественном числе: подписи переключателя отбора, где рядом стоит число записей. */
export const JOURNAL_KIND_FILTER_LABEL: Record<JournalKind, string> = {
  split: "Деления",
  composite: "Склейки",
  value_added: "Новые значения",
  equated: "Приравнено",
  // Оба семейных вида стоят одной кнопкой «Семья» (спека пересмотра семей §8).
  family_assigned: "Семья",
  family_changed: "Семья",
  merge_back: "Слияния",
};

/** Виды вкладки по порядку кнопок отбора, без «Семьи»: она объединяет два вида и стоит первой. */
export const JOURNAL_KIND_ORDER: JournalKind[] = ["split", "composite", "value_added", "equated", "merge_back"];

/** Семейные виды: отбор «Семья» шлёт оба повторяющимся `kind=`. */
export const JOURNAL_FAMILY_KINDS: JournalKind[] = ["family_assigned", "family_changed"];

/** Все виды журнала: сумма «Все» считается по ним. */
export const JOURNAL_ALL_KINDS: JournalKind[] = [...JOURNAL_FAMILY_KINDS, ...JOURNAL_KIND_ORDER];

/** Состояние записи, когда его выбирают в отборе. */
export const JOURNAL_STATE_FILTER_LABEL: Record<JournalState, string> = {
  active: "Действуют",
  undone: "Отменённые",
  locked: "Правили вручную",
};

/** Цвета меток вида: пары светлая/тёмная живут в токенах темы (`index.css`). */
export const JOURNAL_KIND_TINT: Record<JournalKind, string> = {
  split: "bg-accent-soft text-accent-text",
  composite: "bg-warning-soft text-warning-text",
  value_added: "bg-info-soft text-info-text",
  equated: "bg-source-classifier-soft text-source-classifier-text",
  family_assigned: "bg-info-soft text-info-text",
  family_changed: "bg-info-soft text-info-text",
  merge_back: "bg-accent-soft text-accent-text",
};

/** Что сделал человек после деления (`semantic_events.event_type` из замка отмены). */
const JOURNAL_LOCK_EVENT_LABEL: Record<string, string> = {
  members_moved: "перенос строк",
  context_split: "деление контекста",
  context_merged: "слияние контекстов",
  context_archived: "архивация контекста",
  context_variant_assigned: "назначение варианта",
  context_family_assigned: "назначение семьи",
  context_family_pinned: "закрепление семьи",
  context_family_pending: "выбор другой семьи",
};

/** Одной строкой для ленты отбора «ИИ сомневается»: что предлагал ИИ и в какой семье контекст сейчас (макет, «Журнал ИИ»). */
export function doubtLineLabel(item: JournalDoubt): string {
  const proposal = item.suggested_family === null ? "нужна новая семья?" : `«${item.suggested_family.title}»?`;
  return `«${item.context.title}» — ${proposal} (сейчас «${item.current_family.title}»)`;
}

/** Почему отмена семейной записи заперта (спека пересмотра семей §7.2): три причины `locked_by`. */
export const JOURNAL_FAMILY_LOCK_LABEL: Record<JournalFamilyLock, string> = {
  human: "Отмена недоступна: после записи семью контекста назначил, сменил или закрепил человек.",
  later_ai: "Отмена недоступна: после записи ИИ назначил контексту семью по более позднему ответу.",
  state_changed:
    "Отмена недоступна: семья контекста уже не та, что поставила запись (например, её поглотило слияние).",
};

/**
 * Причина недоступности отмены деления: кто, что и когда. У замка без события (строки перенесены
 * вручную, часть в архиве) поля пусты — подпись нейтральная, без пропусков.
 */
export function journalLockedLabel(
  lockedBy: JournalLockedBy | JournalFamilyLock | null,
  whenLabel: string | null
): string {
  if (typeof lockedBy === "string") return JOURNAL_FAMILY_LOCK_LABEL[lockedBy];
  const event = lockedBy?.event_type ? JOURNAL_LOCK_EVENT_LABEL[lockedBy.event_type] : undefined;
  const details = [event, lockedBy?.actor_email, whenLabel].filter(Boolean);
  const tail = details.length > 0 ? ` — ${details.join(", ")}` : "";
  return `Отмена недоступна: после деления контекст правили вручную${tail}.`;
}

const JOURNAL_REFUSAL_FALLBACK = "Не удалось выполнить действие. Обновите экран и повторите.";

/**
 * Отказы действий «Журнала ИИ» (`crud/ai_journal.py`): код ответа превращается в подпись, сам код
 * и текст сервера на экран не выходят. `journal_undo_locked` подписывает карточка (с `locked_by`).
 */
export const JOURNAL_REFUSAL_LABEL: Record<string, string> = {
  journal_not_found: "Записи больше нет: обновите экран.",
  journal_already_undone: "Запись уже отменена: обновите экран.",
  journal_undo_not_applicable: "Эту запись отменить нельзя: значение сливают кнопкой «Слить с…».",
  journal_undo_conflict: "Исходный текст уже занят другим значением: отмена невозможна.",
  value_text_taken: "Исходный текст уже занят другим значением: отмена невозможна.",
  journal_not_undone: "Вернуть автоматику можно только у отменённой записи.",
  journal_already_restored: "Автоматика уже возвращена.",
  journal_resplit_no_groups: "На этом уровне делить не на что: выберите другой уровень.",
  journal_resplit_unavailable:
    "Новое деление поставить нельзя: контекст в архиве, без семьи или ждёт семьи. Запись не изменена.",
};

export function journalRefusalLabel(code: string | undefined): string {
  return (code !== undefined && JOURNAL_REFUSAL_LABEL[code]) || JOURNAL_REFUSAL_FALLBACK;
}

/** Уровни разделов для «Поправить»: индекс звена цепочки от корня, с нуля; сервер отказывает, где делить не на что. */
export const JOURNAL_RESPLIT_LEVELS = [0, 1, 2, 3, 4] as const;

/** Предел активных параметров схемы семьи (спека 3в §2.2); тот же держит сервер. */
export const MAX_SCHEMA_PARAMETERS = 10;

/** Группы списка параметров окна правки и блока схемы (спека 3в §2.11). */
export const PARAMETER_ROLE_GROUP_LABEL: Record<ParameterRole, string> = {
  main: "Главные — определяют вариант",
  secondary: "Второстепенные — вариант не делят",
};

export const PARAMETER_ROLE_LABEL: Record<ParameterRole, string> = {
  main: "Главный",
  secondary: "Второстепенный",
};

export const PARAMETER_ROLE_HINT =
  "Главный параметр делит семью на варианты, и у каждого варианта свой норматив. Второстепенный записывается у строки и виден рядом с ценой, но вариант не делит.";

export const PARAMETER_KIND_LABEL: Record<ParameterValueKind, string> = {
  exact: "Точные",
  range: "Диапазоны",
};

/** Чей параметр: «правлен вами» — параметр модели, которого касается несохранённая правка. */
export const PARAMETER_ORIGIN_LABEL: Record<ParameterOrigin, string> = {
  model: "модели",
  human: "ваш",
};
export const PARAMETER_ORIGIN_EDITED_LABEL = "модели · правлен вами";
export const PARAMETER_NEW_LABEL = "новый";

/** Показывается вместо сводки, пока сервер не ответил на предпросмотр правки. */
export const SCHEMA_EDIT_PENDING_LABEL = "Считаю, что изменит правка…";

/** Сохранение отказано `preview_changed`: сводка пересчитана, правка в окне осталась. */
export const SCHEMA_EDIT_PREVIEW_CHANGED_NOTICE =
  "Схема изменилась, пока окно было открыто. Сводка пересчитана: проверьте её и сохраните ещё раз — ваша правка осталась.";

/** Окно слияния семей: параметры источника, у которых нет аналога в схеме цели (спека 3в §2.9). */
export const MERGE_FAMILY_SCHEMA_LOSS_TITLE =
  "Пропадут вместе со схемой семьи-источника:";
export const MERGE_FAMILY_SCHEMA_LOADING =
  "Загружаю схему семьи-источника: что пропадёт при слиянии, пока неизвестно.";
export const MERGE_FAMILY_SCHEMA_FAILED =
  "Не удалось получить схему семьи-источника: что пропадёт при слиянии, неизвестно. Закройте окно и откройте его заново.";

/**
 * `work_category_source` не заведён отдельным типом в `types/domain.ts`
 * (поле там — `string | null`, см. `ContextCard`), поэтому значения — свой
 * `as const`-массив здесь же, а не импорт из домена (спека §2.2:
 * `Record<"file" | "manual", string>`).
 */
export const CATEGORY_SOURCE_VALUES = ["file", "manual"] as const;
export type CategorySource = (typeof CATEGORY_SOURCE_VALUES)[number];

export const CATEGORY_SOURCE_LABEL: Record<CategorySource, string> = {
  file: 'из „Статьи СМР“ в файле',
  manual: "ручной разнос",
};

/**
 * Пояснения плашек источника подписи (спека §2.3) — «статья СМР»
 * (классификатор `work_categories`, общий для всех смет) / «в смете»
 * (раздел конкретной сметы). Живут здесь, а не в `SourceChip.tsx`:
 * компонент экспортирует ТОЛЬКО компонент (`react-refresh/only-export-components`
 * не выключен для `src/pages/**`, `eslint.config.js` выключает его лишь для
 * `src/components/ui/**` и `src/test/**`), а легенда экрана (спека §2.3)
 * обязана показывать ТОТ ЖЕ текст, не свою копию.
 */
export type SourceKind = "classifier" | "estimate";

export const SOURCE_EXPLANATION: Record<SourceKind, string> = {
  classifier: "классификатор, общий для всех смет",
  estimate: "разделы конкретной сметы",
};

/**
 * Подпись «Состав описан» (спека §2.2), не «Сравнимость»: пустая причина
 * значит только «сравнение не запрещено», а не «есть с чем сравнить»
 * (разбор 24.09.2026 — строка «есть с чем сравнить» отложена в фичу 4).
 */
export function comparabilityLabel(reason: ComparabilityReason | null): string {
  return reason === null ? "да" : "нет — сравнение ставок не производится";
}

/**
 * Число → одна из трёх русских форм слова в родительном падеже (1 / 2-4 /
 * 5+, с исключением 11-14) — не суффикс к общему стволу
 * (`lib/format.ts::pluralRu` для этого не годится: «позиция»/«позиции»/
 * «позиций» меняют не только окончание). Тот же приём, что
 * `pluralDecision` в `pages/tenders/summary/StageSummaryTable.tsx` —
 * отдельная копия здесь, а не импорт оттуда: страничная функция не
 * экспортируется модулем чужого экрана.
 */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

/**
 * Закрытый список событий журнала фичи 1 — 15 значений
 * (`backend/models.py::SEMANTIC_EVENT_TYPES`). Не Python str-Enum на
 * бэкенде намеренно (докстрока `models.py`), поэтому здесь список
 * продублирован литералом; полноту и точное совпадение множеств в обе
 * стороны проверяет `backend/tests/unit/test_event_labels_sync.py`, который
 * читает этот файл текстом и извлекает ключи `EVENT_LABEL` регэкспом.
 * Сверка идёт МНОЖЕСТВАМИ (порядок ключей не важен), а регэксп принимает
 * голый и кавыченный ключ и значение в любых из трёх кавычек TS — значит,
 * бэкенду важно только одно: один ключ на строке, не важны ни порядок, ни
 * пробелы вокруг `:`, ни стиль кавычек.
 */
export type SemanticEventType =
  | "context_created"
  | "context_split"
  | "context_merged"
  | "members_moved"
  | "members_marked_stale"
  | "kind_set"
  | "name_role_set"
  | "context_family_assigned"
  | "context_archived"
  | "routing_rules_dropped"
  | "family_created"
  | "family_updated"
  | "family_activated"
  | "family_archived"
  | "family_merged"
  | "context_variant_assigned"
  | "context_family_pending"
  | "context_not_work"
  | "family_schema_frozen"
  | "family_schema_value_added"
  | "family_variants_merged"
  | "context_reopened"
  | "family_schema_edited"
  | "context_family_pinned"
  | "context_family_ban_set"
  | "context_family_ban_removed";

/** Рантайм-список значений {@link SemanticEventType} — тот же порядок, для перебора тестами. */
export const EVENT_TYPE_VALUES: readonly SemanticEventType[] = [
  "context_created",
  "context_split",
  "context_merged",
  "members_moved",
  "members_marked_stale",
  "kind_set",
  "name_role_set",
  "context_family_assigned",
  "context_archived",
  "routing_rules_dropped",
  "family_created",
  "family_updated",
  "family_activated",
  "family_archived",
  "family_merged",
  "context_variant_assigned",
  "context_family_pending",
  "context_not_work",
  "family_schema_frozen",
  "family_schema_value_added",
  "family_variants_merged",
  "context_reopened",
  "family_schema_edited",
  "context_family_pinned",
  "context_family_ban_set",
  "context_family_ban_removed",
];

export const EVENT_LABEL: Record<SemanticEventType, string> = {
  context_created: "контекст создан",
  context_split: "контекст разделён",
  context_merged: "контексты объединены",
  members_moved: "позиции перенесены",
  members_marked_stale: "позиции помечены устаревшими",
  kind_set: "вид задан",
  name_role_set: "роль имени задана",
  context_family_assigned: "семья назначена",
  context_archived: "контекст в архиве",
  routing_rules_dropped: "правила маршрутизации сброшены",
  family_created: "семья создана",
  family_updated: "семья изменена",
  family_activated: "семья активирована",
  family_archived: "семья в архиве",
  family_merged: "семьи объединены",
  context_variant_assigned: "вариант назначен",
  context_family_pending: "семья ожидает назначения",
  context_not_work: "отмечено: не работа",
  family_schema_frozen: "схема заморожена",
  family_schema_value_added: "значение схемы добавлено",
  family_variants_merged: "значения схемы слиты",
  context_reopened: "возвращено в разбор",
  family_schema_edited: "схема изменена",
  context_family_pinned: "закрепление семьи",
  context_family_ban_set: "запрет семьи поставлен",
  context_family_ban_removed: "запрет семьи снят",
};

/** Подпись события журнала; неизвестный код (будущее событие) — сам код, не падает. */
export function eventLabel(eventType: string): string {
  return (EVENT_LABEL as Record<string, string>)[eventType] ?? eventType;
}

/**
 * Виды предиката правила разноса (`services/context_routing.py`,
 * `PREDICATE_NEAREST_CHAPTER_EQUALS`/`PREDICATE_CHAPTER_CHAIN_CONTAINS`/
 * `PREDICATE_CHAPTER_LEVEL_EQUALS`; спека `2026-09-22-catalog-families-
 * design.md` §2.2) — коды печатались диалогом «Разделить…» карточки
 * контекста напрямую (`ContextCard.tsx`), Global Constraints этой ветки
 * запрещают коды на экране вне подсказки журнала.
 */
export const ROUTING_RULE_KIND_VALUES = [
  "nearest_chapter_equals",
  "chapter_chain_contains",
  "chapter_level_equals",
] as const;
export type RoutingRuleKind = (typeof ROUTING_RULE_KIND_VALUES)[number];

export const ROUTING_RULE_KIND_LABEL: Record<RoutingRuleKind, string> = {
  nearest_chapter_equals: "ближайший раздел равен",
  chapter_chain_contains: "раздел встречается в цепочке",
  chapter_level_equals: "раздел на уровне равен",
};

/**
 * Полоса уверенности группы очереди «Семья из списка» (спека
 * semantic-suggestions §2.12): границы те же, что у `band_of` бэкенда
 * (`crud/semantic_queue.py`) — 0,9 входит в верхнюю полосу, 0,7 в среднюю.
 */
export const BAND_LABEL: Record<SuggestionBand, string> = {
  high: "≥ 0,9",
  mid: "0,7–0,9",
  low: "< 0,7",
};

/** Источник удержанной пачки для плашки шапки «Удержано: …». */
export const BATCH_SOURCE_LABEL: Record<BatchSource, string> = {
  import: "Импорт сметы",
  operation: "Операция над контекстами",
  mass: "Массовая постановка",
  unit_reask: "Перезапрос единицы",
  config_reask: "Перезапрос по конфигурации",
};

/** Источник пачки внутри фразы («пачку №8 (импорт, job 46)»): строчными, в отличие от `BATCH_SOURCE_LABEL`. */
export const BATCH_SOURCE_SHORT_LABEL: Record<BatchSource, string> = {
  import: "импорт",
  operation: "операция над контекстами",
  mass: "массовая постановка",
  unit_reask: "перезапрос единицы",
  config_reask: "перезапрос по конфигурации",
};

/**
 * Метка ожидания схемы семьи (спека provider-budget-pause §2.7 п. 3): что именно держит схему.
 * `null` при `ready_to_build = false` — прежняя общая формулировка (сервер так не отвечает, но
 * метка не должна пропадать из-за этого). `undefined` — ответ бэкенда до этой правки, без поля
 * (новый фронт со старым бэкендом при обновлении стенда): та же общая формулировка, а не падение.
 */
export function buildWaitLabel(wait: BuildWait | null | undefined): string {
  if (wait == null) return "схема ждёт перезапроса единицы";
  if (wait.held_batches.length > 0) {
    const batches = wait.held_batches
      .map((batch) => {
        const job = batch.import_job_id !== null ? `, job ${batch.import_job_id}` : "";
        return `№${batch.batch_id} (${BATCH_SOURCE_SHORT_LABEL[batch.source]}${job})`;
      })
      .join(", ");
    return wait.held_batches.length === 1
      ? `схема ждёт удержанную пачку ${batches} — поставьте или отбросьте её на вкладке «Предложения»`
      : `схема ждёт удержанные пачки ${batches} — поставьте или отбросьте их на вкладке «Предложения»`;
  }
  return `схема ждёт ${wait.live_jobs} ${pluralRu(wait.live_jobs, "задания", "заданий", "заданий")} предложений в этой единице`;
}

/**
 * Место совпадения проверки приватности (`where` задания в `privacy_hold`,
 * спека semantic-suggestions §2.3): `context` — строка контекста,
 * `family:<id>` — строка семьи в списке кандидатов, `prompt` — текст промпта.
 * Неизвестное место (будущее) печатается нейтрально, код на экран не выходит.
 */
export function matchPlaceLabel(where: string): string {
  if (where === "context") return "в строке";
  if (where === "prompt") return "в тексте промпта";
  const familyId = /^family:(\d+)$/.exec(where);
  if (familyId) return `в списке семей (семья ${familyId[1]})`;
  return "в теле запроса";
}

/**
 * Число различных имён в теле открытия семей у строки очереди: `null` — охват единицы изменился
 * с момента отправки, и число описывало бы уже не то, что отправлено.
 */
export function discoveryNamesLabel(namesCount: number | null): string {
  return `имён: ${namesCount ?? "—"}`;
}

/**
 * Классы ошибок задания, которые выставляют клиент модели и восстановление при
 * старте (`services/semantic_client.py`, `semantic_worker.py`, `semantic_runner.py`).
 */
export const JOB_ERROR_CLASS_LABEL: Record<string, string> = {
  timeout: "таймаут вызова",
  transport: "сетевая ошибка",
  bad_response: "ответ провайдера не разобран",
  empty_response: "пустой ответ провайдера",
  schema_error: "ответ не по схеме",
  interrupted: "прервано остановкой сервера",
};

/**
 * Класс ошибки задания: известный — словом (`http_429` — «HTTP 429»), любой
 * другой (исполнитель подставляет имя класса исключения) печатается как пришёл.
 */
export function jobErrorClassLabel(errorClass: string | null): string {
  if (errorClass === null) return "не указан";
  const known = JOB_ERROR_CLASS_LABEL[errorClass];
  if (known !== undefined) return known;
  const http = /^http_(\d{3})$/.exec(errorClass);
  if (http) return `HTTP ${http[1]}`;
  return errorClass;
}

// ========== Лестница аналогов: очереди «Зоны» и «Можно отпустить» ==========

/** Зоны цепочки разделов (спека лестницы аналогов §2.17), порядок - как на макете. */
export const SECTION_ZONES: SectionZone[] = ["underground", "aboveground", "territory", "whole"];

export const ZONE_LABEL: Record<SectionZone, string> = {
  underground: "Подземная",
  aboveground: "Надземная",
  territory: "Территория",
  whole: "Весь объект",
};

export const ZONE_FILTER_LABEL: Record<SectionChainFilter, string> = {
  disputed: "Спорные",
  undetermined: "Без зоны",
  rule: "Зона от правила",
  model: "Зона от модели",
  human: "Зона от человека",
  all: "Все",
};

export const ZONE_SOURCE_LABEL: Record<"rule" | "model" | "human", string> = {
  rule: "правило",
  model: "модель",
  human: "человек",
};

const LIVE_JOB = new Set(["pending", "running"]);

/**
 * Что модель ответила по цепочке: зона с уверенностью и причиной, «не знаю» (`unknown` — ответ
 * есть, цепочка спорная) либо ответа нет (задание ждёт или не удалось).
 */
export function modelLine(chain: SectionChainRow): string {
  const reason = chain.proposed_reason ? ` — «${chain.proposed_reason}»` : "";
  if (chain.proposed_zone === null) {
    if (chain.job_status !== null && LIVE_JOB.has(chain.job_status))
      return "Модель: ждёт ответа";
    return "Модель: ответа нет";
  }
  const confidence = ` · уверенность ${formatConfidence(chain.proposed_confidence)}`;
  if (chain.proposed_zone === "unknown") return `Модель: не знаю${confidence}${reason}`;
  return `Модель: ${ZONE_LABEL[chain.proposed_zone].toLowerCase()}${confidence}${reason}`;
}

/** Строка-пояснение над фильтром очереди «Зоны» (дизайн входа по ссылке §3). */
export const ZONES_EXPLAIN =
  "Зона — часть объекта, к которой относится раздел сметы. Аналоги строке КП ищутся только в договорах той же зоны, поэтому без зоны строка не сравнивается. Зона ставится на цепочку разделов один раз и действует на все сметы.";

/** Карточка входа по ссылке «ждёт решения» (дизайн входа по ссылке §3). */
export const ZONE_ENTRY_TITLE = "Строки КП ждут зону этой цепочки разделов";
export const ZONE_ENTRY_ASK =
  "Выберите зону. Решение действует на все сметы с этой цепочкой, цены строк КП пересчитаются.";
export const ZONE_ENTRY_BACK = "← вернуться к КП";
export const ZONE_ENTRY_NOT_FOUND =
  "Цепочка разделов не найдена: возможно, сметы перезагружены. Вернитесь к КП и откройте ссылку заново.";

/** Признак «можно отпустить» главного параметра: размечен / не размечен. */
export function releasableLabel(value: boolean | null): string {
  if (value === null) return "не размечен";
  return value ? "можно отпустить" : "обязателен";
}

// ---------------------------------------------------------------------------
//  Связи семей (спека справочных аналогов §2.6, §2.16, §2.18)
// ---------------------------------------------------------------------------

export const LINK_KIND_LABEL: Record<LinkKind, string> = {
  thickness: "м² ↔ м³ через толщину",
  width: "м ↔ м² через ширину",
  density: "м³ ↔ т через плотность",
  constant: "постоянный множитель",
};

export const LINK_INACTIVE_LABEL: Record<LinkInactiveReason, string> = {
  family_inactive: "одна из семей не активна",
  units_changed: "единица семьи изменилась — подтвердите связь заново",
  no_live_side: "параметр устарел — укажите заново",
};

export const LINK_STALE_LABEL = "параметр устарел — укажите заново";
export const LINK_EXISTS_TEXT = "связь этой пары уже есть";

export const LINK_INVALID_TEXT: Record<LinkInvalidReason, string> = {
  same_family: "Связь держит две разные семьи.",
  family_inactive: "Связь заводится между активными семьями.",
  units_mismatch: "Единицы семей не подходят к виду связи.",
  param_invalid: "Параметр не годится: нужен действующий параметр точных значений своей семьи.",
  params_missing: "Укажите параметр хотя бы одной стороны.",
  constant_invalid: "Постоянная связь: множитель — число больше нуля, основание — не пустое.",
  pair_changed: "Пара семей связи не меняется: заведите новую связь.",
};

/** Текст отказа записи связи: `link_exists` или причина `link_invalid`; `null` — отказ диалог не объясняет. */
export function linkRefusalText(code: string | undefined, reason: string | undefined): string | null {
  if (code === "link_exists") return LINK_EXISTS_TEXT;
  if (code === "link_invalid" && reason !== undefined && reason in LINK_INVALID_TEXT) {
    return LINK_INVALID_TEXT[reason as LinkInvalidReason];
  }
  return null;
}

// ---------------------------------------------------------------------------
//  Флажок семьи «зона обязательна» (спека зоны как предпочтения §4, §5 п. 7–8;
//  тексты — макет, состояние 5).
// ---------------------------------------------------------------------------

export const ZONE_REQUIRED_TITLE = "Зона при подборе";
export const ZONE_REQUIRED_SWITCH = "Зона обязательна";
/** Пояснение при поставленном флажке. */
export const ZONE_REQUIRED_ON =
  "Аналоги строкам этой семьи берутся только из договоров с той же зоной раздела, как раньше: у этой семьи зона подменяет тип изделия (противопожарная дверь в подвале, квартирная — на этаже). Без флажка аналоги ищутся сначала в своей зоне, нет — в других. Флажок снимают, когда схема семьи различит такие изделия параметрами.";
/** Пояснение без флажка. */
export const ZONE_REQUIRED_OFF =
  "Аналоги ищутся сначала в договорах с той же зоной раздела; если там нет ни одного — в договорах других зон, с пометкой «другая зона».";

/**
 * Подпись последней смены флажка: «Поставил {email}, {дата}» / «Снял {email}, {дата}»;
 * «Поставлен при обновлении, {дата}» — стартовый список миграции (автора нет); записи нет — `null`.
 */
export function zoneRequiredAuthor(family: WorkFamily): string | null {
  if (family.zone_required_changed_at === null) return null;
  const date = formatDate(family.zone_required_changed_at);
  const author = family.zone_required_changed_by;
  if (author === null) return `Поставлен при обновлении, ${date}`;
  return `${family.zone_required ? "Поставил" : "Снял"} ${author.email}, ${date}`;
}

/** Строка окна слияния при разных флажках у пары; одинаковые флажки — `null` (спека §5 п. 8). */
export function mergeZoneRequiredWarning(source: WorkFamily, target: WorkFamily): string | null {
  if (source.zone_required === target.zone_required) return null;
  if (source.zone_required) {
    return `У семьи «${source.title}» зона обязательна — у «${target.title}» после слияния она тоже будет обязательной.`;
  }
  return `У семьи «${target.title}» зона обязательна — строки «${source.title}» после слияния тоже будут подбираться только в своей зоне.`;
}

/** «· волна м²»: подпись записи журнала, сделанной волной пересмотра семей (макет, «Журнал ИИ»). */
export function waveTag(
  wave: { wave_id: number; unit_code: string | null },
  symbolOf: (code: string) => string
): string {
  return wave.unit_code === null ? "· волна" : `· волна ${symbolOf(wave.unit_code)}`;
}
