import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

import {
  agreedFixture,
  KP_FILE_AGREED_NET,
  KP_FILE_AUTHOR,
  KP_FILE_TEMPLATE_TEXT,
  OUR_PRICE_LINE_ID,
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceLineFixture,
} from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { renderWithProviders } from "@/test/utils";
import type { OurPriceLine, OurPriceLineView } from "@/types/domain";

import { ExportBlockWithDrafts } from "./exportBlockHarness";
import {
  AGREED_HINT,
  AGREED_PLACEHOLDER,
  COMMENT_NO_TEMPLATE_HINT,
  COMMENT_PLACEHOLDER,
  COMMENT_TAG,
  COMMENT_TAG_EMPTY,
  COMMENT_TO_TEMPLATE,
  EXPORT_OURS_NOTE,
  EXPORT_SOURCE,
} from "./ourPriceCopy";

type Comment = OurPriceLineView["comment"];

const MEMBER = { id: 2, email: "member@example.test", role: "member" } as const;
const DECISIONS = `/our-price/offers/${OUR_PRICE_OFFER_ID}/lines/${OUR_PRICE_LINE_ID}`;

const templateComment: Comment = { kind: "template", text: KP_FILE_TEMPLATE_TEXT, template_text: KP_FILE_TEMPLATE_TEXT };

interface BlockOpts {
  line?: Partial<OurPriceLine>;
  comment?: Comment;
  canEdit?: boolean;
  vatView?: "net" | "shown";
  vatRate?: string | null;
}

function blockElement(opts: BlockOpts = {}) {
  const rate = opts.vatRate === undefined ? "22.00" : opts.vatRate;
  return (
    <ExportBlockWithDrafts
      tenderId={OUR_PRICE_TENDER_ID}
      roundId={OUR_PRICE_ROUND_ID}
      offerId={OUR_PRICE_OFFER_ID}
      line={ourPriceLineFixture(opts.line)}
      comment={opts.comment ?? templateComment}
      canEdit={opts.canEdit ?? true}
      vatView={opts.vatView ?? "net"}
      vatRate={rate}
    />
  );
}

function renderBlock(opts: BlockOpts = {}) {
  return renderWithProviders(blockElement(opts), opts.canEdit === false ? { initialUser: MEMBER } : {});
}

const decisions = () => handlerState.kpFileRequests.filter((r) => r.kind === "decision");
const agreedField = () => screen.getByLabelText(/Договорились/);
const commentField = () => screen.getByLabelText("Комментарий для подрядчика");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("наша расценка справкой и подписи поля", () => {
  it("система: справка берёт file_ours с единицей подрядчика, а не ставку ₽/м² из ours", () => {
    renderBlock({
      line: {
        kind: "system",
        unit: "компл",
        lowest: { value: { net: "10", shown: "12.2" }, analog_id: null, contract_id: null, from_all_classes: false },
        file_ours: { net: "500", shown: "610" },
      },
    });
    const ours = screen.getByTestId("export-ours");
    expect(ours).toHaveTextContent("610,00");
    expect(ours).toHaveTextContent("₽/компл");
    expect(ours).not.toHaveTextContent("12,20");
    expect(screen.getByTestId("export-goes")).toHaveAttribute("title", EXPORT_OURS_NOTE);
  });

  it("file_ours: null - прочерк и «в файл ничего не идёт»", () => {
    renderBlock({ line: { kind: "system", unit: "компл", file_ours: null } });
    expect(screen.getByTestId("export-ours")).toHaveTextContent("—");
    const source = screen.getByTestId("export-source");
    expect(source).toHaveTextContent(EXPORT_SOURCE.nothing);
    expect(screen.getByTestId("export-goes")).not.toHaveAttribute("title");
  });

  it("наша расценка с подписью, что она считается из данных; заглушка и подсказка договорённости", () => {
    renderBlock();
    // Цена в ставке КП из ответа — и при виде «без НДС»: такой она ляжет в книгу.
    expect(screen.getByTestId("export-ours")).toHaveTextContent("1 220,00");
    expect(screen.getByTestId("export-goes")).toHaveTextContent("с НДС 22 %");
    expect(screen.getByTestId("export-goes")).toHaveAttribute("title", EXPORT_OURS_NOTE);
    expect(screen.queryByText(EXPORT_OURS_NOTE)).not.toBeInTheDocument();
    expect(agreedField()).toHaveValue("");
    expect(agreedField()).toHaveAttribute("placeholder", AGREED_PLACEHOLDER);
    expect(agreedField()).toHaveAttribute("title", AGREED_HINT);
    expect(screen.queryByText(AGREED_HINT)).not.toBeInTheDocument();
  });

  it("подпись поля — единица строки и вид цены: без НДС и с НДС по ставке КП", () => {
    const net = renderBlock();
    expect(screen.getByLabelText("Договорились, ₽ за м2 без НДС")).toBeInTheDocument();
    net.unmount();
    renderBlock({ vatView: "shown" });
    expect(screen.getByLabelText("Договорились, ₽ за м2 с НДС 22 %")).toBeInTheDocument();
  });

  it("база КП неизвестна: переключатель «с НДС» не действует, поле — только нетто", async () => {
    renderBlock({ vatView: "shown", vatRate: null });
    expect(screen.getByLabelText("Договорились, ₽ за м2 без НДС")).toBeInTheDocument();
    await userEvent.type(agreedField(), "10");
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].body).toEqual({ value: "10", basis: "net" });
  });
});

