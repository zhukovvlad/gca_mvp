import { AlertTriangle, MoreHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AnalogRail } from "@/components/ui-domain/AnalogRail";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { PriceStrip } from "@/pages/contracts/PriceStrip";
import {
  ACTION_NOT_ERROR,
  ACTION_PRICE_ERROR,
  checkedLine,
  factorText,
  HINT_LINK,
  HINT_LINK_NOTE,
  HINT_TITLE,
  HINT_TWIN_TITLE,
  hintListHref,
  hintSentence,
  NOT_ERROR_SUBMIT,
  NOT_ERROR_TITLE,
  notErrorScopeText,
  STRIP_NOMINAL_NOTE,
  SUSPICION_CHANGED_NOTICE,
} from "@/pages/contracts/suspiciousCopy";
import { apiErrorCode, SUSPICION_CHANGED_CODE, useSetLumpSum, useSetMark, useSetNotError } from "@/services/queries";
import type { AnalogSuspicion, Decimal, LineIds, MarkKind, OurPriceAnalog, ZoneScope } from "@/types/domain";

import { LineWhere } from "./LineWhere";
import { MarkDialog } from "./MarkDialog";
import { cellPriceTitle, formatCellPrice, formatMoney, pick, type VatView } from "./money";
import {
  ANALOG_CHECK_PRICE,
  ANALOG_FIRST,
  ANALOG_MAKE_TARGET,
  analogOutlierNote,
  ANALOGS_EMPTY,
  ANALOGS_LESS,
  ANALOGS_NOMINAL_TITLE,
  ANALOGS_RAIL_LABEL,
  analogsMore,
  analogZoneBadge,
  LUMP_ANALOG_ACTION,
  LUMP_ANALOG_CONFIRM_CANCEL,
  LUMP_ANALOG_CONFIRM_TITLE,
  lumpAnalogConfirm,
  MARK_ACTION,
  MARK_DIALOG_TITLE,
  MARK_MENU_LABEL,
  MARK_MENU_TRIGGER,
  markScopeText,
  periodRu,
  sideText,
  TARGET_CARD,
} from "./ourPriceCopy";
import { releasedValueText } from "./paramsCopy";
import { RailTag } from "./RailTag";
import type { TargetStrategy } from "./targetSelection";

export interface AnalogsTableProps {
  analogs: OurPriceAnalog[];
  vat: VatView;
  /** «Сделать целью» — только `admin` и только у сравнимой строки. */
  canChoose: boolean;
  /** Аналог, на который цель указывает сейчас (закреплённый или по стратегии): у него метка «цель». */
  targetAnalogId: number | null;
  /** Закреплённый аналог (цель — именно он): кнопки «сделать целью» у него нет. */
  pinnedAnalogId: number | null;
  /** Аналог, на который указывает «с этим подрядчиком»: у него одноимённая метка. */
  contractorAnalogId: number | null;
  /** Цель сохраняется: кнопки выбора погашены. */
  busy: boolean;
  onChoose: (analogId: number) => void;
  /** Отпускаемые параметры ступени 2/4 (`analog_columns`): у каждого аналога - значение по порядку; пусто - колонок нет. */
  columns: Array<{ name: string }>;
  /** Область подбора ступени: при `other` и `any` у каждого аналога метка его зоны. */
  zoneScope: ZoneScope;
  /** Меню аналога («это комплект», «не аналог в этом тендере», «ошибка в цене») — только `admin` (спека «Не аналог» §8 п. 1). */
  canLump?: boolean;
  /** Строка КП панели: от неё тендерная отметка берёт ключ формы. */
  ids: LineIds;
  /** Строка формы словами для окна тендерной отметки: «наименование, единица». */
  formLabel: string;
  /** Адрес «Открыть в смете» для аналога (договор, строка); нет — ссылки нет. */
  openHref?: (contractId: number, analogId: number) => string;
  /** КП на линии договоров; `null` — цены КП нет, станции участника нет. */
  kp?: { net: Decimal; node: ReactNode; no?: number } | null;
}

const DASH = "—";

interface AnalogHintProps {
  analog: OurPriceAnalog;
  suspicion: AnalogSuspicion;
  /** Только `admin`: ссылка в список и кнопки решений. */
  canAct: boolean;
  disabled: boolean;
  onPriceError: () => void;
  onTender: () => void;
  onNotError: () => void;
}

/**
 * Подсказка «подозрительная цена» у аналога (спека подозрительных строк §5 п. 4; макет, раздел 3).
 * Цифры — только из `suspicion` (номинальное нетто без НДС и индексации): режим панели их не меняет.
 */
