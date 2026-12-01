import { useState } from "react";
import { toast } from "sonner";

import { EntityCombobox } from "@/components/domain/EntityCombobox";
import { useCurrentUser } from "@/hooks/useAuth";
import { useCreateWorkType, useWorkTypes } from "@/services/queries";

interface WorkTypeComboboxProps {
  value: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  id?: string;
  /**
   * Подпись уже выбранного вида, пока справочник ещё не пришёл: форма правки знает
   * её из карточки, и без неё кнопка до ответа показывала бы плейсхолдер.
   */
  selectedLabel?: string | null;
}

/**
 * Выбор вида работ (спека «Объект первым» §4.4): `EntityCombobox` по справочнику,
 * который приходит одним списком без пагинации, поэтому поиск клиентский — по
 * подстроке подписи.
 *
 * Создание — право `admin`: пункт «Создать вид работ» берёт название из поля поиска,
 * сразу заводит вид и выбирает его. Дубль сервер отклоняет 409 «Вид работ с таким
 * названием уже есть.» — текст показывает тост хука. Снять выбранный вид из списка
 * нельзя: пункта «без вида» нет (у тендера и договора вид обязателен).
 */
export function WorkTypeCombobox({
  value,
  onChange,
  disabled,
  id,
  selectedLabel,
}: WorkTypeComboboxProps) {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const workTypesQ = useWorkTypes();
  const createWorkType = useCreateWorkType();
  // Подпись держится вне выдачи: между созданием вида и перечитыванием справочника
  // нового вида в списке ещё нет, и кнопка показала бы плейсхолдер.
  const [label, setLabel] = useState<string | null>(selectedLabel ?? null);

  async function handleCreate(query: string) {
    const title = query.trim();
    if (!title) {
      // Пункт закрывает список вместе с полем поиска: молча выйти значило бы оставить
      // человека без объяснения (тот же дефект был у «Создать объект» и «Создать класс»).
      toast.error("Введите название вида работ в поле поиска и повторите");
      return;
    }
    try {
      const created = await createWorkType.mutateAsync(title);
      setLabel(created.title);
      onChange(created.id);
    } catch {
      // Причина уже в тосте (чаще всего — вид с таким названием уже есть).
    }
  }

  return (
    <EntityCombobox
      id={id}
      items={workTypesQ.data ?? []}
      value={value}
      onChange={(item) => {
        setLabel(item?.title ?? null);
        onChange(item?.id ?? null);
      }}
      getLabel={(item) => item.title}
      placeholder="Выберите вид работ"
      searchPlaceholder="Название вида работ"
      emptyText={
        isAdmin
          ? "Вид работ не найден — его можно создать"
          : "Вид работ не найден. Виды работ заводит администратор."
      }
      selectedLabel={label}
      loading={workTypesQ.isFetching}
      onCreateRequest={isAdmin ? handleCreate : undefined}
      createLabel="Создать вид работ"
      disabled={disabled || createWorkType.isPending}
    />
  );
}