describe("подпись суммы: налоговая база числа и ставка файла", () => {
  const vat = () => screen.getByTestId("export-ours-vat");

  it("база shown: «с НДС 22 %»", () => {
    renderBlock({ vatView: "shown" });
    expect(vat()).toHaveTextContent(/^с НДС 22 %$/);
  });

  it("«Без НДС», ставка КП известна: всё равно цена файла с НДС", () => {
    renderBlock({ vatView: "net" });
    expect(vat()).toHaveTextContent(/^с НДС 22 %$/);
  });

  it("цены в ставке КП в ответе нет — число нетто и «без НДС», клиент НДС не считает", () => {
    renderBlock({ line: { file_ours: { net: "100", shown: null } } });
    expect(screen.getByTestId("export-ours")).toHaveTextContent("100,00");
    expect(vat()).toHaveTextContent(/^без НДС$/);
  });

  it("«Без НДС», ставка КП неизвестна: просто «без НДС»", () => {
    renderBlock({ vatView: "net", vatRate: null });
    expect(vat()).toHaveTextContent(/^без НДС$/);
  });

  it("правка начата в базе КП, затем режим «Без НДС»: поле — «с НДС 22 %», число остаётся ценой файла с НДС", async () => {
    const line = { file_ours: { net: "100", shown: "122" }, export_agreed: { net: "100", shown: "122" } };
    const { rerender } = renderWithProviders(blockElement({ vatView: "shown", line }));
    await userEvent.type(agreedField(), "1");
    rerender(blockElement({ vatView: "net", line }));
    expect(screen.getByLabelText("Договорились, ₽ за м2 с НДС 22 %")).toBeInTheDocument();
    expect(screen.getByTestId("export-ours")).toHaveTextContent("122,00");
    expect(vat()).toHaveTextContent(/^с НДС 22 %$/);
  });
});

