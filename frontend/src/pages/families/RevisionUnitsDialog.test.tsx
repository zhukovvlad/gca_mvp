import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { revisionUnitFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { RevisionUnitInfo } from "@/types/domain";

import { RevisionUnitsDialog } from "./RevisionUnitsDialog";

/** Строка списка ревизии (спека охвата волны §6.3): «<ед.> — без ответа N · оставлены волнами M · …». */

const LABELS: Record<string, string> = { M2: "м²", M3: "м³" };

function dayMonth(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function renderDialog(units: RevisionUnitInfo[], onSelect = vi.fn()) {
  renderWithProviders(
    <RevisionUnitsDialog
      open
      units={units}
      unitLabel={(code) => (code === null ? "без единицы" : (LABELS[code] ?? code))}
      onSelect={onSelect}
      onClose={vi.fn()}
    />
  );
  return onSelect;
}

function rowTexts(): string[] {
  const dialog = screen.getByRole("dialog", { name: "Ревизия единицы" });
  return within(dialog)
    .getAllByRole("button", { name: / — без ответа / })
    .map((b) => b.textContent ?? "");
}

describe("RevisionUnitsDialog — строка единицы", () => {
  it("все части: без ответа, оставлены волнами, без ответа модели, полный проход ДД.ММ", () => {
    const at = "2026-12-04T11:20:00+00:00";
    renderDialog([revisionUnitFixture({ unanswered: 1234, kept: 56, no_model_answer: 7, last_full_pass_at: at })]);

    expect(rowTexts()).toEqual([
      `м² — без ответа ${(1234).toLocaleString("ru-RU")} · оставлены волнами 56 · без ответа модели 7 · полный проход ${dayMonth(at)}`,
    ]);
  });

  it("нулевые части, кроме «без ответа», скрыты; даты нет — «полного прохода не было»", () => {
    renderDialog([
      revisionUnitFixture({ unit_id: 3, unit_code: "M3", unanswered: 0, kept: 9 }),
      revisionUnitFixture({ unit_id: null, unit_code: null, unanswered: 3 }),
    ]);

    expect(rowTexts()).toEqual([
      "м³ — без ответа 0 · оставлены волнами 9 · полного прохода не было",
      "без единицы — без ответа 3 · полного прохода не было",
    ]);
  });

  it("выбор строки отдаёт единицу в onSelect", async () => {
    const user = userEvent.setup();
    const unit = revisionUnitFixture();
    const onSelect = renderDialog([unit]);

    await user.click(screen.getByRole("button", { name: /^м² — без ответа 82/ }));

    expect(onSelect).toHaveBeenCalledWith(unit);
  });

  it("список пуст — так и написано", () => {
    renderDialog([]);

    expect(screen.getByText("Единиц без точного ответа нет.")).toBeInTheDocument();
  });
});
