import { useEffect, useState } from "react";
import { Plus } from "lucide-react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { Pager } from "@/components/domain/Pager";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { EntitySelect } from "@/components/ui-domain/EntitySelect";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  useActivateWorkFamily,
  useArchiveWorkFamily,
  useCreateWorkFamily,
  useFamilyCategories,
  useFamilySchema,
  useMergeWorkFamilies,
  useUnits,
  useUnitBusyJobs,
  useUpdateWorkFamily,
  useWorkFamilies,
} from "@/services/queries";
import type { WorkFamily, WorkFamilyStatus } from "@/types/domain";

import { FamilyCategoriesDialog } from "./FamilyCategoriesDialog";
import {
  discoveryRefusalLabel,
  FAMILY_STATUS_LABEL,
  MERGE_FAMILY_SCHEMA_FAILED,
  MERGE_FAMILY_SCHEMA_LOADING,
  MERGE_FAMILY_SCHEMA_LOSS_TITLE,
  mergeZoneRequiredWarning,
  PARAMETER_ORIGIN_LABEL,
  PARAMETER_ROLE_LABEL,
} from "./labels";
import { FetchingBar, ListSkeleton } from "./pending";
import { RerunResetWarning, UnitCheckFailedWarning } from "./RerunResetWarning";
import { FamilyLinksBlock } from "./FamilyLinksBlock";
import { SchemaBlock } from "./SchemaBlock";
import { ZoneRequiredBlock } from "./ZoneRequiredBlock";
import { usePersistedPageSize } from "./usePersistedPageSize";

/**
 * Заливка статуса семьи (сверка с макетом 27.09.2026, `mock-families.png`,
 * мокап `.pill.ok`/`.mid`/`.gray`) — активна зелёным (`accent`, тот же тон,
 * что несёт primary-действие приложения), черновик амбером (`warning`,
 * общий тон с чипом «в смете»), в архиве серым (`neutral`). Три статуса
 * обязаны различаться КЛАССОМ — тест `FamiliesTab.test.tsx` сравнивает их,
 * не цвет (jsdom вычисленный цвет не видит).
 */
const FAMILY_STATUS_TINT: Record<WorkFamilyStatus, string> = {
  active: "border-accent-border bg-accent-soft text-accent-text",
  draft: "border-warning-border bg-warning-soft text-warning-text",
  archived: "border-neutral-border bg-neutral-soft text-neutral-text",
};

const ANY = "any";
const NO_CATEGORY = "none";
const DEFAULT_PAGE_SIZE = 20;
const STATUS_OPTIONS: WorkFamilyStatus[] = ["draft", "active", "archived"];

/**
 * Семьи работ — вкладка «Семьи» (спека `2026-09-25-families-screen-design.md`
 * §2.1, §2.7). Список слева, панель правки выбранной семьи справа — щелчок по
 * строке (не отдельная кнопка), состав действий панели тот же, что нёс
 * прежний диалог правки фичи 1: имя, единица, определение, «Активировать»,
 * «Архивировать», «Слить…».
 *
 * Пагинация — на фронтенде (спека §2.7): `GET /families` отдаёт весь список,
 * страницы режет клиент. Фильтр по статусу открывается на `active`: это
 * рабочий состав каталога; черновики и архив выбираются тем же фильтром.
 */
interface FamiliesTabProps {
  /** Семья, открытая ссылкой «Открыть семью» с другой вкладки; после показа вкладка сообщает `onFocusShown`. */
  focusFamilyId?: number | null;
  onFocusShown?: () => void;
  /** Кнопка «Показать контексты: N» панели семьи: переход на вкладку «Контексты» с этой семьёй. */
  onShowContexts?: (familyId: number) => void;
}

