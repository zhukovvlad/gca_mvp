import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { sampleSheet, sampleSheetListItem } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, readMultipart } from "@/test/utils";

import { ObjectSheetsSection } from "./ObjectSheetsSection";

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderSection(primary = false) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/" element={<ObjectSheetsSection objectId={900} primary={primary} />} />
        <Route path="/sheets/:sheetId" element={<div>Проверка</div>} />
      </Routes>
      <LocationProbe />
    </>
  );
}

const XLSX = () => new File(["x"], "объектная.xlsx");
const input = () => document.querySelector('input[type="file"]') as HTMLInputElement;

describe("Карточка объекта: ведомости до рассылки", () => {
  it("список только этого объекта, без подписи объекта", async () => {
    const asked: (string | null)[] = [];
    server.use(
      http.get("/api/v1/sheets", ({ request }) => {
        asked.push(new URL(request.url).searchParams.get("object_id"));
        return HttpResponse.json([sampleSheetListItem()]);
      })
    );
    renderSection();
    expect(await screen.findByRole("link", { name: "Ведомость пример.xlsx" })).toBeInTheDocument();
    expect(asked).toEqual(["900"]);
    expect(screen.queryByText("ЖК «Берег»")).not.toBeInTheDocument();
    expect(screen.queryByText(/Проверьте ведомость, пока она не ушла/)).not.toBeInTheDocument();
  });

  it("пусто — приглашение загрузить", async () => {
    server.use(http.get("/api/v1/sheets", () => HttpResponse.json([])));
    renderSection();
    expect(await screen.findByText(/Проверьте ведомость, пока она не ушла участникам/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Проверить ведомость" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("загрузка отсюда привязывает объект и открывает проверку", async () => {
    const forms: FormData[] = [];
    server.use(
      http.post("/api/v1/sheets", async ({ request }) => {
        forms.push(await readMultipart(request));
        return HttpResponse.json(sampleSheet({ id: 5 }), { status: 201 });
      })
    );
    const user = userEvent.setup();
    renderSection();
    await screen.findByRole("button", { name: "Проверить ведомость" });
    await user.upload(input(), XLSX());

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/sheets/5"));
    expect(forms[0].get("object_id")).toBe("900");
    expect(forms[0].get("area")).toBeNull();
  });

  it("отказ загрузки виден в блоке", async () => {
    server.use(
      http.post("/api/v1/sheets", () =>
        HttpResponse.json({ detail: { code: "column_missing", message: "m", column: "Ед. изм" } }, { status: 422 })
      )
    );
    const user = userEvent.setup();
    renderSection();
    await screen.findByRole("button", { name: "Проверить ведомость" });
    await user.upload(input(), XLSX());
    expect(await screen.findByRole("alert")).toHaveTextContent("нет графы «Ед. изм»");
  });

  it("ошибка списка не роняет карточку", async () => {
    server.use(http.get("/api/v1/sheets", () => new HttpResponse(null, { status: 500 })));
    renderSection();
    expect(await screen.findByText("Не удалось получить ведомости.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ведомости до рассылки" })).toBeInTheDocument();
  });
});
