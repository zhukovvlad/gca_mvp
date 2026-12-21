import { act, renderHook, waitFor } from "@testing-library/react";
import { AxiosError, type AxiosResponse } from "axios";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { handlerState } from "@/test/handlers";
import { AllProviders, createTestQueryClient } from "@/test/utils";

import { type PoolGuard, useExpansion, usePoolGuard, useWorkPricesCard } from "./useWorkPricesCard";

function wrapperAt(route: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <AllProviders initialRoute={route}>{children}</AllProviders>;
  };
}

function notInPool(version: string | undefined): unknown {
  const response = {
    status: 404,
    data: { detail: { code: "not_in_pool", message: "нет в пуле", ...(version === undefined ? {} : { pool_version: version }) } },
  } as AxiosResponse;
  return new AxiosError("not found", "ERR_BAD_REQUEST", undefined, undefined, response);
}

function guardOf(version: string | null) {
  const refresh = vi.fn();
  const guard: PoolGuard = { poolVersion: version, refresh, report: vi.fn(), join: vi.fn(), forget: vi.fn(), stale: false };
  return { guard, refresh };
}

describe("useWorkPricesCard: выбор из адреса", () => {
  it("вкладка по умолчанию — composition; выбор и показ из адреса собираются в запрос", async () => {
    const { result } = renderHook(
      () => useWorkPricesCard(701),
      {
        wrapper: wrapperAt(
          "/work-prices/701?tab=contracts&vat_mode=own&work_types=1,none&zone=whole&rate_class=7" +
            "&period_from=2025-01&period_to=2025-12&values=12:5,13:none&q=%20плита%20"
        ),
      }
    );
    expect(result.current.tab).toBe("contracts");
    expect(result.current.selection).toEqual({
      workTypes: "1,none",
      zone: "whole",
      rateClass: 7,
      periodFrom: "2025-01",
      periodTo: "2025-12",
      values: "12:5,13:none",
      q: "плита",
    });
    expect(result.current.params).toEqual({
      vat_mode: "own",
      work_types: "1,none",
      zone: "whole",
      rate_class_id: 7,
      period_from: "2025-01",
      period_to: "2025-12",
      values: "12:5,13:none",
      q: "плита",
    });
    await waitFor(() => expect(result.current.cardQ.data).toBeDefined());
  });

  it("без ключей — вкладка «Состав», запрос только с режимом НДС; неверные значения отбрасываются", async () => {
    const empty = renderHook(() => useWorkPricesCard(701), { wrapper: wrapperAt("/work-prices/701") });
    expect(empty.result.current.tab).toBe("composition");
    expect(empty.result.current.params).toEqual({ vat_mode: "net" });
    await waitFor(() => expect(empty.result.current.cardQ.data).toBeDefined());

    const junk = renderHook(() => useWorkPricesCard(701), {
      wrapper: wrapperAt("/work-prices/701?tab=zzz&work_types=1;2&zone=sky&rate_class=0&period_to=2025-1&values=1&q=а"),
    });
    expect(junk.result.current.tab).toBe("composition");
    expect(junk.result.current.params).toEqual({ vat_mode: "net" });
    await waitFor(() => expect(junk.result.current.cardQ.data).toBeDefined());
  });

  it("номер семьи не задан — запроса нет", () => {
    const before = handlerState.workPriceCardRequests.length;
    const { result } = renderHook(() => useWorkPricesCard(null), { wrapper: wrapperAt("/work-prices/x") });
    expect(result.current.cardQ.fetchStatus).toBe("idle");
    expect(handlerState.workPriceCardRequests.length).toBe(before);
  });
});

