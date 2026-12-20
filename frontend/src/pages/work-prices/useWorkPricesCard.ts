import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { usePriceDisplayUrl } from "@/hooks/usePriceDisplayUrl";
import { parseId } from "@/lib/urlParams";
import { SECTION_ZONES } from "@/pages/families/labels";
import { apiErrorCode, apiErrorContext, useWorkPricesFamily } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type { WorkPriceCardParams } from "@/types/domain";

/** Ключи адреса карточки (спека work-prices §8.2); показ цен ведёт `usePriceDisplayUrl`. */
export const KEY_WORK_TYPES = "work_types";
export const KEY_ZONE = "zone";
export const KEY_RATE_CLASS = "rate_class";
export const KEY_PERIOD_FROM = "period_from";
export const KEY_PERIOD_TO = "period_to";
export const KEY_VALUES = "values";
export const KEY_Q = "q";
export const KEY_TAB = "tab";

export const TAB_COMPOSITION_KEY = "composition";
export const TAB_CONTRACTS_KEY = "contracts";
export type CardTab = typeof TAB_COMPOSITION_KEY | typeof TAB_CONTRACTS_KEY;

const WORK_TYPES_RE = /^(\d+|none)(,(\d+|none))*$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const VALUES_RE = /^\d+:(\d+|none)(,\d+:(\d+|none))*$/;
const MIN_QUERY = 2;
const MAX_QUERY = 100;

/** Выбор карточки из адреса: то, что едет в запрос карточки и её частей (спека §4.3). */
export interface CardSelection {
  workTypes: string | null;
  zone: string | null;
  rateClass: number | null;
  periodFrom: string | null;
  periodTo: string | null;
  values: string | null;
  q: string | null;
}

function selectionOf(searchParams: URLSearchParams): CardSelection {
  const workTypes = searchParams.get(KEY_WORK_TYPES);
  const zone = searchParams.get(KEY_ZONE);
  const periodFrom = searchParams.get(KEY_PERIOD_FROM);
  const periodTo = searchParams.get(KEY_PERIOD_TO);
  const values = searchParams.get(KEY_VALUES);
  const q = searchParams.get(KEY_Q)?.trim() ?? "";
  return {
    workTypes: workTypes !== null && WORK_TYPES_RE.test(workTypes) ? workTypes : null,
    zone: zone !== null && (SECTION_ZONES as string[]).includes(zone) ? zone : null,
    rateClass: parseId(searchParams.get(KEY_RATE_CLASS)),
    periodFrom: periodFrom !== null && MONTH_RE.test(periodFrom) ? periodFrom : null,
    periodTo: periodTo !== null && MONTH_RE.test(periodTo) ? periodTo : null,
    values: values !== null && VALUES_RE.test(values) ? values : null,
    q: q.length >= MIN_QUERY && q.length <= MAX_QUERY ? q : null,
  };
}

/** Запрос выбора: только заданные ключи, чтобы «без фильтров» не слал лишнего. */
function selectionParams(selection: CardSelection): WorkPriceCardParams {
  return {
    ...(selection.workTypes !== null ? { work_types: selection.workTypes } : {}),
    ...(selection.zone !== null ? { zone: selection.zone } : {}),
    ...(selection.rateClass !== null ? { rate_class_id: selection.rateClass } : {}),
    ...(selection.periodFrom !== null ? { period_from: selection.periodFrom } : {}),
    ...(selection.periodTo !== null ? { period_to: selection.periodTo } : {}),
    ...(selection.values !== null ? { values: selection.values } : {}),
    ...(selection.q !== null ? { q: selection.q } : {}),
  };
}

/** Согласие частей карточки по версии пула (дизайн §7 п. 5, спека §8.3). */
export interface PoolGuard {
  /** Метка версии пула показанной карточки; `null` — карточка ещё не пришла. */
  poolVersion: string | null;
  /**
   * Перезапросить карточку, её раскрытия и вкладку разом; один и тот же `token` повторно не запускает.
   * Больше `MAX_POOL_REFRESHES` пересогласований подряд не делается: вместо этого `stale` становится истинным.
   */
  refresh: (token: string) => void;
  /** Часть согласилась с меткой карточки (или раскрытие честно исчезло): счёт пересогласований обнуляется. */
  settle: () => void;
  /** Версии частей расходятся и после предела пересогласований: части показывают `POOL_CHANGED`. */
  stale: boolean;
}

/** Больше двух пересогласований подряд не делаем: версии частей расходятся снова и снова (спека §8.3). */
export const MAX_POOL_REFRESHES = 2;

interface GuardedQuery {
  data?: { pool_version: string };
  error: unknown;
  isFetching: boolean;
}

/**
 * Часть карточки (раскрытие, строки, вкладка) сверяет метку своего ответа с меткой карточки. Другая метка или
 * `404 not_in_pool` с чужой меткой — не склеивать версии, а перезапросить всё вместе (старые цифры остаются
 * под серым слоем; больше двух пересогласований подряд не делаем — часть получает `stale` и показывает `POOL_CHANGED`). `404 not_in_pool` с меткой самой карточки значит, что варианта или контекста в пуле уже
 * нет: `onVanished` сворачивает раскрытие. Решение принимается, когда запрос части дозагружен: ответ из кэша
 * прошлой версии, который уже перезапрашивается, перезапрос не вызывает.
 */