describe("«В файл подрядчику»: откуда число", () => {
  const choice = (kind: "freshest" | "contractor" | "analog", active = true) => ({
    kind,
    analog_id: kind === "analog" ? 8002 : null,
    active,
    reset_reason: active ? null : ("no_contractor" as const),
    set_by: KP_FILE_AUTHOR,
    set_at: "2026-03-14T09:30:00+00:00",
  });
  const source = () => screen.getByTestId("export-source");

  it("цели нет, самая низкая по умолчанию: «цель: самая низкая»", () => {
    renderBlock();
    expect(source()).toHaveTextContent("цель: самая низкая");
  });

  it.each([
    ["freshest", "самая свежая"],
    ["contractor", "с этим подрядчиком"],
    ["analog", "выбранный аналог"],
  ] as const)("действующий выбор %s: «цель: %s»", (kind, label) => {
    renderBlock({ line: { target_kind: kind, choice: choice(kind) } });
    expect(source()).toHaveTextContent(`цель: ${label}`);
  });

  it("выбор не действует: цель — самая низкая", () => {
    renderBlock({ line: { target_kind: "lowest", choice: choice("contractor", false) } });
    expect(source()).toHaveTextContent("цель: самая низкая");
  });

  it("«Договорились» поверх цели: «договорились · перекрывает цель», в файл идёт договорённое число", () => {
    renderBlock({ line: { target_kind: "agreed", agreed: agreedFixture(), choice: choice("freshest") } });
    expect(source()).toHaveTextContent("договорились · перекрывает цель");
    expect(source()).not.toHaveTextContent("наша расценка");
    expect(screen.getByTestId("export-ours")).toHaveTextContent("1 506,17");
    expect(screen.getByTestId("export-ours")).not.toHaveTextContent("1 000,00");
  });

  it("«Договорились» без цели (file_ours = null): «договорились · вписано вручную»", () => {
    renderBlock({ line: { target_kind: "agreed", agreed: agreedFixture(), file_ours: null } });
    expect(source()).toHaveTextContent("договорились · вписано вручную");
    expect(source()).not.toHaveTextContent("перекрывает цель");
  });

  it("вид «с НДС»: договорённое число — из shown", () => {
    renderBlock({ line: { target_kind: "agreed", agreed: agreedFixture() }, vatView: "shown" });
    expect(screen.getByTestId("export-ours")).toHaveTextContent("1 506,17");
  });
});

describe("«Договорились»: когда и что уходит", () => {
  it("значение уходит строкой, как ввёл человек, с basis net; без нажатия запроса нет", async () => {
    renderBlock();
    await userEvent.type(agreedField(), "1234.56789012345678901234");
    expect(decisions()).toHaveLength(0);
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].method).toBe("PUT");
    expect(decisions()[0].url).toContain(`${DECISIONS}/agreed`);
    expect(decisions()[0].body).toEqual({ value: "1234.56789012345678901234", basis: "net" });
  });

  it("запятая — точкой, пробелы убраны; в виде «с НДС» basis shown", async () => {
    renderBlock({ vatView: "shown" });
    await userEvent.type(agreedField(), "1 234,5");
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].body).toEqual({ value: "1234.5", basis: "shown" });
  });

  it("Enter в поле сохраняет так же, как кнопка", async () => {
    renderBlock();
    await userEvent.type(agreedField(), "77{Enter}");
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].body).toEqual({ value: "77", basis: "net" });
  });

  it("без правки «Сохранить» неактивна: округлённое на экране значение не затирает точное", async () => {
    renderBlock({ line: { agreed: agreedFixture() } });
    expect(screen.getByTestId("agreed-save")).toBeDisabled();
    await userEvent.type(agreedField(), "{Enter}");
    expect(decisions()).toHaveLength(0);
  });

  it("очистка поля и «Сохранить» — DELETE", async () => {
    renderBlock({ line: { agreed: agreedFixture() } });
    await userEvent.clear(agreedField());
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].method).toBe("DELETE");
    expect(decisions()[0].url).toContain(`${DECISIONS}/agreed`);
  });

  it("поле показывает сохранённое число двумя знаками: нетто и в ставке КП", () => {
    const net = renderBlock({ line: { agreed: agreedFixture() } });
    expect(agreedField()).toHaveValue("1234.57");
    net.unmount();
    renderBlock({ line: { agreed: agreedFixture() }, vatView: "shown" });
    expect(agreedField()).toHaveValue("1506.17");
  });

  it("вид чисел: 30 знаков в ответе — на экране не больше двух знаков после запятой", () => {
    const wire = "1234.56789012345678901234567890";
    const admin = renderBlock({ line: { agreed: agreedFixture({ net: wire }) } });
    expect(agreedField()).toHaveValue("1234.57");
    expect(document.body.textContent).not.toMatch(/\d[.,]\d{3,}/);
    admin.unmount();
    renderBlock({ canEdit: false, line: { agreed: agreedFixture({ net: wire }) } });
    expect(screen.getByTestId("agreed-value")).toHaveTextContent("1 234,57");
    expect(document.body.textContent).not.toMatch(/\d[.,]\d{3,}/);
  });

  it("отказ invalid_agreed: текст сервера у поля, тоста нет; правка текст снимает", async () => {
    handlerState.kpFileDecisionOutcome = "invalid_agreed";
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    renderBlock();
    await userEvent.type(agreedField(), "abc");
    await userEvent.click(screen.getByTestId("agreed-save"));
    expect(await screen.findByTestId("agreed-error")).toHaveTextContent("Цена должна быть числом больше нуля.");
    expect(error).not.toHaveBeenCalled();
    await userEvent.type(agreedField(), "1");
    expect(screen.queryByTestId("agreed-error")).not.toBeInTheDocument();
  });

  it("иной отказ — тост, у поля текста нет", async () => {
    handlerState.kpFileDecisionOutcome = "refused";
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    renderBlock();
    await userEvent.type(agreedField(), "10");
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("agreed-error")).not.toBeInTheDocument();
  });
});

