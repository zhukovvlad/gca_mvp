import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DiffTrack } from "./DiffTrack";

const part = (name: string) => screen.getByRole("img").querySelector<HTMLElement>(`[data-part="${name}"]`);

describe("DiffTrack", () => {
  it("дороже: кольцо правее нашей цены, тон роста, стрелки нет", () => {
    render(<DiffTrack pct="50.0" text="дороже на 50,0 %" />);
    expect(screen.getByRole("img", { name: "дороже на 50,0 %" })).not.toHaveAttribute("data-far");
    expect(parseFloat(part("ring")!.style.left)).toBeCloseTo(59.5, 5);
    expect(part("ring")).toHaveClass("border-delta-up-bar");
    expect(part("arrow")).toBeNull();
  });

  it("ниже: левее, тон снижения", () => {
    render(<DiffTrack pct="-20.0" text="ниже" />);
    expect(parseFloat(part("ring")!.style.left)).toBeLessThan(30);
    expect(part("ring")).toHaveClass("border-delta-down-bar");
  });

  it("«-0.0» — нейтрально", () => {
    render(<DiffTrack pct="-0.0" text="на уровне" />);
    expect(part("ring")).toHaveClass("border-our");
  });

  it("ровно +105 % ещё на оси, дальше — у края со стрелкой, а подпись точная", () => {
    const { unmount } = render(<DiffTrack pct="105.0" text="дороже на 105,0 %" />);
    expect(screen.getByRole("img")).not.toHaveAttribute("data-far");
    unmount();
    render(<DiffTrack pct="926.3" text="дороже на 926,3 %" />);
    expect(screen.getByRole("img", { name: "дороже на 926,3 %" })).toHaveAttribute("data-far", "true");
    expect(part("ring")!.style.left).toBe("calc(100% - 16px)");
    expect(part("arrow")).not.toBeNull();
  });
});
