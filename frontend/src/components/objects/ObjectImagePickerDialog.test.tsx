import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ObjectImagePickerDialog } from "./ObjectImagePickerDialog";
import { sampleObjectImages } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";

const RULES =
  "JPG, PNG или WebP, до 15 МБ, не меньше 600 × 300 px. Картинка уменьшится и пересохранится автоматически.";

function renderPicker(props: { selectedId?: number | null; onPick?: (img: unknown) => void } = {}) {
  const onOpenChange = vi.fn();
  const onPick = props.onPick ?? vi.fn();
  renderWithProviders(
    <ObjectImagePickerDialog
      open
      onOpenChange={onOpenChange}
      selectedId={props.selectedId ?? null}
      onPick={onPick as never}
    />
  );
  return { onOpenChange, onPick };
}

function fileInput(): HTMLInputElement {
  return document.querySelector('input[type="file"]') as HTMLInputElement;
}

describe("Окно библиотеки картинок (спека «Объект первым» §4.5)", () => {
  it("показывает картинки библиотеки с числом объектов", async () => {
    renderPicker();
    await waitForDialogFocus();

    const north = await screen.findByRole("button", { name: /Северный парк/ });
    expect(within(north).getByText("у 1 объекта")).toBeInTheDocument();
    const tower = screen.getByRole("button", { name: /Башня на набережной/ });
    expect(within(tower).getByText("не используется")).toBeInTheDocument();
    // Превью — адрес файла, а не данные: `<img>` идёт мимо axios.
    expect(north.querySelector("img")).toHaveAttribute("src", "/api/v1/object-images/31/preview");
  });

  it("ищет по названию, клиентским поиском", async () => {
    const user = userEvent.setup();
    renderPicker();
    await waitForDialogFocus();
    await screen.findByRole("button", { name: /Северный парк/ });

    await user.type(screen.getByPlaceholderText("Название картинки"), "башня");

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Северный парк/ })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Башня на набережной/ })).toBeInTheDocument();
  });

  it("выбранная ранее картинка помечена, «Выбрать» отдаёт её форме", async () => {
    const user = userEvent.setup();
    const { onPick, onOpenChange } = renderPicker({ selectedId: 31 });
    await waitForDialogFocus();

    const north = await screen.findByRole("button", { name: /Северный парк/ });
    expect(north).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Башня на набережной/ })).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    await user.click(screen.getByRole("button", { name: /Башня на набережной/ }));
    await user.click(screen.getByRole("button", { name: "Выбрать" }));

    expect(onPick).toHaveBeenCalledWith({
      id: 32,
      title: "Башня на набережной — общий вид",
      width: 1200,
      height: 800,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("без выбора «Выбрать» недоступна", async () => {
    renderPicker();
    await waitForDialogFocus();
    await screen.findByRole("button", { name: /Северный парк/ });
    expect(screen.getByRole("button", { name: "Выбрать" })).toBeDisabled();
  });

  it("загрузка: новая картинка попадает в сетку и выбрана", async () => {
    const user = userEvent.setup();
    const { onPick } = renderPicker();
    await waitForDialogFocus();
    await screen.findByRole("button", { name: /Северный парк/ });

    await user.upload(
      fileInput(),
      new File(["x"], "Новый фасад.png", { type: "image/png" })
    );

    // Сервер вернул 201; карточка появилась после перечитывания списка библиотеки.
    // MSW называет загруженную картинку «Картинка»: имя файла под jsdom до него не доходит.
    const added = await screen.findByRole("button", { name: /^Картинка/ });
    expect(added).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Такая картинка уже есть в библиотеке")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Выбрать" }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 33, title: "Картинка" }));
  });

  it("повтор: выбрана существующая, сказано, что такая уже есть", async () => {
    server.use(
      http.post("/api/v1/object-images", () =>
        HttpResponse.json({ image: sampleObjectImages[1], existing: true }, { status: 200 })
      )
    );
    const user = userEvent.setup();
    renderPicker();
    await waitForDialogFocus();
    await screen.findByRole("button", { name: /Северный парк/ });

    await user.upload(fileInput(), new File(["x"], "копия.png", { type: "image/png" }));

    expect(await screen.findByText("Такая картинка уже есть в библиотеке")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Башня на набережной/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    // Новой карточки нет: список остался из двух записей.
    expect(screen.getAllByRole("button", { name: /у \d+ объект|не используется/ })).toHaveLength(2);
  });

  it("отказ сервера печатается над сеткой текстом сервера", async () => {
    server.use(
      http.post("/api/v1/object-images", () =>
        HttpResponse.json(
          {
            detail: {
              code: "image_not_supported",
              message: "Это не картинка JPG, PNG или WebP.",
            },
          },
          { status: 415 }
        )
      )
    );
    const user = userEvent.setup();
    renderPicker();
    await waitForDialogFocus();
    await screen.findByRole("button", { name: /Северный парк/ });

    await user.upload(fileInput(), new File(["x"], "План БТИ.png", { type: "image/png" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Это не картинка JPG, PNG или WebP.");
    expect(alert).toHaveTextContent("План БТИ.png");
    // Выбор не изменился: загрузка не удалась.
    expect(screen.getByRole("button", { name: "Выбрать" })).toBeDisabled();
  });

  it("файл не того формата отсекается до отправки и тоже называется", async () => {
    let posts = 0;
    server.use(
      http.post("/api/v1/object-images", () => {
        posts += 1;
        return HttpResponse.json({}, { status: 500 });
      })
    );
    // `applyAccept: false` — иначе user-event сам не передаст файл не того типа, и
    // ветка отказа Dropzone (`onReject`) осталась бы недостижимой для теста.
    const user = userEvent.setup({ applyAccept: false });
    renderPicker();
    await waitForDialogFocus();
    await screen.findByRole("button", { name: /Северный парк/ });

    await user.upload(fileInput(), new File(["x"], "План БТИ.pdf", { type: "application/pdf" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("План БТИ.pdf");
    expect(alert).toHaveTextContent("Это не картинка JPG, PNG или WebP.");
    expect(posts).toBe(0);
  });

  it("подсказка зоны загрузки — правила из спеки", async () => {
    renderPicker();
    await waitForDialogFocus();
    expect(await screen.findByText(RULES)).toBeInTheDocument();
  });

  it("у member зоны загрузки нет: загрузка — право admin", async () => {
    renderWithProviders(
      <ObjectImagePickerDialog open onOpenChange={() => {}} selectedId={null} onPick={() => {}} />,
      { initialUser: { id: 2, email: "member@example.com", role: "member" } }
    );
    await screen.findByRole("button", { name: /Северный парк/ });
    expect(fileInput()).toBeNull();
    expect(screen.queryByText(RULES)).not.toBeInTheDocument();
  });
});
