import { Ban, Clock, Pin } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { formatDayMonth } from "@/lib/format";
import type { AnswerState } from "@/types/domain";

/**
 * Пометка у ответа, данного на прежние входы (спека пересмотра семей §3, §8): только `family_list` и
 * `config` — остальные состояния очередь не показывает или не помечает. `tail` — что сказать о решении
 * по такому ответу; `null` — пометка заканчивается первым предложением.
 */
export function StaleAnswerNote({
  state,
  unitLabel,
  tail,
  testId,
}: {
  state: AnswerState;
  unitLabel: string | null;
  tail: string | null;
  testId: string;
}) {
  if (state !== "family_list" && state !== "config") return null;
  const head =
    state === "family_list"
      ? `Ответ дан на прежний список семей${unitLabel ? ` ${unitLabel}` : ""}.`
      : "Ответ дан на прежней конфигурации.";
  return (
    <div data-testid={testId} className="flex items-center gap-1.5 text-xs text-warning-text">
      <Clock className="size-3.5 flex-none" aria-hidden="true" />
      <span>{tail === null ? head : `${head} ${tail}`}</span>
    </div>
  );
}

/** «закреплено вами ДД.ММ» у контекста, чью семью человек закрепил (очередь «Смена семьи»). */
export function PinnedMark({ pinnedAt }: { pinnedAt: string }) {
  return (
    <Badge
      variant="outline"
      data-testid="row-pinned-mark"
      className="border-accent-border bg-accent-soft text-accent-text"
    >
      <Pin className="size-3" aria-hidden="true" />
      {`закреплено вами ${formatDayMonth(pinnedAt)}`}
    </Badge>
  );
}

/** «вы отменили ДД.ММ» у предложенной семьи, которую человек уже отменял у этого контекста. */
export function BannedMark({ bannedAt }: { bannedAt: string }) {
  return (
    <Badge
      variant="outline"
      data-testid="row-banned-mark"
      className="border-warning-border bg-warning-soft text-warning-text"
    >
      <Ban className="size-3" aria-hidden="true" />
      {`вы отменили ${formatDayMonth(bannedAt)}`}
    </Badge>
  );
}
