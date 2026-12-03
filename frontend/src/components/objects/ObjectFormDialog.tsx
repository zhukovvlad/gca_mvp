import { useState } from "react";
import { Loader2 } from "lucide-react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { ObjectImageField } from "@/components/objects/ObjectImageField";
import { objectClassChangeWarning } from "@/components/objects/objectClassCopy";
import { Alert } from "@/components/ui/alert";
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
import { addDecimalStrings, normalizeDecimalInput } from "@/lib/decimal";
import {
  useCreateObject,
  useObject,
  useRateClasses,
  useUpdateObject,
} from "@/services/queries";
import type { ObjectImageRef, ObjectInput, ObjectItem } from "@/types/domain";

interface ObjectFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Задан — правка объекта, иначе режим создания («Новый объект»). */
  objectId?: number;
  /** Режим создания: объект создан, диалог сейчас закроется. */
  onCreated?: (object: ObjectItem) => void;
}

/**
 * Диалог правки объекта — единственная поверхность ввода ТЭП (спека §2.9).
 *
 * Правит объект **целиком**: название, адрес, класс, обе площади. ТЭП — повод
 * завести диалог, но не весь его состав.
 *
 * Открывается с карточки договора (Ф5 не строит отдельного раздела «Объекты» —
 * критерий пользователя «скорость», §2.9). Объект приходит отдельным запросом
 * `GET /v1/objects/{id}`.
 *
 * Класс — свойство объекта, у договоров и тендеров своего нет. Смена класса у объекта с
 * тендерами и договорами меняет их сравнения: форма предупреждает, а очистить класс
 * такого объекта не даёт (спека «Класс — свойство объекта» §4.3).
 */
