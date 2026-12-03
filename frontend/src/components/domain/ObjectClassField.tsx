import { useState } from "react";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCurrentUser } from "@/hooks/useAuth";
import { useCreateRateClass, useObject, useRateClasses } from "@/services/queries";

/**
 * Класс объекта в формах договора и тендера (спека «Класс — свойство объекта» §4.1, §5).
 *
 * У договора и тендера своего класса нет: он всегда равен классу объекта. Поэтому поле
 * не «выбор класса договора», а показ свойства объекта:
 *
 * - у объекта класс есть — строка только для чтения и подсказка, где он меняется;
 * - класса нет — выбор класса (создание по месту — право `admin`), выбранный класс
 *   сохранится у объекта и уходит `object_rate_class_id`; пока не выбран, отправка
 *   закрыта (`useObjectClassReady`, отдельный файл);
 * - объект не выбран — поля нет.
 *
 * Класс читается `useObject` (ответ кэшируется, форма и кнопка отправки видят одно
 * и то же); объект, созданный по месту, форма кладёт в кэш сама — состояние «класса
 * нет» видно сразу, без запроса.
 */
export function ObjectClassField({
  objectId,
  value,
  onChange,
  subject,
  readOnly = false,
}: {
  objectId: number | null;
  /** Выбранный класс для объекта без класса. */
  value: number | null;
  onChange: (id: number | null) => void;
  /** Что не создать без класса: «…иначе договор не создать» / «…иначе тендер не создать». */
  subject: "договор" | "тендер";
  /** Правка договора: класс только показывается, выбора нет никогда. */
  readOnly?: boolean;
}) {
  const objectQ = useObject(objectId ?? undefined);
  const classesQ = useRateClasses();
  const createRateClass = useCreateRateClass();
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";

  const [classLabel, setClassLabel] = useState("");
  const [classQuery, setClassQuery] = useState("");
  const [classDraft, setClassDraft] = useState<{ title: string; description: string } | null>(
    null
  );

  if (objectId === null) return null;
  const object = objectQ.data;

  if (!object) {
    if (objectQ.isError) {
      return (
        <p role="alert" className="text-xs text-danger-text">
          Не удалось загрузить класс объекта
        </p>
      );
    }
    return null;
  }

  if (object.rate_class_id !== null && object.rate_class_title !== null) {
    return (
      <div
        data-testid="object-class-readonly"
        className="flex flex-wrap items-baseline gap-x-2 text-sm text-fg"
      >
        <span>Класс объекта: {object.rate_class_title}</span>
        <span className="text-xs text-fg-tertiary">меняется в карточке объекта</span>
      </div>
    );
  }

  // Правка договора: класса у объекта нет — предупреждение выводит сама форма.
  if (readOnly) return null;

  const needle = classQuery.trim().toLowerCase();
  // Классы приходят одним списком без пагинации — поиск локальный.
  const visibleClasses = (classesQ.data ?? []).filter(
    (rateClass) => !needle || rateClass.title.toLowerCase().includes(needle)
  );

  async function handleSaveClassDraft() {
    if (!classDraft) return;
    const title = classDraft.title.trim();
    if (!title) return;
    try {
      const created = await createRateClass.mutateAsync({
        // Пробельное описание обязано уйти `null`: `create_rate_class` края не
        // обрезает, и «   » легло бы в базу как есть.
        title,
        description: classDraft.description.trim() || null,
      });
      setClassLabel(created.title);
      onChange(created.id);
      setClassDraft(null);
    } catch {
      // Причина уже в тосте (чаще всего — название занято); черновик оставляем.
    }
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor="object-class">
        Класс объекта{" "}
        <span className="rounded-sm bg-neutral-soft px-1.5 py-0.5 text-xs font-normal text-fg-secondary">
          сохранится у объекта
        </span>
      </Label>
      <EntityCombobox
        id="object-class"
        items={visibleClasses}
        value={value}
        onChange={(item) => {
          setClassLabel(item?.title ?? "");
          onChange(item?.id ?? null);
        }}
        getLabel={(item) => item.title}
        getHint={(item) => item.description ?? undefined}
        placeholder="Выберите класс"
        searchPlaceholder="Название класса"
        emptyText={
          isAdmin
            ? "Класс не найден — его можно создать"
            : "Класс не найден. Классы заводит администратор на экране «Нормативы»."
        }
        onQueryChange={setClassQuery}
        selectedLabel={classLabel}
        loading={classesQ.isFetching}
        // Классы — право `admin`: у member кнопки создания нет, сервер ответил бы 403.
        onCreateRequest={
          isAdmin ? (query) => setClassDraft({ title: query.trim(), description: "" }) : undefined
        }
        createLabel="Создать класс"
        disabled={createRateClass.isPending}
      />
      {classDraft && (
        <div className="grid gap-2 rounded-md border border-border-subtle p-3">
          <p className="text-xs text-fg-secondary">
            Новый класс объектов. По нему сравниваются нормативы; класс задаётся объекту
          </p>
          <div className="grid gap-2">
            <Label htmlFor="object-class-draft-title">Название класса (обязательно)</Label>
            <Input
              id="object-class-draft-title"
              value={classDraft.title}
              onChange={(e) => setClassDraft({ ...classDraft, title: e.target.value })}
              required
              aria-describedby="object-class-draft-title-hint"
            />
            {/*
              Условие названо у ПОЛЯ, а не у кнопки: нативный `disabled` убирает кнопку
              из tab-порядка, и `aria-describedby` на ней клавиатурный пользователь не
              получил бы вовсе. Тот же механизм, что у `passport-top-n` в `SettingsPage`.
            */}
            <p id="object-class-draft-title-hint" className="text-xs text-fg-tertiary">
              Например: Жилые дома. Без названия класс не добавить
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="object-class-draft-description">Описание класса</Label>
            <Input
              id="object-class-draft-description"
              value={classDraft.description}
              onChange={(e) => setClassDraft({ ...classDraft, description: e.target.value })}
            />
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              onClick={handleSaveClassDraft}
              // `isPending` не украшение: второй клик отправил бы второй POST на то же
              // название и получил 409 вместо класса.
              disabled={!classDraft.title.trim() || createRateClass.isPending}
            >
              Сохранить класс
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setClassDraft(null)}>
              Отмена
            </Button>
          </div>
        </div>
      )}
      {value === null && (
        <p role="alert" className="text-xs text-danger-text">
          У объекта класса нет. Выберите его, иначе {subject} не создать
        </p>
      )}
    </div>
  );
}
