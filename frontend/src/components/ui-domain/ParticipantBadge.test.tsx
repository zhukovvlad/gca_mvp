import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ParticipantBadge } from "./ParticipantBadge";
import type { StagePlace } from "./stagePlace";

const place = (extra: Partial<StagePlace> = {}): StagePlace => ({
  stageNo: 3,
  ranked: 4,
  rank: 2,
  hasOffer: true,
  ...extra,
});
const badge = () => screen.getByTestId("participant-badge");
const sign = () => badge().querySelector("[aria-hidden]")?.textContent;

describe("ParticipantBadge", () => {
  it.each([1, 2, 3, 4, 5, 6, 7])("цвет берётся от участника %i, а число — от места", (no) => {
    render(<ParticipantBadge no={no} place={place()} />);
    expect(badge()).toHaveClass(`bg-kp-${no}`, "text-kp-on");
    expect(sign()).toBe("2");
  });

  it("восьмой участник берёт цвет первого", () => {
    render(<ParticipantBadge no={8} place={place()} />);
    expect(badge()).toHaveClass("bg-kp-1");
  });

  it.each([
    ["2", {}, "2-е место по цене из 4 на этапе 3"],
    ["?", { rank: null }, "Место не определить: ставка НДС неизвестна"],
    ["–", { rank: null, hasOffer: false }, "Нет КП на этапе 3"],
  ])("знак «%s» назван словами в подсказке и для чтения с экрана", (expected, extra, text) => {
    render(<ParticipantBadge no={1} place={place(extra)} />);
    expect(sign()).toBe(expected);
    expect(badge()).toHaveAttribute("title", text);
    expect(badge().querySelector(".sr-only")).toHaveTextContent(text);
  });

  it("кольцо на шкале договоров: обводка цветом участника, знака нет", () => {
    render(<ParticipantBadge no={3} as="ring" title="КП" />);
    expect(badge()).toHaveClass("border-kp-3", "bg-surface");
    expect(badge()).toBeEmptyDOMElement();
  });
});
