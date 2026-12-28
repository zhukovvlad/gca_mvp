import { screen, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";

import StageSummaryPage from "./StageSummaryPage";
import { handlerState } from "@/test/handlers";
import {
  sampleStageSummary,
  stageSummaryAllUnknown,
  stageSummaryNet,
  stageSummaryWithUnknownSecondColumn,
} from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";

/**
 * Страница свода по этапам (спека 2026-08-27-stage-summary-design.md §2.2,
 * §2.11, §2.14; задача 8 плана). Числа и подписи — из фикстур
 * `frontend/src/test/fixtures.ts` (`sampleStageSummary` и её варианты),
 * которые прошли инвариантный набор `fixtures.test.ts`: где брифовый пример
 * расходится с фикстурой, здесь взята фикстура.
 */
function renderSummary(route = "/tenders/300/summary?offers=7002&offers=7001&offers=7004") {
  return renderWithProviders(
    <Routes>
      <Route path="/tenders/:tenderId/summary" element={<StageSummaryPage />} />
    </Routes>,
    { initialRoute: route }
  );
}

/**
 * Шесть кодов отказа §2.3 и текст, по которому их узнаёт читатель. Список ОДИН
 * на файл: его проходят два набора — «отказ показывает причину» и «отказ несёт
 * тот же ограничитель ширины», и разъехавшись, они молча проверяли бы разные
 * множества кодов.
 */
const REFUSALS: ReadonlyArray<readonly [string, RegExp]> = [
  ["tender_not_found", /Тендер не найден/],
  ["offer_not_found", /Предложение не найдено/],
  ["too_few_offers", /хотя бы два/],
  ["one_offer_per_round", /одно предложение/],
  ["single_participant", /по одному участнику/],
  ["offer_has_no_estimate", /нет сметы/],
];

describe("Свод по этапам — страница (спека §2.2, §2.11, §2.14)", () => {
  it("шапка: участник, «3 из 4», исключённый этап из participant.stages, подпись валовой оси и номинального уровня", async () => {
    renderSummary();
    expect(await screen.findByRole("heading", { name: /Свод по этапам · ООО Альфа/ })).toBeInTheDocument();
    expect(screen.getByText(/этапов в своде 3 из 4/)).toBeInTheDocument();
    expect(screen.getByText(/исключён выбором: этап 3/)).toBeInTheDocument();
    expect(screen.getByText(/Все суммы — с НДС 20 %/)).toBeInTheDocument();
    expect(screen.getByText(/номинальные/i)).toBeInTheDocument();
  });

  it("KPI целиком — пять карточек по полям kpi, не по вычислению клиента", async () => {
    renderSummary();
    await screen.findByRole("table");
    const kpi = screen.getByTestId("kpi");
    expect(within(kpi).getByText("Этапов в своде").parentElement).toHaveTextContent("3 из 4");
    expect(within(kpi).getByText("Позиций в последнем").parentElement).toHaveTextContent("1");
    expect(within(kpi).getByText("Статей с суммой").parentElement).toHaveTextContent("1 из 2");
    expect(within(kpi).getByText("Ставка НДС").parentElement).toHaveTextContent("20 %");
    expect(within(kpi).getByText("Последний к первому").parentElement).toHaveTextContent("-50,0%");
  });

  /**
   * Управляется `stageSummaryNet()` (`frontend/src/test/fixtures.ts`): та же
   * фикстура, что отдаёт MSW-обработчик на `stageSummaryOutcome = "net"`
   * (`frontend/src/test/handlers.ts`). Ожидаемый список ставок читается из
   * `stageSummaryNet().display.rates_by_column` — не переписан литералом:
   * если фикстура изменит порядок или число ставок, тест последует за ней, а
   * не разойдётся молча.
   */
  it("KPI «Ставка НДС» на нетто-оси называет причину и перечисляет ставки (stageSummaryNet)", async () => {
    handlerState.stageSummaryOutcome = "net";
    renderSummary();
    await screen.findByRole("table");
    const kpi = screen.getByTestId("kpi");
    const rates = stageSummaryNet().display.rates_by_column;
    const ratesText = `(${rates.map((rate) => rate ?? "—").join(", ")})`;
    const value = within(kpi).getByText("Ставка НДС").parentElement as HTMLElement;
    // Причина — та же фраза, что несёт налоговая ось (`TAX_LABEL.net`): КПИ и
    // ось не заводят две разные формулировки одного факта.
    expect(value).toHaveTextContent(/ставки этапов расходятся/);
    expect(value).toHaveTextContent(ratesText);
  });

  it("KPI «Ставка НДС» без единой известной базы называет причину, а не прочерк без объяснения (stageSummaryAllUnknown)", async () => {
    // Предпосылка: причина этого случая — именно «нет ни одной известной ставки»
    // (§2.8 спеки), а не что-то другое, что могло бы дать те же симптомы.
    expect(stageSummaryAllUnknown().display.reason).toBe("no_known_rates");
    handlerState.stageSummaryOutcome = "all_unknown";
    renderSummary();
    await screen.findByRole("table");
    const kpi = screen.getByTestId("kpi");
    const value = within(kpi).getByText("Ставка НДС").parentElement as HTMLElement;
    // Та же фраза, что несёт хвост `TAX_LABEL.none`.
    expect(value).toHaveTextContent("база НДС неизвестна у всех выбранных этапов");
  });

  it("нетто-ось: подпись с перечислением ставок и пометка о сходимости в исходных деньгах", async () => {
    handlerState.stageSummaryOutcome = "net";
    renderSummary();
    expect(
      await screen.findByText(/Все суммы — без НДС: ставки этапов расходятся \(20, 0, 20\)/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Δ сходимости измерена в исходных деньгах файла/)).toBeInTheDocument();
  });

  it("без единой известной ставки подпись называет причину, сумм в «Итого» нет", async () => {
    handlerState.stageSummaryOutcome = "all_unknown";
    renderSummary();
    expect(await screen.findByText(/Сопоставимых сумм нет/)).toBeInTheDocument();
    expect(screen.getByTestId("row-total")).not.toHaveTextContent("₽");
  });

  it("суммы этапов стоят в «Итого», отдельной схемы этапов над таблицей нет", async () => {
    renderSummary();
    await screen.findByRole("table");
    const cells = within(screen.getByTestId("row-total")).getAllByRole("cell");
    ["180,00", "120,00", "90,00"].forEach((sum, i) => expect(cells[i + 1]).toHaveTextContent(sum));
    // единственное место, где суммы этапов названы, — таблица
    for (const sum of [/180,00/, /90,00/]) {
      expect(screen.getAllByText(sum).every((node) => node.closest("table") !== null)).toBe(true);
    }
  });

  it("колонка unknown_vat_base: ячейки и «Итого» без сумм с причиной, ось остаётся валовой", async () => {
    handlerState.stageSummaryOutcome = "unknown_vat";
    renderSummary();
    await screen.findByRole("table");
    // fix round 5: одна известная колонка не значит «все» — вторая колонка
    // здесь unknown_vat_base, и подпись обязана называть подмножество (обе
    // формулировки закреплены отдельным тестом ниже).
    expect(screen.getByText(/ставка одна во всех этапах с известной базой/)).toBeInTheDocument();
    const six = screen.getByText("Фасадные работы").closest("tr") as HTMLElement;
    // видимая подпись, не только title: читатель обязан видеть причину без наведения
    expect(within(six).getAllByRole("cell")[2]).toHaveTextContent("нет базы НДС");
    expect(within(six).getAllByRole("cell")[2]).not.toHaveTextContent(/\d/);
    expect(within(screen.getByTestId("row-total")).getAllByRole("cell")[2]).toHaveTextContent("нет базы НДС");
  });

  /**
   * Fix round 5. Ось выбирается по множеству ИЗВЕСТНЫХ ставок среди
   * ВЫБРАННЫХ колонок (спека §2.8) — колонка с неизвестной базой в это
   * множество не входит, но ось соседей не меняет. Значит валовая ось с
   * ОДНОЙ известной ставкой законно сочетается с одной или более
   * `unknown_vat_base`-колонками, и подпись «ставка одна во всех выбранных
   * этапах» была бы в этом случае ложной. Два теста ниже пиннят ОБЕ формы —
   * из `sampleStageSummary` (все базы известны) и из
   * `stageSummaryWithUnknownSecondColumn` (та же фикстура, что отдаёт
   * MSW-обработчик на `stageSummaryOutcome = "unknown_vat"`, вторая колонка —
   * unknown_vat_base) — раздельно, так, чтобы будущая правка не могла
   * свернуть их обратно в одно предложение.
   */
  it('ось валового НДС: "все выбранные этапы" — только когда база известна у всех (sampleStageSummary)', async () => {
    expect(sampleStageSummary.columns.every((c) => c.vat_state === "known")).toBe(true);
    renderSummary();
    await screen.findByRole("table");
    expect(
      screen.getByText("Все суммы — с НДС 20 %, ставка одна во всех выбранных этапах.", { exact: false })
    ).toBeInTheDocument();
    expect(screen.queryByText(/у остальных суммы недоступны/)).not.toBeInTheDocument();
  });

  it("ось валового НДС (смешанный случай): подпись называет подмножество известных, не «все» (stageSummaryWithUnknownSecondColumn)", async () => {
    const mixed = stageSummaryWithUnknownSecondColumn();
    expect(mixed.display.shown_available).toBe(true);
    expect(mixed.columns.every((c) => c.vat_state === "known")).toBe(false);
    expect(mixed.columns.some((c) => c.vat_state === "unknown_vat_base")).toBe(true);

    handlerState.stageSummaryOutcome = "unknown_vat";
    renderSummary();
    await screen.findByRole("table");
    expect(
      screen.getByText(
        "Все суммы с известной базой — с НДС 20 %, ставка одна во всех этапах с известной базой; у остальных суммы недоступны.",
        { exact: false }
      )
    ).toBeInTheDocument();
    // Ложная форма «все выбранные этапы» не появляется рядом со смешанным случаем.
    expect(screen.queryByText(/ставка одна во всех выбранных этапах/)).not.toBeInTheDocument();
  });

  it.each(REFUSALS)("отказ %s → пустое состояние с причиной и ссылкой на решётку (все шесть кодов)", async (outcome, text) => {
    handlerState.stageSummaryOutcome = outcome as typeof handlerState.stageSummaryOutcome;
    renderSummary();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /К решётке тендера/ })).toHaveAttribute("href", "/tenders/300");
  });

  it("без ?offers — пустое состояние без запроса", async () => {
    renderSummary("/tenders/300/summary");
    expect(await screen.findByText(/Выберите предложения на решётке/)).toBeInTheDocument();
  });

  /**
   * «Разнести →» у строки «Нераспределённое» (спека
   * 2026-09-01-round-unallocated-design.md §2.8, задача 13 плана): страница
   * передаёт `StageSummaryTable` настоящий `Link` на карточку тендера с
   * `?unallocated=<round_id>` — не `offer_id`/`estimate_id` (носитель разноса
   * раунд, §2.1). Колонки 0 и 1 фикстуры (round_id 3001 и 3002) несут
   * нераспределённые строки, колонка 2 (round_id 3004) — нет
   * (`sampleStageSummary.unallocated.cells[].rows.row_count`, правка фикстуры
   * задачи 13): ровно две ссылки, и обе названы явно, а не взята первая
   * найденная. Ищутся `data-testid="allocate-<round_id>"` (несёт сам узел
   * `StageSummaryPage.tsx`) — ревью нашло, что этот атрибут не проверялся
   * нигде: без него тест не отличил бы «нужная ссылка своей колонки» от
   * «любая ссылка с подходящим href», окажись их в разметке две с одинаковым
   * текстом по ошибке индексации.
   */
  it("ссылка «разнести →» ведёт на карточку тендера с ?unallocated=<round_id> своей колонки", async () => {
    renderSummary();
    await screen.findByRole("table");
    const first = screen.getByTestId(`allocate-${sampleStageSummary.columns[0].round_id}`);
    const second = screen.getByTestId(`allocate-${sampleStageSummary.columns[1].round_id}`);
    expect(first).toHaveAttribute("href", `/tenders/300?unallocated=${sampleStageSummary.columns[0].round_id}`);
    expect(second).toHaveAttribute("href", `/tenders/300?unallocated=${sampleStageSummary.columns[1].round_id}`);
    // Колонка 2 (round_id 3004) без нераспределённых строк не заводит своего testid.
    expect(screen.queryByTestId(`allocate-${sampleStageSummary.columns[2].round_id}`)).toBeNull();

    const links = screen.getAllByRole("link", { name: "разнести →" });
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      `/tenders/300?unallocated=${sampleStageSummary.columns[0].round_id}`,
      `/tenders/300?unallocated=${sampleStageSummary.columns[1].round_id}`,
    ]);
  });
});

