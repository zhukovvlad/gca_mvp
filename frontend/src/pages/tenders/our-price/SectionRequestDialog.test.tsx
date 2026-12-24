import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { SectionRequestView } from "@/types/domain";

import { SectionRequestDialog } from "./SectionRequestDialog";

const request = (over: Partial<SectionRequestView> = {}): SectionRequestView => ({
  id: 61,
  status: "privacy_hold",
  attempts: 0,
  work_category_id: 21,
  privacy_matches: [
    { text: "ромашка", kind: "object", where: "context" },
    { text: "ромашка", kind: "object", where: "prompt" },
  ],
  privacy_released_at: null,
  error: null,
  text: "Раздел S1: стена «Ромашка»",
  ...over,
});

function serve(view: () => SectionRequestView, action: () => Response = () => new HttpResponse(null, { status: 204 })) {
  const sent: string[] = [];
  const seen = { reads: 0 };
  server.use(
    http.get("/api/v1/section-kinds/requests/61", () => {
      seen.reads += 1;
      return HttpResponse.json(view());
    }),
    http.post("/api/v1/section-kinds/requests/61/:action", ({ params }) => {
      sent.push(String(params.action));
      return action();
    })
  );
  return { sent, seen };
}

function renderDialog() {
  const onClose = vi.fn();
  renderWithProviders(<SectionRequestDialog requestId={61} onClose={onClose} />);
  return { onClose };
}

describe("окно запроса главного объёма", () => {
  it("задержанный: имена без повторов и текст; «Отпустить» шлёт release и закрывает окно", async () => {
    const { sent } = serve(() => request());
    const { onClose } = renderDialog();
    expect(await screen.findByTestId("request-matches")).toHaveTextContent(/^ромашка$/);
    expect(screen.getByTestId("request-status")).toHaveTextContent("имя из словаря приватности");
    expect(screen.getByTestId("request-text")).toHaveTextContent("Раздел S1: стена «Ромашка»");
    expect(screen.queryByRole("button", { name: "Спросить ещё раз" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Отпустить" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual(["release"]);
  });

  it("неудавшийся: ошибка попытки; «Спросить ещё раз» шлёт retry", async () => {
    const { sent } = serve(() => request({ status: "failed", privacy_matches: [], error: "ответ не той формы" }));
    renderDialog();
    expect(await screen.findByTestId("request-error")).toHaveTextContent("ответ не той формы");
    expect(screen.queryByTestId("request-matches")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Отпустить" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Спросить ещё раз" }));
    await waitFor(() => expect(sent).toEqual(["retry"]));
  });

  it.each(["pending", "running", "done"] as const)("в состоянии %s действий нет", async (status) => {
    serve(() => request({ status, privacy_matches: [] }));
    renderDialog();
    await screen.findByTestId("request-text");
    expect(screen.queryByRole("button", { name: /Отпустить|Спросить/ })).not.toBeInTheDocument();
  });

  it("409: запрос перечитан, действие не повторено, окно открыто", async () => {
    let status: SectionRequestView["status"] = "failed";
    const { sent, seen } = serve(
      () => request({ status, privacy_matches: [] }),
      () => {
        status = "pending";
        return HttpResponse.json({ detail: { code: "wrong_status", message: "запрос уже не в том состоянии" } }, { status: 409 });
      }
    );
    const { onClose } = renderDialog();
    await userEvent.click(await screen.findByRole("button", { name: "Спросить ещё раз" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("запрос уже не в том состоянии");
    await waitFor(() => expect(screen.getByTestId("request-status")).toHaveTextContent("ждёт отправки"));
    expect(seen.reads).toBe(2);
    expect(sent).toEqual(["retry"]);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Спросить ещё раз" })).not.toBeInTheDocument();
  });
});
