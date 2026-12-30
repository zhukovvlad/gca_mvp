import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Download, ListChecks, Upload } from "lucide-react";

import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { apiErrorStatus, useDecideSheet, useReplaceSheet, useSheet, useUndoSheet } from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { FindingKind, SheetCheck, SheetFindingGroup, SheetReplaceReport } from "@/types/sheets";

import { FindingPanel } from "./FindingPanel";
import { FindingsList, type FindingActions } from "./FindingsList";
import { FindingsSummary } from "./FindingsSummary";
import { SheetNameChoice } from "./SheetNameChoice";
import { SheetTargetDialog } from "./SheetTargetDialog";
import { XLSX_ACCEPT } from "./targetValue";
import { editableOpenRows, isOpen, listBlocks, nextOpen, openRows, visibleFindings, type FindingsFilter } from "./findingsModel";
import { formatArea, sectionsText, sheetChoices, uploadErrorText, workRowsText } from "./sheetCopy";
import { useSheetDownload } from "./useSheetDownload";

const KINDS: readonly string[] = ["question", "typo", "article"];

/** Замена файла: выбор, при нескольких листах — вопрос, затем сколько решений перешло. */
function useReplaceFile(sheet: SheetCheck | undefined, id: number) {
  const replace = useReplaceSheet(id);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [choices, setChoices] = useState<string[] | null>(null);
  const [sheetName, setSheetName] = useState<string | null>(null);
  const [report, setReport] = useState<SheetReplaceReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = (chosen: File, name?: string) => {
    if (!sheet) return;
    setError(null);
    setReport(null);
    setChoices(null);
    replace.mutate(
      { file: chosen, revision: sheet.revision, sheetName: name },
      {
        onSuccess: setReport,
        onError: (e) => {
          const sheets = sheetChoices(e);
          if (sheets) {
            setChoices(sheets);
            setSheetName(sheets[0]);
          } else {
            setError(uploadErrorText(e));
          }
        },
      }
    );
  };

  const controls = (
    <>
      <input
        ref={input}
        type="file"
        accept={XLSX_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          // Тот же файл должен выбираться повторно.
          e.target.value = "";
          if (!chosen) return;
          setFile(chosen);
          send(chosen);
        }}
      />
      <Button variant="outline" onClick={() => input.current?.click()}>
        <Upload /> Другой файл
      </Button>
      <Dialog open={choices !== null} onOpenChange={(open) => !open && setChoices(null)}>
        <DialogContent showCloseButton={false}>
          <DialogTitle className="break-words">{file?.name}</DialogTitle>
          {choices && <SheetNameChoice sheets={choices} value={sheetName} onChange={setSheetName} />}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setChoices(null)}>Отмена</Button>
            <Button onClick={() => file && send(file, sheetName ?? undefined)}>Проверить</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );

  return { controls, report, error, pending: replace.isPending };
}

