import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { handlerState } from "@/test/handlers";
import { holdRequests } from "@/test/hold";
import { createTestQueryClient } from "@/test/utils";

import { useLineDrafts } from "./useLineDrafts";

const LINE_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId";
const saved = { agreed: null, comment: "" };

function setup(line = 5001) {
  const client = createTestQueryClient();
  return renderHook(({ id }: { id: number }) => useLineDrafts(300, 31, 7001, id), {
    initialProps: { id: line },
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
  });
}

const decisions = () => handlerState.kpFileRequests.filter((r) => r.kind === "decision");

describe("useLineDrafts", () => {
  it("второй вызов в том же такте отдаёт ту же запись, а не шлёт вторую", async () => {
    const { result } = setup();
    act(() => result.current.setAgreed(5001, saved, "700", "net"));
    let outcomes: unknown[] = [];
    await act(async () => {
      const first = result.current.save();
      const second = result.current.save();
      outcomes = await Promise.all([first, second]);
    });
    expect(outcomes).toEqual([null, null]);
    expect(decisions()).toHaveLength(1);
    expect(result.current.draft).toBeNull();
    expect(result.current.isDirty()).toBe(false);
  });

  it("отказ возвращает поле, оставляет текст и считает отказ", async () => {
    handlerState.kpFileDecisionOutcome = "comment_too_long";
    const { result } = setup();
    act(() => result.current.setComment(5001, saved, "длинный"));
    let refused: unknown;
    await act(async () => {
      refused = await result.current.save();
    });
    expect(refused).toBe("comment");
    expect(result.current.draft?.comment).toBe("длинный");
    expect(result.current.errors.comment).toBe("Комментарий длиннее 2000 символов.");
    expect(result.current.refusals).toBe(1);
  });

  it("ответ после смены строки не пишет в чужой черновик", async () => {
    handlerState.kpFileDecisionOutcome = "invalid_agreed";
    const held = holdRequests("put", `${LINE_PATH}/agreed`);
    const { result, rerender } = setup();
    act(() => result.current.setAgreed(5001, saved, "700", "net"));
    let outcome!: Promise<unknown>;
    act(() => {
      outcome = result.current.save();
    });
    await waitFor(() => expect(held.seen.count).toBe(1));
    rerender({ id: 5002 });
    expect(result.current.draft).toBeNull();
    expect(result.current.saving).toBe(false);
    act(() => result.current.setAgreed(5002, saved, "900", "net"));
    await act(async () => {
      held.release();
      await outcome;
    });
    expect(result.current.draft?.agreed?.text).toBe("900");
    expect(result.current.errors).toEqual({});
    expect(result.current.refusals).toBe(0);
  });

  it("ответ после ухода со страницы ничего не пишет", async () => {
    const held = holdRequests("put", `${LINE_PATH}/agreed`);
    const { result, unmount } = setup();
    act(() => result.current.setAgreed(5001, saved, "700", "net"));
    let outcome!: Promise<unknown>;
    act(() => {
      outcome = result.current.save();
    });
    await waitFor(() => expect(held.seen.count).toBe(1));
    unmount();
    held.release();
    await expect(outcome).resolves.toBeNull();
    expect(result.current.draft?.agreed?.text).toBe("700");
  });

  it("discard убирает черновик без запросов", () => {
    const { result } = setup();
    act(() => result.current.setAgreed(5001, saved, "700", "net"));
    act(() => result.current.discard());
    expect(result.current.draft).toBeNull();
    expect(decisions()).toEqual([]);
  });

  it("«к шаблону» снимает черновик комментария, и запись ждёт его, не отправляя комментарий", async () => {
    const held = holdRequests("delete", `${LINE_PATH}/comment`);
    const { result } = setup();
    act(() => result.current.setComment(5001, saved, "новый"));
    let outcome!: Promise<unknown>;
    act(() => {
      result.current.toTemplate(5001);
      outcome = result.current.save();
    });
    await waitFor(() => expect(held.seen.count).toBe(1));
    await act(async () => {
      held.release();
      await outcome;
    });
    expect(decisions().map((r) => r.method)).toEqual(["DELETE"]);
    expect(result.current.draft).toBeNull();
  });
});
