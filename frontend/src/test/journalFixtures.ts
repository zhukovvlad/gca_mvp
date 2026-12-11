import type { JournalDoubt, JournalFamilyLock, JournalItemDetail } from "@/types/domain";

/**
 * Записи «Журнала ИИ» по форме провода (`backend/crud/ai_journal.py`): у замка без события поля
 * `null`, у отменённой записи — `undone`, у вернувшей автоматику — `restored_at`. Названия и
 * числа выдуманы. Время — около полудня UTC, чтобы день записи не зависел от часового пояса.
 */

const FAMILY_ROOF = { id: 43, title: "Кровельные работы" };
const FAMILY_FLOORS = { id: 2, title: "Устройство покрытий полов" };
const MATERIAL = { id: 101, name: "Материал" };

export const JOURNAL_ADMIN_EMAIL = "admin@example.com";

/** Деление, ещё доступное для отмены: две части, в первой после деления прибавилось строк. */
export const JOURNAL_SPLIT_ID = 104;
/** Деление с замком: после него часть правили вручную. */
export const JOURNAL_LOCKED_SPLIT_ID = 103;
/** Деление с замком без события (архивная часть): `locked_by` с пустыми полями. */
export const JOURNAL_BARE_LOCK_SPLIT_ID = 108;
export const JOURNAL_COMPOSITE_ID = 105;
export const JOURNAL_EQUATED_ID = 106;
export const JOURNAL_VALUE_ADDED_ID = 107;
export const JOURNAL_UNDONE_COMPOSITE_ID = 102;
export const JOURNAL_RESTORED_EQUATED_ID = 101;

