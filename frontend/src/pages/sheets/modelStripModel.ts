/** Что показывает полоса модели и когда экран переспрашивает сервер (спека проверки ведомости §4.4). */
import type { SheetModelState } from "@/types/sheets";

import { NO_CUSTOMER_NAMES, partsText, waitVerb } from "./sheetCopy";

export type StripAction = "send" | "review" | "retry";

export interface StripLine {
  title: string;
  hint: string | null;
  action: StripAction | null;
  disabledReason: string | null;
}

/** «после 09:40», а если не сегодня — с «завтра» или датой. */
function freesAt(iso: string | null): string {
  if (!iso) return "когда освободятся деньги";
  const at = new Date(iso);
  const time = at.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (at.toDateString() === new Date().toDateString()) return `после ${time}`;
  if (at.toDateString() === tomorrow.toDateString()) return `после ${time} завтра`;
  return `после ${time} ${at.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })}`;
}

/** Заголовок — первая строка; остальные состояния идут под ним. Пусто — полосы нет. */
export function stripLines(state: SheetModelState): StripLine[] {
  const line = (title: string, hint: string | null, action: StripAction | null = null): StripLine => ({
    title,
    hint,
    action,
    disabledReason:
      action !== "retry"
        ? null
        : state.customer_names_missing
          ? NO_CUSTOMER_NAMES
          : state.failed_hashes.length === 0
            ? "Повторять нечего."
            : null,
  });

  if (state.never_sent) {
    return [
      line(
        "Модель ведомость ещё не проверяла",
        "Она находит опечатки и ошибки, видные только по смыслу. Замечания программы уже ниже.",
        "send"
      ),
    ];
  }

  const total = state.total ?? 0;
  const ready = `готово ${state.done} из ${total}`;
  const confirm = state.needs_confirm ?? 0;
  const lines: StripLine[] = [];

  if (state.running + state.queued > 0) {
    const working = (state.worker_on && !state.customer_names_missing) || state.running > 0;
    lines.push(
      line(
        `${working ? "Модель проверяет" : "Ждёт запуска"}: ${ready}`,
        working
          ? "Новые замечания появляются в списке сами, страницу можно закрыть."
          : state.customer_names_missing
            ? NO_CUSTOMER_NAMES
            : "Подтверждённые части ждут, пока на них ответят. Страницу можно закрыть."
      )
    );
  }
  if (state.waiting_budget > 0) {
    const n = state.waiting_budget;
    lines.push(
      line(
        lines.length === 0 ? `Ждёт денег: ${ready}` : `${partsText(n)} ${waitVerb(n)} денег`,
        `Суточный предел на модель исчерпан. Осталось ${partsText(n)}, уйдут сами ${freesAt(state.budget_frees_at)}.`
      )
    );
  }
  if (confirm > 0) {
    lines.push(
      line(
        lines.length === 0
          ? `Текст изменился: ${confirm} из ${total} ${waitVerb(confirm)} подтверждения`
          : `${partsText(confirm)} ${waitVerb(confirm)} подтверждения`,
        "Изменившийся текст уйдёт модели только после вашего подтверждения.",
        "review"
      )
    );
  }
  if (state.failed > 0) {
    const n = state.failed;
    lines.push(
      line(
        lines.length === 0
          ? `Не удалось проверить: ${n} из ${total}`
          : `${partsText(n)} ${n % 10 === 1 && n % 100 !== 11 ? "не удалась" : "не удались"}`,
        "Повтор отправит тот же текст, подтверждать его заново не нужно.",
        "retry"
      )
    );
  }
  return lines;
}

/** Раз в 3 с, пока идут или ждут очереди; раз в 60 с, пока ждут денег. При выключенном потоке опроса нет. */
export function pollInterval(state: SheetModelState): number | false {
  if (!state.worker_on || state.customer_names_missing) return false;
  if (state.running + state.queued > 0) return 3000;
  return state.waiting_budget > 0 ? 60_000 : false;
}
