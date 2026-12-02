import { useState } from "react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { LockedField } from "@/components/domain/LockedField";
import { ObjectClassField } from "@/components/domain/ObjectClassField";
import { useObjectClassReady } from "@/components/domain/useObjectClassReady";
import { WorkTypeCombobox } from "@/components/domain/WorkTypeCombobox";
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
import { Textarea } from "@/components/ui/textarea";
import { useQueryClient } from "@tanstack/react-query";

import { useDebounce } from "@/lib/useDebounce";
import {
  apiErrorCode,
  useCreateTender,
  useObject,
  useObjects,
  useUpdateTender,
} from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type { TenderCard, TenderInput } from "@/types/domain";

interface TenderFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Задан — правка карточки, иначе создание. */
  tender?: TenderCard;
  onCreated?: (tender: TenderCard) => void;
  /**
   * Тендер заводится с карточки объекта: объект известен и не выбирается — поле
   * показано запертым (спека «Объект первым» §4.4). В правке не используется.
   */
  lockedObject?: { id: number; title: string };
}

/**
 * Форма тендера (спека §2.13), по образцу `ContractFormDialog`.
 *
 * Объект и номер тендера фиксируются при заведении — `useUpdateTender` принимает
 * только `title`/`notes`, поэтому в режиме правки эти поля не редактируются вовсе, а
 * не просто задизейблены: задизейбленное поле подразумевало бы, что сервер его всё же
 * примет. Класс — свойство объекта (спека «Класс — свойство объекта» §4.2): под
 * объектом показан его класс, у объекта без класса класс выбирается здесь и
 * запишется объекту (`ObjectClassField`).
 *
 * **Вид работ** (спека «Объект первым» §4.4) обязателен при создании. В правке поле
 * есть: заменить вид можно, снять нельзя (пункта «без вида» нет), а у старого тендера
 * без вида пустое поле допустимо до выбора. `work_type_id` уходит в правку, только если
 * вид выбран и отличается от прежнего: смена вида берёт замки на тендер и его договоры
 * (§3.3), и правка одного предмета их брать не должна.
 */
