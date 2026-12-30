/** Что из ответа окна отправки показывать и что отправлять. */
import type { SheetOutgoing, SheetOutgoingPart } from "@/types/sheets";

import type { TextRowData } from "./OutgoingText";

/** Строка запроса «№|раздел N или работа|название|единица|количество|комментарий» — для показа. */
export function fromLine(line: string, row_no: number): TextRowData {
  const [, kind = "", title = "", unit = "", quantity = "", comment = ""] = line.split("|");
  const section = kind.startsWith("раздел");
  return { row_no, section, number: section ? kind.slice("раздел ".length) : "", title, unit, quantity, comment };
}

const unsent = (part: SheetOutgoingPart) => part.state === "new" || part.state === "outdated";

export function outgoingView(data: SheetOutgoing, showAll: boolean) {
  const pending = data.parts.filter(unsent);
  /** Подтверждают не в первый раз: часть уже отправлялась. */
  const repeat = pending.length > 0 && pending.length < data.parts.length;
  const parts = repeat && !showAll ? pending : data.parts;
  const sendable = pending.filter((p) => !p.blocked);
  const hashes = [...new Set(sendable.map((p) => p.request_hash))];

  const rows = new Map<number, TextRowData>(
    data.rows.map((r) => [
      r.row_no,
      {
        row_no: r.row_no,
        section: r.kind === "section",
        number: r.number ?? "",
        title: r.title,
        unit: r.unit ?? "",
        quantity: r.quantity ?? "",
        comment: r.comment ?? "",
      },
    ])
  );
  const sent = parts.map((part) => ({
    part,
    rows: part.row_nos.map((no, i) => fromLine(part.lines[i] ?? "", no)),
  }));
  for (const block of sent) for (const row of block.rows) rows.set(row.row_no, row);

  const shown = new Set(parts.flatMap((p) => p.row_nos));
  const unfamiliar = data.unfamiliar
    .map((u) => ({ word: u.word, rows: u.rows.filter((no) => shown.has(no)) }))
    .filter((u) => u.rows.length > 0);

  return {
    repeat,
    sent,
    rows,
    unfamiliar,
    hashes,
    sendRows: sendable.reduce((n, p) => n + p.lines.length, 0),
    sendParts: sendable.length,
    textRows: sent.reduce((n, b) => n + b.rows.length, 0),
    blocked: data.parts.map((part, index) => ({ part, number: index + 1 })).filter((p) => p.part.blocked),
  };
}