export function usePoolGuard(guard: PoolGuard, query: GuardedQuery, onVanished?: () => void): { stale: boolean } {
  const { poolVersion, refresh, settle, stale } = guard;
  const version = query.data?.pool_version;
  const code = apiErrorCode(query.error);
  const errorVersion = apiErrorContext<{ pool_version?: string }>(query.error)?.pool_version;
  const vanished = useRef(onVanished);
  useEffect(() => {
    vanished.current = onVanished;
  });
  const settled = !query.isFetching;
  useEffect(() => {
    if (poolVersion === null || !settled) return;
    if (code === "not_in_pool") {
      if (errorVersion === poolVersion) {
        settle();
        vanished.current?.();
      } else refresh(`404:${poolVersion}->${errorVersion ?? "?"}`);
      return;
    }
    if (version === undefined) return;
    if (version !== poolVersion) refresh(`part:${poolVersion}->${version}`);
    else settle();
  }, [poolVersion, settled, code, errorVersion, version, refresh, settle]);
  return { stale };
}

/** Раскрытия карточки: варианты, контексты (контекст → его вариант) и пометка об исчезнувшем. */
export function useExpansion() {
  const [variants, setVariants] = useState<ReadonlySet<number>>(new Set());
  const [contexts, setContexts] = useState<ReadonlyMap<number, number>>(new Map());
  const [vanished, setVanished] = useState(false);

  const toggleVariant = useCallback((variantId: number) => {
    setVanished(false);
    setVariants((current) => {
      const next = new Set(current);
      if (next.has(variantId)) next.delete(variantId);
      else next.add(variantId);
      return next;
    });
    setContexts((current) => {
      // Сворачивание варианта сворачивает и его контексты, повторное раскрытие начинает с чистого листа.
      if (![...current.values()].includes(variantId)) return current;
      return new Map([...current].filter(([, variant]) => variant !== variantId));
    });
  }, []);
  const toggleContext = useCallback((contextId: number, variantId: number) => {
    setVanished(false);
    setContexts((current) => {
      const next = new Map(current);
      if (next.has(contextId)) next.delete(contextId);
      else next.set(contextId, variantId);
      return next;
    });
  }, []);
  /** Выбор из облака: вариант и контекст раскрыты, пометка снята. */
  const reveal = useCallback((variantId: number, contextId: number) => {
    setVanished(false);
    setVariants((current) => new Set(current).add(variantId));
    setContexts((current) => new Map(current).set(contextId, variantId));
  }, []);
  /** Вариант или контекст исчезли из пула: раскрытие сворачивается, экран говорит об этом. */
  const vanishVariant = useCallback((variantId: number) => {
    setVanished(true);
    setVariants((current) => {
      const next = new Set(current);
      next.delete(variantId);
      return next;
    });
    setContexts((current) => new Map([...current].filter(([, variant]) => variant !== variantId)));
  }, []);
  const vanishContext = useCallback((contextId: number) => {
    setVanished(true);
    setContexts((current) => {
      const next = new Map(current);
      next.delete(contextId);
      return next;
    });
  }, []);

  return useMemo(
    () => ({ variants, contexts, vanished, toggleVariant, toggleContext, reveal, vanishVariant, vanishContext }),
    [variants, contexts, vanished, toggleVariant, toggleContext, reveal, vanishVariant, vanishContext]
  );
}

export type Expansion = ReturnType<typeof useExpansion>;

/**
 * Карточка семьи: показ цен и выбор из адреса, запрос карточки, согласие частей по версии пула и признак
 * пересчёта (серый слой). Части (раскрытия, вкладка) берут `params` и `guard`.
 */
export function useWorkPricesCard(familyId: number | null) {
  const display = usePriceDisplayUrl();
  const { searchParams, setSearchParams } = display;
  const queryClient = useQueryClient();

  const selection = useMemo(() => selectionOf(searchParams), [searchParams]);
  const tab: CardTab = searchParams.get(KEY_TAB) === TAB_CONTRACTS_KEY ? TAB_CONTRACTS_KEY : TAB_COMPOSITION_KEY;
  const params = useMemo<WorkPriceCardParams>(
    () => ({ ...display.request, ...selectionParams(selection) }),
    [display.request, selection]
  );
  const cardQ = useWorkPricesFamily(familyId, params, !display.pending);

  const poolVersion = cardQ.data?.response.pool_version ?? null;
  const handled = useRef(new Set<string>());
  const streak = useRef(0);
  const [stale, setStale] = useState(false);
  const refresh = useCallback(
    (token: string) => {
      if (familyId === null || handled.current.has(token)) return;
      if (streak.current >= MAX_POOL_REFRESHES) {
        setStale(true);
        return;
      }
      streak.current += 1;
      handled.current.add(token);
      void queryClient.invalidateQueries({ queryKey: qk.workPrices.familyAll(familyId) });
    },
    [familyId, queryClient]
  );
  const settle = useCallback(() => {
    streak.current = 0;
    setStale(false);
  }, []);
  const guard = useMemo<PoolGuard>(
    () => ({ poolVersion, refresh, settle, stale }),
    [poolVersion, refresh, settle, stale]
  );

  // Пересчёт: что-то из карточки, раскрытий и вкладки перезапрашивается поверх уже показанных цифр.
  // Первая загрузка раскрытия (данных у запроса ещё нет) серым слоем не закрывается.
  const refetching = useIsFetching({
    queryKey: familyId === null ? ["work-prices", "family", 0] : qk.workPrices.familyAll(familyId),
    predicate: (query) => query.state.data !== undefined,
  });
  const recalculating = cardQ.data !== undefined && (cardQ.isFetching || refetching > 0 || display.pending);

  const setKeys = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  return { display, selection, tab, params, cardQ, guard, recalculating, setKeys };
}
