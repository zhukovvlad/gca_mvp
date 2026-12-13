import { fireEvent, screen } from "@testing-library/react";
import { Clock } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/utils";

import { ContextTag, FamilyLabel, ParamsList, PricePosition, ReasonTag, SourceMark, TargetMark } from "./OfferMarks";
import { POSITION_MARK_LABEL, TARGET_MARK_LABEL } from "./ourPriceCopy";

describe("OfferMarks: пять форм меток", () => {
  it("положение цены: знак — текстом, цвет добавляется к тексту; «выше» — delta-up, «ниже» — delta-down", () => {
    renderWithProviders(
      <>
        {(["above", "inside", "below"] as const).map((position) => (
          <PricePosition key={position} position={position} label={POSITION_MARK_LABEL[position]} />
        ))}
      </>
    );
    expect(screen.getByText(POSITION_MARK_LABEL.above)).toHaveClass("text-delta-up");
    expect(screen.getByText(POSITION_MARK_LABEL.below)).toHaveClass("text-delta-down");
    expect(screen.getByText(POSITION_MARK_LABEL.inside)).not.toHaveClass("text-delta-up", "text-delta-down");
    expect(document.querySelectorAll("svg")).toHaveLength(3);
  });

  it("причина: плашка с текстом и значком; без ссылки не нажимается, со ссылкой — ссылка, щелчок не доходит до строки", () => {
    const onRow = vi.fn();
    renderWithProviders(
      <div onClick={onRow}>
        <ReasonTag tone="wait" icon={<Clock />} text="вариант не определён" />
        <ReasonTag tone="obj" icon={<Clock />} text="у объекта нет площади" href="/objects/1" />
      </div>
    );
    expect(screen.getByText("вариант не определён").closest("a")).toBeNull();
    expect(screen.getByText("вариант не определён").parentElement?.className).toContain("--t-soft:var(--info-soft)");
    const link = screen.getByRole("link", { name: "у объекта нет площади" });
    expect(link).toHaveAttribute("href", "/objects/1");
    expect(link.className).toContain("--t-soft:var(--object-data-soft)");
    fireEvent.click(link);
    expect(onRow).not.toHaveBeenCalled();
  });

  it("цель: у каждого вида своя подпись по умолчанию и значок; свою подпись метка печатает дословно", () => {
    renderWithProviders(
      <>
        {(Object.keys(TARGET_MARK_LABEL) as Array<keyof typeof TARGET_MARK_LABEL>).map((kind) => (
          <TargetMark key={kind} kind={kind} />
        ))}
        <TargetMark kind="target" label="сделать целью" />
      </>
    );
    for (const label of Object.values(TARGET_MARK_LABEL)) expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByText("сделать целью")).toBeInTheDocument();
    expect(screen.getByText(TARGET_MARK_LABEL.lowest)).toHaveClass("bg-mark-lowest");
    expect(screen.getByText(TARGET_MARK_LABEL.lowest).querySelector("svg")).not.toBeNull();
    expect(screen.getByText(TARGET_MARK_LABEL.pinned)).toHaveClass("bg-action");
  });

  it("контекст, происхождение и семья: каждая метка называет себя текстом", () => {
    renderWithProviders(
      <>
        <ContextTag text="тот же вариант" caption="подбор" />
        <ContextTag text="4 аналога" />
        <SourceMark icon={<Clock />} text="изменено вами" />
        <FamilyLabel name="Фундаментные плиты" />
      </>
    );
    expect(screen.getByText("подбор")).toBeInTheDocument();
    expect(screen.getByText("тот же вариант")).toBeInTheDocument();
    expect(screen.getByText("4 аналога")).toBeInTheDocument();
    expect(screen.getByText("изменено вами")).toBeInTheDocument();
    expect(screen.getByText("Фундаментные плиты").closest("[title]")).toHaveAttribute("title", "Семья каталога");
  });

  it("параметры: «название: значение», отпущенное — тоном предупреждения, пометка и «ещё N»", () => {
    renderWithProviders(
      <ParamsList
        params={[
          { name: "Толщина", value: "300 мм", released: false },
          { name: "Класс бетона", value: "B25", released: true, note: "отпущен при подборе" },
        ]}
        more={3}
      />
    );
    expect(screen.getByText("300 мм")).toHaveClass("text-fg");
    expect(screen.getByText("B25")).toHaveClass("text-warning");
    expect(screen.getByText(/отпущен при подборе/)).toBeInTheDocument();
    expect(screen.getByText("ещё 3")).toBeInTheDocument();
  });
});