function Check({ sheet, fetching, replace }: { sheet: SheetCheck; fetching: boolean; replace: ReturnType<typeof useReplaceFile> }) {
  const [params, setParams] = useSearchParams();
  const decide = useDecideSheet(sheet.id);
  const undo = useUndoSheet(sheet.id);
  const download = useSheetDownload();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [aiming, setAiming] = useState(false);

  const rawKind = params.get("kind");
  const filter = useMemo<FindingsFilter>(
    () => ({ kind: rawKind && KINDS.includes(rawKind) ? (rawKind as FindingKind) : null, section: params.get("section") }),
    [rawKind, params]
  );
  const visible = useMemo(() => visibleFindings(sheet.groups, filter), [sheet.groups, filter]);
  const blocks = useMemo(() => listBlocks(visible, filter, sheet.sections), [visible, filter, sheet.sections]);
  const current = visible.find((g) => g.id === params.get("f")) ?? visible.find(isOpen) ?? visible[0];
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

  const askDownload = () => {
    const done = sheet.groups.filter((g) => !isOpen(g));
    const kept = done.filter((g) => g.rows.every((r) => r.decision?.action === "keep")).length;
    download.request({
      id: sheet.id,
      questions: sheet.counts.questions,
      open: sheet.counts.open,
      details: {
        fixed: done.length - kept,
        kept,
        important: sheet.groups.filter((g) => g.important && isOpen(g)).length,
      },
    });
  };

  const target = sheet.object?.title ?? (sheet.area ? formatArea(sheet.area) : null);

  return (
    <div className="container-wide pt-3.5 pb-12">
      <Breadcrumbs items={[{ label: "Ведомости", to: "/sheets" }, { label: sheet.filename }]} />
      <div className="mt-1.5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4">
        <div className="grid min-w-0 flex-[1_1_420px] gap-0.5">
          <h1 className="text-3xl font-semibold">Проверка ведомости</h1>
          <p className="max-w-[80ch] text-md [overflow-wrap:anywhere]">{sheet.filename}</p>
          <p className="text-sm text-fg-secondary [overflow-wrap:anywhere]">
            {workRowsText(sheet.work_rows)}, {sectionsText(sheet.sections.length)}
            {target && ` · ${target}`}
            {" · "}
            <Button variant="link" className="h-auto p-0 text-sm font-normal text-fg underline" onClick={() => setAiming(true)}>
              {target ? "Изменить объект или площадь" : "Указать объект или площадь"}
            </Button>
          </p>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          {replace.controls}
          <Button variant="outline" onClick={() => download.download.mutate({ id: sheet.id, what: "changes" })}>
            <ListChecks /> Список правок
          </Button>
          <Button onClick={askDownload}>
            <Download /> Скачать ведомость
          </Button>
        </div>
      </div>

      {/* Задача 7: здесь переключатель «Замечания | Ориентир стоимости», под ним — полоса модели. */}

      {sheet.looks_like_offer && (
        <Alert className="mb-3.5">
          <AlertDescription className="text-warning-text">
            Файл похож на КП: в нём есть цены. Проверьте, что это ведомость без цен участников.
          </AlertDescription>
        </Alert>
      )}
      {replace.error && (
        <Alert variant="destructive" className="mb-3.5">
          <AlertDescription>{replace.error}</AlertDescription>
        </Alert>
      )}
      {replace.report && (
        <Alert className="mb-3.5">
          <AlertDescription>
            Файл заменён. Перешло решений: {replace.report.kept}, принять заново: {replace.report.dropped}.
          </AlertDescription>
        </Alert>
      )}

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

      <SheetTargetDialog sheet={aiming ? sheet : null} onClose={() => setAiming(false)} />
      {download.dialog}
    </div>
  );
}

/** Экран проверки ведомости (спека §7). Вид, раздел и открытое замечание — в адресе. */
export default function SheetCheckPage() {
  const id = Number(useParams().sheetId);
  const query = useSheet(id);
  const replace = useReplaceFile(query.data, id);

  if (query.data) {
    // `key`: набранные ответы одной ведомости не переезжают в другую.
    return <Check key={id} sheet={query.data} fetching={query.isFetching} replace={replace} />;
  }
  const missing = !Number.isInteger(id) || apiErrorStatus(query.error) === 404;
  if (!missing && query.isPending) {
    return (
      <div className="container-wide py-8">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="mt-4 h-40" />
        <Skeleton className="mt-4 h-96" />
      </div>
    );
  }
  return (
    <div className="container-wide py-8">
      <Breadcrumbs items={[{ label: "Ведомости", to: "/sheets" }, { label: "Проверка" }]} />
      <EmptyState
        className="mt-4"
        title={missing ? "Ведомость не найдена" : "Ошибка загрузки"}
        description={missing ? "Возможно, её удалили." : "Не удалось получить ведомость."}
      />
    </div>
  );
}