describe("usePoolGuard: согласие частей по версии пула", () => {
  it("метка части не совпала с меткой карточки — перезапрос; совпала — тишина", () => {
    const { guard, refresh } = guardOf("v1");
    const same = renderHook(() => usePoolGuard(guard, { data: { pool_version: "v1" }, error: null, isFetching: false }));
    expect(refresh).not.toHaveBeenCalled();
    same.unmount();
    renderHook(() => usePoolGuard(guard, { data: { pool_version: "v2" }, error: null, isFetching: false }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith("part:v1->v2");
  });

  it("пока часть дозагружается (ответ из кэша прошлой версии), решения нет", () => {
    const { guard, refresh } = guardOf("v1");
    renderHook(() => usePoolGuard(guard, { data: { pool_version: "v0" }, error: null, isFetching: true }));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("карточка ещё не пришла — части не решают", () => {
    const { guard, refresh } = guardOf(null);
    renderHook(() => usePoolGuard(guard, { data: { pool_version: "v2" }, error: null, isFetching: false }));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("404 not_in_pool чужой версии — перезапрос; своей версии — раскрытие исчезло, перезапроса нет", () => {
    const foreign = guardOf("v1");
    const onVanished = vi.fn();
    renderHook(() => usePoolGuard(foreign.guard, { error: notInPool("v2"), isFetching: false }, onVanished));
    expect(foreign.refresh).toHaveBeenCalledWith("404:v1->v2");
    expect(onVanished).not.toHaveBeenCalled();

    const own = guardOf("v2");
    const vanished = vi.fn();
    renderHook(() => usePoolGuard(own.guard, { error: notInPool("v2"), isFetching: false }, vanished));
    expect(vanished).toHaveBeenCalledTimes(1);
    expect(own.refresh).not.toHaveBeenCalled();
  });

  it("404 без метки версии — перезапрос с пометкой «?» (метка карточки не подтверждена)", () => {
    const { guard, refresh } = guardOf("v1");
    renderHook(() => usePoolGuard(guard, { error: notInPool(undefined), isFetching: false }));
    expect(refresh).toHaveBeenCalledWith("404:v1->?");
  });

  it("версии расходятся снова и снова: не больше двух перезапросов, дальше — состояние ошибки", async () => {
    const { result } = renderHook(() => useWorkPricesCard(701), { wrapper: wrapperAt("/work-prices/701") });
    await waitFor(() => expect(result.current.cardQ.data).toBeDefined());
    const cards = () => handlerState.workPriceCardRequests.filter((r) => r.part === "card").length;
    const before = cards();
    // четыре пары расходящихся меток подряд
    for (const token of ["part:a1->b1", "part:a2->b2", "part:a3->b3", "part:a4->b4"]) {
      act(() => result.current.guard.refresh(token));
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    await waitFor(() => expect(result.current.guard.stale).toBe(true));
    expect(cards() - before).toBe(2);
    // Согласие одной части из двух ошибку не снимает; согласие всех — снимает и обнуляет счёт.
    act(() => {
      result.current.guard.join("a");
      result.current.guard.join("b");
      result.current.guard.report("a", "v", true);
    });
    expect(result.current.guard.stale).toBe(true);
    act(() => result.current.guard.report("b", "v", false));
    expect(result.current.guard.stale).toBe(true);
    act(() => result.current.guard.report("b", "v", true));
    expect(result.current.guard.stale).toBe(false);
    act(() => result.current.guard.refresh("part:c1->c2"));
    await waitFor(() => expect(cards() - before).toBe(3));
  });

  it("смена семьи снимает пометку и обнуляет счёт: тот же токен у новой семьи снова перезапрашивает", async () => {
    // Клиент запросов один на тест: `AllProviders` без него заводит новый на каждый `rerender`.
    const client = createTestQueryClient();
    const { result, rerender } = renderHook(({ id }: { id: number }) => useWorkPricesCard(id), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <AllProviders queryClient={client} initialRoute="/work-prices/701">
          {children}
        </AllProviders>
      ),
      initialProps: { id: 701 },
    });
    await waitFor(() => expect(result.current.cardQ.data).toBeDefined());
    for (const token of ["part:a1->b1", "part:a2->b2", "part:a3->b3"]) {
      act(() => result.current.guard.refresh(token));
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    await waitFor(() => expect(result.current.guard.stale).toBe(true));

    rerender({ id: 702 });
    expect(result.current.guard.stale).toBe(false);
    await waitFor(() => expect(result.current.cardQ.data).toBeDefined());
    const of702 = () => handlerState.workPriceCardRequests.filter((r) => r.part === "card" && r.id === 702).length;
    await waitFor(() => expect(of702()).toBe(1));
    // Токен уже встречался у прежней семьи и счёт там исчерпан — у новой он снова в силе.
    act(() => result.current.guard.refresh("part:a1->b1"));
    await waitFor(() => expect(of702()).toBe(2));
    expect(result.current.guard.stale).toBe(false);
  });

  it("usePoolGuard отдаёт stale карточки, называет итог части и закрывает её при размонтировании", () => {
    const refresh = vi.fn();
    const report = vi.fn();
    const join = vi.fn();
    const forget = vi.fn();
    const view = renderHook(() =>
      usePoolGuard(
        { poolVersion: "v1", refresh, report, join, forget, stale: true },
        { data: { pool_version: "v1" }, error: null, isFetching: false }
      )
    );
    expect(view.result.current.stale).toBe(true);
    expect(report).toHaveBeenCalledWith(expect.any(String), "v1", true);
    expect(refresh).not.toHaveBeenCalled();
    view.unmount();
    expect(forget).toHaveBeenCalled();
  });

  it("другие ошибки раскрытия версию пула не трогают", () => {
    const { guard, refresh } = guardOf("v1");
    const onVanished = vi.fn();
    const other = new AxiosError("boom", "ERR", undefined, undefined, { status: 500, data: { detail: "x" } } as AxiosResponse);
    renderHook(() => usePoolGuard(guard, { error: other, isFetching: false }, onVanished));
    expect(refresh).not.toHaveBeenCalled();
    expect(onVanished).not.toHaveBeenCalled();
  });
});

describe("useWorkPricesCard: перезапрос карточки и частей разом", () => {
  it("refresh сбрасывает карточку один раз на метку; тот же token повторно не запускает", async () => {
    const { result } = renderHook(() => useWorkPricesCard(701), { wrapper: wrapperAt("/work-prices/701") });
    await waitFor(() => expect(result.current.cardQ.data).toBeDefined());
    const before = handlerState.workPriceCardRequests.filter((r) => r.part === "card").length;
    act(() => result.current.guard.refresh("t1"));
    await waitFor(() =>
      expect(handlerState.workPriceCardRequests.filter((r) => r.part === "card").length).toBe(before + 1)
    );
    act(() => result.current.guard.refresh("t1"));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(handlerState.workPriceCardRequests.filter((r) => r.part === "card").length).toBe(before + 1);
    act(() => result.current.guard.refresh("t2"));
    await waitFor(() =>
      expect(handlerState.workPriceCardRequests.filter((r) => r.part === "card").length).toBe(before + 2)
    );
  });
});

describe("useExpansion", () => {
  it("раскрытие варианта и контекста; сворачивание варианта сворачивает его контексты", () => {
    const { result } = renderHook(() => useExpansion());
    act(() => result.current.toggleVariant(1));
    act(() => result.current.toggleContext(10, 1));
    act(() => result.current.toggleContext(20, 2));
    expect([...result.current.variants]).toEqual([1]);
    expect([...result.current.contexts]).toEqual([
      [10, 1],
      [20, 2],
    ]);
    act(() => result.current.toggleVariant(1));
    expect(result.current.variants.has(1)).toBe(false);
    expect([...result.current.contexts]).toEqual([[20, 2]]);
  });

  it("выбор из облака раскрывает вариант и контекст; исчезнувшие сворачиваются с пометкой, любое раскрытие её снимает", () => {
    const { result } = renderHook(() => useExpansion());
    act(() => result.current.reveal(3, 30));
    expect(result.current.variants.has(3)).toBe(true);
    expect(result.current.contexts.get(30)).toBe(3);
    expect(result.current.vanished).toBe(false);
    act(() => result.current.vanishContext(30));
    expect(result.current.contexts.has(30)).toBe(false);
    expect(result.current.vanished).toBe(true);
    act(() => result.current.toggleVariant(5));
    expect(result.current.vanished).toBe(false);
    act(() => result.current.vanishVariant(3));
    expect(result.current.variants.has(3)).toBe(false);
    expect(result.current.vanished).toBe(true);
  });
});
