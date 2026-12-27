import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { delay, http, HttpResponse } from "msw";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { handlerState } from "@/test/handlers";
import { holdRequests } from "@/test/hold";
import { OUR_PRICE_ROUND_ID, OUR_PRICE_TENDER_ID, ourPriceRoundFixture, sampleInflationSeries } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import { OUR_PRICE_POLL_MS } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type { InflationSeries, OurPriceRound } from "@/types/domain";

import OurPriceRoundPage from "./OurPriceRoundPage";
import {
  KP_NOT_ADJUSTED_NOTE,
  NO_INFLATION_CAPTION,
  PRICES_CAPTION_NET,
  RECALC_LABEL,
  VAT_BASE_ASSIGN_LABEL,
  VAT_BASE_FIELD_LABEL,
  VAT_BASE_SAVE_LABEL,
  errorLabel,
} from "./ourPriceCopy";
import { ourPriceVolumeRoundFixture } from "@/test/fixtures";

// Меню «НДС» и «Поправка на инфляцию» в этом файле раскрыты сразу: проверяются положение и цифры, а не
// открытие меню. Настоящее меню включает тест «две кнопки-меню».
const menus = vi.hoisted(() => ({ inline: true }));
vi.mock("@/components/ui/popover", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/popover")>();
  return {
    ...actual,
    Popover: (props: React.ComponentProps<typeof actual.Popover>) =>
      menus.inline ? <>{props.children as React.ReactNode}</> : <actual.Popover {...props} />,
    PopoverTrigger: (props: React.ComponentProps<typeof actual.PopoverTrigger>) =>
      menus.inline ? (
        <button type="button" {...(props as React.ComponentProps<"button">)} />
      ) : (
        <actual.PopoverTrigger {...props} />
      ),
    PopoverContent: (props: React.ComponentProps<typeof actual.PopoverContent>) =>
      menus.inline ? <div>{props.children}</div> : <actual.PopoverContent {...props} />,
  };
});

