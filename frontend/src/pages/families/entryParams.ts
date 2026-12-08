import { parseId } from "@/lib/urlParams";
import type { SuggestionUnitFilter } from "@/types/domain";

/**
 * Вход на страницу «Семьи» по адресу: ссылка с подписи «ждёт решения
 * администратора» экрана «Против нашей цены».
 *
 * - `/families?context=<id>` — вкладка «Контексты» с карточкой контекста;
 * - `/families?tab=suggestions&queue=<list|new>&unit=<id|none>&context=<id>` —
 *   вкладка «Предложения»: очередь (по умолчанию `list`), фильтр единицы и
 *   предложение этого контекста.
 *
 * - `/families?tab=suggestions&queue=zones&chain=<id>` — очередь «Зоны» с цепочкой
 *   разделов `<id>` (ссылка с подписи «ждёт решения администратора» строки-работы;
 *   `queue` можно опустить).
 *
 * - `/families?tab=journal[&entry=<id>]` — вкладка «Журнал ИИ» с карточкой записи, если она названа;
 *   `&wave=<id>` — лента, отобранная по волне пересмотра семей; `&doubts=1[&unit=<id>]` — отбор
 *   «ИИ сомневается» (по единице, если названа; `wave` и `doubts` вместе — не вход);
 * - `/families?tab=suggestions&queue=<list|new|change>[&unit=<id|none>]` — очередь с отбором единицы
 *   (единица допустима, только когда `queue` названа: ссылки сводки волны);
 *
 * Вход действует, только когда названное корректно (целые положительные id,
 * единица — ещё и `none`, очередь — `list` или `new`); иначе страница
 * открывается как обычно.
 */
export type Entry =
  | { tab: "contexts"; contextId: number }
  | {
      tab: "suggestions";
      queue: "list" | "new";
      contextId: number;
      unit: SuggestionUnitFilter | undefined;
    }
  | { tab: "suggestions"; queue: "zones"; chainId: number }
  // Вход в очередь без цели и цепочки (спека А13 §5): `?tab=suggestions[&queue=list|new|zones]`.
  | { tab: "suggestions"; queue: "list" | "new" | "change" | "zones"; target: null; unit?: SuggestionUnitFilter }
  | { tab: "journal"; entryId: number | null; waveId?: number; doubts?: true; unitId?: number };

/** Параметры адреса, которыми страница принимает вход. */
export const ENTRY_PARAMS = ["tab", "queue", "unit", "context", "chain", "entry", "wave", "doubts"] as const;

/** Единица фильтра: нет параметра — `ok` без значения; `none` или id — значение; иное — не `ok`. */
function unitOf(raw: string | null): { ok: true; value: SuggestionUnitFilter | undefined } | { ok: false } {
  if (raw === null) return { ok: true, value: undefined };
  if (raw === "none") return { ok: true, value: "none" };
  const id = parseId(raw);
  return id === null ? { ok: false } : { ok: true, value: id };
}

export function parseEntry(params: URLSearchParams): Entry | null {
  if (params.get("tab") === "journal") {
    // Без `entry` журнал открывается без выбранной записи; названная, но некорректная — не вход.
    let entryId: number | null = null;
    if (params.has("entry")) {
      entryId = parseId(params.get("entry"));
      if (entryId === null) return null;
    }
    let waveId: number | undefined;
    if (params.has("wave")) {
      const parsed = parseId(params.get("wave"));
      if (parsed === null) return null;
      waveId = parsed;
    }
    const doubts = params.has("doubts");
    if (doubts && (params.get("doubts") !== "1" || waveId !== undefined)) return null;
    let unitId: number | undefined;
    if (params.has("unit")) {
      // Единица журнала — только у отбора «ИИ сомневается» и только числом.
      const parsed = parseId(params.get("unit"));
      if (!doubts || parsed === null) return null;
      unitId = parsed;
    }
    return {
      tab: "journal",
      entryId,
      ...(waveId !== undefined ? { waveId } : {}),
      ...(doubts ? { doubts: true as const } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
    };
  }
  if (params.get("tab") === "suggestions" && params.has("chain")) {
    const chainId = parseId(params.get("chain"));
    const queue = params.get("queue") ?? "zones";
    if (chainId === null || queue !== "zones") return null;
    return { tab: "suggestions", queue: "zones", chainId };
  }
  // Без `context` и `chain`: вход в очередь, только если нет `unit` (единица без контекста — не вход)
  // и чужого `entry` (параметр журнала на этой вкладке входом не считается).
  if (params.get("tab") === "suggestions" && !params.has("context")) {
    const queue = params.get("queue") ?? "list";
    if (params.has("entry") || (queue !== "list" && queue !== "new" && queue !== "change" && queue !== "zones")) return null;
    if (!params.has("unit")) return { tab: "suggestions", queue, target: null };
    // Единица без названной очереди и у очереди «Зоны» — не вход.
    const unit = unitOf(params.get("unit"));
    if (!params.has("queue") || queue === "zones" || !unit.ok || unit.value === undefined) return null;
    return { tab: "suggestions", queue, target: null, unit: unit.value };
  }
  const contextId = parseId(params.get("context"));
  if (contextId === null) return null;
  if (params.get("tab") !== "suggestions") return { tab: "contexts", contextId };
  const unit = unitOf(params.get("unit"));
  const queue = params.get("queue") ?? "list";
  if (!unit.ok || (queue !== "list" && queue !== "new")) return null;
  return { tab: "suggestions", queue, contextId, unit: unit.value };
}
