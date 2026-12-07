import { Ban, Pin } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatConfidence, formatDayMonth } from "@/lib/format";
import { usePinContext, useRemoveBan, useUnpinContext, useWorkFamilies } from "@/services/queries";
import type { ContextCardData, FamilyHistoryEvent, FamilyPinReason } from "@/types/domain";

/** Что сказать о причине закрепления рядом со значком (тексты — макет, «Карточка контекста»). */
const PIN_REASON_NOTE: Record<FamilyPinReason, string> = {
  undo: "отменили смену ИИ в журнале. ИИ эту семью не меняет.",
  manual: "вы назначили семью вручную. ИИ её не меняет.",
  family_created: "семья создана из подсказки ИИ. ИИ её не меняет.",
  button: "ИИ эту семью не меняет.",
  migration: "закреплено при переходе на новую схему. ИИ эту семью не меняет.",
};

/** Причина закрепления в «Истории семьи»: что именно произошло. */
const PIN_REASON_HISTORY: Record<FamilyPinReason, string> = {
  undo: "закреплено после отмены смены ИИ",
  manual: "закреплено при назначении вами",
  family_created: "закреплено при создании семьи из подсказки",
  button: "вы закрепили",
  migration: "закреплено при переходе на новую схему",
};

/**
 * Состояние закрепления и запреты под строкой «Семья» (спека пересмотра семей §5.2, §5.4, §8; макет,
 * «Карточка контекста»): «Закрепить» / «Открепить» и «Снять запрет». Блок закрепления виден только
 * у контекста с семьёй, запреты — всегда: после отмены первого назначения семьи у контекста нет.
 */
export function FamilyPinBlock({ card }: { card: ContextCardData }) {
  const pin = usePinContext();
  const unpin = useUnpinContext();
  const removeBan = useRemoveBan();
  const busy = pin.isPending || unpin.isPending || removeBan.isPending;
  const contextId = card.id;

  return (
    <>
      {card.work_family_id !== null &&
        (card.family_pin !== null ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-fg-secondary">
            <Badge variant="outline" className="border-accent-border bg-accent-soft text-accent-text">
              <Pin className="size-3" aria-hidden="true" />
              {`закреплено вами ${formatDayMonth(card.family_pin.pinned_at)}`}
            </Badge>
            <span>{PIN_REASON_NOTE[card.family_pin.reason ?? "button"] ?? PIN_REASON_NOTE.button}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              loading={unpin.isPending}
              onClick={() => unpin.mutate({ contextId })}
            >
              Открепить
            </Button>
          </div>
        ) : (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-fg-secondary">
            <Badge variant="outline" className="text-fg-secondary">
              не закреплена
            </Badge>
            <span>ИИ может сменить семью при следующих правках справочника.</span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              loading={pin.isPending}
              onClick={() => pin.mutate({ contextId })}
            >
              Закрепить
            </Button>
          </div>
        ))}
      {card.family_bans.map((ban) => (
        <div
          key={ban.family_id}
          className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-fg-secondary"
        >
          <span className="flex items-center gap-2">
            <Ban className="size-3.5 flex-none" aria-hidden="true" />
            {`ИИ не назначит «${ban.family_title}»: вы отменили это ${formatDayMonth(ban.created_at)}.`}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            loading={removeBan.isPending && removeBan.variables?.familyId === ban.family_id}
            onClick={() => removeBan.mutate({ contextId, familyId: ban.family_id })}
          >
            Снять запрет
          </Button>
        </div>
      ))}
    </>
  );
}

function numberField(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key];
  return typeof value === "number" ? value : null;
}

/** Одна строка «Истории семьи» словами; названия семей берутся из справочника, неизвестная семья — по номеру. */
function historyText(event: FamilyHistoryEvent, title: (id: number | null) => string): string {
  const payload = event.payload;
  if (event.event_type === "context_family_assigned") {
    const from = numberField(payload, "from_family_id");
    const to = numberField(payload, "to_family_id");
    const source = payload.source;
    if (to === null) return `вы сняли семью ${title(from)}`;
    if (source === "auto_suggestion") {
      const confidence = typeof payload.confidence === "string" ? ` (${formatConfidence(payload.confidence)})` : "";
      return from === null
        ? `ИИ назначил ${title(to)}${confidence}`
        : `ИИ сменил ${title(from)} → ${title(to)}${confidence}`;
    }
    if (source === "suggestion") return `вы приняли подсказку ИИ ${title(to)}`;
    return from === null ? `вы назначили ${title(to)}` : `вы сменили ${title(from)} → ${title(to)}`;
  }
  if (event.event_type === "context_family_pinned") {
    const family = title(numberField(payload, "family_id"));
    if (payload.pinned === false) return `закрепление ${family} снято`;
    const reason = PIN_REASON_HISTORY[(payload.reason as FamilyPinReason) ?? "button"] ?? PIN_REASON_HISTORY.button;
    return `${reason} ${family}`;
  }
  if (event.event_type === "context_family_ban_set") {
    return `вы отменили назначение ${title(numberField(payload, "family_id"))}: ИИ не назначит её снова`;
  }
  if (event.event_type === "context_family_ban_removed") {
    return `вы сняли запрет на ${title(numberField(payload, "family_id"))}`;
  }
  return "";
}

function historyTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${formatDayMonth(iso)}, ${parsed.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
}

/** «История семьи» (спека §8): до пяти последних событий назначения, закрепления и запретов. Пустая — не показывается. */
export function FamilyHistory({ events }: { events: FamilyHistoryEvent[] }) {
  const familiesQ = useWorkFamilies();
  if (events.length === 0) return null;
  const title = (id: number | null) => {
    if (id === null) return "семью";
    const found = familiesQ.data?.find((family) => family.id === id);
    return `«${found?.title ?? `семья №${id}`}»`;
  };
  return (
    <div>
      <p className="mb-1 text-xs text-fg-tertiary">История семьи</p>
      <ul className="grid text-[13px]">
        {events.map((event, index) => (
          <li
            key={`${event.created_at}-${index}`}
            data-testid="family-history-item"
            className="grid grid-cols-[110px_minmax(0,1fr)] gap-2.5 border-t border-border-subtle py-1.5 first:border-t-0"
          >
            <span className="text-fg-tertiary tabular-nums">{historyTime(event.created_at)}</span>
            <span>{historyText(event, title)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
