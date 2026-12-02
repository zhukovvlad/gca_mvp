import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useAwardWinner,
  useDeleteTender,
  useImportJob,
  useLinkContract,
  useMarkNotConcluded,
  useObjectCard,
  useRemoveAward,
  useUnlinkTenderAward,
  useUpdateContract,
  useUpdateContractor,
  useUpdateRateClass,
  useUpdateRound,
} from "./queries";
import { qk } from "./queryKeys";
import { sampleImportJobs, sampleObjectCard } from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient } from "@/test/utils";

function wrapperFor(queryClient: ReturnType<typeof createTestQueryClient>) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

/** Клиент с реальным `staleTime` и закэшированными карточками двух объектов и списком. */
function clientWithObjectCards() {
  const qc = createTestQueryClient();
  qc.setDefaultOptions({ queries: { retry: false, staleTime: 60_000, gcTime: Infinity } });
  qc.setQueryData(qk.objects.card(10), sampleObjectCard());
  qc.setQueryData(qk.objects.card(11), sampleObjectCard());
  qc.setQueryData(qk.objects.list(), { items: [], total: 0 });
  return qc;
}

function expectCardsInvalidated(qc: ReturnType<typeof createTestQueryClient>) {
  expect(qc.getQueryState(qk.objects.card(10))?.isInvalidated).toBe(true);
  // Перенос договора между объектами: затронуты обе карточки, поэтому префикс.
  expect(qc.getQueryState(qk.objects.card(11))?.isInvalidated).toBe(true);
}

/**
 * Карточка объекта (спека «Объект первым» §3.4) собирается из тендеров, их отметок,
 * договоров, смет и заданий импорта. Всё, что это меняет на соседних экранах, обязано
 * пометить её устаревшей: `staleTime` минута, и вернувшийся «назад» человек иначе видит
 * прежнее.
 */
