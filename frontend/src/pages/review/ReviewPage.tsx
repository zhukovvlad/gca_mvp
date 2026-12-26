import { useState } from "react";
import { ArrowDownWideNarrow, ArrowUpAZ, Search } from "lucide-react";

import { Pager } from "@/components/domain/Pager";
import { MergeTargetDialog } from "@/components/review/MergeTargetDialog";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { FilterPill } from "@/components/ui-domain/FilterPill";
import { PageHeader } from "@/components/ui-domain/PageHeader";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Surface } from "@/components/ui-domain/Surface";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useUnitSymbol } from "@/hooks/useUnitSymbol";
import { pluralRu } from "@/lib/format";
import { useDebounce } from "@/lib/useDebounce";
import {
  useBatchReviewKind,
  useReviewQueue,
  useSetReviewKind,
  useUnits,
} from "@/services/queries";
import { MAX_REVIEW_BATCH, type ManualKind, type ReviewQueueItem, type ReviewSort } from "@/types/domain";

const PAGE_SIZE = 50;
const ALL_UNITS = "all";
const NO_UNIT = "none";

/** Разметка «не работа», ждущая подтверждения: одна строка или весь выбранный пакет. */
type PendingMark = { kind: "HEADER" | "TRASH"; item: ReviewQueueItem | null };

const MARK_TEXT = {
  TRASH: { title: "Пометить как мусор?", action: "Пометить мусором", as: "мусором" },
  HEADER: { title: "Пометить как заголовок?", action: "Пометить заголовком", as: "заголовком" },
} as const;

const positionsText = (n: number) => `${n} позици${n % 10 === 1 && n % 100 !== 11 ? "ю" : pluralRu(n) === "а" ? "и" : "й"}`;

/**
 * Экран «Ручной матчинг» (AGENTS.md §7.2, §5).
 *
 * Очередь на реальной смете начинается с ~1100 строк, поэтому (решение §6.5):
 * пагинация серверная, сортировка по умолчанию — по числу ссылающихся позиций
 * (сначала самые «тяжёлые» работы: их разбор даёт наибольший прирост метрики §10),
 * есть фильтр по единице и подстроке, и есть **пакетная разметка** — первичный
 * разбор это в основном отсев не-работ, а построчно это тысяча нажатий.
 *
 * Строки, на которые не ссылается ни одна позиция, сервер не отдаёт вовсе
 * (решение §6.3) — решать по ним нечего.
 *
 * Права: ручной матчинг принадлежит и `member` (§3), поэтому admin-проверок здесь нет.
 */
