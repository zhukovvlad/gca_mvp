import { useObject } from "@/services/queries";

// Отдельный файл: `react-refresh/only-export-components` не пропускает хук рядом с компонентом.
/**
 * Класс объекта определён: он есть у объекта либо выбран в форме. Пока объект не
 * загружен, класс «не определён» — отправка закрыта, и сервер не получает запрос ради
 * отказа `object_class_required`.
 */
export function useObjectClassReady(objectId: number | null, value: number | null): boolean {
  const objectQ = useObject(objectId ?? undefined);
  if (objectId === null || !objectQ.data) return false;
  return objectQ.data.rate_class_id !== null || value !== null;
}