describe("инвалидация карточек объектов мутациями соседних экранов", () => {
  afterEach(() => vi.restoreAllMocks());

  it("префикс qk.objects.cards накрывает карточки и не задевает список объектов", () => {
    const qc = clientWithObjectCards();
    qc.invalidateQueries({ queryKey: qk.objects.cards });
    expectCardsInvalidated(qc);
    expect(qc.getQueryState(qk.objects.list())?.isInvalidated).toBe(false);
  });

  it("useUpdateContract", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useUpdateContract(), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync({ id: 100, input: { contract_number: "99" } }));
    expectCardsInvalidated(qc);
  });

  // Перенос договора и удаление тендера меняют `contracts_count`/`tenders_count` и `can_delete`
  // объекта: плитки списка и запись объекта обязаны перечитаться, не только карточки.
  it.each([
    ["useUpdateContract (перенос договора)", "contract"],
    ["useDeleteTender", "tender"],
  ] as const)("%s инвалидирует и список, и запись объекта", async (_name, kind) => {
    const qc = clientWithObjectCards();
    qc.setQueryData(qk.objects.one(10), { id: 10 });
    if (kind === "contract") {
      const { result } = renderHook(() => useUpdateContract(), { wrapper: wrapperFor(qc) });
      await act(() => result.current.mutateAsync({ id: 100, input: { object_id: 11 } }));
    } else {
      const { result } = renderHook(() => useDeleteTender(), { wrapper: wrapperFor(qc) });
      await act(() => result.current.mutateAsync(300));
    }
    expectCardsInvalidated(qc);
    expect(qc.getQueryState(qk.objects.list())?.isInvalidated).toBe(true);
    expect(qc.getQueryState(qk.objects.one(10))?.isInvalidated).toBe(true);
  });

  it("useMarkNotConcluded (закрытие отметки)", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useMarkNotConcluded(300), { wrapper: wrapperFor(qc) });
    await act(() =>
      result.current.mutateAsync({ awardId: 7, notConcludedOn: "2026-01-15", note: null })
    );
    expectCardsInvalidated(qc);
  });

  it("useAwardWinner", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useAwardWinner(300), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync(7002));
    expectCardsInvalidated(qc);
  });

  it("useRemoveAward", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useRemoveAward(300), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync(7));
    expectCardsInvalidated(qc);
  });

  it("useLinkContract (привязка договора к отметке)", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useLinkContract(300), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync({ awardId: 7, contractId: 100 }));
    expectCardsInvalidated(qc);
  });

  it("useUnlinkTenderAward (отвязка)", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useUnlinkTenderAward(), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync({ contractId: 100, tenderId: 300 }));
    expectCardsInvalidated(qc);
  });

  it("useDeleteTender", async () => {
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useDeleteTender(), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync(300));
    expectCardsInvalidated(qc);
  });

  it("useUpdateRound (этапы тендера идут через общую инвалидацию карточки тендера)", async () => {
    server.use(
      http.patch("/api/v1/tenders/:tid/rounds/:rid", () => HttpResponse.json({ id: 300 }))
    );
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useUpdateRound(), { wrapper: wrapperFor(qc) });
    await act(() =>
      result.current.mutateAsync({ tenderId: 300, roundId: 1, input: { label: "этап" } })
    );
    expectCardsInvalidated(qc);
  });

  it("useUpdateContractor: название подрядчика стоит в договорах и отметках карточки", async () => {
    server.use(
      http.patch("/api/v1/contractors/:id", () => HttpResponse.json({ id: 1, title: "ООО Ромашка" }))
    );
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useUpdateContractor(), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync({ id: 1, input: { title: "ООО Ромашка" } }));
    expectCardsInvalidated(qc);
  });

  it("useUpdateRateClass: название класса стоит в договорах карточки", async () => {
    server.use(
      http.patch("/api/v1/rate-classes/:id", () => HttpResponse.json({ id: 1, title: "Класс А" }))
    );
    const qc = clientWithObjectCards();
    const { result } = renderHook(() => useUpdateRateClass(), { wrapper: wrapperFor(qc) });
    await act(() => result.current.mutateAsync({ id: 1, input: { title: "Класс А" } }));
    expectCardsInvalidated(qc);
  });

  it.each(["done", "error"] as const)(
    "useImportJob(..., { contractId }) на %s: карточки объектов устарели без objectId",
    async (status) => {
      server.use(
        http.get("/api/v1/import-jobs/:id", () =>
          HttpResponse.json({
            ...sampleImportJobs[0],
            id: 93,
            contract_id: 12,
            status,
            estimate_id: status === "done" ? 500 : null,
            error_text: status === "error" ? "Не удалось разобрать файл." : null,
          })
        )
      );
      const qc = clientWithObjectCards();
      const { result } = renderHook(() => useImportJob(93, { contractId: 12 }), {
        wrapper: wrapperFor(qc),
      });
      await waitFor(() => expect(result.current.data?.status).toBe(status));
      expectCardsInvalidated(qc);
    }
  );

  it("переход «объект → правка договора → назад» с реальным staleTime показывает новое", async () => {
    let contractNumber = "Д-1";
    server.use(
      http.get("/api/v1/objects/:id/card", () => {
        const card = sampleObjectCard();
        return HttpResponse.json({
          ...card,
          contracts: card.contracts.map((c, i) =>
            i === 0 ? { ...c, contract_number: contractNumber } : c
          ),
        });
      })
    );
    const qc = createTestQueryClient();
    qc.setDefaultOptions({ queries: { retry: false, staleTime: 60_000, gcTime: Infinity } });

    const first = renderHook(() => useObjectCard(1), { wrapper: wrapperFor(qc) });
    await waitFor(() =>
      expect(first.result.current.data?.contracts[0].contract_number).toBe("Д-1")
    );
    first.unmount();

    contractNumber = "Д-2";
    const upd = renderHook(() => useUpdateContract(), { wrapper: wrapperFor(qc) });
    await act(() => upd.result.current.mutateAsync({ id: 101, input: { contract_number: "Д-2" } }));

    const back = renderHook(() => useObjectCard(1), { wrapper: wrapperFor(qc) });
    await waitFor(() =>
      expect(back.result.current.data?.contracts[0].contract_number).toBe("Д-2")
    );
  });
});
