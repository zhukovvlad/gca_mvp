import { Fragment, useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { formatDate } from "@/lib/format";
import { useClearMark } from "@/services/queries";
import type { ExcludedAnalog, LineIds, MarkView, WorkRung } from "@/types/domain";

import { groupByStep, stepKey } from "./excludedModel";

import { LineWhere } from "./LineWhere";
import { cellPriceTitle, formatCellPrice, pick, type VatView } from "./money";
import {
  EXCLUDED_HINT,
  excludedPairLabel,
  excludedTitle,
  excludedWouldBe,
  MARK_CANCEL,
  MARK_CLEAR,
  EXCLUDED_RETURN,
  MARK_CLEAR_CONFIRM_OK,
  MARK_CLEAR_CONFIRM_TITLE,
  MARK_KIND_LABEL,
  markClearConfirmText,
  periodRu,
} from "./ourPriceCopy";

const DASH = "—";

interface ExcludedAnalogsProps {
  items: ExcludedAnalog[];
  /** Ступень, на которой подбор остановился; `null` — аналогов нет (причина «исключены вручную»). */
  workRung: WorkRung | null;
  vat: VatView;
  /** «Снять» — только `admin`. */
  canEdit: boolean;
  ids: LineIds;
  /** Семья строки КП: называется в подтверждении снятия «ошибки в цене». */
  family?: string | null;
  /** Адрес «Открыть в смете» для исключённого аналога (договор, строка); нет — ссылки нет. */
  openHref?: (contractId: number, analogId: number) => string;
}

/**
 * «Исключены (N)» (спека «Не аналог» §8 п. 2): свёрнутый список строк договоров, которые без отметок
 * стояли бы в аналогах, с отметками по отдельности и их «Снять». У строки без ступени список раскрыт
 * сразу: это всё, что есть у строки. Нет исключённых — блока нет.
 */
export function ExcludedAnalogs({ items, workRung, vat, canEdit, ids, family = null, openHref }: ExcludedAnalogsProps) {
  const clear = useClearMark();
  const [pendingClear, setPendingClear] = useState<ExcludedAnalog | null>(null);
  if (items.length === 0) return null;
  const groups = groupByStep(items);
  const workKey = workRung === null ? null : stepKey({ rung: workRung.no, zone_scope: workRung.zone_scope });

  const clearButton = (item: ExcludedAnalog, mark: MarkView) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 flex-none text-xs"
      title={MARK_CLEAR[mark.kind]}
      disabled={clear.isPending}
      onClick={() => {
        if (mark.kind === "price_error") setPendingClear(item);
        else clear.mutate({ ...ids, kind: "tender", positionItemId: item.analog_id });
      }}
    >
      {EXCLUDED_RETURN}
    </Button>
  );

  const row = (item: ExcludedAnalog) => {
    const price = pick(item.price, vat);
    return (
      <div
        key={item.analog_id}
        data-testid={`excluded-${item.analog_id}`}
        className="grid gap-1 border-t border-border-subtle py-2 text-[13px]"
      >
        <div className="flex items-start justify-between gap-2.5">
          <span className="min-w-0">
            <b className="font-semibold">{item.object_title}</b>{" "}
            <span className="text-fg-secondary">
              {periodRu(item.period)} · дог. {item.number} · {item.contractor_title}
            </span>
          </span>
          <b
            data-testid={`excluded-price-${item.analog_id}`}
            className="flex-none font-semibold whitespace-nowrap tabular-nums"
            title={price === null ? undefined : cellPriceTitle(price)}
          >
            {price === null ? DASH : formatCellPrice(price)}
          </b>
        </div>
        <p
          className="leading-[1.45] break-words text-fg before:text-fg-tertiary before:content-['«'] after:text-fg-tertiary after:content-['»']"
          title={item.title}
        >
          {item.title}
        </p>
        <LineWhere
          article={item.article}
          chapterPath={item.chapter_path}
          scope="contract"
          openHref={openHref?.(item.contract_id, item.analog_id)}
        />
        {workKey !== null && stepKey(item.step) !== workKey && (
          <p className="text-xs text-fg-secondary">{excludedWouldBe(item.step)}</p>
        )}
        {item.marks.map((mark) => (
          <div
            key={mark.kind}
            data-testid={`excluded-mark-${item.analog_id}`}
            className="flex items-start justify-between gap-2.5"
          >
            <p className="min-w-0 break-words text-xs text-fg-secondary">
              <span className="font-medium">{MARK_KIND_LABEL[mark.kind]}</span> · «{mark.reason}» · {mark.set_by.email} ·{" "}
              {formatDate(mark.set_at)}
            </p>
            {canEdit && clearButton(item, mark)}
          </div>
        ))}
      </div>
    );
  };

  return (
    <Collapsible
      defaultOpen={workRung === null}
      data-testid="excluded-list"
      className="space-y-1"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" className="-ml-2 font-semibold" />}>
          {excludedTitle(items.length)}
        </CollapsibleTrigger>
        {workRung !== null && <span className="text-xs text-fg-secondary">{EXCLUDED_HINT}</span>}
      </div>
      <CollapsibleContent>
        <div>
          {groups.map((group) => (
            <Fragment key={stepKey(group.step)}>
              {groups.length > 1 && (
                <p data-testid="excluded-pair" className="text-xs text-fg-tertiary">
                  {excludedPairLabel(group.step)}
                </p>
              )}
              {group.items.map(row)}
            </Fragment>
          ))}
        </div>
      </CollapsibleContent>
      <AlertDialog
        open={pendingClear !== null}
        onOpenChange={(next) => {
          if (!next) setPendingClear(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{MARK_CLEAR_CONFIRM_TITLE}</AlertDialogTitle>
            <AlertDialogDescription data-testid="excluded-clear-confirm">
              {pendingClear !== null &&
                markClearConfirmText(
                  { title: pendingClear.title, objectTitle: pendingClear.object_title },
                  family,
                  pendingClear.marks.some((m) => m.kind === "tender") ? ids.tenderId : null
                )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline">{MARK_CANCEL}</Button>} />
            <Button
              type="button"
              onClick={() => {
                if (pendingClear !== null) {
                  clear.mutate({ ...ids, kind: "price_error", positionItemId: pendingClear.analog_id });
                }
                setPendingClear(null);
              }}
            >
              {MARK_CLEAR_CONFIRM_OK}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Collapsible>
  );
}