export function TenderFormDialog({
  open,
  onOpenChange,
  tender,
  onCreated,
  lockedObject,
}: TenderFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {open && (
          <TenderForm
            key={tender?.id ?? "new"}
            tender={tender}
            onOpenChange={onOpenChange}
            onCreated={onCreated}
            lockedObject={lockedObject}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface FormState {
  object_id: number | null;
  work_type_id: number | null;
  /** Класс для объекта без класса: запишется объекту, у тендера своего класса нет. */
  object_rate_class_id: number | null;
  tender_number: string;
  title: string;
  notes: string;
}

const EMPTY: FormState = {
  object_id: null,
  work_type_id: null,
  object_rate_class_id: null,
  tender_number: "",
  title: "",
  notes: "",
};

function fromTender(tender: TenderCard): FormState {
  return {
    object_id: tender.object_id,
    work_type_id: tender.work_type?.id ?? null,
    object_rate_class_id: null,
    tender_number: tender.tender_number,
    title: tender.title,
    notes: tender.notes ?? "",
  };
}

function TenderForm({
  tender,
  onOpenChange,
  onCreated,
  lockedObject,
}: {
  tender?: TenderCard;
  onOpenChange: (open: boolean) => void;
  onCreated?: (tender: TenderCard) => void;
  lockedObject?: { id: number; title: string };
}) {
  const isEdit = tender !== undefined;
  const [form, setForm] = useState<FormState>(
    tender ? fromTender(tender) : { ...EMPTY, object_id: lockedObject?.id ?? null }
  );

  const [objectQuery, setObjectQuery] = useState("");
  const objectSearch = useDebounce(objectQuery, 300);
  const [objectLabel, setObjectLabel] = useState(tender?.object_title ?? "");

  const qc = useQueryClient();
  const objectsQ = useObjects({ q: objectSearch || undefined, page_size: 20 });
  // Объект выбранного (или запертого) тендера: есть ли у него класс, от этого зависят
  // отправка и тело запроса. Тот же ключ, что у `ObjectClassField`, — запрос один.
  const selectedObjectQ = useObject(isEdit ? undefined : (form.object_id ?? undefined));
  const selectedObjectClassless =
    selectedObjectQ.data !== undefined && selectedObjectQ.data.rate_class_id === null;
  const classReady = useObjectClassReady(isEdit ? null : form.object_id, form.object_rate_class_id);

  const createTender = useCreateTender();
  const updateTender = useUpdateTender();

  function patch(fields: Partial<FormState>) {
    setForm((prev) => ({ ...prev, ...fields }));
  }

  // Вид выбран и отличается от прежнего (у тендера без вида — любой выбранный).
  const workTypeChanged =
    form.work_type_id !== null && form.work_type_id !== (tender?.work_type?.id ?? null);

  const canSubmit = isEdit
    ? form.title.trim().length > 0
    : form.object_id !== null &&
      form.work_type_id !== null &&
      classReady &&
      form.tender_number.trim().length > 0 &&
      form.title.trim().length > 0;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;

    try {
      if (isEdit) {
        await updateTender.mutateAsync({
          id: tender.id,
          input: {
            title: form.title.trim(),
            notes: form.notes.trim() || null,
            ...(workTypeChanged ? { work_type_id: form.work_type_id as number } : {}),
          },
        });
      } else {
        const payload: TenderInput = {
          object_id: form.object_id as number,
          work_type_id: form.work_type_id as number,
          title: form.title.trim(),
          tender_number: form.tender_number.trim(),
          notes: form.notes.trim() || null,
          // Класс уходит, только когда у объекта его нет: выбранный запишется объекту.
          ...(selectedObjectClassless && form.object_rate_class_id !== null
            ? { object_rate_class_id: form.object_rate_class_id }
            : {}),
        };
        const created = await createTender.mutateAsync(payload);
        onCreated?.(created);
      }
      onOpenChange(false);
    } catch (err) {
      // Текст отказа уже показан тостом (`toastApiError`); диалог оставляем
      // открытым, чтобы человек исправил введённое. Класс объекта успели задать иначе —
      // форма перечитывает объект и показывает его.
      if (apiErrorCode(err) === "object_class_conflict" && form.object_id !== null) {
        void qc.invalidateQueries({ queryKey: qk.objects.one(form.object_id) });
      }
    }
  }

  const pending = createTender.isPending || updateTender.isPending;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{isEdit ? "Правка тендера" : "Новый тендер"}</DialogTitle>
        <DialogDescription>
          {isEdit
            ? "Меняются предмет, вид работ и примечания — объект и номер зафиксированы при заведении и не меняются."
            : "Объект и номер тендера фиксируются при заведении и позже не меняются. Класс тендера — класс его объекта."}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} className="grid gap-4">
        {!isEdit && (
          <>
            {lockedObject ? (
              <LockedField testId="locked-object" label="Объект">
                {lockedObject.title}
              </LockedField>
            ) : (
            <div className="grid gap-2">
              <Label htmlFor="tender-object">Объект</Label>
              <EntityCombobox
                id="tender-object"
                items={objectsQ.data?.items ?? []}
                value={form.object_id}
                onChange={(item) => {
                  setObjectLabel(item?.title ?? "");
                  patch({ object_id: item?.id ?? null, object_rate_class_id: null });
                }}
                getLabel={(item) => item.title}
                getHint={(item) => item.rate_class_title ?? undefined}
                placeholder="Выберите объект"
                searchPlaceholder="Название или адрес объекта"
                emptyText="Объект не найден"
                onQueryChange={setObjectQuery}
                selectedLabel={objectLabel}
                loading={objectsQ.isFetching}
              />
            </div>
            )}

            <div className="grid gap-2">
              <Label htmlFor="tender-number">Номер тендера</Label>
              <Input
                id="tender-number"
                value={form.tender_number}
                onChange={(e) => patch({ tender_number: e.target.value })}
                required
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="tender-work-type">Вид работ</Label>
              <WorkTypeCombobox
                id="tender-work-type"
                value={form.work_type_id}
                onChange={(id) => patch({ work_type_id: id })}
              />
              {form.work_type_id === null && (
                <p className="text-xs text-fg-tertiary">Без вида работ тендер не создать</p>
              )}
            </div>

            <ObjectClassField
              objectId={form.object_id}
              value={form.object_rate_class_id}
              onChange={(id) => patch({ object_rate_class_id: id })}
              subject="тендер"
            />
          </>
        )}

        {isEdit && (
          <div className="grid gap-2">
            <Label htmlFor="tender-work-type">Вид работ</Label>
            <WorkTypeCombobox
              id="tender-work-type"
              value={form.work_type_id}
              onChange={(id) => patch({ work_type_id: id })}
              selectedLabel={tender?.work_type?.title}
            />
          </div>
        )}

        <div className="grid gap-2">
          <Label htmlFor="tender-title">Предмет тендера</Label>
          <Input
            id="tender-title"
            value={form.title}
            onChange={(e) => patch({ title: e.target.value })}
            required
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="tender-notes">Примечания</Label>
          <Textarea
            id="tender-notes"
            rows={2}
            value={form.notes}
            onChange={(e) => patch({ notes: e.target.value })}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button type="submit" disabled={!canSubmit || pending}>
            {isEdit ? "Сохранить" : "Создать тендер"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