function AnalogHint({ analog, suspicion, canAct, disabled, onPriceError, onTender, onNotError }: AnalogHintProps) {
  const outlierFacts = suspicion.facts.filter((fact) => fact.kind === "outlier");
  const line = { unit: analog.unit, net: suspicion.net };
  return (
    <div
      data-testid={`analog-hint-${analog.analog_id}`}
      data-kind={suspicion.facts[0]?.kind}
      className="grid min-w-0 gap-1.5 rounded-[10px] border border-warning-border bg-warning-soft p-2.5"
    >
      {suspicion.facts.map((fact, index) => (
        <div key={index} className="flex min-w-0 items-start gap-2">
          {fact.kind === "outlier" && (
            <span
              data-testid="analog-hint-factor"
              className="shrink-0 text-[34px] leading-none font-semibold tracking-tight whitespace-nowrap text-warning tabular-nums"
            >
              {factorText(fact.ratio, fact.direction)}
            </span>
          )}
          <span className="min-w-0 text-xs break-words text-warning-text">
            <b>{fact.kind === "outlier" ? HINT_TITLE : `${HINT_TITLE} — ${HINT_TWIN_TITLE}`}</b>
            {fact.kind === "outlier" ? " — " : ": "}
            {hintSentence(fact, line)}
          </span>
        </div>
      ))}
      {outlierFacts.length > 0 && suspicion.prices !== null && suspicion.net !== null && (
        <PriceStrip prices={suspicion.prices} net={suspicion.net} compact />
      )}
      <p className="text-2xs text-fg-secondary">{STRIP_NOMINAL_NOTE}</p>
      {canAct && (
        <>
          <div className="text-xs">
            <a
              href={hintListHref(analog.analog_id)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-action underline underline-offset-2"
            >
              {HINT_LINK}
            </a>{" "}
            <span className="text-2xs text-fg-tertiary">{HINT_LINK_NOTE}</span>
          </div>
          <div data-testid="analog-hint-actions" className="flex flex-wrap gap-1.5">
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onPriceError}>
              {ACTION_PRICE_ERROR}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onTender}>
              {MARK_ACTION.tender}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onNotError}>
              {ACTION_NOT_ERROR}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Метки стратегий аналога в порядке: низкая, свежая, с подрядчиком. */
function marksOf(a: OurPriceAnalog, contractorAnalogId: number | null): TargetStrategy[] {
  const marks: TargetStrategy[] = [];
  if (a.is_lowest) marks.push("lowest");
  if (a.is_freshest) marks.push("freshest");
  if (a.analog_id === contractorAnalogId) marks.push("contractor");
  return marks;
}

/**
 * Показанные и спрятанные станции: помеченные и цель видны всегда, остаток мест занимают самые
 * дешёвые. Цены сравниваются строками, без арифметики.
 */
function split(analogs: OurPriceAnalog[], contractorAnalogId: number | null, targetAnalogId: number | null) {
  const byPrice = [...analogs].sort((a, b) => compareDecimalStrings(a.price.net, b.price.net) ?? 0);
  const marked = byPrice.filter(
    (a) => a.analog_id === targetAnalogId || marksOf(a, contractorAnalogId).length > 0
  );
  const free = Math.max(0, ANALOG_FIRST - marked.length);
  const filled = byPrice.filter((a) => !marked.includes(a)).slice(0, free);
  const first = byPrice.filter((a) => marked.includes(a) || filled.includes(a));
  return { byPrice, first, rest: byPrice.filter((a) => !first.includes(a)) };
}

/**
 * Справка аналогов панели работы: станции на линии по возрастанию цены, КП на своём месте. Раскрытие
 * станции — наименование, «где строка» и действия. Цель закрепляется только у аналога остатка
 * (`selectable`) — у любого, в том числе с меткой стратегии.
 */
export function AnalogsTable({
  analogs,
  vat,
  canChoose,
  targetAnalogId,
  pinnedAnalogId,
  contractorAnalogId,
  busy,
  onChoose,
  columns,
  zoneScope,
  canLump = false,
  ids,
  formLabel,
  openHref,
  kp = null,
}: AnalogsTableProps) {
  const [open, setOpen] = useState(false);
  const [pendingLump, setPendingLump] = useState<OurPriceAnalog | null>(null);
  const [pendingMark, setPendingMark] = useState<{ kind: MarkKind; analog: OurPriceAnalog } | null>(null);
  const [pendingNotError, setPendingNotError] = useState<OurPriceAnalog | null>(null);
  const setLump = useSetLumpSum();
  const setMark = useSetMark();
  const setNotError = useSetNotError();
  if (analogs.length === 0) {
    return (
      <p data-testid="analogs-empty" className="text-sm text-fg-secondary">
        {ANALOGS_EMPTY}
      </p>
    );
  }
  const { byPrice, first, rest } = split(analogs, contractorAnalogId, targetAnalogId);
  const showZone = zoneScope !== "own";
  const shown = open ? byPrice : first;

  const station = (a: OurPriceAnalog) => {
    const price = pick(a.price, vat);
    const nominal = pick(a.nominal, vat);
    const outlier = a.outlier_ratio !== null;
    const isTarget = a.analog_id === targetAnalogId;
    const marks = marksOf(a, contractorAnalogId);
    return (
      <Collapsible data-testid={`analog-${a.analog_id}`} data-outlier={outlier ? "true" : undefined}>
        <div className="flex items-start gap-1.5">
          <CollapsibleTrigger
            data-testid={`analog-head-${a.analog_id}`}
            className="flex min-w-0 flex-1 cursor-pointer items-start justify-between gap-2.5 rounded-sm px-1.5 py-2 text-left hover:bg-surface-hover"
          >
            <span className="min-w-0">
              <b className="font-semibold">{a.object_title}</b>{" "}
              <span data-testid={`analog-date-${a.analog_id}`} className="text-fg-secondary">
                {periodRu(a.period)}
              </span>{" "}
              <span className="inline-flex flex-wrap gap-1 align-middle">
                {marks.map((m) => (
                  <RailTag key={m} kind={m}>
                    {TARGET_CARD[m]}
                  </RailTag>
                ))}
                {isTarget && <RailTag kind="target">{TARGET_CARD.target}</RailTag>}
                {showZone && (
                  <RailTag testId={`analog-zone-${a.analog_id}`}>{analogZoneBadge(a.zone)}</RailTag>
                )}
              </span>
              {(a.suspicion !== null || outlier) && (
                <span className="ml-1 inline-flex items-center gap-1 text-[13px] whitespace-nowrap text-warning">
                  <AlertTriangle aria-hidden="true" className="size-3" />
                  {a.suspicion !== null ? ANALOG_CHECK_PRICE : analogOutlierNote(a.outlier_ratio as string)}
                </span>
              )}
            </span>
            <b
              data-testid={`analog-price-${a.analog_id}`}
              className="flex-none font-semibold whitespace-nowrap tabular-nums"
              title={
                [
                  price === null ? undefined : cellPriceTitle(price),
                  nominal !== null && price !== nominal
                    ? `${ANALOGS_NOMINAL_TITLE}: ${formatMoney(nominal, "")}`
                    : undefined,
                ]
                  .filter((part) => part !== undefined)
                  .join("; ") || undefined
              }
            >
              {price === null ? DASH : formatCellPrice(price)}
            </b>
          </CollapsibleTrigger>
          {canLump ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="mt-1 size-7 flex-none"
                    data-testid={`analog-menu-${a.analog_id}`}
                    aria-label={MARK_MENU_TRIGGER}
                    disabled={setLump.isPending || setMark.isPending}
                  />
                }
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-56">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{MARK_MENU_LABEL}</DropdownMenuLabel>
                  <DropdownMenuItem data-testid={`analog-lump-${a.analog_id}`} onClick={() => setPendingLump(a)}>
                    {LUMP_ANALOG_ACTION}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid={`analog-mark-tender-${a.analog_id}`}
                    onClick={() => setPendingMark({ kind: "tender", analog: a })}
                  >
                    {MARK_ACTION.tender}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid={`analog-mark-price-error-${a.analog_id}`}
                    onClick={() => setPendingMark({ kind: "price_error", analog: a })}
                  >
                    {MARK_ACTION.price_error}
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span aria-hidden="true" className="size-7 flex-none" />
          )}
        </div>
        <CollapsibleContent keepMounted>
          <div className="grid min-w-0 gap-2 pr-[34px] pb-3 pl-1.5 text-[13px]">
            <p className="text-fg-secondary">
              дог. {a.number} · {a.contractor_title}
            </p>
            <p
              data-testid={`analog-title-${a.analog_id}`}
              className="leading-[1.45] break-words text-fg before:text-fg-tertiary before:content-['«'] after:text-fg-tertiary after:content-['»']"
              title={a.title}
            >
              {a.title}
            </p>
            {outlier && <p className="text-warning-text">{analogOutlierNote(a.outlier_ratio as string)}</p>}
            {a.suspicion !== null && (
              <AnalogHint
                analog={a}
                suspicion={a.suspicion}
                canAct={canLump}
                disabled={setLump.isPending || setMark.isPending || setNotError.isPending}
                onPriceError={() => setPendingMark({ kind: "price_error", analog: a })}
                onTender={() => setPendingMark({ kind: "tender", analog: a })}
                onNotError={() => setPendingNotError(a)}
              />
            )}
            {a.suspicion === null &&
              a.not_error.map((decision, index) => (
                <p key={index} data-testid="analog-checked" className="text-2xs break-words text-fg-tertiary">
                  {checkedLine(decision)}
                </p>
              ))}
            {columns.length > 0 && (
              <dl data-testid={`analog-released-${a.analog_id}`} className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                {columns.map((column, i) => {
                  const released = a.released_values[i];
                  if (released === undefined) return null;
                  return (
                    <div key={column.name} className="flex gap-1">
                      <dt data-testid="analog-released-name" className="text-fg-secondary">
                        {column.name}
                      </dt>
                      <dd
                        data-testid="analog-released-value"
                        data-differs={released.differs ? "true" : undefined}
                        className={cn(released.differs && "rounded-sm bg-warning-soft px-1 text-warning-text")}
                      >
                        {releasedValueText(released)}
                        {released.side !== null && (
                          <>
                            <span aria-hidden="true">{released.side === "up" ? " ↑" : " ↓"}</span>
                            <span className="sr-only">{sideText(released.side)}</span>
                          </>
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
            <LineWhere
              article={a.article}
              chapterPath={a.chapter_path}
              scope="contract"
              openHref={openHref?.(a.contract_id, a.analog_id)}
            />
            {canChoose && a.selectable && a.analog_id !== pinnedAnalogId && (
              <div>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onChoose(a.analog_id)}>
                  <span aria-hidden="true">◎</span>
                  {ANALOG_MAKE_TARGET}
                </Button>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    );
  };

  return (
    <div data-testid="analogs-table">
      <AnalogRail
        text={ANALOGS_RAIL_LABEL}
        kp={kp}
        stations={shown.map((a) => ({
          id: a.analog_id,
          net: a.price.net,
          target: a.analog_id === targetAnalogId,
          node: station(a),
        }))}
        more={
          rest.length === 0
            ? null
            : {
                net: rest[0].price.net,
                node: (
                  <Button
                    type="button"
                    variant="link"
                    aria-expanded={open}
                    data-testid="analogs-more"
                    className="h-auto cursor-pointer p-0 font-medium text-fg underline underline-offset-2"
                    onClick={() => setOpen((value) => !value)}
                  >
                    {open ? ANALOGS_LESS : analogsMore(rest.length)}
                  </Button>
                ),
              }
        }
      />
      {canLump && (
        <MarkDialog
          kind={pendingMark?.kind ?? "tender"}
          title={MARK_DIALOG_TITLE[pendingMark?.kind ?? "tender"]}
          scopeText={
            pendingMark === null
              ? ""
              : markScopeText(
                  pendingMark.kind,
                  { title: pendingMark.analog.title, objectTitle: pendingMark.analog.object_title },
                  formLabel,
                  ids.tenderId
                )
          }
          open={pendingMark !== null}
          onOpenChange={(next) => {
            if (!next) setPendingMark(null);
          }}
          busy={setMark.isPending}
          onSubmit={(reason) => {
            if (pendingMark === null) return;
            setMark.mutate(
              { ...ids, kind: pendingMark.kind, positionItemId: pendingMark.analog.analog_id, reason },
              { onSuccess: () => setPendingMark(null) }
            );
          }}
        />
      )}
      {canLump && (
        <MarkDialog
          kind="not_error"
          title={NOT_ERROR_TITLE}
          submitLabel={NOT_ERROR_SUBMIT}
          scopeText={
            pendingNotError?.suspicion
              ? notErrorScopeText(
                  { title: pendingNotError.title, objectTitle: pendingNotError.object_title },
                  pendingNotError.suspicion.facts,
                  pendingNotError.unit
                )
              : ""
          }
          open={pendingNotError !== null}
          onOpenChange={(next) => {
            if (!next) setPendingNotError(null);
          }}
          busy={setNotError.isPending}
          onSubmit={(reason) => {
            if (pendingNotError?.suspicion == null) return;
            setNotError.mutate(
              {
                positionItemId: pendingNotError.analog_id,
                reason,
                bases: pendingNotError.suspicion.facts.map((fact) => fact.basis),
              },
              {
                onSuccess: () => setPendingNotError(null),
                onError: (error) => {
                  if (apiErrorCode(error) !== SUSPICION_CHANGED_CODE) return;
                  setPendingNotError(null);
                  toast.error(SUSPICION_CHANGED_NOTICE);
                },
              }
            );
          }}
        />
      )}
      {canLump && (
        <AlertDialog
          open={pendingLump !== null}
          onOpenChange={(next) => {
            if (!next) setPendingLump(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{LUMP_ANALOG_CONFIRM_TITLE}</AlertDialogTitle>
              <AlertDialogDescription data-testid="analog-lump-confirm">
                {pendingLump !== null && lumpAnalogConfirm(pendingLump.title)}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel render={<Button variant="outline">{LUMP_ANALOG_CONFIRM_CANCEL}</Button>} />
              <Button
                data-testid="analog-lump-confirm-ok"
                onClick={() => {
                  if (pendingLump !== null) setLump.mutate({ id: pendingLump.analog_id, verdict: "lump" });
                  setPendingLump(null);
                }}
              >
                {LUMP_ANALOG_ACTION}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
