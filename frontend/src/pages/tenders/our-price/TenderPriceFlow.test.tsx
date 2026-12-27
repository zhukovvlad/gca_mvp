import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { handlerState } from "@/test/handlers";
import { OUR_PRICE_OFFER_ID, OUR_PRICE_ROUND_ID, OUR_PRICE_TENDER_ID } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";

import KpFilePage from "./KpFilePage";
import OurPriceOfferPage from "./OurPriceOfferPage";
import OurPriceRoundPage from "./OurPriceRoundPage";
import { KP_FILE_EXPORT_LABEL } from "./ourPriceCopy";

const STAGE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price`;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc">{location.pathname + location.search}</div>;
}

const FLOW_ROUTES = [
  { path: "/tenders/:tenderId/rounds/:roundId/our-price", element: <OurPriceRoundPage /> },
  { path: "/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId", element: <OurPriceOfferPage /> },
  { path: "/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId/file", element: <KpFilePage /> },
];

function renderFlow(search: string) {
  return renderWithProviders(
    <>
      <LocationProbe />
    </>,
    { routes: FLOW_ROUTES, initialRoute: STAGE + search, initialUser: { id: 1, email: "u@example.com", role: "admin" } }
  );
}

const loc = () => screen.getByTestId("loc").textContent ?? "";
const params = () => new URL(loc(), "http://x").searchParams;

describe("Положение цен проходит три экрана тендера (A4.1)", () => {
  it("круг: этап «Единая 20 %» + ряд 2 + «Номинал», ячейка → разбор, файл, хлебная крошка назад, «Привести» — режим, ставка и ряд на каждом шаге", async () => {
    const user = userEvent.setup();
    handlerState.ourPriceRequests.length = 0;
    renderFlow("?vat_mode=single&single_rate=20&series=2&unit=sum");
    await screen.findByTestId("round-header");

    // Вход в разбор — по ячейке матрицы (статья 11 участника 7001).
    await user.click(within(await screen.findByTestId("cell-11-7001")).getByRole("link"));
    await waitFor(() => expect(loc()).toContain("/offers/"));
    expect(params().get("vat_mode")).toBe("single");
    expect(params().get("single_rate")).toBe("20");
    expect(params().get("series")).toBe("2");
    expect(params().get("unit")).toBe("sum");
    // Разбор участника — «Параметры цен» пилюлями: режим назван на пилюле, кнопки — в меню.
    expect(screen.getByTestId("pill-vat")).toHaveTextContent("НДС: единая 20 %");
    await user.click(screen.getByTestId("pill-vat"));
    const vatMenu = await screen.findByRole("dialog", { name: "НДС" });
    expect(within(vatMenu).getByRole("button", { name: "Единая" })).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "НДС" })).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByTestId("prices-caption")).toHaveTextContent("Цены с НДС 20 % — единая ставка")
    );

    await user.click(await screen.findByRole("link", { name: KP_FILE_EXPORT_LABEL }));
    await waitFor(() => expect(loc()).toContain("/file"));
    expect(params().get("vat_mode")).toBe("single");
    expect(params().get("single_rate")).toBe("20");
    expect(params().get("series")).toBe("2");
    // На файле адрес не переписывается, а «Своя ставка» нажата.
    await user.click(await screen.findByTestId("pill-vat"));
    const fileVatMenu = await screen.findByRole("dialog", { name: "НДС" });
    expect(within(fileVatMenu).getByRole("button", { name: "Своя ставка" })).toHaveAttribute("aria-pressed", "true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "НДС" })).not.toBeInTheDocument());
    expect(params().get("vat_mode")).toBe("single");

    const crumb = (await screen.findAllByRole("link")).find((a) =>
      (a.getAttribute("href") ?? "").includes(`/offers/${OUR_PRICE_OFFER_ID}?`)
    );
    expect(crumb).toBeDefined();
    await user.click(crumb!);
    await waitFor(() => expect(loc()).not.toContain("/file"));
    expect(params().get("vat_mode")).toBe("single");
    expect(params().get("single_rate")).toBe("20");
    expect(params().get("series")).toBe("2");

    // Вид таблицы статей доехал через разбор и файл обратно.
    expect(params().get("unit")).toBe("sum");

    await user.click(await screen.findByTestId("pill-inflation"));
    const inflationMenu = await screen.findByRole("dialog", { name: "Поправка на инфляцию" });
    await user.click(within(inflationMenu).getByRole("button", { name: "Привести" }));
    await waitFor(() => expect(params().get("inflation")).toBe("adjust"));
    expect(params().get("vat_mode")).toBe("single");
    expect(params().get("single_rate")).toBe("20");
    expect(params().get("series")).toBe("2");
    await waitFor(() => {
      const offers = handlerState.ourPriceRequests.filter((r) => r.kind === "offer");
      const last = new URL(offers[offers.length - 1].url).searchParams;
      expect(last.get("single_rate")).toBe("20");
      expect(last.get("inflation_series_id")).toBe("2");
    });
  });
});