export default function ReviewPage() {
  const [searchInput, setSearchInput] = useState("");
  const [unitFilter, setUnitFilter] = useState<string>(ALL_UNITS);
  const [sort, setSort] = useState<ReviewSort>("positions");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<number, number>>(new Map());
  const [pending, setPending] = useState<PendingMark | null>(null);
  const [mergeItem, setMergeItem] = useState<ReviewQueueItem | null>(null);

  const search = useDebounce(searchInput, 300);
  const unitsQ = useUnits();
  const queueQ = useReviewQueue({
    q: search || undefined,
    unit_id: unitFilter !== ALL_UNITS && unitFilter !== NO_UNIT ? Number(unitFilter) : undefined,
    without_unit: unitFilter === NO_UNIT || undefined,
    sort,
    page,
    page_size: PAGE_SIZE,
  });

  const unitSymbol = useUnitSymbol();
  const setKind = useSetReviewKind();
  const batchKind = useBatchReviewKind();

  const data = queueQ.data;
  const items = data?.items ?? [];
  const allOnPageSelected = items.length > 0 && items.every((item) => selected.has(item.id));

  function resetPage() {
    setPage(1);
    setSelected(new Map());
  }

  // Значение — число позиций строки: выделение живёт поверх страниц, и подтверждение
  // пакета обязано назвать их и для строк, которых сейчас на экране нет.
  function toggle(item: ReviewQueueItem) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, item.position_count);
      return next;
    });
  }

  function toggleAllOnPage() {
    setSelected((prev) => {
      const next = new Map(prev);
      if (allOnPageSelected) items.forEach((item) => next.delete(item.id));
      else items.forEach((item) => next.set(item.id, item.position_count));
      return next;
    });
  }

  // Выделение живёт поверх страниц (оператор может набрать мусор с нескольких),
  // поэтому упереться в серверный потолок реально — и объяснить это надо здесь.
  const batchTooLarge = selected.size > MAX_REVIEW_BATCH;

  async function applyBatch(kind: ManualKind) {
    if (selected.size === 0 || batchTooLarge) return;
    try {
      await batchKind.mutateAsync({ ids: [...selected.keys()], kind });
    } catch {
      // Причина уже в тосте (`toastApiError`). Выделение НЕ снимаем: пакет не
      // применился, и человеку нужно повторить его — возможно, сняв часть строк.
      //
      // `try/catch` здесь обязателен, а не для красоты: вызов идёт как
      // `void applyBatch(...)`, и без перехвата отказ `mutateAsync` становился
      // необработанным отклонением промиса. Vitest на такое ругается прямо
      // («might cause false positive tests»), а в браузере это шум в консоли.
      return;
    }
    // Разобранные строки ушли из очереди — выделение больше ни к чему не
    // относится, и оставить его значило бы применить следующее действие к
    // строкам, которых на экране уже нет.
    setSelected(new Map());
  }

  function confirmMark() {
    if (!pending) return;
    const { kind, item } = pending;
    setPending(null);
    if (item) setKind.mutate({ toReviewId: item.id, kind });
    else void applyBatch(kind);
  }

  const selectedPositions = [...selected.values()].reduce((sum, n) => sum + n, 0);

  return (
    <div className="container-wide py-8">
      <PageHeader
        serif
        title="Ручной матчинг"
        subtitle={
          data
            ? `В очереди работ: ${data.total}`
            : "Работы, которые матчинг не смог опознать автоматически"
        }
      />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <InputGroup className="max-w-sm flex-1">
          <InputGroupInput
            aria-label="Поиск по названию работы"
            placeholder="Название работы"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              resetPage();
            }}
          />
          <InputGroupAddon align="inline-start">
            <Search size={13} />
          </InputGroupAddon>
        </InputGroup>

        <Select
          value={unitFilter}
          onValueChange={(value: string | null) => {
            setUnitFilter(value ?? ALL_UNITS);
            resetPage();
          }}
        >
          <SelectTrigger className="w-48" aria-label="Единица измерения">
            <SelectValue>
              {(raw) => {
                if (!raw || raw === ALL_UNITS) return "Все единицы";
                if (raw === NO_UNIT) return "Без единицы";
                return unitsQ.data?.find((u) => String(u.id) === raw)?.name ?? "Все единицы";
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_UNITS}>Все единицы</SelectItem>
            <SelectItem value={NO_UNIT}>Без единицы</SelectItem>
            {(unitsQ.data ?? []).map((unit) => (
              <SelectItem key={unit.id} value={String(unit.id)}>
                {unit.name} ({unit.symbol})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-2">
          <FilterPill
            active={sort === "positions"}
            label="По весу"
            onClick={() => {
              setSort("positions");
              resetPage();
            }}
          />
          <FilterPill
            active={sort === "title"}
            label="По названию"
            onClick={() => {
              setSort("title");
              resetPage();
            }}
          />
          {sort === "positions" ? (
            <ArrowDownWideNarrow className="size-4 text-fg-tertiary" aria-hidden />
          ) : (
            <ArrowUpAZ className="size-4 text-fg-tertiary" aria-hidden />
          )}
        </div>
      </div>

      {selected.size > 0 && (
        <Surface className="mt-4 flex flex-wrap items-center gap-3" tone="sunken">
          <span className="text-sm text-fg">Выбрано строк: {selected.size}</span>
          {batchTooLarge && (
            <span role="alert" className="text-sm text-warning-text">
              За один раз можно разметить не больше {MAX_REVIEW_BATCH} строк — пакет
              держит их заблокированными до конца транзакции. Снимите лишние.
            </span>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void applyBatch("POSITION")}
              disabled={batchKind.isPending || batchTooLarge}
            >
              Утвердить как работы
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setPending({ kind: "HEADER", item: null })}
              disabled={batchKind.isPending || batchTooLarge}
            >
              Пометить заголовками
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => setPending({ kind: "TRASH", item: null })}
              disabled={batchKind.isPending || batchTooLarge}
            >
              В мусор
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Map())}>
              Снять выделение
            </Button>
          </div>
        </Surface>
      )}

      <div className="mt-4">
        {queueQ.isPending && (
          <Surface padding="none">
            <div className="space-y-3 p-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          </Surface>
        )}

        {queueQ.isError && (
          <EmptyState title="Ошибка загрузки" description="Не удалось получить очередь." />
        )}

        {data && items.length === 0 && (
          <EmptyState
            title="Очередь пуста"
            description="Все работы опознаны. Очередь наполнится при следующей загрузке сметы."
          />
        )}

        {data && items.length > 0 && (
          <>
            <Surface padding="none" className="overflow-x-auto">
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        aria-label="Выбрать все строки на странице"
                        checked={allOnPageSelected}
                        onCheckedChange={toggleAllOnPage}
                      />
                    </TableHead>
                    <TableHead>Работа</TableHead>
                    <TableHead className="w-28">Единица</TableHead>
                    <TableHead className="w-24 text-right">Позиций</TableHead>
                    <TableHead className="w-[22rem]">Действия</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <Checkbox
                          aria-label={`Выбрать «${item.standard_job_title}»`}
                          checked={selected.has(item.id)}
                          onCheckedChange={() => toggle(item)}
                        />
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        <div
                          className="line-clamp-2 font-medium break-words text-fg"
                          title={item.standard_job_title}
                        >
                          {item.standard_job_title}
                        </div>
                        {item.sample_titles.length > 0 && (
                          <ul className="mt-0.5 text-xs text-fg-tertiary">
                            {item.sample_titles.map((title) => (
                              <li key={title} className="truncate" title={title}>
                                в смете: {title}
                              </li>
                            ))}
                          </ul>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {item.unit_code ? (
                          unitSymbol(item.unit_code)
                        ) : (
                          <span className="text-fg-tertiary">без единицы</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {item.position_count}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1.5">
                          <Button size="xs" variant="outline" onClick={() => setMergeItem(item)}>
                            Слить
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={setKind.isPending}
                            onClick={() =>
                              setKind.mutate({ toReviewId: item.id, kind: "POSITION" })
                            }
                          >
                            Это работа
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={setKind.isPending}
                            onClick={() => setPending({ kind: "HEADER", item })}
                          >
                            Заголовок
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={setKind.isPending}
                            onClick={() => setPending({ kind: "TRASH", item })}
                          >
                            Мусор
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Surface>

            <Pager page={page} total={data.total} pageSize={PAGE_SIZE} onPageChange={setPage} />
          </>
        )}
      </div>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          {pending && (
            <AlertDialogHeader>
              <AlertDialogTitle>{MARK_TEXT[pending.kind].title}</AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                {pending.item ? (
                  <>
                    <span className="line-clamp-4">«{pending.item.standard_job_title}»</span>
                    Пометка {MARK_TEXT[pending.kind].as} затронет{" "}
                    {positionsText(pending.item.position_count)} в сметах.
                  </>
                ) : (
                  <>
                    Выбрано строк: {selected.size}. Пометка {MARK_TEXT[pending.kind].as} затронет{" "}
                    {positionsText(selectedPositions)} в сметах.
                  </>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            {pending && (
              <AlertDialogAction variant="destructive" onClick={confirmMark}>
                {pending.item === null && pending.kind === "HEADER"
                  ? "Пометить заголовками"
                  : MARK_TEXT[pending.kind].action}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <MergeTargetDialog item={mergeItem} onOpenChange={(open) => !open && setMergeItem(null)} />
    </div>
  );
}