export function initialJournal(): JournalItemDetail[] {
  return [
    {
      id: JOURNAL_VALUE_ADDED_ID,
      kind: "value_added",
      created_at: "2026-09-11T12:40:00+00:00",
      family: FAMILY_ROOF,
      context: { id: 601, title: "Устройство кровли из металло-черепицы" },
      parameter: MATERIAL,
      value: { id: 1003, text: "металло-черепица" },
      text: "металло-черепица",
      summary_values: ["металло-черепица"],
      state: "active",
      undo: { available: false, locked_by: null },
      undone: null,
      restored_at: null,
    },
    {
      id: JOURNAL_EQUATED_ID,
      kind: "equated",
      created_at: "2026-09-11T12:38:00+00:00",
      family: FAMILY_ROOF,
      context: null,
      parameter: MATERIAL,
      value: { id: 1001, text: "профнастил" },
      text: "профлист",
      summary_values: ["профлист", "профнастил"],
      state: "active",
      undo: { available: true, locked_by: null },
      undone: null,
      restored_at: null,
      details: {
        contexts: [
          { id: 611, title: "Устройство кровли из профлиста", parameter_value: "профнастил" },
          { id: 612, title: "Монтаж кровельного покрытия", parameter_value: "профнастил" },
        ],
        undo_text: "профлист",
      },
    },
    {
      id: JOURNAL_COMPOSITE_ID,
      kind: "composite",
      created_at: "2026-09-10T12:14:00+00:00",
      family: FAMILY_ROOF,
      context: null,
      parameter: MATERIAL,
      value: { id: 1006, text: "профнастил + металлочерепица" },
      text: "профнастил, металлочерепица",
      summary_values: ["профнастил", "металлочерепица"],
      state: "active",
      undo: { available: true, locked_by: null },
      undone: null,
      restored_at: null,
      details: {
        contexts: [
          { id: 621, title: "Устройство кровли, скат", parameter_value: "профнастил + металлочерепица" },
          { id: 622, title: "Устройство кровли, парапет", parameter_value: "профнастил + металлочерепица" },
        ],
        undo_text: "профнастил, металлочерепица",
        composite_kind: "all",
      },
    },
    {
      id: JOURNAL_BARE_LOCK_SPLIT_ID,
      kind: "split",
      created_at: "2026-09-10T12:13:30+00:00",
      family: FAMILY_FLOORS,
      context: { id: 731, title: "Устройство покрытий из плитки" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["Санузлы", "Коридоры"],
      state: "locked",
      undo: { available: false, locked_by: { event_type: null, actor_email: null, at: null } },
      undone: null,
      restored_at: null,
      details: {
        level: 1,
        level_basis: "root",
        parts: [
          { context_id: 731, title: "Санузлы", members_now: 3, members_after: 7 },
          { context_id: 732, title: "Коридоры", members_now: 4, members_after: 0 },
        ],
      },
    },
    {
      id: JOURNAL_LOCKED_SPLIT_ID,
      kind: "split",
      created_at: "2026-09-10T12:13:00+00:00",
      family: FAMILY_FLOORS,
      context: { id: 721, title: "Бетонирование лестниц" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["Марши", "Площадки"],
      state: "locked",
      undo: {
        available: false,
        locked_by: {
          event_type: "members_moved",
          actor_email: JOURNAL_ADMIN_EMAIL,
          at: "2026-09-10T14:05:00+00:00",
        },
      },
      undone: null,
      restored_at: null,
      details: {
        level: 2,
        level_basis: "root",
        parts: [
          { context_id: 721, title: "Марши", members_now: 6, members_after: 11 },
          { context_id: 722, title: "Площадки", members_now: 5, members_after: 0 },
        ],
      },
    },
    {
      id: JOURNAL_SPLIT_ID,
      kind: "split",
      created_at: "2026-09-10T12:12:00+00:00",
      family: FAMILY_ROOF,
      context: { id: 701, title: "Устройство кровли" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["Скатная кровля", "Плоская кровля"],
      state: "active",
      undo: { available: true, locked_by: null },
      undone: null,
      restored_at: null,
      details: {
        level: 2,
        level_basis: "root",
        parts: [
          { context_id: 701, title: "Скатная кровля", members_now: 14, members_after: 23 },
          { context_id: 702, title: "Плоская кровля", members_now: 9, members_after: 0 },
        ],
      },
    },
    {
      id: JOURNAL_UNDONE_COMPOSITE_ID,
      kind: "composite",
      created_at: "2026-09-10T12:10:00+00:00",
      family: FAMILY_ROOF,
      context: null,
      parameter: MATERIAL,
      value: { id: 1007, text: "битум, рубероид" },
      text: "битум, рубероид",
      summary_values: ["битум", "рубероид"],
      state: "undone",
      undo: { available: false, locked_by: null },
      undone: { at: "2026-09-10T15:42:00+00:00", by_email: JOURNAL_ADMIN_EMAIL, by: "user", action_id: null },
      restored_at: null,
      details: {
        contexts: [{ id: 631, title: "Устройство гидроизоляции", parameter_value: "битум, рубероид" }],
        undo_text: "битум, рубероид",
        composite_kind: "all",
      },
    },
    {
      id: JOURNAL_RESTORED_EQUATED_ID,
      kind: "equated",
      created_at: "2026-09-10T12:05:00+00:00",
      family: FAMILY_ROOF,
      context: null,
      parameter: MATERIAL,
      value: { id: 1008, text: "металлочерепица Монтеррей" },
      text: "металлочерепица Монтеррей",
      summary_values: ["металлочерепица Монтеррей", "металлочерепица"],
      state: "undone",
      undo: { available: false, locked_by: null },
      undone: { at: "2026-09-10T15:50:00+00:00", by_email: JOURNAL_ADMIN_EMAIL, by: "user", action_id: null },
      restored_at: "2026-09-10T16:00:00+00:00",
      details: {
        contexts: [{ id: 641, title: "Монтаж металлочерепицы", parameter_value: "металлочерепица Монтеррей" }],
        undo_text: "металлочерепица Монтеррей",
      },
    },
  ];
}

/** Записи семейных видов (спека пересмотра семей §7.1): в общую ленту `initialJournal` не входят, тест добавляет их сам. */
export const JOURNAL_FAMILY_CHANGED_ID = 201;
export const JOURNAL_FAMILY_ASSIGNED_ID = 202;
/** Смена, отменённая человеком: прежняя семья закреплена. */
export const JOURNAL_FAMILY_UNDONE_ID = 203;
/** Запертые записи: человек после неё / более поздний ответ ИИ / состояние контекста изменилось. */
export const JOURNAL_FAMILY_LOCKED_HUMAN_ID = 204;
export const JOURNAL_FAMILY_LOCKED_AI_ID = 205;
export const JOURNAL_FAMILY_LOCKED_STATE_ID = 206;

const FAMILY_FENCES = { id: 811, title: "Монтаж ограждений" };
const FAMILY_ROOF_FENCES = { id: 812, title: "Ограждения кровли" };
const FAMILY_GUTTERS = { id: 813, title: "Монтаж водосточных желобов" };

function familyEntry(
  id: number,
  createdAt: string,
  kind: "family_assigned" | "family_changed",
  contextTitle: string,
  from: { id: number; title: string } | null,
  to: { id: number; title: string },
  {
    confidence = "0.97",
    undoDecision = null,
    ...extra
  }: Partial<JournalItemDetail> & { confidence?: string; undoDecision?: { pinned_family_id: number; via_pending?: boolean } | null } = {}
): JournalItemDetail {
  return {
    id,
    kind,
    created_at: createdAt,
    family: to,
    context: { id: 9000 + id, title: contextTitle },
    parameter: null,
    value: null,
    text: null,
    summary_values: [],
    state: "active",
    undo: { available: true, locked_by: null },
    undone: null,
    restored_at: null,
    change: {
      from_family: from,
      to_family: to,
      suggestion_id: 5000 + id,
      confidence,
      threshold: "0.95",
      wave_id: null,
      via_pending: false,
      undo_decision: undoDecision,
    },
    ...extra,
  };
}

function locked(reason: JournalFamilyLock): JournalItemDetail["undo"] {
  return { available: false, locked_by: reason };
}

export function familyJournalItems(): JournalItemDetail[] {
  return [
    familyEntry(
      JOURNAL_FAMILY_CHANGED_ID,
      "2026-12-04T12:17:00+00:00",
      "family_changed",
      "Ограждение кровли h=1200 из оцинкованной трубы",
      FAMILY_FENCES,
      FAMILY_ROOF_FENCES
    ),
    familyEntry(
      JOURNAL_FAMILY_ASSIGNED_ID,
      "2026-12-04T12:15:00+00:00",
      "family_assigned",
      "Желоб водосточный оцинкованный Ø125",
      null,
      FAMILY_GUTTERS,
      { confidence: "0.98" }
    ),
    familyEntry(
      JOURNAL_FAMILY_UNDONE_ID,
      "2026-12-04T12:11:00+00:00",
      "family_changed",
      "Поручень из нержавеющей стали Ø42",
      FAMILY_FENCES,
      { id: 814, title: "Монтаж поручней" },
      {
        state: "undone",
        undo: { available: false, locked_by: null },
        undone: { at: "2026-12-04T15:02:00+00:00", by_email: JOURNAL_ADMIN_EMAIL, by: "user", action_id: null },
        undoDecision: { pinned_family_id: FAMILY_FENCES.id },
      }
    ),
    familyEntry(JOURNAL_FAMILY_LOCKED_HUMAN_ID, "2026-12-03T12:10:00+00:00", "family_changed", "Ограждение лестницы", FAMILY_FENCES, FAMILY_ROOF_FENCES, {
      state: "locked",
      undo: locked("human"),
    }),
    familyEntry(JOURNAL_FAMILY_LOCKED_AI_ID, "2026-12-03T12:09:00+00:00", "family_changed", "Ограждение балкона", FAMILY_FENCES, FAMILY_ROOF_FENCES, {
      state: "locked",
      undo: locked("later_ai"),
    }),
    familyEntry(JOURNAL_FAMILY_LOCKED_STATE_ID, "2026-12-03T12:08:00+00:00", "family_assigned", "Ограждение террасы", null, FAMILY_ROOF_FENCES, {
      state: "locked",
      undo: locked("state_changed"),
    }),
  ];
}

/**
 * Записи автоделения по разделам (спека разбиения по разделам §10): в общую ленту `initialJournal`
 * не входят, тест добавляет их сам. Деление по корпусам отменено автоматикой и заменено новым
 * делением от ближайшего раздела; деление потолков отменено слиянием в корень.
 */
export const JOURNAL_RESPLIT_OLD_ID = 301;
export const JOURNAL_RESPLIT_NEW_ID = 302;
export const JOURNAL_MERGED_OLD_ID = 303;
export const JOURNAL_MERGE_BACK_ID = 304;
/** Вложенное деление, отменённое тем же слиянием (у `merge_back` заменённых делений два). */
export const JOURNAL_MERGED_NESTED_ID = 305;

const FAMILY_WALLS = { id: 44, title: "Устройство стен" };
const FAMILY_CEILINGS = { id: 45, title: "Отделка потолков" };

function undoneByAutomation(at: string, actionId: number): NonNullable<JournalItemDetail["undone"]> {
  return { at, by_email: null, by: "auto_resplit", action_id: actionId };
}

export function automationJournalItems(): JournalItemDetail[] {
  return [
    {
      id: JOURNAL_MERGE_BACK_ID,
      kind: "merge_back",
      created_at: "2026-12-11T12:30:00+00:00",
      family: FAMILY_CEILINGS,
      context: { id: 811, title: "Устройство подвесного потолка" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["подвесной"],
      state: "active",
      undo: { available: false, locked_by: null },
      undone: null,
      restored_at: null,
      details: { replaces: [JOURNAL_MERGED_OLD_ID, JOURNAL_MERGED_NESTED_ID], value_ids: [2001], members_count: 3 },
    },
    {
      id: JOURNAL_RESPLIT_NEW_ID,
      kind: "split",
      created_at: "2026-12-11T12:20:00+00:00",
      family: FAMILY_WALLS,
      context: { id: 801, title: "Устройство стен" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["Стены", "Колонны"],
      state: "active",
      undo: { available: true, locked_by: null },
      undone: null,
      restored_at: null,
      details: {
        level: 0,
        level_basis: "nearest",
        parts: [
          { context_id: 801, title: "Стены", members_now: 2, members_after: 4 },
          { context_id: 802, title: "Колонны", members_now: 2, members_after: 0 },
        ],
      },
    },
    {
      id: JOURNAL_MERGED_NESTED_ID,
      kind: "split",
      created_at: "2026-12-10T12:12:00+00:00",
      family: FAMILY_CEILINGS,
      context: { id: 812, title: "Устройство подвесного потолка, лобби" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["Лобби", "Коридор"],
      state: "undone",
      undo: { available: false, locked_by: null },
      undone: undoneByAutomation("2026-12-11T12:30:00+00:00", JOURNAL_MERGE_BACK_ID),
      restored_at: null,
      details: {
        level: 0,
        level_basis: "root",
        parts: [
          { context_id: 812, title: "Лобби", members_now: 1, members_after: 2 },
          { context_id: 813, title: "Коридор", members_now: 1, members_after: 0 },
        ],
      },
    },
    {
      id: JOURNAL_MERGED_OLD_ID,
      kind: "split",
      created_at: "2026-12-10T12:10:00+00:00",
      family: FAMILY_CEILINGS,
      context: { id: 811, title: "Устройство подвесного потолка" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["1 Этап", "2 Этап"],
      state: "undone",
      undo: { available: false, locked_by: null },
      undone: undoneByAutomation("2026-12-11T12:30:00+00:00", JOURNAL_MERGE_BACK_ID),
      restored_at: null,
      details: {
        level: 1,
        level_basis: "root",
        parts: [
          { context_id: 811, title: "1 Этап", members_now: 2, members_after: 3 },
          { context_id: 812, title: "2 Этап", members_now: 1, members_after: 0 },
        ],
      },
    },
    {
      id: JOURNAL_RESPLIT_OLD_ID,
      kind: "split",
      created_at: "2026-12-10T12:00:00+00:00",
      family: FAMILY_WALLS,
      context: { id: 801, title: "Устройство стен" },
      parameter: null,
      value: null,
      text: null,
      summary_values: ["Корпус 1", "Корпус 2"],
      state: "undone",
      undo: { available: false, locked_by: null },
      undone: undoneByAutomation("2026-12-11T12:20:00+00:00", JOURNAL_RESPLIT_NEW_ID),
      restored_at: null,
      details: {
        level: 1,
        level_basis: "root",
        parts: [
          { context_id: 801, title: "Корпус 1", members_now: 2, members_after: 4 },
          { context_id: 803, title: "Корпус 2", members_now: 2, members_after: 0 },
        ],
      },
    },
  ];
}

/** Отбор «ИИ сомневается» (спека §7.3): ответ с другой семьёй ниже порога и ответ «нужна новая семья». */
export const DOUBT_SUGGESTION_ID = 7001;
export const DOUBT_NEW_FAMILY_SUGGESTION_ID = 7002;

export function initialJournalDoubts(): JournalDoubt[] {
  return [
    {
      suggestion_id: DOUBT_SUGGESTION_ID,
      context: {
        id: 9501,
        title: "Отлив оконный из оцинкованной стали",
        article: "Кровля",
        path: ["Корпус 2", "Кровля", "Отливы"],
      },
      current_family: { id: 815, title: "Монтаж отливов" },
      suggested_family: FAMILY_GUTTERS,
      new_family_name: null,
      confidence: "0.71",
      threshold: "0.95",
      reason: "отлив из того же металла, что и желоба; возможно, относится к водостоку.",
      wave_id: null,
      answer_state: "current",
      created_at: "2026-12-04T12:09:00+00:00",
    },
    {
      suggestion_id: DOUBT_NEW_FAMILY_SUGGESTION_ID,
      context: {
        id: 9502,
        title: "Парапетная крышка из оцинкованной стали",
        article: null,
        path: [],
      },
      current_family: { id: 815, title: "Монтаж отливов" },
      suggested_family: null,
      new_family_name: "Парапетные крышки",
      confidence: "0.60",
      threshold: null,
      reason: "парапетная крышка — отдельный элемент кровли, ни одна семья его прямо не описывает.",
      wave_id: null,
      answer_state: "family_list",
      created_at: "2026-12-04T12:06:00+00:00",
    },
  ];
}
