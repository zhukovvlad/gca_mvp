import { useState } from "react";
import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatConfidence, formatDateTime } from "@/lib/format";
import { useConfirmSuggestions, usePinContext, useWorkFamilies } from "@/services/queries";
import type { JournalDoubt } from "@/types/domain";

import { StaleAnswerNote } from "./answerMarks";
import { CreateFamilyDialog } from "./CreateFamilyDialog";

/**
 * Карточка сомнения ИИ (спека пересмотра семей §7.3, §8; макет, «Журнал ИИ»): ИИ предлагал другую
 * семью ниже порога или новую семью. Семья осталась прежней, делать ничего не обязательно; действия
 * — «Сменить на «X»» (не закрепляет), «Закрепить «A»», «Создать семью…» (закрепляет).
 */
export function DoubtCard({ item }: { item: JournalDoubt }) {
  const confirm = useConfirmSuggestions();
  const pin = usePinContext();
  const familiesQ = useWorkFamilies();
  const [creating, setCreating] = useState(false);

  const suggested = item.suggested_family;
  const unitLabel =
    familiesQ.data?.find((family) => family.id === item.current_family.id)?.unit_symbol ?? "";
  const below = item.threshold !== null;

  return (
    <section
      data-testid="doubt-card"
      aria-label="Сомнение ИИ"
      className="grid gap-3.5 rounded-xl border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-tertiary">
        <Badge variant="outline" className="border-warning-border bg-warning-soft text-warning-text">
          ИИ сомневается
        </Badge>
        <span className="tabular-nums">{formatDateTime(item.created_at)}</span>
      </div>

      <h3 className="text-[15px] leading-snug font-semibold text-fg">{item.context.title}</h3>

      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 rounded-[10px] bg-surface-sunken p-3 text-[13px]">
        <div>
          <div className="text-[11.5px] text-fg-tertiary">сейчас</div>
          <div>{item.current_family.title}</div>
        </div>
        <span className="text-fg-tertiary">?</span>
        <div>
          <div className="text-[11.5px] text-fg-tertiary">ИИ предлагает</div>
          <div>{suggested !== null ? suggested.title : `новую семью «${item.new_family_name ?? ""}»`}</div>
        </div>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1 text-[13px]">
        <dt className="text-fg-tertiary">Уверенность</dt>
        <dd className="tabular-nums">
          {below
            ? `${formatConfidence(item.confidence)} — ниже порога ${formatConfidence(item.threshold)}`
            : formatConfidence(item.confidence)}
        </dd>
      </dl>

      <div className="border-l-[3px] border-border py-2.5 pl-3 text-[13px] text-fg-secondary italic">
        Пояснение ИИ: {item.reason}
      </div>

      <StaleAnswerNote
        state={item.answer_state}
        unitLabel={unitLabel || null}
        tail="Сменить на предложенную можно и сейчас — назначение не закрепится."
        testId="doubt-stale-note"
      />

      <div className="grid gap-2 border-t border-border-subtle pt-3">
        <p className="text-[12.5px] text-fg-secondary">
          {suggested === null
            ? "Семья остаётся прежней. Такие ответы — материал для следующей фичи, где ИИ сам предлагает новые семьи."
            : "Делать ничего не обязательно: семья остаётся прежней. Следующая волна спросит ИИ снова."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {suggested !== null && (
            <Button
              variant="outline"
              disabled={confirm.isPending || pin.isPending}
              loading={confirm.isPending}
              onClick={() =>
                confirm.mutate({
                  ids: [item.suggestion_id],
                  familyTitle: suggested.title,
                  leftCount: 0,
                  change: true,
                })
              }
            >
              {`Сменить на «${suggested.title}»`}
            </Button>
          )}
          {suggested === null && (
            <Button variant="outline" onClick={() => setCreating(true)}>
              Создать семью…
            </Button>
          )}
          <Button
            variant="outline"
            disabled={confirm.isPending || pin.isPending}
            loading={pin.isPending}
            onClick={() => pin.mutate({ contextId: item.context.id })}
          >
            {`Закрепить «${item.current_family.title}»`}
          </Button>
          <Link to={`/families?context=${item.context.id}`} className={buttonVariants({ variant: "link" })}>
            Открыть контекст →
          </Link>
        </div>
      </div>

      <CreateFamilyDialog
        row={
          creating
            ? {
                suggestion_id: item.suggestion_id,
                context_id: item.context.id,
                title: item.context.title,
                unit_code: null,
                article: item.context.article,
                path: item.context.path,
                new_family_name: item.new_family_name,
                is_system: false,
                confidence: item.confidence,
                reason: item.reason,
                multi_owner: false,
                answer_state: item.answer_state,
                pinned_at: null,
                banned_at: null,
              }
            : null
        }
        unitLabel={unitLabel}
        onClose={() => setCreating(false)}
      />
    </section>
  );
}