export function FamiliesTab({ focusFamilyId = null, onFocusShown, onShowContexts }: FamiliesTabProps = {}) {
  const [statusFilter, setStatusFilter] = useState<string>("active");
  const [unitFilter, setUnitFilter] = useState<string>(ANY);
  // Фильтр категории: `ANY`, `NO_CATEGORY` («без категории») или id категории строкой.
  const [categoryFilter, setCategoryFilter] = useState<string>(ANY);
  const [createOpen, setCreateOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [merging, setMerging] = useState<WorkFamily | null>(null);
  const [archiving, setArchiving] = useState<WorkFamily | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePersistedPageSize(
    "gca.families.families.pageSize",
    DEFAULT_PAGE_SIZE
  );

  // Открытая по ссылке семья может быть активной или в архиве: фильтры её скрыли бы.
  const [shownFocusId, setShownFocusId] = useState<number | null>(null);
  if (focusFamilyId !== null && focusFamilyId !== shownFocusId) {
    setShownFocusId(focusFamilyId);
    setStatusFilter(ANY);
    setUnitFilter(ANY);
    setCategoryFilter(ANY);
    setPage(1);
    setSelectedId(focusFamilyId);
  }
  useEffect(() => {
    if (focusFamilyId !== null) onFocusShown?.();
  }, [focusFamilyId, onFocusShown]);

  const unitsQ = useUnits();
  const categoriesQ = useFamilyCategories();
  const familiesQ = useWorkFamilies(
    statusFilter === ANY ? undefined : (statusFilter as WorkFamilyStatus),
    unitFilter === ANY ? undefined : Number(unitFilter),
    categoryFilter === ANY
      ? undefined
      : categoryFilter === NO_CATEGORY
        ? "none"
        : Number(categoryFilter)
  );
  // Сводка над списком (сверка с макетом 27.09.2026, `mock-families.png`:
  // «активных N · черновиков M · в архиве K») — считается по ВСЕМУ списку
  // семей, независимо от текущего фильтра статуса/единицы (решение этой
  // задачи: иначе сводка на фильтре «черновики» показала бы «активных 0» и
  // из неё нельзя было бы понять состав каталога целиком). Отдельный запрос
  // БЕЗ фильтров — тот же `GET /families`, что несут `useWorkFamilies("active")`
  // у карточки контекста, кэш `react-query` не дублирует запрос повторно,
  // если он уже выполнялся с теми же (пустыми) параметрами.
  const allFamiliesQ = useWorkFamilies();
  const archive = useArchiveWorkFamily();

  const allItems = familiesQ.data ?? [];
  const total = allItems.length;

  // Зажим страницы (спека §2.7): фильтр или действие панели
  // (активация/архивирование) сузили выдачу, и текущая страница уже не
  // покрывается ею — правка состояния во время рендера, тем же приёмом, что
  // уже несёт `ContextsTab` для своей выдачи; следующий рендер пересчитывает
  // срез от исправленной страницы. Без стража на успех/ненулевой итог: при
  // `total === 0` (загрузка ещё не пришла или выдача пуста) `Math.ceil(0 /
  // pageSize)` и так даёт 0, а `Math.max(1, …)` поднимает его до 1 — та же
  // страница 1, что и в любом другом случае.
  const lastValidPage = Math.max(1, Math.ceil(total / pageSize));
  if (page > lastValidPage) {
    setPage(lastValidPage);
  }

  const startIndex = (page - 1) * pageSize;
  const items = allItems.slice(startIndex, startIndex + pageSize);
  const selected = allItems.find((f) => f.id === selectedId) ?? null;

  function resetToFirstPage() {
    setPage(1);
  }

  // Счётчик по статусам — «сводка над списком» мокапа, а НЕ производная от
  // `allItems`: та уже отфильтрована текущим статусом/единицей. Считается
  // ТОЛЬКО когда `allFamiliesQ` уже несёт данные (внешнее ревью PR #54): пока
  // безфильтровый запрос в пути или упал, `[]` даёт счётчики «0/0/0», и экран
  // солгал бы «активных 0» вместо честного «загрузка»/«сводка недоступна».
  const statusCounts = allFamiliesQ.data
    ? allFamiliesQ.data.reduce(
        (acc, f) => {
          acc[f.status] += 1;
          return acc;
        },
        { draft: 0, active: 0, archived: 0 } as Record<WorkFamilyStatus, number>
      )
    : null;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
      <div className="grid gap-4">
        {/* Сводка — отдельной строкой над фильтрами: три фильтра и две кнопки в одну строку с
            ней не помещаются в колонку списка (замер на снимке рядом с макетом К1). */}
        {statusCounts && (
          <p className="text-sm text-fg-tertiary tabular-nums">
            активных {statusCounts.active} · черновиков {statusCounts.draft} · в архиве{" "}
            {statusCounts.archived}
          </p>
        )}
        {allFamiliesQ.isError && <p className="text-sm text-fg-tertiary">сводка недоступна</p>}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1">
              <Label htmlFor="family-status-filter" className="text-xs text-fg-tertiary">Статус</Label>
              <Select
                value={statusFilter}
                onValueChange={(v) => { setStatusFilter(v ?? ANY); resetToFirstPage(); }}
              >
                <SelectTrigger id="family-status-filter" className="w-48">
                  <SelectValue>
                    {(raw) =>
                      !raw || raw === ANY ? "все" : FAMILY_STATUS_LABEL[raw as WorkFamilyStatus]
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>все</SelectItem>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>{FAMILY_STATUS_LABEL[s]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="family-unit-filter" className="text-xs text-fg-tertiary">Единица (фильтр)</Label>
              <Select
                value={unitFilter}
                onValueChange={(v) => { setUnitFilter(v ?? ANY); resetToFirstPage(); }}
              >
                <SelectTrigger id="family-unit-filter" className="w-48">
                  <SelectValue>
                    {(raw) =>
                      !raw || raw === ANY
                        ? "Любая единица"
                        : (unitsQ.data?.find((u) => String(u.id) === raw)?.name ?? "Любая единица")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>Любая единица</SelectItem>
                  {(unitsQ.data ?? []).map((u) => (
                    <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="family-category-filter" className="text-xs text-fg-tertiary">Категория (фильтр)</Label>
              <Select
                value={categoryFilter}
                onValueChange={(v) => { setCategoryFilter(v ?? ANY); resetToFirstPage(); }}
              >
                <SelectTrigger id="family-category-filter" className="w-48">
                  <SelectValue>
                    {(raw) =>
                      !raw || raw === ANY
                        ? "Любая категория"
                        : raw === NO_CATEGORY
                          ? "Без категории"
                          : (categoriesQ.data?.find((c) => String(c.id) === raw)?.title ?? "Любая категория")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>Любая категория</SelectItem>
                  {(categoriesQ.data ?? []).map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.title}</SelectItem>
                  ))}
                  <SelectItem value={NO_CATEGORY}>Без категории</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button variant="outline" onClick={() => setCategoriesOpen(true)}>
              Категории…
            </Button>
          </div>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" /> Новая семья
          </Button>
        </div>

        <FetchingBar active={familiesQ.isFetching && !familiesQ.isPending} />

        {familiesQ.isPending && <ListSkeleton />}

        {familiesQ.isError && (
          <EmptyState title="Ошибка загрузки" description="Не удалось получить семьи." />
        )}

        {familiesQ.isSuccess && total === 0 && (
          <EmptyState
            title="Семей нет"
            description={
              allFamiliesQ.data && allFamiliesQ.data.length > 0
                ? "Под выбранные фильтры не подошла ни одна семья. Смените статус, единицу или категорию."
                : "Семьи заводятся здесь кнопкой «Новая семья» или загружаются из файла при настройке базы."
            }
          />
        )}

        {familiesQ.isSuccess && total > 0 && (
          <>
            <Surface padding="none" className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs font-normal text-fg-tertiary">Название</TableHead>
                    <TableHead className="text-xs font-normal text-fg-tertiary">Единица</TableHead>
                    <TableHead className="text-xs font-normal text-fg-tertiary">Статус</TableHead>
                    <TableHead className="text-xs font-normal text-fg-tertiary">Категория</TableHead>
                    <TableHead className="text-xs font-normal text-fg-tertiary">Определение</TableHead>
                    <TableHead className="text-right text-xs font-normal text-fg-tertiary">Контекстов</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((family) => (
                    <TableRow
                      key={family.id}
                      role="row"
                      tabIndex={0}
                      aria-selected={family.id === selectedId}
                      onClick={() => setSelectedId(family.id)}
                      onKeyDown={(e) => {
                        // Прежняя кнопка «Правка» (фича 1) открывала панель с
                        // клавиатуры; без неё строка обязана уметь то же сама
                        // (спека §2.1).
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedId(family.id);
                        }
                      }}
                      className={cn(
                        "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        family.id === selectedId && "bg-surface-hover"
                      )}
                    >
                      <TableCell className="max-w-64 whitespace-normal break-words font-medium text-fg">{family.title}</TableCell>
                      <TableCell>{family.unit_symbol ?? "—"}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={FAMILY_STATUS_TINT[family.status]}>
                          {FAMILY_STATUS_LABEL[family.status]}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-40 whitespace-normal break-words text-fg-secondary">
                        {family.family_category_title ?? "—"}
                      </TableCell>
                      <TableCell className="min-w-48 max-w-md whitespace-normal">
                        {family.definition && family.definition.trim() ? (
                          <span className="line-clamp-2 break-words text-fg-secondary" title={family.definition}>
                            {family.definition}
                          </span>
                        ) : (
                          <span className="text-destructive">нет определения</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{family.context_count}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Surface>

            <p className="text-sm text-fg-tertiary tabular-nums">
              {startIndex + 1}–{Math.min(startIndex + items.length, total)} из {total}
            </p>

            <Pager
              page={page}
              total={total}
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
      </div>

      <div className="min-w-0 lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto">
      {selected ? (
        <FamilyPanel
          key={selected.id}
          family={selected}
          onMerge={() => setMerging(selected)}
          onArchive={() => setArchiving(selected)}
          archivePending={archive.isPending}
          onShowContexts={onShowContexts ? () => onShowContexts(selected.id) : undefined}
        />
      ) : (
        <EmptyState
          title="Семья не выбрана"
          description="Выберите строку в списке слева, чтобы открыть панель правки."
        />
      )}
      </div>

      <CreateFamilyDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={() => {
          // Новая семья — черновик: при фильтре по другому статусу она не была бы видна.
          if (statusFilter !== ANY) setStatusFilter("draft");
        }}
      />
      <FamilyCategoriesDialog open={categoriesOpen} onOpenChange={setCategoriesOpen} />
      <MergeFamilyDialog family={merging} onOpenChange={(open) => !open && setMerging(null)} />

      <AlertDialog open={archiving !== null} onOpenChange={(open) => !open && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Архивировать семью «{archiving?.title}»?</AlertDialogTitle>
            <AlertDialogDescription>
              {archiving && archiving.context_count > 0
                ? `У семьи есть привязанные контексты: ${archiving.context_count}. Сервер откажет — сначала нужно снять привязки.`
                : "Архивная семья перестаёт предлагаться для назначения контексту."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {archiving && <RerunResetWarning family={archiving} />}
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline">Отмена</Button>} />
            <AlertDialogAction
              render={
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (archiving) archive.mutate(archiving.id);
                    setArchiving(null);
                  }}
                >
                  Архивировать
                </Button>
              }
            />
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * Панель правки выбранной семьи (спека §2.1) — заменяет диалог правки фичи 1
 * («как сейчас по составу действий»): имя/единица/определение те же поля,
 * что нёс `EditFamilyForm`, плюс «Активировать»/«Архивировать»/«Слить…» —
 * прежде кнопки строки списка, теперь кнопки панели. `key={family.id}` у
 * вызывающего (см. `FamiliesTab`) пересоздаёт компонент при смене выбранной
 * семьи — иначе несохранённый черновик полей пережил бы переключение.
 */
function FamilyPanel({
  family,
  onMerge,
  onArchive,
  archivePending,
  onShowContexts,
}: {
  family: WorkFamily;
  onMerge: () => void;
  onArchive: () => void;
  archivePending: boolean;
  onShowContexts?: () => void;
}) {
  const [title, setTitle] = useState(family.title);
  const [unitName, setUnitName] = useState(family.unit_symbol ?? "");
  const [definition, setDefinition] = useState(family.definition ?? "");
  const update = useUpdateWorkFamily();
  const activate = useActivateWorkFamily();
  const categoriesQ = useFamilyCategories();

  const unitLocked = family.context_count > 0;
  // Название, определение и единица входят в строку семьи в теле запроса предложения;
  // категория — нет. Единица правится, пока нет привязок.
  const textChanged =
    title.trim() !== family.title || definition.trim() !== (family.definition ?? "").trim();
  const unitText = unitName.trim();
  // Единица влияет на тело запроса предложения только у активной семьи: у черновика проверки нет.
  const unitTextDiffers =
    family.status === "active" && !unitLocked && unitText !== (family.unit_symbol ?? "").trim();
  // Новая единица — та, что выставит сервер по введённому имени (тот же разбор, что у правки
  // семьи): другое написание той же единицы — не смена. Запрос — после паузы в наборе.
  const [settledUnitText, setSettledUnitText] = useState(unitText);
  useEffect(() => {
    const timer = setTimeout(() => setSettledUnitText(unitText), 300);
    return () => clearTimeout(timer);
  }, [unitText]);
  const unitLookup = useUnitBusyJobs(
    unitTextDiffers && settledUnitText === unitText ? unitText : null
  );
  // Единица изменена, а разбор введённого текста ещё не завершён (пауза набора или запрос в пути):
  // сохранять рано — предупреждения о целевой единице ещё нет. Отказ проверки — не ожидание.
  const lookupFailed = unitTextDiffers && settledUnitText === unitText && unitLookup.isError;
  // Кэшированный ответ по этому тексту показывается сразу, но сохранение ждёт СВЕЖИЙ (`isFetching`).
  const unitChecking =
    unitTextDiffers &&
    !lookupFailed &&
    !(settledUnitText === unitText && unitLookup.isSuccess && !unitLookup.isFetching);
  const lookedUp =
    unitTextDiffers && settledUnitText === unitText && unitLookup.isSuccess
      ? unitLookup.data
      : null;
  const unitChanged = lookedUp !== null && lookedUp.resolved && lookedUp.unit_id !== family.unit_id;
  // Пока ответа нет, прежняя единица считается затронутой; ответ «та же единица» или «неизвестное имя» снимает.
  const fromApplies = textChanged || unitChanged || (unitTextDiffers && lookedUp === null);
  const unitTarget =
    unitChanged && lookedUp !== null
      ? {
          unit: lookedUp.unit_symbol ?? lookedUp.unit_code ?? "без единицы",
          count: lookedUp.busy_jobs,
        }
      : null;
  const hasDefinition = Boolean(family.definition && family.definition.trim());
  const hasCategory = family.family_category_id !== null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (unitChecking) return;
    try {
      await update.mutateAsync({
        id: family.id,
        input: {
          title: title.trim(),
          definition: definition.trim() || null,
          // `unit_name` отсутствует в теле, пока привязки есть — «не трогать»,
          // а не «снять единицу» (решение оркестратора, план фичи 1, задача 13).
          ...(unitLocked ? {} : { unit_name: unitName.trim() || null }),
        },
      });
    } catch {
      // Причина в тосте.
    }
  }

  return (
    <Surface className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-medium text-fg">Семья «{family.title}»</h3>
        <Badge variant="outline" className={FAMILY_STATUS_TINT[family.status]}>
          {FAMILY_STATUS_LABEL[family.status]}
        </Badge>
      </div>

      <form onSubmit={handleSubmit} className="grid gap-3">
        <div className="grid gap-2">
          <Label htmlFor="edit-family-title">Название</Label>
          <Input id="edit-family-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-family-unit">Единица</Label>
          <Input
            id="edit-family-unit"
            value={unitLocked ? (family.unit_symbol ?? "") : unitName}
            onChange={(e) => setUnitName(e.target.value)}
            disabled={unitLocked}
          />
          {unitLocked && (
            <p className="text-xs text-fg-tertiary">
              Единица недоступна: привязано контекстов — {family.context_count}
            </p>
          )}
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-family-definition">Определение</Label>
          <Textarea id="edit-family-definition" value={definition} onChange={(e) => setDefinition(e.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-family-category">Категория</Label>
          {/* Выбор сохраняется сразу, а не кнопкой «Сохранить»: от категории зависит
              «Активировать», и несохранённый выбор оставил бы её недоступной. Снять
              категорию нельзя — только сменить (спека 3б §2.9, `clear_category_active`). */}
          <EntitySelect
            id="edit-family-category"
            items={categoriesQ.data}
            value={family.family_category_id}
            onChange={(id) => {
              if (id !== null && id !== family.family_category_id) {
                update.mutate({ id: family.id, input: { family_category_id: id } });
              }
            }}
            getLabel={(c) => c.title}
            placeholder="Выбрать категорию"
            disabled={update.isPending}
          />
        </div>
        {(textChanged || unitTextDiffers) && (
          <RerunResetWarning family={family} target={unitTarget} fromApplies={fromApplies} />
        )}
        {lookupFailed && <UnitCheckFailedWarning unit={unitText} />}
        {/* Одна строка (сверка с макетом 27.09.2026, `mock-families.png`). */}
        <div className="flex flex-wrap gap-2 border-t border-border-subtle pt-3">
          <Button
            type="submit"
            disabled={!title.trim()}
            loading={update.isPending || unitChecking}
          >
            {unitChecking ? "Проверяю единицу…" : "Сохранить"}
          </Button>
          {family.status === "draft" && (
            <Button
              variant="outline"
              aria-label={`Активировать семью ${family.title}`}
              disabled={!hasDefinition || !hasCategory}
              loading={activate.isPending}
              onClick={() => activate.mutate(family.id)}
            >
              Активировать
            </Button>
          )}
          {family.status === "active" && (
            <Button variant="outline" onClick={onMerge}>
              Слить
            </Button>
          )}
          {family.status !== "archived" && (
            <Button
              variant="ghost"
              // Видимый текст «В архив» — начало доступного имени (WCAG
              // 2.5.3 «метка в имени»), а не независимая от него подпись.
              aria-label={`В архив: семья ${family.title}`}
              loading={archivePending}
              onClick={onArchive}
            >
              В архив
            </Button>
          )}
          {onShowContexts && family.context_count > 0 && (
            <Button type="button" variant="outline" onClick={onShowContexts}>
              Показать контексты: {family.context_count}
            </Button>
          )}
        </div>
      </form>
      {/* Подсказка под кнопками (сверка с макетом 27.09.2026,
          `mock-families.png`) — ТОЛЬКО у черновика без определения, где
          «Активировать» и без того недоступна: подсказка называет причину,
          а не оставляет недоступную кнопку без объяснения. */}
      {family.status === "draft" && !hasDefinition && (
        <p className="text-xs text-fg-tertiary">Активировать можно только с определением.</p>
      )}
      {family.status === "draft" && !hasCategory && (
        <p className="text-xs text-fg-tertiary">{discoveryRefusalLabel("activate_without_category")}</p>
      )}
      <SchemaBlock family={family} />
      <ZoneRequiredBlock family={family} />
      <FamilyLinksBlock family={family} />
    </Surface>
  );
}

const NO_UNIT_ID = 0;

function CreateFamilyDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [title, setTitle] = useState("");
  // Единица — из справочника; 0 — «Без единицы» (запись списка, чтобы к ней можно было вернуться).
  const [unitId, setUnitId] = useState<number>(NO_UNIT_ID);
  const [definition, setDefinition] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const categoriesQ = useFamilyCategories();
  const unitsQ = useUnits();
  const create = useCreateWorkFamily();
  const unitItems = [
    { id: NO_UNIT_ID, code: null as string | null, label: "Без единицы" },
    ...(unitsQ.data ?? []).map((u) => ({ id: u.id, code: u.code as string | null, label: `${u.symbol} — ${u.name}` })),
  ];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      await create.mutateAsync({
        title: title.trim(),
        // Резолвер сервера принимает код единицы; «Без единицы» — null.
        unit_name: unitItems.find((u) => u.id === unitId)?.code ?? null,
        definition: definition.trim() || null,
        // Категория при создании необязательна (спека 3б §2.9); активация потребует её.
        ...(categoryId !== null ? { family_category_id: categoryId } : {}),
      });
      setTitle("");
      setUnitId(NO_UNIT_ID);
      setDefinition("");
      setCategoryId(null);
      onOpenChange(false);
      onCreated();
    } catch {
      // Причина в тосте.
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Новая семья работ</DialogTitle>
            <DialogDescription>
              Одна единица на семью (§1.14). Активация потребует определения.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-4">
            <div className="grid gap-2">
              <Label htmlFor="new-family-title">Название (обязательно)</Label>
              <Input id="new-family-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="new-family-unit">Единица</Label>
              <EntitySelect
                id="new-family-unit"
                items={unitItems}
                value={unitId}
                onChange={(id) => setUnitId(id ?? NO_UNIT_ID)}
                getLabel={(u) => u.label}
                placeholder="Без единицы"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="new-family-definition">Определение</Label>
              <Textarea id="new-family-definition" value={definition} onChange={(e) => setDefinition(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="new-family-category">Категория</Label>
              <EntitySelect
                id="new-family-category"
                items={categoriesQ.data}
                value={categoryId}
                onChange={setCategoryId}
                getLabel={(c) => c.title}
                placeholder="Не выбрана"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!title.trim()} loading={create.isPending}>
              Создать
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Слияние отправляет семью-источник в архив вместе с её схемой: параметры, у которых нет места в
 * схеме цели, пропадают (спека 3в §2.9). Окно называет те, что стоят дороже всего потерять —
 * заведённые человеком и второстепенные, — по схеме источника из существующего маршрута.
 */
function MergeSchemaLoss({ schemaQ }: { schemaQ: ReturnType<typeof useFamilySchema> }) {
  // «Не знаем» не равно «терять нечего»: пока схема источника не получена, окно так и говорит.
  if (schemaQ.isPending) {
    return (
      <p role="status" className="rounded-md border border-info-border bg-info-soft px-3 py-2 text-sm text-info-text">
        {MERGE_FAMILY_SCHEMA_LOADING}
      </p>
    );
  }
  if (schemaQ.isError) {
    return (
      <p role="alert" className="rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-sm text-danger-text">
        {MERGE_FAMILY_SCHEMA_FAILED}
      </p>
    );
  }
  const lost = schemaQ.data.parameters.filter(
    (parameter) => parameter.origin === "human" || parameter.role === "secondary"
  );
  if (lost.length === 0) return null;
  return (
    <div
      role="note"
      className="grid gap-1 rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
    >
      <p className="font-medium">{MERGE_FAMILY_SCHEMA_LOSS_TITLE}</p>
      <ul className="grid list-disc gap-0.5 pl-4">
        {lost.map((parameter) => (
          <li key={parameter.id}>
            {parameter.name}
            <span className="text-xs">
              {" · "}
              {[
                parameter.origin === "human" ? PARAMETER_ORIGIN_LABEL.human : null,
                parameter.role === "secondary" ? PARAMETER_ROLE_LABEL.secondary.toLowerCase() : null,
              ]
                .filter((part) => part !== null)
                .join(", ")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MergeFamilyDialog({
  family,
  onOpenChange,
}: {
  family: WorkFamily | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [targetId, setTargetId] = useState<number | null>(null);
  const activeFamilies = useWorkFamilies("active");
  const merge = useMergeWorkFamilies();
  const schemaQ = useFamilySchema(family?.id ?? 0, { enabled: family !== null });

  const candidates = (activeFamilies.data ?? []).filter((f) => f.id !== family?.id);
  const target = candidates.find((f) => f.id === targetId) ?? null;
  const zoneWarning = family && target ? mergeZoneRequiredWarning(family, target) : null;

  async function handleMerge() {
    if (!family || targetId === null) return;
    try {
      await merge.mutateAsync({ id: family.id, targetFamilyId: targetId });
      setTargetId(null);
      onOpenChange(false);
    } catch {
      // Причина в тосте.
    }
  }

  return (
    <Dialog open={family !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Слить семью «{family?.title}»</DialogTitle>
          <DialogDescription>
            Контексты источника переезжают в целевую семью; источник архивируется.
          </DialogDescription>
        </DialogHeader>
        {family && <RerunResetWarning family={family} />}
        {family && <MergeSchemaLoss schemaQ={schemaQ} />}
        {zoneWarning && (
          <p
            role="note"
            className="rounded-md border border-warning-border bg-warning-soft px-3 py-2 text-sm text-warning-text"
          >
            {zoneWarning}
          </p>
        )}
        <div className="grid gap-2 py-4">
          <Label htmlFor="merge-target-family">Целевая семья</Label>
          <EntityCombobox
            id="merge-target-family"
            items={candidates}
            value={targetId}
            onChange={(f) => setTargetId(f?.id ?? null)}
            getLabel={(f) => f.title}
            placeholder="Выбрать семью"
            searchPlaceholder="Найти семью…"
            emptyText="Ничего не найдено"
          />
        </div>
        <DialogFooter>
          <Button disabled={targetId === null || !schemaQ.isSuccess} loading={merge.isPending} onClick={handleMerge}>
            Слить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
