import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ParticipantBadge } from "./ParticipantBadge";

describe("ParticipantBadge", () => {
  it.each([1, 2, 3, 4, 5, 6, 7])("участник %i — номер и свой цвет", (no) => {
    render(<ParticipantBadge no={no} />);
    expect(screen.getByTestId("participant-badge")).toHaveClass(`bg-kp-${no}`, "text-kp-on");
    expect(screen.getByTestId("participant-badge")).toHaveTextContent(String(no));
  });

  it("восьмой — цвет первого, номер 8", () => {
    render(<ParticipantBadge no={8} />);
    expect(screen.getByTestId("participant-badge")).toHaveClass("bg-kp-1");
    expect(screen.getByTestId("participant-badge")).toHaveTextContent("8");
  });

  it("кольцо: обводка цветом участника и номер внутри", () => {
    render(<ParticipantBadge no={3} as="ring" />);
    const ring = screen.getByTestId("participant-badge");
    expect(ring).toHaveClass("border-kp-3", "bg-surface");
    expect(ring).not.toHaveClass("bg-kp-3");
    expect(ring).toHaveTextContent("3");
  });
});
