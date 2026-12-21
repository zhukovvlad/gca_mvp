import { useCallback, useMemo, useState } from "react";

import type { PendingFingerprint } from "@/types/domain";

/**
 * Правка состава, сделанная на этой странице (дизайн §6.4): состояние страницы, не адрес и не сервер.
 * Отмена есть только у ожидающего переноса и только по отпечатку, который вернул сервер.
 */
export interface SessionChange {
  contextId: number;
  /** Как контекст назван в смете. */
  title: string;
  kind: "moved" | "excluded";
  /** Название семьи-цели переноса. */
  toTitle: string | null;
  /** Цель — только что заведённая семья. */
  created: boolean;
  /** Отпечаток ожидающего переноса; `null` — перенос применён (отменить нельзя). */
  pending: PendingFingerprint | null;
  /** Итог попытки отмены: ожидание уже применено или заменено другим; `null` — отмену не пробовали. */
  refusal: "applied" | "replaced" | null;
}

export interface SessionChanges {
  changes: SessionChange[];
  byContext: (contextId: number) => SessionChange | undefined;
  record: (change: SessionChange) => void;
  /** Попытка отмены отказана: у правки пропадает кнопка, появляется причина. */
  refuse: (contextId: number, refusal: "applied" | "replaced") => void;
  /** Перенос отменён: правки в списке больше нет. */
  remove: (contextId: number) => void;
}

/** Правки живут, пока открыта эта семья: у другой семьи список свой. */
export function useSessionChanges(familyId: number | null): SessionChanges {
  const [changes, setChanges] = useState<SessionChange[]>([]);
  const [owner, setOwner] = useState(familyId);
  if (owner !== familyId) {
    setOwner(familyId);
    setChanges([]);
  }
  const record = useCallback((change: SessionChange) => {
    setChanges((current) => [...current.filter((c) => c.contextId !== change.contextId), change]);
  }, []);
  const refuse = useCallback((contextId: number, refusal: "applied" | "replaced") => {
    setChanges((current) =>
      current.map((c) => (c.contextId === contextId ? { ...c, pending: null, refusal } : c))
    );
  }, []);
  const remove = useCallback((contextId: number) => {
    setChanges((current) => current.filter((c) => c.contextId !== contextId));
  }, []);
  return useMemo(
    () => ({
      changes,
      byContext: (contextId: number) => changes.find((c) => c.contextId === contextId),
      record,
      refuse,
      remove,
    }),
    [changes, record, refuse, remove]
  );
}
