import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { useDecideSheet, useSheet, useUndoSheet } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { FindingKind, SheetCheck, SheetFindingGroup } from "@/types/sheets";

import { FindingPanel } from "./FindingPanel";
import { FindingsList, type FindingActions } from "./FindingsList";
import { FindingsSummary } from "./FindingsSummary";
import { ModelStrip } from "./ModelStrip";
import { OutgoingDialog } from "./OutgoingDialog";
import { SheetHeader, SheetPlaceholder } from "./SheetHeader";
import { editableOpenRows, listBlocks, nextOpen, isOpen, openRows, visibleFindings, type FindingsFilter } from "./findingsModel";
import { useReplaceFile } from "./useReplaceFile";

const KINDS: readonly string[] = ["question", "typo", "article"];

function Check({ sheet, fetching, replace }: { sheet: SheetCheck; fetching: boolean; replace: ReturnType<typeof useReplaceFile> }) {
  const [params, setParams] = useSearchParams();
  const decide = useDecideSheet(sheet.id);
  const undo = useUndoSheet(sheet.id);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const strip = useRef<HTMLElement>(null);

  const rawKind = params.get("kind");
  const filter = useMemo<FindingsFilter>(
    () => ({ kind: rawKind && KINDS.includes(rawKind) ? (rawKind as FindingKind) : null, section: params.get("section") }),
    [rawKind, params]
  );
  const visible = useMemo(() => visibleFindings(sheet.groups, filter), [sheet.groups, filter]);
  const blocks = useMemo(() => listBlocks(visible, filter, sheet.sections), [visible, filter, sheet.sections]);
  // Замечания приходят и с опросом: без выбора в адресе открытое в панели не переключается само.
  const [shown, setShown] = useState<string | null>(null);
  const current =
    visible.find((g) => g.id === params.get("f")) ??
    visible.find((g) => g.id === shown) ??
    visible.find(isOpen) ??
    visible[0];
  if (current && current.id !== shown) setShown(current.id);
  const busy = decide.isPending || undo.isPending;

  const patch = (changes: Record<string, string | null>) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true }
    );

  /** Куда перенести фокус после отрисовки: строка списка или поле ответа. */
  const pending = useRef<{ id: string; to: "line" | "input" } | null>(null);
  const answerInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const want = pending.current;
    if (!want || want.id !== current?.id) return;
    pending.current = null;
    if (want.to === "input") {
      answerInput.current?.focus();
      return;
    }
    const line = document.querySelector<HTMLElement>(`[data-finding="${CSS.escape(want.id)}"]`);
    line?.scrollIntoView({ block: "nearest" });
    line?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  });

  /** Ответ пришёл: решали открытое замечание — переходим к следующему нерешённому. */
  const settled = (group: SheetFindingGroup) => (fresh: SheetCheck) => {
    setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([key]) => key !== group.id)));
    if (group.id !== current?.id) return;
    const next = nextOpen(visibleFindings(fresh.groups, filter), group.id) ?? group.id;
    pending.current = { id: next, to: "line" };
    patch({ f: next });
  };

  const write = (group: SheetFindingGroup, action: "accept" | "keep" | "answer", value?: string) => {
    if (busy) return;
    const rows = action === "keep" ? openRows(group) : editableOpenRows(group);
    if (rows.length === 0) return;
    decide.mutate(
      { items: rows.map((r) => r.key), action, ...(value === undefined ? {} : { value }), revision: sheet.revision },
      { onSuccess: settled(group) }
    );
  };
  const revert = (group: SheetFindingGroup) => {
    if (busy) return;
    undo.mutate({ items: group.rows.filter((r) => r.decision).map((r) => r.key), revision: sheet.revision });
  };

  // Список перерисовывать на каждую набранную букву незачем: действия ходят через ссылку.
  const latest = useRef({ write, revert, patch });
  useEffect(() => {
    latest.current = { write, revert, patch };
  });
  const actions = useMemo<FindingActions>(
    () => ({
      select: (id) => latest.current.patch({ f: id }),
      answer: (id) => {
        pending.current = { id, to: "input" };
        latest.current.patch({ f: id });
      },
      accept: (group) => latest.current.write(group, "accept"),
      keep: (group) => latest.current.write(group, "keep"),
      undo: (group) => latest.current.revert(group),
    }),
    []
  );

  const bulkGroups =
    filter.kind === "typo" || filter.kind === "article"
      ? visible.filter((g) => g.replacement !== null && editableOpenRows(g).length > 0)
      : [];
  const bulk =
    bulkGroups.length === 0
      ? null
      : {
          count: bulkGroups.length,
          accept: () => {
            if (busy) return;
            decide.mutate({
              items: bulkGroups.flatMap((g) => editableOpenRows(g).map((r) => r.key)),
              action: "accept",
              revision: sheet.revision,
            });
          },
        };

  const step = (by: 1 | -1) => {
    const next = visible[visible.indexOf(current!) + by];
    if (!next) return;
    pending.current = { id: next.id, to: "line" };
    patch({ f: next.id });
  };

  return (
    <div className="container-wide pt-3.5 pb-12">
      <SheetHeader sheet={sheet} replace={replace} />
      <ModelStrip ref={strip} sheet={sheet} onOpen={() => setSending(true)} />

      <RecalcOverlay active={busy || replace.pending || fetching} label="Пересчитываем замечания…">
        <FindingsSummary
          sheet={sheet}
          filter={filter}
          onKind={(kind) => patch({ kind: kind === filter.kind ? null : kind })}
          onSection={(section) => patch({ section: section === filter.section ? null : section })}
          bulk={bulk}
        />
        <div className="mt-4 grid items-start gap-4 min-[1101px]:grid-cols-[minmax(0,1fr)_400px] min-[1341px]:grid-cols-[minmax(0,1fr)_minmax(420px,520px)]">
          <FindingsList
            blocks={blocks}
            currentId={current?.id ?? null}
            showKind={filter.kind === null}
            actions={actions}
            onReset={() => patch({ kind: null, section: null })}
          />
          {current && (
            <FindingPanel
              key={current.id}
              group={current}
              draft={drafts[current.id] ?? ""}
              onDraft={(value) => setDrafts((d) => ({ ...d, [current.id]: value }))}
              onAccept={() => write(current, "accept")}
              onKeep={() => write(current, "keep")}
              onFix={(value) => write(current, "answer", value)}
              onUndo={() => revert(current)}
              position={{ index: visible.indexOf(current), total: visible.length }}
              onStep={step}
              inputRef={answerInput}
            />
          )}
        </div>
      </RecalcOverlay>

      <OutgoingDialog sheet={sheet} open={sending} onClose={() => setSending(false)} sentFocus={strip} />
    </div>
  );
}

/** Экран проверки ведомости (спека §7). Вид, раздел и открытое замечание — в адресе. */
export default function SheetCheckPage() {
  const id = Number(useParams().sheetId);
  const query = useSheet(id);
  const replace = useReplaceFile(query.data, id);
  // Серый слой — только пока перечитывается устаревшее: фоновый опрос экран не гасит.
  const stale = useQueryClient().getQueryState(qk.sheets.one(id))?.isInvalidated ?? false;

  if (query.data) {
    // `key`: набранные ответы одной ведомости не переезжают в другую.
    return <Check key={id} sheet={query.data} fetching={query.isFetching && stale} replace={replace} />;
  }
  return <SheetPlaceholder id={id} pending={query.isPending} error={query.error} />;
}
