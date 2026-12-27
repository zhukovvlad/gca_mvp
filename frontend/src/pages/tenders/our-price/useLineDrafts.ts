import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  apiErrorDetail,
  isFieldRefusal,
  useDeleteAgreed,
  useDeleteComment,
  usePutAgreed,
  usePutComment,
} from "@/services/queries";
import type { AgreedBasis } from "@/types/domain";

import {
  DRAFT_FIELDS,
  dirtyFields,
  normalizeInput,
  type DraftField,
  type LineDraft,
  type SavedDecisions,
} from "./lineDrafts";

interface Store {
  draft: LineDraft | null;
  errors: Partial<Record<DraftField, string>>;
  busy: Partial<Record<DraftField, boolean>>;
  /** Запись отправлена, а принята ли — ещё неизвестно: что ляжет в базу, сказать нельзя. */
  unconfirmed: Partial<Record<DraftField, boolean>>;
  /** Сколько раз сервер отказал по этой строке: по росту числа открывают вид, где поле видно. */
  refusals: number;
  /** Поле, на которое надо поставить фокус, когда оно окажется на экране. */
  focusField: DraftField | null;
  /** Принятые сервером записи: чтения, полученные раньше `at`, их ещё не знают. */
  written: { [F in DraftField]?: { value: SavedDecisions[F]; at: number } };
}

const EMPTY: Store = { draft: null, errors: {}, busy: {}, unconfirmed: {}, refusals: 0, focusField: null, written: {} };

const without = <V,>(record: Partial<Record<DraftField, V>>, field: DraftField) => {
  const rest = { ...record };
  delete rest[field];
  return rest;
};

/** Черновик без поля; пустой черновик — не черновик. */
function dropField(draft: LineDraft | null, field: DraftField): LineDraft | null {
  if (draft === null) return null;
  const next = { ...draft, [field]: null };
  return next.agreed === null && next.comment === null ? null : next;
}

/** Поля с правкой и те, чья запись при набранном черновике ещё не подтверждена. */
function unsavedFields({ draft, unconfirmed }: Store): DraftField[] {
  const dirty = dirtyFields(draft);
  return DRAFT_FIELDS.filter((field) => dirty.includes(field) || (draft?.[field] != null && unconfirmed[field] === true));
}

const sameSaved = (a: LineDraft["saved"], b: LineDraft["saved"]) =>
  a.comment === b.comment && a.agreed?.net === b.agreed?.net && a.agreed?.shown === b.agreed?.shown;

/**
 * Черновики «Договорились» и комментария открытой строки и их запись. Живут выше панели, чтобы смена
 * её вида их не теряла; принадлежат одной строке — `positionItemId`, с другой начинаются заново.
 *
 * Обработчики читают ref, а не состояние прошлого рендера: второй щелчок в том же такте и проверка
 * перехода сразу после записи должны видеть уже новое.
 */
