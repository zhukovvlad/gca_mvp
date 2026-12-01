import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";

import { BlockedDeleteButton } from "@/components/standards/BlockedDeleteButton";
import { EmptyState } from "@/components/ui-domain/EmptyState";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCurrentUser } from "@/hooks/useAuth";
import {
  useCreateWorkType,
  useDeleteWorkType,
  useUpdateWorkType,
  useWorkTypes,
} from "@/services/queries";
import type { WorkType } from "@/types/domain";

/**
 * Виды работ — вкладка «Справочников» (спека «Объект первым» §4.6), по образцу
 * `RateClassesTab`. Чтение — любому вошедшему, запись — `admin`. Вид, на который
 * ссылаются тендеры или договоры, удалить нельзя: кнопка недоступна, причина в подсказке.
 */
export function WorkTypesTab() {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";

  const [title, setTitle] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [toDelete, setToDelete] = useState<WorkType | null>(null);

  const typesQ = useWorkTypes();
  const create = useCreateWorkType();
  const update = useUpdateWorkType();
  const remove = useDeleteWorkType();

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    try {
      await create.mutateAsync(title.trim());
      setTitle("");
    } catch {
      // Причина в тосте — как правило, название занято.
    }
  }

  function startEdit(workType: WorkType) {
    setEditingId(workType.id);
    setDraft(workType.title);
  }

  async function handleSave(workType: WorkType) {
    const next = draft.trim();
    if (!next) return;
    if (next === workType.title) {
      setEditingId(null);
      return;
    }
    try {
      await update.mutateAsync({ id: workType.id, title: next });
      setEditingId(null);
    } catch {
      // Причина в тосте; поле остаётся открытым для правки.
    }
  }

  return (
    <div className="grid gap-4">
      {isAdmin && (
        <Surface>
          <form onSubmit={handleCreate} className="flex flex-wrap items-end gap-3">
            <div className="grid flex-1 gap-2">
              <Label htmlFor="work-type-title">Название вида работ</Label>
              <Input
                id="work-type-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={!title.trim() || create.isPending}>
              <Plus className="size-4" /> Добавить вид работ
            </Button>
          </form>
        </Surface>
      )}

      {typesQ.isPending && <Skeleton className="h-32 w-full" />}

      {typesQ.isError && (
        <EmptyState title="Ошибка загрузки" description="Не удалось получить виды работ." />
      )}

      {typesQ.data?.length === 0 && (
        <EmptyState
          title="Видов работ нет"
          description="Вид работ нужен тендеру и договору: по нему сопоставляются КП и сметы."
        />
      )}

      {typesQ.data && typesQ.data.length > 0 && (
        <Surface padding="none" className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Вид работ</TableHead>
                <TableHead className="text-right">Тендеров</TableHead>
                <TableHead className="text-right">Договоров</TableHead>
                {isAdmin && <TableHead />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {typesQ.data.map((workType) => {
                const used = workType.tenders_count > 0 || workType.contracts_count > 0;
                const editing = editingId === workType.id;
                return (
                  <TableRow key={workType.id}>
                    <TableCell className="font-medium text-fg">
                      {editing ? (
                        <Input
                          aria-label="Новое название вида работ"
                          value={draft}
                          autoFocus
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSave(workType);
                            }
                            if (e.key === "Escape") setEditingId(null);
                          }}
                        />
                      ) : (
                        workType.title
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {workType.tenders_count}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {workType.contracts_count}
                    </TableCell>
                    {isAdmin && (
                      <TableCell className="text-right">
                        {editing ? (
                          <div className="flex justify-end gap-1">
                            <Button
                              size="xs"
                              disabled={!draft.trim() || update.isPending}
                              onClick={() => void handleSave(workType)}
                            >
                              Сохранить
                            </Button>
                            <Button size="xs" variant="outline" onClick={() => setEditingId(null)}>
                              Отмена
                            </Button>
                          </div>
                        ) : (
                          <div className="flex justify-end gap-1">
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Переименовать ${workType.title}`}
                              onClick={() => startEdit(workType)}
                            >
                              <Pencil className="size-4" />
                            </Button>
                            {used ? (
                              <BlockedDeleteButton
                                label={`Удалить вид работ ${workType.title}`}
                                reason={`используется: тендеров — ${workType.tenders_count}, договоров — ${workType.contracts_count}`}
                              />
                            ) : (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={`Удалить вид работ ${workType.title}`}
                                onClick={() => setToDelete(workType)}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                            )}
                          </div>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Surface>
      )}

      <AlertDialog open={toDelete !== null} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить вид работ «{toDelete?.title}»?</AlertDialogTitle>
            <AlertDialogDescription>
              Вид работ нигде не используется, удаление необратимо.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel render={<Button variant="outline">Отмена</Button>} />
            <AlertDialogAction
              render={
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (toDelete) remove.mutate(toDelete.id);
                    setToDelete(null);
                  }}
                >
                  Удалить
                </Button>
              }
            />
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
