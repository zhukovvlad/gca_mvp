import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** Вкладка «Семьи» открывается на активных; фикстурные черновики показывает только этот выбор. */
export async function showDrafts() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("combobox", { name: "Статус" }));
  await user.click(await screen.findByRole("option", { name: "черновик" }));
}