describe("комментарий", () => {
  it("метка: шаблон, свой текст, свой текст (пусто)", () => {
    const a = renderBlock();
    expect(screen.getByTestId("comment-tag")).toHaveTextContent(COMMENT_TAG.template);
    a.unmount();
    const b = renderBlock({ comment: { kind: "custom", text: "Свой", template_text: null } });
    expect(screen.getByTestId("comment-tag")).toHaveTextContent(COMMENT_TAG.custom);
    expect(screen.getByTestId("comment-tag")).not.toHaveTextContent(COMMENT_TAG_EMPTY);
    b.unmount();
    renderBlock({ comment: { kind: "custom", text: "", template_text: null } });
    expect(screen.getByTestId("comment-tag")).toHaveTextContent(COMMENT_TAG_EMPTY);
  });

  it("«Сохранить» шлёт PUT с текстом; запроса на каждое нажатие клавиши нет", async () => {
    renderBlock({ comment: { kind: null, text: null, template_text: null } });
    await userEvent.type(commentField(), "Новый текст");
    expect(decisions()).toHaveLength(0);
    await userEvent.click(screen.getByTestId("comment-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].method).toBe("PUT");
    expect(decisions()[0].url).toContain(`${DECISIONS}/comment`);
    expect(decisions()[0].body).toEqual({ text: "Новый текст" });
  });

  it("очистка поля и «Сохранить» — PUT с пустым текстом, а не DELETE", async () => {
    renderBlock();
    await userEvent.clear(commentField());
    await userEvent.click(screen.getByTestId("comment-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].method).toBe("PUT");
    expect(decisions()[0].body).toEqual({ text: "" });
  });

  it("без правки «Сохранить» неактивна", () => {
    renderBlock();
    expect(screen.getByTestId("comment-save")).toBeDisabled();
  });

  it("«к шаблону» у своего текста при существующем шаблоне: подсказка — текст шаблона, DELETE", async () => {
    renderBlock({ comment: { kind: "custom", text: "Свой", template_text: KP_FILE_TEMPLATE_TEXT } });
    const button = screen.getByRole("button", { name: COMMENT_TO_TEMPLATE });
    expect(button).toHaveAttribute("title", KP_FILE_TEMPLATE_TEXT);
    await userEvent.click(button);
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].method).toBe("DELETE");
    expect(decisions()[0].url).toContain(`${DECISIONS}/comment`);
  });

  it("«к шаблону» есть и при template_text = null: подсказка «комментария не будет», DELETE", async () => {
    renderBlock({ comment: { kind: "custom", text: "Свой", template_text: null } });
    const button = screen.getByRole("button", { name: COMMENT_TO_TEMPLATE });
    expect(button).toHaveAttribute("title", COMMENT_NO_TEMPLATE_HINT);
    await userEvent.click(button);
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(decisions()[0].method).toBe("DELETE");
  });

  it("«к шаблону» нет у шаблонного текста и у строки без комментария", () => {
    const a = renderBlock();
    expect(screen.queryByRole("button", { name: COMMENT_TO_TEMPLATE })).not.toBeInTheDocument();
    a.unmount();
    renderBlock({ comment: { kind: null, text: null, template_text: null } });
    expect(screen.queryByRole("button", { name: COMMENT_TO_TEMPLATE })).not.toBeInTheDocument();
  });

  it("отказ comment_too_long: текст сервера у поля, тоста нет", async () => {
    handlerState.kpFileDecisionOutcome = "comment_too_long";
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    renderBlock();
    await userEvent.type(commentField(), "!");
    await userEvent.click(screen.getByTestId("comment-save"));
    expect(await screen.findByTestId("comment-error")).toHaveTextContent("Комментарий длиннее 2000 символов.");
    expect(error).not.toHaveBeenCalled();
  });

  it("иной отказ — тост, у поля текста нет", async () => {
    handlerState.kpFileDecisionOutcome = "refused";
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    renderBlock();
    await userEvent.type(commentField(), "!");
    await userEvent.click(screen.getByTestId("comment-save"));
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("comment-error")).not.toBeInTheDocument();
  });
});

describe("права", () => {
  it("member: значения есть, ни одного textbox и ни одной кнопки", () => {
    renderBlock({
      canEdit: false,
      line: { agreed: agreedFixture({ net: KP_FILE_AGREED_NET }) },
      comment: { kind: "custom", text: "Свой текст строки", template_text: KP_FILE_TEMPLATE_TEXT },
    });
    const block = screen.getByTestId("export-block");
    expect(within(block).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(block).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByTestId("agreed-value")).toHaveTextContent("1 234,57");
    expect(screen.getByTestId("comment-text")).toHaveTextContent("Свой текст строки");
    expect(screen.getByTestId("comment-tag")).toHaveTextContent(COMMENT_TAG.custom);
  });

  it("member без решений: «не договаривались» и «комментария нет» вместо полей", () => {
    renderBlock({ canEdit: false, comment: { kind: null, text: null, template_text: null } });
    expect(screen.getByTestId("agreed-value")).toHaveTextContent(AGREED_PLACEHOLDER);
    expect(screen.getByTestId("comment-text")).toHaveTextContent(COMMENT_PLACEHOLDER);
  });
});

describe("черновик договорной цены: база, сравнение, смена строки (A5.1-A5.3)", () => {
  const body = () => decisions()[0].body;
  // Сохранено 100 нетто (122 в ставке КП 22 %); показ «Единая 20 %» даёт `agreed` 120.
  const saved100 = {
    agreed: agreedFixture({ net: "100", shown: "120" }),
    export_agreed: { net: "100", shown: "122" },
  };

  it("A5.1: набрано при «Единая 20 %» (база shown), «Без НДС», «Своя ставка» — PUT с basis=shown и введённым числом", async () => {
    const view = renderBlock({ vatView: "shown" });
    await userEvent.type(agreedField(), "122");
    view.rerender(blockElement({ vatView: "net" }));
    expect(agreedField()).toHaveValue("122");
    view.rerender(blockElement({ vatView: "shown" }));
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(body()).toEqual({ value: "122", basis: "shown" });
  });

  it("A5.1: набрано при «Без НДС», переключено на «Единая» — PUT с basis=net", async () => {
    const view = renderBlock({ vatView: "net" });
    await userEvent.type(agreedField(), "100");
    view.rerender(blockElement({ vatView: "shown" }));
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(body()).toEqual({ value: "100", basis: "net" });
  });

  it("A5.1: сохранено 100 нетто (122 в ставке КП), «Своя ставка» набрано 100.00, переключено на «Без НДС» — «Сохранить» доступна, PUT basis=shown", async () => {
    const view = renderBlock({ vatView: "shown", line: saved100 });
    expect(agreedField()).toHaveValue("122.00");
    await userEvent.clear(agreedField());
    await userEvent.type(agreedField(), "100.00");
    view.rerender(blockElement({ vatView: "net", line: saved100 }));
    // В «Без НДС» сохранено ровно 100.00, но черновик набран в базе shown: с 122.00 он различается.
    expect(screen.getByTestId("agreed-save")).toBeEnabled();
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    expect(body()).toEqual({ value: "100.00", basis: "shown" });
  });

  it("A5.1: черновик, равный сохранённому в своей базе, не правка — и при другом режиме", async () => {
    const view = renderBlock({ vatView: "shown", line: saved100 });
    await userEvent.type(agreedField(), "0");
    await userEvent.type(agreedField(), "{Backspace}");
    view.rerender(blockElement({ vatView: "net", line: saved100 }));
    expect(screen.getByTestId("agreed-save")).toBeDisabled();
  });

  it("A5.1: подпись поля называет базу черновика, а не текущий режим; без черновика — режим", async () => {
    const view = renderBlock({ vatView: "shown" });
    expect(screen.getByLabelText("Договорились, ₽ за м2 с НДС 22 %")).toBeInTheDocument();
    await userEvent.type(agreedField(), "5");
    view.rerender(blockElement({ vatView: "net" }));
    expect(screen.getByLabelText("Договорились, ₽ за м2 с НДС 22 %")).toBeInTheDocument();
    expect(screen.queryByLabelText("Договорились, ₽ за м2 без НДС")).not.toBeInTheDocument();
  });

  it("A5.1: после записи черновик сбрасывается — подпись и база снова по режиму", async () => {
    const view = renderBlock({ vatView: "shown" });
    await userEvent.type(agreedField(), "122");
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(decisions()).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("agreed-save")).toBeDisabled());
    view.rerender(blockElement({ vatView: "net" }));
    expect(screen.getByLabelText("Договорились, ₽ за м2 без НДС")).toBeInTheDocument();
  });

  it("A5.2: черновик набран, открыта другая строка — поле новой строки без черновика", async () => {
    const view = renderBlock({ vatView: "shown" });
    await userEvent.type(agreedField(), "122");
    view.rerender(blockElement({ vatView: "shown", line: { position_item_id: OUR_PRICE_LINE_ID + 1 } }));
    expect(agreedField()).toHaveValue("");
    expect(screen.getByTestId("agreed-save")).toBeDisabled();
  });

  it("A5.3 (критерий 5б): при «Единая 20 %» блок берёт export_agreed в ставке КП (22 %), а не agreed (20 %)", () => {
    renderBlock({
      vatView: "shown",
      line: {
        agreed: agreedFixture({ net: "1000", shown: "1200" }),
        export_agreed: { net: "1000", shown: "1220" },
      },
    });
    expect(screen.getByTestId("export-ours")).toHaveTextContent("1 220,00");
    expect(screen.getByTestId("export-ours")).not.toHaveTextContent("1 200,00");
    expect(agreedField()).toHaveValue("1220.00");
    expect(screen.getByLabelText("Договорились, ₽ за м2 с НДС 22 %")).toBeInTheDocument();
  });

  it("A5.3: у наблюдателя без правки значение «Договорились» — тоже из export_agreed", () => {
    renderBlock({
      canEdit: false,
      vatView: "shown",
      line: {
        agreed: agreedFixture({ net: "1000", shown: "1200" }),
        export_agreed: { net: "1000", shown: "1220" },
      },
    });
    expect(screen.getByTestId("agreed-value")).toHaveTextContent("1 220,00");
  });
});
