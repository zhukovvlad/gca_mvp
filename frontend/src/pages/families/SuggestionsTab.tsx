import { useState } from "react";
import { Info } from "lucide-react";
import { Link } from "react-router-dom";

import { Pager } from "@/components/domain/Pager";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useChangeQueue, useJobs, useQueueStatus, useSuggestions, useUnits } from "@/services/queries";
import type {
  PreviewTarget,
  SuggestionBand,
  SuggestionsParams,
  SuggestionUnitFilter,
} from "@/types/domain";

import { ChangeQueue } from "./ChangeQueue";
import { DiscoveryBlock } from "./discovery/DiscoveryBlock";
import { ErrorsQueue } from "./ErrorsQueue";
import { ReleasableQueue } from "./ReleasableQueue";
import { BAND_LABEL } from "./labels";
import { NewQueue } from "./NewQueue";
import { FetchingBar, ListSkeleton } from "./pending";
import { PreviewDialog } from "./PreviewDialog";
import { RevisionUnitsDialog } from "./RevisionUnitsDialog";
import { SuggestionGroups } from "./SuggestionGroups";
import { SuggestionsHeader } from "./SuggestionsHeader";
import { ZoneEntryCard } from "./ZoneEntryCard";
import { ZonesQueue } from "./ZonesQueue";
import { usePersistedPageSize } from "./usePersistedPageSize";

const ANY = "any";
const NO_UNIT = "none";
const DEFAULT_PAGE_SIZE = 10;
const BAND_OPTIONS: SuggestionBand[] = ["high", "mid", "low"];
type QueueTab = "list" | "change" | "new" | "zones" | "releasable" | "err";
/** Счётчик вкладки очереди, которая ещё не загрузилась. */
const COUNTER_PLACEHOLDER = "…";

const EMPTY_ROWS: never[] = [];

const TAB_CLASS =
  "rounded-lg px-4 py-2 text-sm data-active:bg-action data-active:font-medium data-active:text-action-text";

/** Предложение, к которому привела ссылка: очередь, фильтр единицы и контекст, чья строка подсвечивается. */
export interface SuggestionTarget {
  queue: "list" | "new";
  contextId: number;
  unit: SuggestionUnitFilter | undefined;
}

/**
 * Пояснение над очередью (спека пересмотра семей §4.3, §8; тексты — макет): что сюда попадает и куда
 * идёт остальное. У остальных очередей пояснения нет.
 */
function QueueNote({ queue }: { queue: "list" | "change" }) {
  return (
    <div
      data-testid="queue-note"
      className="flex items-start gap-2.5 rounded-[10px] bg-surface-sunken px-3.5 py-2.5 text-[13px] text-fg-secondary"
    >
      <Info className="mt-0.5 size-4 flex-none text-fg-tertiary" aria-hidden="true" />
      {queue === "list" ? (
        <span>
          Здесь только контексты <b>без семьи</b>, которым ИИ не смог уверенно подобрать семью. Контексты с
          семьёй сюда больше не попадают: если ИИ в них сомневается, семья остаётся, а сомнение видно в
          Журнале ИИ, отбор «ИИ сомневается».
        </span>
      ) : (
        <span>
          Здесь только случаи, где ИИ <b>уверенно</b> возражает вашему решению: семью вы закрепили или
          отменили ИИ, а он с уверенностью не ниже порога предлагает другую. Незакреплённые контексты ИИ
          меняет сам и пишет об этом в журнал.
        </span>
      )}
    </div>
  );
}

/** Значение выбора единицы для фильтра из адреса. */
function unitSelectValue(unit: SuggestionUnitFilter | undefined): string {
  if (unit === undefined) return ANY;
  return unit === NO_UNIT ? NO_UNIT : String(unit);
}

interface SuggestionsTabProps {
  /** Перейти к семье на вкладке «Семьи» (ссылки «Открыть семью»). */
  onOpenFamily?: (familyId: number) => void;
  /** Вход по ссылке с подписи «ждёт решения администратора»: единица и предложение контекста. */
  target?: SuggestionTarget | null;
  /** Вход по ссылке `?chain=`: очередь «Зоны» с карточкой этой цепочки разделов над ней. */
  chainId?: number | null;
  /** Вход без цели и цепочки (`?tab=suggestions&queue=`): очередь, с которой открывается вкладка. */
  initialQueue?: QueueTab;
  /** Отбор единицы при входе без цели (`&queue=…&unit=` — ссылки сводки волны). */
  initialUnit?: SuggestionUnitFilter;
}

