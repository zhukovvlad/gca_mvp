import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { articleRefFixture, chapterPathFixture } from "@/test/fixtures";

import { LineWhere } from "./LineWhere";

describe("«где строка»", () => {
  it("подпись цепочки статей — «статья классификатора»", () => {
    render(<LineWhere article={articleRefFixture()} chapterPath={[]} />);
    const label = within(screen.getByTestId("line-where")).getByText("статья классификатора");
    expect(label.textContent).toBe("статья классификатора");
  });

  it("цепочка статей от корня: код и название каждой, в порядке цепочки", () => {
    render(<LineWhere article={articleRefFixture()} chapterPath={[]} />);
    const steps = within(screen.getByTestId("where-article")).getAllByRole("listitem");
    expect(steps.map((s) => s.textContent)).toEqual(["4 Несущие конструкции", "4.2.4 Вертикальные конструкции"]);
  });

  it("статья без кода: только название, без «null» и лишнего пробела", () => {
    const article = articleRefFixture({
      code: null,
      title: "Статья без кода",
      chain: [{ id: 31, code: null, title: "Статья без кода" }],
    });
    render(<LineWhere article={article} chapterPath={[]} />);
    expect(within(screen.getByTestId("where-article")).getByRole("listitem").textContent).toBe("Статья без кода");
  });

  it("полный путь по смете с номерами разделов", () => {
    render(<LineWhere article={null} chapterPath={chapterPathFixture("Здание", "1 Этап", "Конструкции")} />);
    const path = within(screen.getByTestId("where-path")).getAllByRole("listitem");
    expect(path.map((p) => p.textContent)).toEqual(["п. 4 — Здание", "п. 4.1 — 1 Этап", "п. 4.1.2 — Конструкции"]);
  });

  it("раздел без номера: только название, без «п.»", () => {
    render(
      <LineWhere
        article={null}
        chapterPath={[{ chapter_item_id: 1, title: "Раздел без номера", number: null }]}
      />
    );
    expect(within(screen.getByTestId("where-path")).getByRole("listitem").textContent).toBe("Раздел без номера");
  });

  it("подпись пути: смета КП по умолчанию, смета договора — у аналога", () => {
    const { unmount } = render(<LineWhere article={null} chapterPath={chapterPathFixture("Здание")} />);
    expect(screen.getByTestId("line-where")).toHaveTextContent("в смете КП");
    unmount();
    render(<LineWhere article={null} chapterPath={chapterPathFixture("Здание")} scope="contract" />);
    expect(screen.getByTestId("line-where")).toHaveTextContent("в смете договора");
    expect(screen.getByTestId("line-where")).not.toHaveTextContent("в смете КП");
  });

  it("пустой путь: блока пути нет, статья на месте, без падения", () => {
    render(<LineWhere article={articleRefFixture()} chapterPath={[]} />);
    expect(screen.getByTestId("where-article")).toBeInTheDocument();
    expect(screen.queryByTestId("where-path")).not.toBeInTheDocument();
  });

  it("статьи нет («Нераспределённое»): блока статьи нет, путь на месте", () => {
    render(<LineWhere article={null} chapterPath={chapterPathFixture("Здание")} />);
    expect(screen.queryByTestId("where-article")).not.toBeInTheDocument();
    expect(screen.getByTestId("where-path")).toBeInTheDocument();
  });

  it("статьи нет и пути нет — не рисуется вовсе", () => {
    const { container } = render(<LineWhere article={null} chapterPath={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("статья не пришла (поле отсутствует у строки разбора): как «нет статьи»", () => {
    const { container } = render(<LineWhere article={undefined} chapterPath={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("openHref: «Открыть в смете» в строке подписи «в смете договора», в новой вкладке, rel с noopener", () => {
    render(
      <LineWhere
        article={null}
        chapterPath={chapterPathFixture("Здание")}
        scope="contract"
        openHref="/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=5001"
      />
    );
    const link = within(screen.getByTestId("line-where")).getByRole("link", { name: /Открыть в смете/ });
    expect(link).toHaveAttribute("href", "/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=5001");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.parentElement).toHaveTextContent("в смете договора");
  });

  it("openHref при пустом пути и без статьи: подпись со ссылкой без списка — вход остаётся", () => {
    render(<LineWhere article={null} chapterPath={[]} scope="contract" openHref="/contracts/14/lines/8001" />);
    const where = screen.getByTestId("line-where");
    expect(within(where).getByText("в смете договора")).toBeInTheDocument();
    expect(within(where).getByRole("link", { name: /Открыть в смете/ })).toHaveAttribute("href", "/contracts/14/lines/8001");
    expect(screen.queryByTestId("where-path")).not.toBeInTheDocument();
  });

  it("без openHref ссылки нет", () => {
    render(<LineWhere article={null} chapterPath={chapterPathFixture("Здание")} scope="contract" />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