export function ObjectFormDialog({
  open,
  onOpenChange,
  objectId,
  onCreated,
}: ObjectFormDialogProps) {
  const objectQ = useObject(objectId);
  const isCreate = objectId === undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/*
          Создание объекта не ждёт данных: запрос `useObject` без `objectId` отключён и
          навсегда остаётся в `pending`, поэтому ветки загрузки и ошибки — только для правки.
          Тело монтируется только на открытом окне, чтобы на каждое открытие поля были
          пустыми (начальные значения задаёт `useState`, без эффекта).
        */}
        {isCreate && open && (
          <ObjectForm key="new" onOpenChange={onOpenChange} onCreated={onCreated} />
        )}
        {!isCreate && objectQ.isPending && (
          <div role="status" className="flex items-center gap-2 p-6 text-sm text-fg-secondary">
            <Loader2 className="size-4 animate-spin" /> Загрузка объекта…
          </div>
        )}
        {!isCreate && objectQ.isError && (
          <p role="alert" className="p-6 text-sm text-danger-text">
            Не удалось загрузить объект.
          </p>
        )}
        {/*
          Тело формы монтируется ТОЛЬКО когда данные пришли — это обязательное,
          а не стилистическое решение. Приём из ContractFormDialog (начальные
          значения через useState без эффекта) верен там лишь потому, что
          `contract` приходит готовым пропом. Здесь источник асинхронный:
          тело, смонтированное до ответа, увидело бы undefined в useState и
          осталось бы пустым навсегда — эффекта, который дозаполнил бы поля,
          в этой конструкции нет. `key` пересоздаёт состояние формы, если
          объект сменился.
        */}
        {!isCreate && objectQ.data && (
          <ObjectForm key={objectQ.data.id} object={objectQ.data} onOpenChange={onOpenChange} />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface FormState {
  title: string;
  address: string;
  rate_class_id: number | null;
  area_aboveground_sp: string;
  area_underground_sp: string;
  area_useful_sp: string;
  /** Картинка из библиотеки целиком (`id` + название и размер для превью); `null` — нет. */
  image: ObjectImageRef | null;
}

const EMPTY: FormState = {
  title: "",
  address: "",
  rate_class_id: null,
  area_aboveground_sp: "",
  area_underground_sp: "",
  area_useful_sp: "",
  image: null,
};

function fromObject(object: ObjectItem): FormState {
  return {
    title: object.title,
    address: object.address,
    rate_class_id: object.rate_class_id,
    area_aboveground_sp: object.area_aboveground_sp ?? "",
    area_underground_sp: object.area_underground_sp ?? "",
    area_useful_sp: object.area_useful_sp ?? "",
    image: object.image,
  };
}

function ObjectForm({
  object,
  onOpenChange,
  onCreated,
}: {
  /** Не задан — создание. */
  object?: ObjectItem;
  onOpenChange: (open: boolean) => void;
  onCreated?: (object: ObjectItem) => void;
}) {
  const isEdit = object !== undefined;
  const [form, setForm] = useState<FormState>(object ? fromObject(object) : EMPTY);
  const [classLabel, setClassLabel] = useState(object?.rate_class_title ?? "");
  const [classQuery, setClassQuery] = useState("");

  const classesQ = useRateClasses();
  const createObject = useCreateObject();
  const updateObject = useUpdateObject();

  function patch(fields: Partial<FormState>) {
    setForm((prev) => ({ ...prev, ...fields }));
  }

  // Классы приходят одним списком без пагинации — фильтруем локально, как в
  // ContractFormDialog. Создание класса по месту здесь не нужно.
  const classNeedle = classQuery.trim().toLowerCase();
  const visibleClasses = (classesQ.data ?? []).filter(
    (rateClass) => !classNeedle || rateClass.title.toLowerCase().includes(classNeedle)
  );

  /**
   * Живая общая площадь (спека §2.10) — точным сложением, не `Number`: она
   * станет знаменателем руб/м² в паспорте. Показывается только когда ОБЕ
   * площади дают валидное десятичное число — `addDecimalStrings` возвращает
   * `null` иначе (пустое поле включительно).
   *
   * Полезная площадь в сумму НЕ входит: она часть общей, а не третье слагаемое
   * (спека 2026-08-15 §2.2). Знаменатель руб/м² не меняется этой фичей нигде.
   */
  const totalPreview = addDecimalStrings(
    normalizeDecimalInput(form.area_aboveground_sp),
    normalizeDecimalInput(form.area_underground_sp)
  );

  const tendersCount = object?.tenders_count ?? 0;
  const contractsCount = object?.contracts_count ?? 0;
  // Объект с тендерами или договорами без класса остаться не может — сервер ответил бы 409.
  const classRequired = isEdit && tendersCount + contractsCount > 0;
  const classChanged = isEdit && form.rate_class_id !== object.rate_class_id;
  const classWarning =
    classChanged && form.rate_class_id !== null
      ? objectClassChangeWarning(tendersCount, contractsCount)
      : null;

  const canSubmit = form.title.trim().length > 0 && !(classRequired && form.rate_class_id === null);
  const pending = updateObject.isPending || createObject.isPending;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;

    // Площади — строками, а не через <input type="number">: последний отдал
    // бы float, а площадь идёт в знаменатель руб/м² (спека §2.10).
    const payload: ObjectInput = {
      title: form.title.trim(),
      address: form.address.trim() || null,
      rate_class_id: form.rate_class_id,
      area_aboveground_sp: normalizeDecimalInput(form.area_aboveground_sp) || null,
      area_underground_sp: normalizeDecimalInput(form.area_underground_sp) || null,
      area_useful_sp: normalizeDecimalInput(form.area_useful_sp) || null,
      // `null` в правке снимает картинку; в POST — «картинки нет».
      image_id: form.image?.id ?? null,
    };

    try {
      if (isEdit) {
        await updateObject.mutateAsync({ id: object.id, input: payload, classChanged });
      } else {
        const created = await createObject.mutateAsync(payload);
        onCreated?.(created);
      }
      onOpenChange(false);
    } catch {
      // Причина отказа уже показана тостом (toastApiError) — диалог остаётся
      // открытым, чтобы человек исправил введённое, а не заполнял заново.
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{isEdit ? "Правка объекта" : "Новый объект"}</DialogTitle>
        <DialogDescription>
          Площади — единственная сверка с порталом СУИП: заводящий сверяет
          вычисленную общую с тем, что перед ним на экране.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="object-title">Название</Label>
          <Input
            id="object-title"
            value={form.title}
            onChange={(e) => patch({ title: e.target.value })}
            required
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="object-address">Адрес</Label>
          <Input
            id="object-address"
            value={form.address}
            onChange={(e) => patch({ address: e.target.value })}
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="object-rate-class">Класс объекта</Label>
          <EntityCombobox
            id="object-rate-class"
            items={visibleClasses}
            value={form.rate_class_id}
            onChange={(item) => {
              setClassLabel(item?.title ?? "");
              patch({ rate_class_id: item?.id ?? null });
            }}
            getLabel={(item) => item.title}
            getHint={(item) => item.description ?? undefined}
            placeholder="Класс не выбран"
            searchPlaceholder="Название класса"
            emptyText="Класс не найден."
            onQueryChange={setClassQuery}
            selectedLabel={classLabel}
            loading={classesQ.isFetching}
          />
          {classRequired && (
            <p className="text-xs text-fg-secondary">
              Убрать класс нельзя: у объекта есть тендеры и договоры. Класс можно только сменить
            </p>
          )}
          {classWarning && (
            <Alert
              role="status"
              className="border-warning-border bg-warning-soft text-warning-text"
            >
              {classWarning}
            </Alert>
          )}
        </div>

        <div className="grid gap-2 sm:grid-cols-2 sm:gap-4">
          <div className="grid gap-2">
            <Label htmlFor="object-area-aboveground">Наземная площадь, м²</Label>
            <Input
              id="object-area-aboveground"
              inputMode="decimal"
              placeholder="62399.70"
              value={form.area_aboveground_sp}
              onChange={(e) => patch({ area_aboveground_sp: e.target.value })}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="object-area-underground">Подземная площадь, м²</Label>
            <Input
              id="object-area-underground"
              inputMode="decimal"
              placeholder="13341.30"
              value={form.area_underground_sp}
              onChange={(e) => patch({ area_underground_sp: e.target.value })}
            />
          </div>
        </div>

        {/*
          Полезная — отдельной строкой под парой, а не третьей колонкой в той
          же сетке: она не слагаемое общей (спека 2026-08-15 §2.2), и стоять
          в одном ряду со слагаемыми означало бы обратное. Парой с ними она не
          связана — заводится и очищается независимо (§2.4).
        */}
        <div className="grid gap-2">
          <Label htmlFor="object-area-useful">Полезная площадь, м²</Label>
          <Input
            id="object-area-useful"
            inputMode="decimal"
            placeholder="54210.00"
            value={form.area_useful_sp}
            onChange={(e) => patch({ area_useful_sp: e.target.value })}
          />
          <p className="text-xs text-fg-secondary">
            Часть общей площади. В общую не входит и в руб/м² не участвует.
          </p>
        </div>

        {totalPreview !== null && (
          <p className="text-xs text-fg-secondary">
            Общая площадь:{" "}
            <span data-testid="area-total-preview" className="font-medium text-fg-primary">
              {totalPreview}
            </span>{" "}
            м²
          </p>
        )}

        <ObjectImageField value={form.image} onChange={(image) => patch({ image })} />

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button type="submit" disabled={!canSubmit || pending}>
            {isEdit ? "Сохранить" : "Создать"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