const ROUND_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price";
const ROUTE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price`;
const ORIGINAL_SERIES = sampleInflationSeries;

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc">{location.pathname + location.search}</div>;
}

function renderPage(search = "", options: { role?: "admin" | "member"; queryClient?: QueryClient } = {}) {
  const user = { id: 1, email: "u@example.com", role: options.role ?? "admin" } as const;
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/tenders/:tenderId/rounds/:roundId/our-price" element={<OurPriceRoundPage />} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: ROUTE + search, initialUser: user, queryClient: options.queryClient }
  );
}

const roundRequests = () => handlerState.ourPriceRequests.filter((r) => r.kind === "round");
const seriesParam = (index: number) =>
  new URL(roundRequests()[index].url).searchParams.get("inflation_series_id");
const rateParam = (index: number) => new URL(roundRequests()[index].url).searchParams.get("single_rate");
const vatButton = (name: "Своя ставка" | "Единая" | "Без НДС") =>
  within(screen.getByRole("group", { name: "Режим НДС" })).getByRole("button", { name });
const inflationButton = (name: "Номинал" | "Привести") => screen.getByRole("button", { name });
const isPressed = (button: HTMLElement) => button.getAttribute("aria-pressed") === "true";
const seriesSelect = () => screen.getByRole("combobox", { name: /Ряд индексов/ });
const caption = () => screen.getByTestId("prices-caption");

async function loaded() {
  await screen.findByTestId("cell-11-7001");
}

afterEach(() => {
  vi.useRealTimers();
  menus.inline = true;
  handlerState.inflationSeries = ORIGINAL_SERIES;
});

describe("состояния экрана", () => {
  it("первая загрузка — скелет без чужих цифр, затем экран; корень — container-wide", async () => {
    const hold = holdRequests("get", ROUND_PATH);
    const { container } = renderPage();
    expect(container.querySelector(".container-wide .animate-pulse")).not.toBeNull();
    expect(screen.queryByTestId("cell-11-7001")).not.toBeInTheDocument();
    hold.release();
    await loaded();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    expect(container.querySelector(".container-wide [data-testid='round-header']")).not.toBeNull();
  });

  it.each([
    [404, errorLabel(404)],
    [500, errorLabel(500)],
  ])("ответ %i: подпись причины, без пустого молчания и без скелета; корень — container-wide", async (status, label) => {
    server.use(http.get(ROUND_PATH, () => HttpResponse.json({ detail: "x" }, { status })));
    const { container } = renderPage();
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    expect(screen.getByText(label).closest(".container-wide")).not.toBeNull();
    expect(errorLabel(404)).not.toBe(errorLabel(500));
  });

  it("шапка: этап, число участников, дата, объект, площадь, класс и подпись цен", async () => {
    renderPage();
    await loaded();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Этап 3");
    expect(screen.getByTestId("round-header")).toHaveTextContent("3 участника");
    const header = screen.getByTestId("round-header");
    expect(header).toHaveTextContent("10.03.2026");
    expect(header).toHaveTextContent("Объект Т");
    expect(header).toHaveTextContent("5 000,00 м²");
    expect(header).toHaveTextContent("Класс 2");
    expect(header).toHaveTextContent(PRICES_CAPTION_NET);
  });

  it("таблица участников и таблица статей на экране", async () => {
    renderPage();
    await loaded();
    expect(screen.getByTestId("participant-7001")).toBeInTheDocument();
    expect(screen.getByTestId("participant-7002")).toHaveTextContent("КП не загружено");
    expect(screen.getByTestId("participant-7003")).toHaveAttribute("data-reason", "unknown_vat_base");
    expect(screen.getByTestId("row-total")).toBeInTheDocument();
  });

  it("кнопка разбора ведёт на разбор участника и несёт все четыре ключа положения; у «КП не загружено» её нет", async () => {
    renderPage("?vat_mode=single&single_rate=22&series=2&inflation=adjust");
    await loaded();
    const carried = "vat_mode=single&single_rate=22&series=2&inflation=adjust";
    expect(within(screen.getByTestId("participant-7001")).getByRole("link")).toHaveAttribute(
      "href",
      `${ROUTE}/offers/7001?${carried}`
    );
    expect(within(screen.getByTestId("participant-7002")).queryByRole("link")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("cell-11-7001")).getByRole("link")).toHaveAttribute(
      "href",
      `${ROUTE}/offers/7001?${carried}&article=11`
    );
  });

  it("старые ключи ?vat=shown&inflation=1 переписываются одним replace и едут в ссылках в новом виде", async () => {
    renderPage("?vat=shown&inflation=1");
    await loaded();
    await waitFor(() =>
      expect(screen.getByTestId("loc")).toHaveTextContent(`${ROUTE}?vat_mode=own&series=1&inflation=adjust`)
    );
    expect(screen.getByTestId("loc").textContent).not.toContain("vat=shown");
    expect(within(screen.getByTestId("participant-7001")).getByRole("link")).toHaveAttribute(
      "href",
      `${ROUTE}/offers/7001?vat_mode=own&series=1&inflation=adjust`
    );
  });

  it("«дешевле всех» — у минимального ₽/м² по числу, а не по строке", async () => {
    const base = ourPriceRoundFixture();
    const [a, b, c] = base.participants;
    const round: OurPriceRound = {
      ...base,
      participants: [
        { ...a, per_sqm: { net: "9", shown: "10" } },
        { ...b, state: "ok", estimate_id: 9002, per_sqm: { net: "10", shown: "11" }, totals: a.totals },
        c,
      ],
    };
    server.use(http.get(ROUND_PATH, () => HttpResponse.json(round)));
    renderPage();
    await loaded();
    expect(screen.getByTestId("participant-7001")).toHaveTextContent("дешевле всех");
    expect(screen.getByTestId("participant-7002")).not.toHaveTextContent("дешевле всех");
    expect(screen.getByTestId("participant-7003")).not.toHaveTextContent("дешевле всех");
  });

  it("«дешевле всех» — по полной строке сервера: на экране у обоих 100,00, отмечен один", async () => {
    const base = ourPriceRoundFixture();
    const [a, b, c] = base.participants;
    const round: OurPriceRound = {
      ...base,
      participants: [
        { ...a, per_sqm: { net: "100.004", shown: "122.01" } },
        { ...b, state: "ok", estimate_id: 9002, per_sqm: { net: "100.001", shown: "122.00" }, totals: a.totals },
        c,
      ],
    };
    server.use(http.get(ROUND_PATH, () => HttpResponse.json(round)));
    renderPage();
    await loaded();
    expect(screen.getByTestId("participant-7001")).toHaveTextContent("100,00");
    expect(screen.getByTestId("participant-7002")).toHaveTextContent("100,00");
    expect(screen.getByTestId("participant-7002")).toHaveTextContent("дешевле всех");
    expect(screen.getByTestId("participant-7001")).not.toHaveTextContent("дешевле всех");
  });
});

describe("НДС", () => {
  it("две кнопки-меню справа вверху: режим и приведение названы на кнопке, выбор — внутри меню", async () => {
    menus.inline = false;
    const user = userEvent.setup();
    renderPage();
    await loaded();
    expect(screen.getByTestId("pill-vat")).toHaveTextContent("Без НДС");
    expect(screen.getByTestId("pill-inflation")).toHaveTextContent("Номинал, без приведения");
    expect(screen.queryByRole("group", { name: "Режим НДС" })).not.toBeInTheDocument();
    await user.click(screen.getByTestId("pill-vat"));
    const menu = await screen.findByRole("dialog", { name: "НДС" });
    await user.click(within(menu).getByRole("button", { name: "Своя ставка" }));
    await waitFor(() => expect(screen.getByTestId("pill-vat")).toHaveTextContent("НДС: своя ставка"));
  });

  it("адрес без ключей: «Без НДС», «Номинал», первый активный ряд выбран, запрос без ставки и ряда (критерий 8)", async () => {
    renderPage();
    await loaded();
    expect(isPressed(vatButton("Без НДС"))).toBe(true);
    expect(isPressed(inflationButton("Номинал"))).toBe(true);
    await waitFor(() => expect(seriesSelect()).toHaveTextContent("Росстат, ИПЦ, декабрь к декабрю"));
    expect(roundRequests()).toHaveLength(1);
    expect(rateParam(0)).toBeNull();
    expect(seriesParam(0)).toBeNull();
    expect(screen.getByTestId("loc")).toHaveTextContent(`${ROUTE}`);
    expect(screen.getByTestId("loc").textContent).not.toContain("?");
  });

  it("«Своя ставка» ↔ «Без НДС» переключает поле ответа без нового запроса и без серого слоя", async () => {
    renderPage();
    await loaded();
    expect(roundRequests()).toHaveLength(1);
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");

    fireEvent.click(vatButton("Своя ставка"));
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=own");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(roundRequests()).toHaveLength(1);

    fireEvent.click(vatButton("Без НДС"));
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000"));
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=net");
    expect(roundRequests()).toHaveLength(1);
  });

  it("vat_mode=own: подписи ставок — у каждого своя, общая колонка — нетто с причиной, подпись цен — по ставке каждого КП", async () => {
    renderPage("?vat_mode=own");
    await loaded();
    expect(isPressed(vatButton("Своя ставка"))).toBe(true);
    expect(caption()).toHaveTextContent("Цены с НДС по ставке каждого КП");
    expect(screen.getByTestId("participant-7001")).toHaveTextContent("с НДС 22 %");
    expect(screen.getByTestId("col-7001")).toHaveTextContent("с НДС 22 %");
    expect(screen.getByTestId("fork-head")).toHaveTextContent("без НДС — ставки участников разные");
    expect(screen.getByTestId("fork-11")).toHaveTextContent("90 000");
  });

  it("одна ставка у всех участников: «Цены с НДС 22 % — ставка КП» (ставка «22.00» — без хвоста), общая колонка — в shown", async () => {
    const base = ourPriceRoundFixture();
    const round: OurPriceRound = { ...base, history: { ...base.history, shown_rate: "22.00" } };
    server.use(http.get(ROUND_PATH, () => HttpResponse.json(round)));
    renderPage("?vat_mode=own");
    await loaded();
    expect(caption()).toHaveTextContent("Цены с НДС 22 % — ставка КП");
    expect(caption()).not.toHaveTextContent("22.00");
    expect(screen.getByTestId("fork-head")).toHaveTextContent("с НДС 22 %");
    expect(screen.getByTestId("fork-11")).toHaveTextContent("109 800");
  });

  it("неизвестное значение ?vat_mode= — это «Без НДС»", async () => {
    renderPage("?vat_mode=gross");
    await loaded();
    expect(isPressed(vatButton("Без НДС"))).toBe(true);
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");
  });

  it("запрос несёт single_rate только при «Единой», inflation_series_id — только при «Привести» (A4.2)", async () => {
    renderPage("?vat_mode=own&single_rate=22&series=2");
    await loaded();
    expect(roundRequests()).toHaveLength(1);
    expect(rateParam(0)).toBeNull();
    expect(seriesParam(0)).toBeNull();
  });

  it("прямая ссылка vat_mode=single&single_rate=20&series=2&inflation=adjust: положение и запрос single_rate=20, ряд 2 (A4.1)", async () => {
    renderPage("?vat_mode=single&single_rate=20&series=2&inflation=adjust");
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("132 000"));
    expect(isPressed(vatButton("Единая"))).toBe(true);
    expect(isPressed(inflationButton("Привести"))).toBe(true);
    expect(seriesSelect()).toHaveTextContent("Внутренняя оценка ПЭО");
    const last = new URL(roundRequests()[roundRequests().length - 1].url).searchParams;
    expect(last.get("single_rate")).toBe("20");
    expect(last.get("inflation_series_id")).toBe("2");
    expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка");
    expect(screen.getByTestId("col-7001")).toHaveTextContent("с НДС 20 %");
  });

  it("список «Единая ставка» — варианты ответа; выбор ставки пишет single_rate и режим single", async () => {
    const user = userEvent.setup();
    server.use(
      http.get(ROUND_PATH, ({ request }) => {
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        return HttpResponse.json(
          ourPriceRoundFixture({
            singleRate: new URL(request.url).searchParams.get("single_rate"),
            rates: ["20.00", "22.00"],
          })
        );
      })
    );
    renderPage();
    await loaded();
    // Список «Единая ставка» открывается, когда нажата «Единая»: без ключа ставки берётся preselected.
    expect(screen.getByRole("combobox", { name: /Единая ставка/ })).toBeDisabled();
    await user.click(vatButton("Единая"));
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    expect(rateParam(roundRequests().length - 1)).toBe("22.00");
    await user.click(screen.getByRole("combobox", { name: /Единая ставка/ }));
    await user.click(await screen.findByRole("option", { name: "20,00 %" }));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=single&single_rate=20.00"));
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("132 000"));
    expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка");
  });

  it("ставка «16.5» печатается «16,5 %» по эху ответа в подписи цен и колонках (Review Focus 1)", async () => {
    renderPage("?vat_mode=single&single_rate=16.5");
    await waitFor(() => expect(caption()).toHaveTextContent("Цены с НДС 16,5 % — единая ставка"));
    expect(screen.getByTestId("col-7001")).toHaveTextContent("с НДС 16,5 %");
    expect(screen.getByTestId("fork-head")).toHaveTextContent("с НДС 16,5 %");
    expect(screen.getByTestId("col-7003")).toHaveTextContent("база НДС неизвестна");
  });

  it("участник без базы подписан «база НДС неизвестна» в любом режиме", async () => {
    renderPage();
    await loaded();
    expect(screen.getByTestId("col-7003")).toHaveTextContent("база НДС неизвестна");
    fireEvent.click(vatButton("Своя ставка"));
    await waitFor(() => expect(screen.getByTestId("col-7003")).toHaveTextContent("база НДС неизвестна"));
  });

  it("поле «В ценах» — месяц этапа из round.target_month, недоступно, и в «Номинале», и после «Привести» (критерий 9а)", async () => {
    renderPage();
    await loaded();
    const month = () => screen.getByLabelText("В ценах") as HTMLInputElement;
    expect(month().value).toBe("2026-03");
    expect(month()).toBeDisabled();
    fireEvent.click(inflationButton("Привести"));
    await waitFor(() => expect(screen.getByTestId("round-header")).toHaveTextContent("Цены приведены к марту 2026"));
    expect(month().value).toBe("2026-03");
    expect(month()).toBeDisabled();
  });

  it("round.target_month = null: поле пусто", async () => {
    server.use(http.get(ROUND_PATH, () => HttpResponse.json(ourPriceRoundFixture({ targetMonth: null }))));
    renderPage();
    await loaded();
    expect((screen.getByLabelText("В ценах") as HTMLInputElement).value).toBe("");
  });
});

describe("доступность режимов (спека §3.2, Review Focus 2)", () => {
  const noBases = (): OurPriceRound => {
    const base = ourPriceRoundFixture({ rates: [] });
    return { ...base, participants: base.participants.map((p) => ({ ...p, vat_rate: null })) };
  };

  it("rates == []: «Своя ставка» и «Единая» недоступны с подсказкой, «Без НДС» нажата", async () => {
    server.use(http.get(ROUND_PATH, () => HttpResponse.json(noBases())));
    renderPage();
    await loaded();
    expect(vatButton("Своя ставка")).toBeDisabled();
    expect(vatButton("Единая")).toBeDisabled();
    expect(vatButton("Своя ставка")).toHaveAttribute("title", "Ни у одного участника база НДС не известна");
    expect(isPressed(vatButton("Без НДС"))).toBe(true);
  });

  it("rates == []: vat_mode=single в адресе показан «Без НДС», адрес не переписан, запроса с single_rate нет", async () => {
    server.use(
      http.get(ROUND_PATH, ({ request }) => {
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        return HttpResponse.json(noBases());
      })
    );
    renderPage("?vat_mode=single&single_rate=20");
    await loaded();
    expect(isPressed(vatButton("Без НДС"))).toBe(true);
    expect(isPressed(vatButton("Единая"))).toBe(false);
    expect(caption()).toHaveTextContent("Цены без НДС");
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");
    expect(roundRequests().every((r) => !new URL(r.url).searchParams.has("single_rate"))).toBe(true);
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=single&single_rate=20");
  });

  it("ответ со ставкой приходит с rates == [] при ответе без ставки с rates == [20]: нет цикла рендеров, экран переходит на «Без НДС»", async () => {
    let firstBase = true;
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        // Первый ответ без ставки — с вариантом 20; пока шёл запрос со ставкой, у этапа пропали базы,
        // и все следующие ответы (со ставкой и без неё) приходят без вариантов.
        if (!params.has("single_rate") && firstBase) {
          firstBase = false;
          return HttpResponse.json(ourPriceRoundFixture({ rates: ["20.00"] }));
        }
        // Время ответов разведено: ответ со ставкой заведомо новее ответа без ставки.
        await delay(40);
        const base = ourPriceRoundFixture({ singleRate: params.get("single_rate"), rates: [] });
        return HttpResponse.json({
          ...base,
          participants: base.participants.map((p) => ({ ...p, vat_rate: null })),
        });
      })
    );
    // Как в приложении: данные свежи минуту, закешированный ответ без ставки сам не перезапрашивается.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: 60_000 }, mutations: { retry: false } },
    });
    renderPage("?vat_mode=single&single_rate=20", { queryClient });
    await waitFor(() => expect(roundRequests().length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(isPressed(vatButton("Без НДС"))).toBe(true));
    expect(vatButton("Единая")).toBeDisabled();
    expect(caption()).toHaveTextContent("Цены без НДС");
    // Адрес не переписан, лишних запросов нет (цикл дал бы десятки).
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=single&single_rate=20");
    expect(roundRequests().length).toBeLessThanOrEqual(3);
  });

  it("перезапрос устаревшего ответа идёт на каждый ответ источника: пока перезапрашивается ряд 1, выбран ряд 2 с таким же устаревшим кешем — его запрос уходит (круг 2 Codex)", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity, staleTime: 60_000 },
        mutations: { retry: false },
      },
    });
    // В кеше свежие (по staleTime) ответы без ставки для рядов 1 и 2, оба с вариантом ставки 20.
    for (const seriesId of [1, 2]) {
      queryClient.setQueryData(qk.tenders.ourPriceRound(OUR_PRICE_TENDER_ID, OUR_PRICE_ROUND_ID, seriesId, null), {
        response: ourPriceRoundFixture({ withInflation: true, rates: ["20.00"], stageNo: seriesId === 1 ? 3 : 5 }),
        sent: { singleRate: null, seriesId },
      });
    }
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        const series = params.get("inflation_series_id");
        // «Единая» сообщает, что вариантов нет; её ответ заведомо новее кеша. Перезапрос ряда 1 долгий.
        if (params.has("single_rate")) await delay(40);
        else if (series === "1") await delay(4000);
        const base = ourPriceRoundFixture({
          withInflation: series !== null,
          rates: [],
          stageNo: series === "2" ? 5 : 3,
        });
        return HttpResponse.json({
          ...base,
          participants: base.participants.map((p) => ({ ...p, vat_rate: null })),
        });
      })
    );
    renderPage("?inflation=adjust&series=1", { queryClient });
    // Экран показан по кешу ряда 1; «Единая» запрашивает ответ со ставкой, он сообщает, что вариантов нет.
    await loaded();
    fireEvent.click(vatButton("Единая"));
    // Ответ «Единой» принят, кешированный ответ ряда 1 устарел и перезапрашивается (запрос задержан).
    await waitFor(() =>
      expect(
        roundRequests().some((r) => {
          const p = new URL(r.url).searchParams;
          return !p.has("single_rate") && p.get("inflation_series_id") === "1";
        })
      ).toBe(true)
    );
    await userEvent.click(seriesSelect());
    await userEvent.click(await screen.findByRole("option", { name: /Внутренняя оценка/ }));
    await waitFor(() =>
      expect(
        roundRequests().some((r) => {
          const p = new URL(r.url).searchParams;
          return !p.has("single_rate") && p.get("inflation_series_id") === "2";
        })
      ).toBe(true)
    );
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(isPressed(vatButton("Без НДС"))).toBe(true);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Этап 5");
    expect(caption()).toHaveTextContent("Цены без НДС");
  });

  it("ссылка vat_mode=single&single_rate=20 на этапе с базами: сначала запрос без ставки, затем с single_rate=20", async () => {
    renderPage("?vat_mode=single&single_rate=20");
    await waitFor(() => expect(roundRequests().length).toBeGreaterThanOrEqual(2));
    expect(rateParam(0)).toBeNull();
    expect(rateParam(1)).toBe("20");
  });
});

describe("первое чтение по неполной ссылке (A4.4)", () => {
  it("?vat_mode=single&inflation=adjust при задержанных ответе без ставки и списке рядов: скелет, затем один запрос со ставкой preselected и первым рядом", async () => {
    let releaseRound!: () => void;
    let releaseSeries!: () => void;
    let releaseSingle!: () => void;
    const roundGate = new Promise<void>((resolve) => (releaseRound = resolve));
    const seriesGate = new Promise<void>((resolve) => (releaseSeries = resolve));
    const singleGate = new Promise<void>((resolve) => (releaseSingle = resolve));
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        if (!params.has("single_rate")) await roundGate;
        else await singleGate;
        return HttpResponse.json(
          ourPriceRoundFixture({
            singleRate: params.get("single_rate"),
            withInflation: params.has("inflation_series_id"),
            rates: ["20.00", "22.00"],
          })
        );
      }),
      http.get("/api/v1/inflation-series", async () => {
        await seriesGate;
        return HttpResponse.json(handlerState.inflationSeries);
      })
    );
    const { container } = renderPage("?vat_mode=single&inflation=adjust");
    expect(container.querySelector(".container-wide .animate-pulse")).not.toBeNull();
    releaseRound();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Ряда ещё нет (список задержан): ни одного запроса, цифр нет — под «Единой» нет чужих цифр.
    expect(screen.queryByTestId("cell-11-7001")).not.toBeInTheDocument();
    expect(roundRequests().every((r) => !new URL(r.url).searchParams.has("single_rate"))).toBe(true);
    releaseSeries();
    // Ответ без ставки пришёл (по нему известны варианты), запрос со ставкой ушёл и задержан: всё ещё
    // скелет — номинальные нетто-цифры этого ответа под «Единой» и «Привести» не показываются.
    await waitFor(() =>
      expect(roundRequests().some((r) => new URL(r.url).searchParams.has("single_rate"))).toBe(true)
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container.querySelector(".container-wide .animate-pulse")).not.toBeNull();
    expect(screen.queryByTestId("cell-11-7001")).not.toBeInTheDocument();
    expect(screen.queryByTestId("prices-caption")).not.toBeInTheDocument();
    releaseSingle();
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    const withRate = roundRequests().filter((r) => new URL(r.url).searchParams.has("single_rate"));
    expect(withRate).toHaveLength(1);
    const params = new URL(withRate[0].url).searchParams;
    expect(params.get("single_rate")).toBe("22.00");
    expect(params.get("inflation_series_id")).toBe("1");
    expect(caption()).toHaveTextContent("Цены с НДС 22 % — единая ставка");
    expect(caption()).toHaveTextContent("Цены приведены к марту 2026");
  });

  it("рядов нет: «Номинал», «Привести» недоступна, запрос без ряда", async () => {
    handlerState.inflationSeries = [];
    renderPage("?inflation=adjust");
    await loaded();
    expect(isPressed(inflationButton("Номинал"))).toBe(true);
    expect(inflationButton("Привести")).toBeDisabled();
    expect(roundRequests().every((r) => !new URL(r.url).searchParams.has("inflation_series_id"))).toBe(true);
  });

  it("список рядов упал: запрос без ряда, сказано, что выбрать ряд нельзя", async () => {
    server.use(http.get("/api/v1/inflation-series", () => HttpResponse.json({ detail: "x" }, { status: 500 })));
    renderPage("?inflation=adjust");
    await loaded();
    expect(await screen.findByText(/Список рядов не загрузился/)).toBeInTheDocument();
    expect(isPressed(inflationButton("Номинал"))).toBe(true);
  });
});

describe("ИПЦ", () => {
  it("«Номинал» по умолчанию, запрос без ряда, подпись «без приведения»", async () => {
    renderPage();
    await loaded();
    expect(isPressed(inflationButton("Номинал"))).toBe(true);
    expect(seriesParam(0)).toBeNull();
    expect(caption()).toHaveTextContent(NO_INFLATION_CAPTION);
  });

  it("при «Привести» подпись говорит, что КП не приводится", async () => {
    renderPage("?series=1&inflation=adjust");
    await loaded();
    await waitFor(() => expect(caption()).toHaveTextContent(KP_NOT_ADJUSTED_NOTE));
    expect(caption()).toHaveTextContent("Цены приведены к марту 2026 по ряду «Ряд А»; ");
  });

  it("«Привести» ставит в адрес inflation=adjust и берёт первый активный ряд по id, а не по порядку списка", async () => {
    const row = (id: number, active: boolean): InflationSeries => ({
      ...sampleInflationSeries[0],
      id,
      name: `Ряд ${id}`,
      is_active: active,
    });
    handlerState.inflationSeries = [row(5, true), row(2, true), row(1, false)];
    renderPage();
    await loaded();
    await waitFor(() => expect(seriesSelect()).toHaveTextContent("Ряд 2"));
    fireEvent.click(inflationButton("Привести"));
    await waitFor(() => expect(roundRequests()).toHaveLength(2));
    expect(seriesParam(1)).toBe("2");
    expect(screen.getByTestId("loc")).toHaveTextContent("inflation=adjust");
    expect(await screen.findByTestId("round-header")).toHaveTextContent("Цены приведены к марту 2026");
  });

  it.each(["abc", "0", "1.5"])("?inflation=%s — не ряд: запрос без ряда, «Номинал» нажата", async (raw) => {
    renderPage(`?inflation=${raw}`);
    await loaded();
    expect(seriesParam(0)).toBeNull();
    expect(isPressed(inflationButton("Номинал"))).toBe(true);
  });

  it("невалидный ?series=abc читается как отсутствующий: первый активный ряд", async () => {
    renderPage("?series=abc&inflation=adjust");
    await waitFor(() => expect(roundRequests().length).toBeGreaterThan(0));
    await loaded();
    expect(seriesParam(roundRequests().length - 1)).toBe("1");
  });

  it("нет ни одного активного ряда: «Привести» недоступна; ряд в адресе (архивный) — доступна и нажата", async () => {
    const row = (id: number, active: boolean): InflationSeries => ({
      ...sampleInflationSeries[0],
      id,
      name: `Ряд ${id}`,
      is_active: active,
    });
    handlerState.inflationSeries = [row(3, false)];
    const first = renderPage();
    await loaded();
    await waitFor(() => expect(inflationButton("Привести")).toBeDisabled());
    first.unmount();

    renderPage("?series=3&inflation=adjust");
    await loaded();
    expect(inflationButton("Привести")).not.toBeDisabled();
    expect(isPressed(inflationButton("Привести"))).toBe(true);
  });

  it("архивный ряд из адреса остаётся в выборе ряда под своим именем", async () => {
    const archived: InflationSeries = {
      ...sampleInflationSeries[0],
      id: 3,
      name: "Архивный ряд Х",
      is_active: false,
    };
    handlerState.inflationSeries = [{ ...sampleInflationSeries[0], id: 1, name: "Ряд 1", is_active: true }, archived];
    renderPage("?series=3&inflation=adjust");
    await loaded();
    await waitFor(() => expect(seriesSelect()).toHaveTextContent("Архивный ряд Х"));
  });

  it("«Номинал» снимает inflation, но выбранный ряд остаётся в адресе; затем «Привести» возвращает тот же ряд", async () => {
    renderPage("?series=2&inflation=adjust");
    await loaded();
    expect(isPressed(inflationButton("Привести"))).toBe(true);
    fireEvent.click(inflationButton("Номинал"));
    await waitFor(() => expect(screen.getByTestId("loc")).not.toHaveTextContent("inflation=adjust"));
    expect(screen.getByTestId("loc")).toHaveTextContent("series=2");
    await waitFor(() => expect(isPressed(inflationButton("Номинал"))).toBe(true));
    fireEvent.click(inflationButton("Привести"));
    await waitFor(() => expect(seriesParam(roundRequests().length - 1)).toBe("2"));
  });

  it("смена режима: серый слой с подписью поверх прежних цифр, пока идёт запрос; затем слой уходит", async () => {
    renderPage();
    await loaded();
    await waitFor(() => expect(inflationButton("Привести")).not.toBeDisabled());
    const hold = holdRequests("get", ROUND_PATH);
    fireEvent.click(inflationButton("Привести"));
    const overlay = await screen.findByTestId("recalc-overlay");
    expect(overlay).toHaveTextContent(RECALC_LABEL);
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");
    hold.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(screen.getByTestId("round-header")).toHaveTextContent("Цены приведены к марту 2026");
  });
});

describe("отказ приведения ИПЦ", () => {
  const MESSAGES = {
    missing_inflation_years: "В ряду нет значений за 2024 год.",
    amendment_date_missing: "У допсоглашения договора 1 нет даты подготовки сметы.",
    inflation_target_missing: "У этапа нет даты проведения",
  } as const;

  it.each(Object.entries(MESSAGES))(
    "%s: номинальные цифры вторым запросом, баннер своей ветки, «цены без приведения», ряд в адресе",
    async (code, message) => {
      handlerState.ourPriceRefusal = code as keyof typeof MESSAGES;
      renderPage("?inflation=3");
      await loaded();
      expect(roundRequests()).toHaveLength(2);
      expect(seriesParam(0)).toBe("3");
      expect(seriesParam(1)).toBeNull();
      expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");
      expect(screen.getByTestId("inflation-refusal")).toHaveTextContent(message);
      expect(screen.getByTestId("inflation-refusal")).not.toHaveTextContent("остались в адресе");
      expect(screen.getByTestId("round-header")).toHaveTextContent(NO_INFLATION_CAPTION);
      expect(screen.getByTestId("loc")).toHaveTextContent("series=3&inflation=adjust");
      expect(screen.getAllByTestId("inflation-refusal")).toHaveLength(1);
      // Критерий 9а: после отказа ИПЦ «В ценах» — всё тот же round.target_month номинального ответа.
      expect((screen.getByLabelText("В ценах") as HTMLInputElement).value).toBe("2026-03");
      expect(screen.getByLabelText("В ценах")).toBeDisabled();
    }
  );

  it("кнопка «Заполнить недостающие годы» — только missing_inflation_years и только admin", async () => {
    handlerState.ourPriceRefusal = "missing_inflation_years";
    const admin = renderPage("?inflation=3", { role: "admin" });
    await loaded();
    expect(within(screen.getByTestId("inflation-refusal")).getByRole("button")).toBeInTheDocument();
    admin.unmount();

    handlerState.ourPriceRequests = [];
    renderPage("?inflation=3", { role: "member" });
    await loaded();
    expect(within(screen.getByTestId("inflation-refusal")).queryByRole("button")).not.toBeInTheDocument();
  });

  it.each(["amendment_date_missing", "inflation_target_missing"] as const)(
    "%s: кнопки нет даже у admin",
    async (code) => {
      handlerState.ourPriceRefusal = code;
      renderPage("?inflation=3", { role: "admin" });
      await loaded();
      expect(within(screen.getByTestId("inflation-refusal")).queryByRole("button")).not.toBeInTheDocument();
    }
  );

  it("закрытие диалога ряда перезапрашивает этап с тем же рядом", async () => {
    handlerState.ourPriceRefusal = "missing_inflation_years";
    renderPage("?inflation=3", { role: "admin" });
    await loaded();
    const withSeries = () =>
      roundRequests().filter((r) => new URL(r.url).searchParams.get("inflation_series_id") === "3").length;
    const before = withSeries();
    await userEvent.click(within(screen.getByTestId("inflation-refusal")).getByRole("button"));
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(withSeries()).toBeGreaterThan(before));
  });

  it("номинальный запрос тоже упал — состояние ошибки экрана, а не пустое молчание", async () => {
    handlerState.ourPriceRefusal = "missing_inflation_years";
    server.use(
      http.get(ROUND_PATH, ({ request }) => {
        if (new URL(request.url).searchParams.has("inflation_series_id")) {
          return HttpResponse.json(
            { detail: { code: "missing_inflation_years", message: "В ряду нет значений.", missing_years: [2024] } },
            { status: 422 }
          );
        }
        return HttpResponse.json({ detail: "x" }, { status: 500 });
      })
    );
    renderPage("?inflation=3");
    expect(await screen.findByText(errorLabel(500))).toBeInTheDocument();
    expect(screen.queryByTestId("cell-11-7001")).not.toBeInTheDocument();
  });
});

describe("отложенные ответы и показанный кадр (критерий 5а, Review Focus 4)", () => {
  function gate() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  const RATES = ["20.00", "22.00"];
  const roundJson = (params: URLSearchParams) =>
    ourPriceRoundFixture({
      singleRate: params.get("single_rate"),
      withInflation: params.has("inflation_series_id"),
      rates: RATES,
    });

  it("«Единая 22 %» → «Единая 20 %» (задержан) → снова «22 %»: ответ 20 %, пришедший после, не показывается", async () => {
    const user = userEvent.setup();
    const g20 = gate();
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        if (params.get("single_rate") === "20.00") await g20.promise;
        return HttpResponse.json(roundJson(params));
      })
    );
    renderPage("?vat_mode=single&single_rate=22.00");
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    expect(caption()).toHaveTextContent("Цены с НДС 22 % — единая ставка");

    await user.click(screen.getByRole("combobox", { name: /Единая ставка/ }));
    await user.click(await screen.findByRole("option", { name: "20,00 %" }));
    await screen.findByTestId("recalc-overlay");
    // Ответа на 20 % ещё нет: цифры и подпись — прежние, 22 %.
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200");
    expect(caption()).toHaveTextContent("Цены с НДС 22 % — единая ставка");
    expect(screen.getByTestId("col-7001")).toHaveTextContent("с НДС 22 %");

    await user.click(screen.getByRole("combobox", { name: /Единая ставка/ }));
    await user.click(await screen.findByRole("option", { name: "22,00 %" }));
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200");

    // Ответ на 20 %, пришедший после 22 %, поверх текущего положения не показывается.
    g20.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200");
    expect(caption()).toHaveTextContent("Цены с НДС 22 % — единая ставка");
    expect(caption()).not.toHaveTextContent("20 %");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
  });

  it("«Единая 20» → «Своя ставка» → «Привести» → «Единая» (ответ задержан): под слоем — кадр «Своя ставка + Привести», затем «Единая 20 %» с приведением (m1)", async () => {
    const user = userEvent.setup();
    const gSingle = gate();
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        if (params.get("single_rate") !== null && params.has("inflation_series_id")) await gSingle.promise;
        return HttpResponse.json(roundJson(params));
      })
    );
    renderPage("?vat_mode=single&single_rate=20.00&series=2");
    await waitFor(() => expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка"));
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());

    await user.click(vatButton("Своя ставка"));
    await waitFor(() => expect(caption()).toHaveTextContent("ставк"));
    await waitFor(() => expect(caption()).not.toHaveTextContent("единая ставка"));
    await user.click(inflationButton("Привести"));
    await waitFor(() => expect(caption()).not.toHaveTextContent(NO_INFLATION_CAPTION));
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    const figureBefore = screen.getByTestId("cell-11-7001").textContent;
    const captionBefore = caption().textContent;

    await user.click(vatButton("Единая"));
    await screen.findByTestId("recalc-overlay");
    // Ответа на «Единую» с рядом нет: под слоем — кадр, что был на экране, а не старый ответ «Единой 20 %».
    expect(screen.getByTestId("cell-11-7001").textContent).toBe(figureBefore);
    expect(caption().textContent).toBe(captionBefore);
    expect(caption()).not.toHaveTextContent("единая ставка");

    gSingle.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка");
    expect(caption()).not.toHaveTextContent(NO_INFLATION_CAPTION);
  });

  it("«Единая 20 %» → «Единая 22 %» → «Своя ставка»: старые цифры 20 % под своей подписью, затем «Своя ставка» не затирается поздним ответом 22 %", async () => {
    const user = userEvent.setup();
    const g22 = gate();
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        if (params.get("single_rate") === "22.00") await g22.promise;
        return HttpResponse.json(roundJson(params));
      })
    );
    renderPage("?vat_mode=single&single_rate=20.00");
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("132 000"));
    expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка");

    await user.click(screen.getByRole("combobox", { name: /Единая ставка/ }));
    await user.click(await screen.findByRole("option", { name: "22,00 %" }));
    await screen.findByTestId("recalc-overlay");
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("132 000");
    expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка");
    expect(screen.getByTestId("col-7001")).toHaveTextContent("с НДС 20 %");

    fireEvent.click(vatButton("Своя ставка"));
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    expect(caption()).toHaveTextContent("Цены с НДС по ставке каждого КП");
    g22.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200");
    expect(caption()).toHaveTextContent("Цены с НДС по ставке каждого КП");
    expect(isPressed(vatButton("Своя ставка"))).toBe(true);
  });

  it("«Своя ставка» → «Единая» (ответ со ставкой задержан): под серым слоем цифры и подпись «Своей ставки», а не «Без НДС» (plainView кадра)", async () => {
    const gSingle = gate();
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        if (params.has("single_rate")) await gSingle.promise;
        return HttpResponse.json(roundJson(params));
      })
    );
    renderPage("?vat_mode=own");
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    expect(caption()).toHaveTextContent("Цены с НДС по ставке каждого КП");

    fireEvent.click(vatButton("Единая"));
    await screen.findByTestId("recalc-overlay");
    await waitFor(() => expect(roundRequests().some((r) => new URL(r.url).searchParams.has("single_rate"))).toBe(true));
    // Ответа на ставку нет: показан ответ «Своей ставки» — его поле пары и его подпись, не нетто под «Единой».
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200");
    expect(caption()).toHaveTextContent("Цены с НДС по ставке каждого КП");
    expect(caption()).not.toHaveTextContent("единая ставка");

    gSingle.release();
    await waitFor(() => expect(caption()).toHaveTextContent("Цены с НДС 22 % — единая ставка"));
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
  });

  it("отказ ИПЦ: «Единая 20 %» + ряд 1 → «Единая 22 %» (422 с рядом), номинал задержан — цифры 20 % с подписью 20 % и рядом 1; после — цифры 22 % «без приведения» и баннер", async () => {
    const user = userEvent.setup();
    const nominal22 = gate();
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        handlerState.ourPriceRequests.push({ kind: "round", url: request.url });
        if (params.get("single_rate") === "22.00") {
          if (params.has("inflation_series_id")) {
            return HttpResponse.json(
              { detail: { code: "missing_inflation_years", message: "В ряду нет значений за 2024 год.", missing_years: [2024] } },
              { status: 422 }
            );
          }
          await nominal22.promise;
        }
        return HttpResponse.json(roundJson(params));
      })
    );
    renderPage("?vat_mode=single&single_rate=20.00&series=1&inflation=adjust");
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("132 000"));
    expect(caption()).toHaveTextContent("Цены приведены к марту 2026 по ряду «Ряд А»");

    await user.click(screen.getByRole("combobox", { name: /Единая ставка/ }));
    await user.click(await screen.findByRole("option", { name: "22,00 %" }));
    await screen.findByTestId("inflation-refusal");
    // Номинальный ответ на 22 % задержан: видны цифры 20 % с подписью 20 % и уровнем ряда 1.
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("132 000");
    expect(caption()).toHaveTextContent("Цены с НДС 20 % — единая ставка");
    expect(caption()).toHaveTextContent("Цены приведены к марту 2026 по ряду «Ряд А»");

    nominal22.release();
    await waitFor(() => expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200"));
    expect(caption()).toHaveTextContent("Цены с НДС 22 % — единая ставка");
    expect(caption()).toHaveTextContent(NO_INFLATION_CAPTION);
    expect(caption()).not.toHaveTextContent("Ряд А");
    expect(screen.getByTestId("inflation-refusal")).toBeInTheDocument();
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
  });

  it("номинальный ответ и тот же номинал после отказа — один ключ кеша: «без приведения» с баннером только после отказа", async () => {
    renderPage();
    await loaded();
    expect(caption()).toHaveTextContent(NO_INFLATION_CAPTION);
    expect(screen.queryByTestId("inflation-refusal")).not.toBeInTheDocument();

    handlerState.ourPriceRefusal = "missing_inflation_years";
    fireEvent.click(inflationButton("Привести"));
    await screen.findByTestId("inflation-refusal");
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(caption()).toHaveTextContent(NO_INFLATION_CAPTION);
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");

    fireEvent.click(inflationButton("Номинал"));
    await waitFor(() => expect(screen.queryByTestId("inflation-refusal")).not.toBeInTheDocument());
    expect(caption()).toHaveTextContent(NO_INFLATION_CAPTION);
  });
});

describe("плашка каталога и опрос", () => {
  it("in_progress 3 → 1 → 0: плашка растёт и гаснет без перезагрузки", async () => {
    handlerState.ourPriceRoundInProgress = [3, 1, 0];
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage();
    await vi.waitFor(() => expect(screen.getByTestId("catalog-progress")).toHaveTextContent("7 из 10"));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "70");

    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(screen.getByTestId("catalog-progress")).toHaveTextContent("9 из 10"));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "90");

    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(screen.queryByTestId("catalog-progress")).not.toBeInTheDocument());
    expect(roundRequests()).toHaveLength(3);
    expect(screen.getByTestId("cell-11-7001")).toBeInTheDocument();
  });

  it("запрос опроса идёт без серого слоя: слой — только смена ряда, опрос экран не закрывает", async () => {
    handlerState.ourPriceRoundInProgress = [3, 3];
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage();
    await vi.waitFor(() => expect(screen.getByTestId("catalog-progress")).toBeInTheDocument());
    const hold = holdRequests("get", ROUND_PATH);
    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(hold.seen.count).toBe(1));
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(screen.getByTestId("cell-11-7001")).toBeInTheDocument();
    hold.release();
    await vi.waitFor(() => expect(roundRequests()).toHaveLength(2));
  });

  it("in_progress = 0: плашки нет", async () => {
    renderPage();
    await loaded();
    expect(screen.queryByTestId("catalog-progress")).not.toBeInTheDocument();
  });
});

describe("маршрут", () => {
  it("вне RequireAdmin: member открывает экран по адресу", async () => {
    server.use(http.get("/api/auth/me", () => HttpResponse.json({ id: 2, email: "m@example.com", role: "member" })));
    window.history.pushState({}, "", ROUTE);
    render(<App />);
    expect(await screen.findByTestId("cell-11-7001", undefined, { timeout: 5000 })).toBeInTheDocument();
    window.history.pushState({}, "", "/");
  });
});

describe("правки по ревью", () => {
  it("после отказа ИПЦ смена ряда — серый слой над номинальными цифрами, а не скелет", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(ROUND_PATH, async ({ request }) => {
        const series = new URL(request.url).searchParams.get("inflation_series_id");
        if (series === "3") {
          return HttpResponse.json(
            { detail: { code: "missing_inflation_years", message: "m", missing_years: [2024] } },
            { status: 422 }
          );
        }
        if (series === "2") await gate;
        return HttpResponse.json(ourPriceRoundFixture({ withInflation: series !== null }));
      })
    );
    const { container } = renderPage("?inflation=3");
    await screen.findByTestId("inflation-refusal");
    await loaded();
    const trigger = seriesSelect();
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("option", { name: /Внутренняя оценка/ }));
    await waitFor(() => expect(screen.queryByTestId("inflation-refusal")).not.toBeInTheDocument());
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("cell-11-7001")).toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("список рядов на экране тендера не предлагает «Выберите ряд»: из ряда 2 снять ряд нельзя", async () => {
    renderPage("?series=2");
    await loaded();
    await userEvent.click(seriesSelect());
    await screen.findByRole("option", { name: /Внутренняя оценка/ });
    expect(screen.queryByRole("option", { name: "Выберите ряд" })).not.toBeInTheDocument();
  });

  it("ряд из адреса не найден (404): подпись называет сообщение сервера, а не этап", async () => {
    server.use(
      http.get(ROUND_PATH, ({ request }) =>
        new URL(request.url).searchParams.has("inflation_series_id")
          ? HttpResponse.json({ detail: "Ряд индексов 999 не найден." }, { status: 404 })
          : HttpResponse.json(ourPriceRoundFixture())
      )
    );
    renderPage("?inflation=999");
    expect(await screen.findByText("Ряд индексов 999 не найден.")).toBeInTheDocument();
    expect(screen.queryByText(errorLabel(404))).not.toBeInTheDocument();
  });

  it("?vat=shown (старый ключ) при этапе без баз: показ нетто, «Своя ставка» недоступна", async () => {
    const base = ourPriceRoundFixture({ rates: [] });
    const round: OurPriceRound = {
      ...base,
      participants: base.participants.map((p) => ({ ...p, vat_rate: null })),
    };
    server.use(http.get(ROUND_PATH, () => HttpResponse.json(round)));
    renderPage("?vat=shown");
    await loaded();
    expect(isPressed(vatButton("Без НДС"))).toBe(true);
    expect(vatButton("Своя ставка")).toBeDisabled();
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");
    expect(caption()).toHaveTextContent(PRICES_CAPTION_NET);
  });
});

describe("прежние цифры под слоем — только своего этапа (решение 11)", () => {
  function GoTo({ to }: { to: string }) {
    const navigate = useNavigate();
    return (
      <button type="button" data-testid="go" onClick={() => navigate(to)}>
        go
      </button>
    );
  }

  it.each([
    ["другой этап", `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID + 1}/our-price`],
    ["другой тендер", `/tenders/${OUR_PRICE_TENDER_ID + 1}/rounds/${OUR_PRICE_ROUND_ID}/our-price`],
  ])("переход на %s: скелет, чужих цифр под слоем нет", async (_label, to) => {
    const { container } = renderWithProviders(
      <>
        <Routes>
          <Route path="/tenders/:tenderId/rounds/:roundId/our-price" element={<OurPriceRoundPage />} />
        </Routes>
        <GoTo to={to} />
      </>,
      { initialRoute: ROUTE }
    );
    await loaded();
    const hold = holdRequests("get", ROUND_PATH);
    fireEvent.click(screen.getByTestId("go"));
    await waitFor(() => expect(hold.seen.count).toBe(1));
    expect(screen.queryByTestId("cell-11-7001")).not.toBeInTheDocument();
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(container.querySelector(".container-wide .animate-pulse")).not.toBeNull();
    hold.release();
  });
});

describe("назначение базы НДС с карточки участника", () => {
  const withKnownBase = (): OurPriceRound => {
    const base = ourPriceRoundFixture();
    return {
      ...base,
      participants: base.participants.map((p) =>
        p.offer_id === 7003 ? { ...p, vat_rate: "22", state: "ok", per_sqm_reason: null } : p
      ),
    };
  };

  it("кнопка только у карточки с неизвестной базой; после сохранения этап перезапрошен, кнопка исчезает", async () => {
    let assigned = false;
    let requests = 0;
    server.use(
      http.get(ROUND_PATH, () => {
        requests += 1;
        return HttpResponse.json(assigned ? withKnownBase() : ourPriceRoundFixture());
      }),
      http.patch("/api/v1/estimates/:id/vat", async () => {
        assigned = true;
        return HttpResponse.json({
          estimate_id: 9003,
          vat_rate_base_override: "22",
          vat_rate_target: null,
          vat_rate_updated_at: "2026-03-15T10:00:00+00:00",
        });
      })
    );
    const user = userEvent.setup();
    renderPage();
    await loaded();
    expect(within(screen.getByTestId("participant-7001")).queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId("participant-7003")).getByRole("button", { name: VAT_BASE_ASSIGN_LABEL }));
    await waitForDialogFocus();
    await user.type(screen.getByLabelText(VAT_BASE_FIELD_LABEL), "22");
    await user.click(screen.getByRole("button", { name: VAT_BASE_SAVE_LABEL }));
    await waitFor(() => expect(screen.getByTestId("participant-7003")).not.toHaveAttribute("data-reason"));
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
    expect(requests).toBeGreaterThan(1);
  });

  it("member: кнопки нет и у карточки с неизвестной базой", async () => {
    renderPage("", { role: "member" });
    await loaded();
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });
});

describe("запросы главного объёма на этапе", () => {
  afterEach(() => vi.useRealTimers());

  /** Ответ этапа с запросами разделов; `comparable` — число сравнимых строк участника А. */
  function withRequests(waiting: number, comparable: number, worker_on = true): OurPriceRound {
    const round = ourPriceRoundFixture();
    round.participants[0].totals!.comparable_lines = comparable;
    return { ...round, section_requests: { waiting, held: 0, failed: 0, worker_on } };
  }

  function serve(answers: OurPriceRound[]) {
    const seen = { calls: 0 };
    server.use(
      http.get(ROUND_PATH, () => {
        const answer = answers[Math.min(seen.calls, answers.length - 1)];
        seen.calls += 1;
        return HttpResponse.json(answer);
      })
    );
    return seen;
  }

  it("waiting = 1: итоги участника обновляются сами, разборы участников устаревают; после 0 запросов нет", async () => {
    const seen = serve([withRequests(1, 6), withRequests(0, 9)]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const offerKey = qk.tenders.ourPriceOffer(OUR_PRICE_TENDER_ID, OUR_PRICE_ROUND_ID, 7001, null, null);
    queryClient.setQueryData(offerKey, { kept: true });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage("", { queryClient });
    await vi.waitFor(() => expect(seen.calls).toBe(1));
    await vi.waitFor(() => expect(screen.getByTestId("cell-11-7001")).toBeInTheDocument());
    expect(screen.queryByTestId("catalog-progress")).not.toBeInTheDocument();
    expect(queryClient.getQueryState(offerKey)?.isInvalidated).toBe(false);

    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(seen.calls).toBe(2));
    await vi.waitFor(() => expect(queryClient.getQueryState(offerKey)?.isInvalidated).toBe(true));
    const cached = queryClient.getQueryData<{ response: OurPriceRound }>(
      qk.tenders.ourPriceRound(OUR_PRICE_TENDER_ID, OUR_PRICE_ROUND_ID, null, null)
    );
    expect(cached?.response.participants[0].totals?.comparable_lines).toBe(9);

    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS * 3));
    expect(seen.calls).toBe(2);
  });

  it("поток выключен — этап не опрашивается", async () => {
    const seen = serve([withRequests(1, 6, false)]);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage();
    await vi.waitFor(() => expect(screen.getByTestId("cell-11-7001")).toBeInTheDocument());
    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS * 3));
    expect(seen.calls).toBe(1);
  });
});

describe("запись о разделах ещё идёт", () => {
  it("прежние суммы этапа — под слоем пересчёта, после записи слоя нет", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderPage("", { queryClient });
    await screen.findByTestId("cell-11-7001");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    let finish!: () => void;
    const write = queryClient
      .getMutationCache()
      .build(queryClient, {
        mutationKey: qk.sectionKinds.writes,
        mutationFn: () => new Promise<void>((resolve) => (finish = resolve)),
      });
    let running!: Promise<unknown>;
    act(() => {
      running = write.execute(undefined);
    });
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    await act(async () => {
      finish();
      await running;
    });
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });
});

describe("оценка по объёмам", () => {
  it("подзаголовок без класса; КП с неположительной суммой не получает «дешевле всех»", async () => {
    const round = ourPriceVolumeRoundFixture();
    const [a, b, c] = round.participants;
    const second = { ...a, offer_id: 7002, contractor: b.contractor, per_sqm: { net: "-20", shown: "-24.4" } };
    server.use(
      http.get(ROUND_PATH, () =>
        HttpResponse.json({
          ...round,
          tender_work_type: { id: 5, title: "Нулевой цикл" },
          participants: [a, second, c],
        })
      )
    );
    renderPage();
    await loaded();
    const header = screen.getByTestId("round-header");
    expect(header).not.toHaveTextContent("Класс 2");
    expect(header).toHaveTextContent("нулевой цикл");
    expect(screen.getByTestId("participant-7001")).toHaveTextContent("дешевле всех");
    expect(screen.getByTestId("participant-7002")).not.toHaveTextContent("дешевле всех");
    expect(within(screen.getByTestId("participant-7002")).getByTestId("participant-per-sqm")).toHaveTextContent("—");
    expect(screen.queryByTestId("fork-head")).not.toBeInTheDocument();
  });
});