export function useLineDrafts(tenderId: number, roundId: number, offerId: number, positionItemId: number | null) {
  const putAgreed = usePutAgreed(tenderId, roundId, offerId);
  const deleteAgreed = useDeleteAgreed(tenderId, roundId, offerId);
  const putComment = usePutComment(tenderId, roundId, offerId);
  const deleteComment = useDeleteComment(tenderId, roundId, offerId);

  const scope = `${tenderId}:${roundId}:${offerId}:${positionItemId}`;
  const [store, setStore] = useState<Store>(EMPTY);
  const storeRef = useRef<Store>(EMPTY);
  const scopeRef = useRef(scope);
  // Номер, а не сама область: закрытая и снова открытая строка — уже не та, что отправляла запрос.
  const epochRef = useRef(0);
  const runningRef = useRef<Partial<Record<DraftField, Promise<boolean>>>>({});
  const mountedRef = useRef(true);

  const patch = useCallback((change: (current: Store) => Store) => {
    storeRef.current = change(storeRef.current);
    setStore(storeRef.current);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    epochRef.current += 1;
    runningRef.current = {};
    patch(() => EMPTY);
  }, [scope, patch]);

  /** Одна запись поля: пока она идёт, повторный вызов получает тот же исход. Ответ чужой строке не пишется. */
  function track(field: DraftField, request: Promise<unknown>, onDone: (current: Store) => Store): Promise<boolean> {
    const startedIn = epochRef.current;
    const current = () => mountedRef.current && epochRef.current === startedIn;
    const settle = (change: (value: Store) => Store) => {
      if (!current()) return;
      delete runningRef.current[field];
      patch((value) =>
        change({ ...value, busy: without(value.busy, field), unconfirmed: without(value.unconfirmed, field) })
      );
    };
    const result = request.then(
      () => {
        settle(onDone);
        return true;
      },
      (error: unknown) => {
        // Иной отказ уже показан уведомлением мутации.
        settle((value) => ({
          ...value,
          errors: isFieldRefusal(error)
            ? { ...value.errors, [field]: apiErrorDetail(error) ?? "" }
            : value.errors,
          refusals: value.refusals + 1,
        }));
        return false;
      }
    );
    runningRef.current[field] = result;
    patch((value) => ({
      ...value,
      busy: { ...value.busy, [field]: true },
      unconfirmed: { ...value.unconfirmed, [field]: true },
    }));
    return result;
  }

  /** Отклик на принятую запись: снимком становится отправленное, пока чтение не расскажет больше. */
  function wrote<F extends DraftField>(field: F, value: SavedDecisions[F]): () => void {
    const startedIn = epochRef.current;
    return () => {
      if (!mountedRef.current || epochRef.current !== startedIn) return;
      patch((now) => ({
        ...now,
        unconfirmed: without(now.unconfirmed, field),
        written: { ...now.written, [field]: { value, at: Date.now() } },
        draft: now.draft && { ...now.draft, saved: { ...now.draft.saved, [field]: value } },
      }));
    };
  }

  function saveField(field: DraftField): Promise<boolean> {
    const running = runningRef.current[field];
    if (running !== undefined) return running;
    const draft = storeRef.current.draft;
    if (draft === null || !dirtyFields(draft).includes(field)) return Promise.resolve(true);
    const id = draft.positionItemId;
    const { agreed, comment } = draft;
    if (field === "agreed" && agreed !== null) {
      const value = normalizeInput(agreed.text);
      const request =
        value === ""
          ? deleteAgreed.mutateAsync({ positionItemId: id, onWritten: wrote("agreed", null) })
          : putAgreed.mutateAsync({
              positionItemId: id,
              value,
              basis: agreed.basis,
              onWritten: wrote("agreed", { net: null, shown: null, [agreed.basis]: value }),
            });
      // Набранное после отправки остаётся черновиком.
      return track(field, request, (now) =>
        now.draft?.agreed?.text === agreed.text ? { ...now, draft: dropField(now.draft, field) } : now
      );
    }
    const text = comment ?? "";
    const request = putComment.mutateAsync({ positionItemId: id, text, onWritten: wrote("comment", text) });
    return track(field, request, (now) =>
      now.draft?.comment === text ? { ...now, draft: dropField(now.draft, field) } : now
    );
  }

  /** Записать правки по очереди. Возвращает поле, на котором сервер отказал. */
  async function save(fields: readonly DraftField[] = DRAFT_FIELDS): Promise<DraftField | null> {
    const startedIn = epochRef.current;
    for (const field of fields) {
      const running = runningRef.current[field];
      if (running !== undefined && !(await running)) return field;
      if (epochRef.current !== startedIn) return null;
      if (!(await saveField(field))) return field;
    }
    return null;
  }

  /** Дождаться уже идущих записей, ничего не отправляя. */
  async function settled(): Promise<DraftField | null> {
    const running = DRAFT_FIELDS.map((field) => [field, runningRef.current[field]] as const);
    for (const [field, request] of running) {
      if (request !== undefined && !(await request)) return field;
    }
    return null;
  }

  /** Вернуть комментарий к шаблону: пока идёт, это такая же запись поля. */
  function toTemplate(id: number) {
    if (runningRef.current.comment !== undefined) return;
    const atClick = storeRef.current.draft?.comment ?? null;
    const request = deleteComment.mutateAsync({ positionItemId: id, onWritten: wrote("comment", null) });
    void track("comment", request, (now) =>
      // Набранное после щелчка остаётся черновиком, как и после «Сохранить».
      (now.draft?.comment ?? null) === atClick ? { ...now, draft: dropField(now.draft, "comment") } : now
    );
  }

  function edit(id: number, saved: LineDraft["saved"], field: DraftField, change: (draft: LineDraft) => LineDraft) {
    patch((value) => {
      const own = value.draft?.positionItemId === id;
      const draft = own && value.draft !== null ? value.draft : { positionItemId: id, agreed: null, comment: null, saved };
      return { ...value, draft: change({ ...draft, saved }), errors: without(value.errors, field) };
    });
  }

  const isDirty = useCallback(() => unsavedFields(storeRef.current).length > 0, []);
  const isSaving = useCallback(() => Object.keys(runningRef.current).length > 0, []);

  const discard = useCallback(() => patch((value) => ({ ...value, draft: null, errors: {} })), [patch]);

  /** Сохранённое на сервере могло смениться под черновиком. */
  const sync = useCallback(
    (id: number, saved: LineDraft["saved"]) => {
      const { draft } = storeRef.current;
      if (draft === null || draft.positionItemId !== id || sameSaved(draft.saved, saved)) return;
      patch((value) => ({ ...value, draft: { ...draft, saved } }));
    },
    [patch]
  );

  /** Сохранённое по прочитанному в `readAt`: чтение старше записи заменяется записанным. */
  const known = (read: SavedDecisions, readAt: number): SavedDecisions => {
    const { agreed, comment } = store.written;
    return {
      agreed: agreed !== undefined && readAt < agreed.at ? agreed.value : read.agreed,
      comment: comment !== undefined && readAt < comment.at ? comment.value : read.comment,
    };
  };

  const requestFocus = useCallback((field: DraftField) => patch((value) => ({ ...value, focusField: field })), [patch]);
  const focusDone = useCallback(() => patch((value) => ({ ...value, focusField: null })), [patch]);

  return {
    draft: store.draft,
    unsaved: unsavedFields(store),
    known,
    errors: store.errors,
    busy: store.busy,
    saving: Object.keys(store.busy).length > 0,
    refusals: store.refusals,
    focusField: store.focusField,
    setAgreed: (id: number, saved: LineDraft["saved"], text: string, basis: AgreedBasis) =>
      edit(id, saved, "agreed", (draft) => ({ ...draft, agreed: { text, basis: draft.agreed?.basis ?? basis } })),
    setComment: (id: number, saved: LineDraft["saved"], comment: string) =>
      edit(id, saved, "comment", (draft) => ({ ...draft, comment })),
    save,
    settled,
    toTemplate,
    discard,
    sync,
    isDirty,
    isSaving,
    requestFocus,
    focusDone,
  };
}

export type LineDrafts = ReturnType<typeof useLineDrafts>;