/**
 * Вкладка «Предложения» (спека semantic-suggestions §2.12): шапка со сводкой
 * очереди заданий и четыре очереди — «Семья из списка» (группы «семья + полоса
 * уверенности», фильтры единицы и полосы, «только многовладельческие»), «Смена
 * семьи» (те же фильтры; контексты уже с семьёй, спека вариантов §2.12), «Новая»
 * и «Ошибки». Фильтры и подтверждения выполняет сервер; страницы — по группам.
 * Единица фильтрует «Семью из списка», «Смену семьи» и «Новую»; у «Ошибок» её нет.
 */
export function SuggestionsTab({
  onOpenFamily,
  target = null,
  chainId = null,
  initialQueue,
  initialUnit,
}: SuggestionsTabProps = {}) {
  const [queue, setQueue] = useState<QueueTab>(
    chainId !== null ? "zones" : (target?.queue ?? initialQueue ?? "list")
  );
  const [unitFilter, setUnitFilter] = useState<string>(() => unitSelectValue(target?.unit ?? initialUnit));
  const [bandFilter, setBandFilter] = useState<string>(ANY);
  const [multiOwner, setMultiOwner] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistedPageSize(
    "gca.families.suggestions.pageSize",
    DEFAULT_PAGE_SIZE
  );
  const [preview, setPreview] = useState<{ target: PreviewTarget; unitLabel: string } | null>(null);
  const [revisionListOpen, setRevisionListOpen] = useState(false);

  const unitsQ = useUnits();
  const statusQ = useQueueStatus();

  const unitParam: SuggestionUnitFilter | undefined =
    unitFilter === ANY ? undefined : unitFilter === NO_UNIT ? NO_UNIT : Number(unitFilter);
  const params: SuggestionsParams = {
    queue: "list",
    unit: unitParam,
    band: bandFilter === ANY ? undefined : (bandFilter as SuggestionBand),
    multi_owner: multiOwner,
  };
  const queueQ = useSuggestions(params, { poll: queue === "list" });
  // Счётчики вкладок берутся из тех же запросов, что и их содержимое, поэтому
  // все очереди читаются, пока открыта другая.
  const changeQ = useChangeQueue(
    { unit: unitParam, band: params.band, multi_owner: multiOwner },
    { poll: queue === "change" }
  );
  const changeRows = changeQ.groups.reduce((sum, g) => sum + g.total, 0);
  const newQ = useSuggestions({ queue: "new", unit: unitParam }, { poll: queue === "new" });
  const errorsQ = useJobs("error", { poll: queue === "err" });
  const holdQ = useJobs("privacy_hold", { poll: queue === "err" });

  const groups = queueQ.data?.groups ?? [];
  const rowsTotal = groups.reduce((sum, g) => sum + g.total, 0);

  // Зажим страницы (тот же приём, что у ContextsTab): очередь сузилась решением
  // или фильтром, и текущая страница больше не покрывается ею.
  if (queueQ.data) {
    const lastValidPage = Math.max(1, Math.ceil(groups.length / pageSize));
    if (page > lastValidPage) setPage(lastValidPage);
  }
  const newRows = newQ.data?.items ?? EMPTY_ROWS;
  const errorRows = errorsQ.data?.items ?? EMPTY_ROWS;
  const errorsTotal = errorRows.length + (holdQ.data?.items.length ?? 0);
  // Пока у очереди нет данных (первая загрузка), счётчик — заполнитель: ноль
  // означал бы «очередь пуста», а её просто ещё не получили.
  const counter = (loaded: boolean, value: number) => (loaded ? value : COUNTER_PLACEHOLDER);
  // Перечитывание при уже показанных данных: список остаётся на месте, сверху идёт полоса.
  const refetching = {
    list: queueQ.isFetching && !queueQ.isPending,
    change: changeQ.isFetching && !changeQ.isPending,
    new: newQ.isFetching && !newQ.isPending,
    err: (errorsQ.isFetching && !errorsQ.isPending) || (holdQ.isFetching && !holdQ.isPending),
    // Очереди лестницы аналогов показывают свою полосу сами.
    zones: false,
    releasable: false,
  }[queue];
  const pageGroups = groups.slice((page - 1) * pageSize, page * pageSize);

  // Вход по ссылке: страница с группой предложения контекста открывается один раз, когда
  // очередь пришла; если предложения в очереди нет (фильтр, уже решено), показана заметка.
  const targetIndex =
    target === null ? -1 : groups.findIndex((g) => g.rows.some((r) => r.context_id === target.contextId));
  const [targetShown, setTargetShown] = useState(false);
  if (target?.queue === "list" && !targetShown && queueQ.data) {
    setTargetShown(true);
    if (targetIndex >= 0) setPage(Math.floor(targetIndex / pageSize) + 1);
  }
  // Очередь «Новая»: строка без предложения (единица без семей) предложением не считается.
  const newTargetFound =
    target !== null && newRows.some((r) => r.suggestion_id !== null && r.context_id === target.contextId);
  // Цель, однажды найденная в очереди, «не найденной» уже не становится: из очереди её
  // убирает решение администратора (отклонение, подтверждение), а не отсутствие.
  const [foundTarget, setFoundTarget] = useState<SuggestionTarget | null>(null);
  const targetPresent = target?.queue === "list" ? targetIndex >= 0 : newTargetFound;
  if (targetPresent && foundTarget !== target) setFoundTarget(target);
  const targetFound = foundTarget === target;
  const targetMissing =
    target !== null &&
    queue === target.queue &&
    (target.queue === "list" ? queueQ.data !== undefined : newQ.data !== undefined) &&
    !targetFound;

  function unitLabel(code: string | null): string {
    if (code === null) return "без единицы";
    return unitsQ.data?.find((u) => u.code === code)?.symbol ?? code;
  }

  // «Ревизия единицы…»: единица выбрана в отборе — сразу её предпросмотр, иначе список единиц без
  // точного ответа. Открытие предпросмотра денег не тратит: платит только кнопка подтверждения.
  function openRevisionPreview(unitId: number | null, unitCode: string | null) {
    setRevisionListOpen(false);
    setPreview({ target: { kind: "unit", unitId, unitCode }, unitLabel: unitLabel(unitCode) });
  }

  function openRevision() {
    if (unitFilter === ANY) {
      setRevisionListOpen(true);
      return;
    }
    if (unitFilter === NO_UNIT) {
      openRevisionPreview(null, null);
      return;
    }
    const unit = unitsQ.data?.find((u) => String(u.id) === unitFilter);
    openRevisionPreview(Number(unitFilter), unit?.code ?? null);
  }

  const revisionUnits = statusQ.data?.revision_units ?? [];
  // Число и тон — по единицам с ответом, которого нет, и без открытой волны; единица только с
  // оставленными волнами (`kept`) в список попадает, но числа и «предупреждения» не даёт.
  const revisionPending = revisionUnits.filter((u) => u.unanswered > 0 && !u.wave_open).length;
  // Цвет кнопки «Ревизия единицы…»: есть единицы без ответа — оранжевый, нет — зелёный.
  // Пока сводка не пришла — нейтральная, чтобы не показать «всё чисто» раньше времени.
  const revisionTone: "pending" | "warning" | "ok" =
    statusQ.data === undefined ? "pending" : revisionPending > 0 ? "warning" : "ok";
  const REVISION_TONE_CLASS = {
    pending: "",
    warning: "border-warning-border bg-warning-soft text-warning-text hover:bg-warning-soft/80 hover:text-warning-text",
    ok: "border-accent-border bg-accent-soft text-accent-text hover:bg-accent-soft/80 hover:text-accent-text",
  } as const;

  // Опрашивается только открытая очередь; скрытая могла устареть, пока на неё не
  // смотрели, поэтому переключение перечитывает её сразу.
  function switchQueue(next: QueueTab) {
    setQueue(next);
    if (next === "list") void queueQ.refetch();
    else if (next === "change") void changeQ.refetch();
    else if (next === "new") void newQ.refetch();
    else if (next === "zones" || next === "releasable") void statusQ.refetch();
    else {
      void errorsQ.refetch();
      void holdQ.refetch();
    }
  }

  function resetToFirstPage() {
    setPage(1);
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {statusQ.data && (
        <SuggestionsHeader
          status={statusQ.data}
          onPreview={(target, label) => setPreview({ target, unitLabel: label ?? "" })}
        />
      )}
      {statusQ.isError && (
        <EmptyState title="Ошибка загрузки" description="Не удалось получить сводку очереди." />
      )}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Tabs value={queue} onValueChange={(v) => v && switchQueue(v as QueueTab)}>
          <TabsList className="h-auto rounded-lg border border-border bg-surface p-0">
            <TabsTrigger value="list" className={TAB_CLASS}>
              Семья из списка
              <span className="ml-1 opacity-60">{counter(queueQ.data !== undefined, rowsTotal)}</span>
            </TabsTrigger>
            <TabsTrigger value="change" className={TAB_CLASS}>
              Смена семьи
              <span className="ml-1 opacity-60">{counter(changeQ.data !== undefined, changeRows)}</span>
            </TabsTrigger>
            <TabsTrigger value="new" className={TAB_CLASS}>
              Новая
              <span className="ml-1 opacity-60">{counter(newQ.data !== undefined, newRows.length)}</span>
            </TabsTrigger>
            <TabsTrigger value="zones" className={TAB_CLASS}>
              Зоны
              <span className="ml-1 opacity-60">
                {counter(statusQ.data !== undefined, statusQ.data?.zones_disputed ?? 0)}
              </span>
            </TabsTrigger>
            <TabsTrigger value="releasable" className={TAB_CLASS}>
              Можно отпустить
              <span className="ml-1 opacity-60">
                {counter(statusQ.data !== undefined, statusQ.data?.releasable_open ?? 0)}
              </span>
            </TabsTrigger>
            <TabsTrigger value="err" className={TAB_CLASS}>
              Ошибки
              <span className="ml-1 opacity-60">{counter(errorsQ.data !== undefined && holdQ.data !== undefined, errorsTotal)}</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-sm text-fg-secondary">
          {queue !== "err" && queue !== "zones" && queue !== "releasable" && (
            <div className="flex items-center gap-2">
              <Label htmlFor="suggestions-unit-filter" className="text-sm font-normal">
                Единица
              </Label>
              <Select
                value={unitFilter}
                onValueChange={(v) => {
                  setUnitFilter(v ?? ANY);
                  resetToFirstPage();
                }}
              >
                <SelectTrigger id="suggestions-unit-filter" className="w-36">
                  <SelectValue>
                    {(raw) =>
                      !raw || raw === ANY
                        ? "все"
                        : raw === NO_UNIT
                          ? "без единицы"
                          : (unitsQ.data?.find((u) => String(u.id) === raw)?.symbol ?? "все")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>все</SelectItem>
                  <SelectItem value={NO_UNIT}>без единицы</SelectItem>
                  {(unitsQ.data ?? []).map((u) => (
                    <SelectItem key={u.id} value={String(u.id)}>
                      {u.symbol}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {(queue === "list" || queue === "change") && (
            <>
            <div className="flex items-center gap-2">
              <Label htmlFor="suggestions-band-filter" className="text-sm font-normal">
                Уверенность
              </Label>
              <Select
                value={bandFilter}
                onValueChange={(v) => {
                  setBandFilter(v ?? ANY);
                  resetToFirstPage();
                }}
              >
                <SelectTrigger id="suggestions-band-filter" className="w-36">
                  <SelectValue>
                    {(raw) =>
                      !raw || raw === ANY ? "все полосы" : BAND_LABEL[raw as SuggestionBand]
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>все полосы</SelectItem>
                  {BAND_OPTIONS.map((b) => (
                    <SelectItem key={b} value={b}>
                      {BAND_LABEL[b]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-1.5">
              <Checkbox
                id="suggestions-multi-owner"
                checked={multiOwner}
                onCheckedChange={(checked) => {
                  setMultiOwner(checked === true);
                  resetToFirstPage();
                }}
              />
              <Label htmlFor="suggestions-multi-owner" className="text-sm font-normal">
                только многовладельческие
              </Label>
            </div>
            </>
          )}
        </div>

        <Button
          variant={revisionTone === "pending" ? "ghost" : "outline"}
          size="sm"
          className={`ml-auto ${REVISION_TONE_CLASS[revisionTone]}`}
          data-tone={revisionTone}
          onClick={openRevision}
        >
          Ревизия единицы…
          {revisionPending > 0 && (
            <span className="ml-1 font-semibold tabular-nums">{revisionPending}</span>
          )}
        </Button>
      </div>

      {(queue === "list" || queue === "change") && <QueueNote queue={queue} />}

      <FetchingBar active={refetching} />

      {queue === "list" && queueQ.isPending && <ListSkeleton />}

      {queue === "list" && queueQ.isError && (
        <EmptyState title="Ошибка загрузки" description="Не удалось получить очередь предложений." />
      )}

      {targetMissing && (
        <div
          data-testid="suggestion-not-found"
          className="rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
        >
          Предложение не найдено в очереди.{" "}
          <Link className="underline underline-offset-2" to={`/families?context=${target?.contextId}`}>
            Открыть карточку контекста
          </Link>
        </div>
      )}

      {queue === "list" && queueQ.data && groups.length === 0 && (
        <EmptyState
          title="Предложений нет"
          description="В этой очереди при текущих фильтрах пусто."
        />
      )}

      {queue === "list" && queueQ.data && groups.length > 0 && (
        <>
          <SuggestionGroups
            groups={pageGroups}
            unitLabel={unitLabel}
            highlightContextId={target?.queue === "list" ? target.contextId : null}
          />
          <Pager
            page={page}
            total={groups.length}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={(n) => {
              setPageSize(n);
              resetToFirstPage();
            }}
            showPageNumbers
          />
        </>
      )}

      {queue === "change" && changeQ.isPending && <ListSkeleton />}
      {queue === "change" && changeQ.isError && (
        <EmptyState title="Ошибка загрузки" description="Не удалось получить очередь «Смена семьи»." />
      )}
      {queue === "change" && changeQ.data && <ChangeQueue groups={changeQ.groups} unitLabel={unitLabel} />}

      {queue === "new" && <DiscoveryBlock unitLabel={unitLabel} unitFilter={unitParam} />}

      {queue === "new" && newQ.isPending && <ListSkeleton />}
      {queue === "new" && newQ.isError && (
        <EmptyState title="Ошибка загрузки" description="Не удалось получить очередь «Новая»." />
      )}
      {queue === "new" && newQ.data && (
        <NewQueue
          rows={newRows}
          unitLabel={unitLabel}
          onOpenFamily={onOpenFamily}
          highlightContextId={target?.queue === "new" ? target.contextId : null}
        />
      )}

      {queue === "zones" && (
        <ZonesQueue>{chainId !== null && <ZoneEntryCard chainId={chainId} />}</ZonesQueue>
      )}
      {queue === "releasable" && <ReleasableQueue />}

      {queue === "err" && (errorsQ.isPending || holdQ.isPending) && (
        <ListSkeleton />
      )}
      {queue === "err" && (errorsQ.isError || holdQ.isError) && (
        <EmptyState title="Ошибка загрузки" description="Не удалось получить задания очереди." />
      )}
      {queue === "err" && errorsQ.data && holdQ.data && (
        <ErrorsQueue
          errors={errorRows}
          hold={holdQ.data}
          unitLabel={unitLabel}
          onOpenFamily={onOpenFamily}
        />
      )}

      <RevisionUnitsDialog
        open={revisionListOpen}
        units={revisionUnits}
        unitLabel={unitLabel}
        onSelect={(unit) => openRevisionPreview(unit.unit_id, unit.unit_code)}
        onClose={() => setRevisionListOpen(false)}
      />

      <PreviewDialog
        target={preview?.target ?? null}
        unitLabel={preview?.unitLabel}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}