/**
 * Ограничитель ширины — правка по просмотру на стенде 28.08.2026: страница была
 * единственным корнем страницы в проекте без `container-page` и тянулась во всю
 * ширину окна (замер: корень 0…1425 px при контейнере шапки 12,5…1412,5).
 *
 * Проверяются ВСЕ ветки возврата, а не только успешная: отказ и загрузка —
 * такие же страницы, и раньше они тоже возвращались без обёртки. Ветка
 * `!summary → null` в список не входит: она не рисует ничего, оборачивать
 * нечего.
 *
 * ГРАНИЦА НАБЛЮДАЕМОСТИ (`docs/insights/unobservable-in-the-runner.md`): здесь
 * утверждается только НАЛИЧИЕ КЛАССА — jsdom не считает раскладку и о ширине
 * 1400 px, полях и центрировании не знает ничего. Напарник, проверяющий
 * результат, — замер в браузере (devlog фичи): страница не едет по горизонтали,
 * прокрутка живёт внутри таблицы, первая колонка закреплена.
 */
describe("Ограничитель ширины страницы — на каждой ветке возврата", () => {
  function pageRoot(container: HTMLElement): HTMLElement {
    // Первый DIV среди ПРЯМЫХ потомков контейнера: `firstElementChild` здесь не
    // годится — next-themes вставляет перед разметкой свой <script>, а sonner
    // добавляет <section> после неё. Требование «прямой потомок» существенно:
    // на вложенном узле проверка прошла бы и при корне без ограничителя.
    const root = Array.from(container.children).find((el) => el.tagName === "DIV");
    expect(root).toBeDefined();
    return root as HTMLElement;
  }

  it("готовый свод", async () => {
    const { container } = renderSummary();
    await screen.findByRole("table");
    expect(pageRoot(container)).toHaveClass("container-page");
  });

  it("загрузка: до ответа сервера на месте свода скелет — и он в том же контейнере", () => {
    const { container } = renderSummary();
    // Синхронно после рендера ответа ещё нет — это именно ветка `isPending`.
    expect(screen.queryByRole("table")).toBeNull();
    expect(pageRoot(container)).toHaveClass("container-page");
  });

  it("без ?offers", async () => {
    const { container } = renderSummary("/tenders/300/summary");
    await screen.findByText(/Выберите предложения на решётке/);
    expect(pageRoot(container)).toHaveClass("container-page");
  });

  it.each(REFUSALS)("отказ %s", async (outcome, text) => {
    handlerState.stageSummaryOutcome = outcome as typeof handlerState.stageSummaryOutcome;
    const { container } = renderSummary();
    await screen.findByText(text);
    expect(pageRoot(container)).toHaveClass("container-page");
  });
});
