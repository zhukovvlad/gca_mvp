import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Download, Trash2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDeleteSheet } from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { SheetListItem } from "@/types/sheets";

import { SheetTargetDialog } from "./SheetTargetDialog";
import { useSheetDownload } from "./useSheetDownload";
import { estimateText, findingsWord, formatArea, formatStamp, missingIndexText, questionsWord } from "./sheetCopy";

const SUB = "block text-sm font-normal text-fg-secondary";

/** «Осталось разобрать»: вопросы вперёд — они влияют на цену. */
function Remaining({ counts }: { counts: SheetListItem["counts"] }) {
  const { questions, open, total } = counts;
  const rest = open - questions;
  if (questions > 0) {
    return (
      <>
        <span className="font-semibold">{questions} {questionsWord(questions)}</span>
        {rest > 0 && <span className={SUB}>и ещё {rest} {findingsWord(rest)}</span>}
      </>
    );
  }
  if (open > 0) {
    return (
      <>
        {open} {findingsWord(open)}
        <span className={SUB}>вопросов нет</span>
      </>
    );
  }
  return (
    <>
      <span className="inline-flex items-center gap-1.5 text-delta-down">
        <Check className="size-4" aria-hidden /> Всё разобрано
      </span>
      {total > 0 && <span className={SUB}>было {total}</span>}
    </>
  );
}

function Estimate({ sheet, onArea }: { sheet: SheetListItem; onArea: () => void }) {
  const text = estimateText(sheet.estimate);
  if (text) {
    return (
      <>
        <span className="whitespace-nowrap">{text.range}</span>
        <span className={SUB}>{text.note}</span>
      </>
    );
  }
  if (sheet.estimate.reason === "no_area") {
    return (
      <Button variant="link" className="h-auto p-0 text-fg underline" onClick={onArea}>
        Указать площадь
      </Button>
    );
  }
  const { reason, missing_index_years: years } = sheet.estimate;
  return (
    <span className="text-fg-secondary">
      {reason ? "нет расчёта" : years.length > 0 ? missingIndexText(years) : "мало договоров"}
    </span>
  );
}

/** На узком экране строка таблицы становится карточкой, а подписи граф — частью ячейки. */
const CELL = "px-4 py-3 align-top whitespace-normal max-[700px]:block max-[700px]:px-0 max-[700px]:py-0.5";
const NARROW_LABEL = "text-sm text-fg-secondary min-[701px]:hidden";

export function SheetsTable({ sheets, showObject = true }: { sheets: SheetListItem[]; showObject?: boolean }) {
  const remove = useDeleteSheet();
  const { request, dialog } = useSheetDownload();
  const [doomed, setDoomed] = useState<SheetListItem | null>(null);
  const [aiming, setAiming] = useState<SheetListItem | null>(null);

  return (
    <>
      <RecalcOverlay active={remove.isPending} label="Удаляем ведомость…">
        <div className="rounded-lg border border-border-subtle bg-surface">
          <Table className="max-[700px]:block">
            <TableHeader className="max-[700px]:hidden">
              <TableRow>
                <TableHead className="px-4">Ведомость</TableHead>
                <TableHead className="px-4">Осталось разобрать</TableHead>
                <TableHead className="px-4">Ориентир стоимости</TableHead>
                <TableHead className="px-4">Загружена</TableHead>
                <TableHead className="px-4"><span className="sr-only">Действия</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="max-[700px]:block">
              {sheets.map((sheet) => (
                <TableRow key={sheet.id} className="max-[700px]:block max-[700px]:px-4 max-[700px]:py-3">
                  <TableCell className={`${CELL} min-w-56 [overflow-wrap:anywhere] max-[700px]:min-w-0`}>
                    <Link to={`/sheets/${sheet.id}`} className="font-semibold focus-ring hover:underline">
                      {sheet.filename}
                    </Link>
                    {showObject && (
                      <span className={SUB}>
                        {sheet.object?.title ?? (sheet.area ? formatArea(sheet.area) : "без объекта")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className={CELL}>
                    <span className={NARROW_LABEL}>Осталось разобрать: </span>
                    <Remaining counts={sheet.counts} />
                  </TableCell>
                  <TableCell className={CELL}>
                    <span className={NARROW_LABEL}>Ориентир стоимости: </span>
                    <Estimate sheet={sheet} onArea={() => setAiming(sheet)} />
                  </TableCell>
                  <TableCell className={CELL}>
                    <span className={NARROW_LABEL}>Загружена: </span>
                    <span className="whitespace-nowrap">{formatStamp(sheet.uploaded_at)}</span>
                    <span className={SUB}>{sheet.uploaded_by.email}</span>
                  </TableCell>
                  <TableCell className={CELL}>
                    <div className="flex items-center justify-end gap-1.5 max-[700px]:justify-start max-[700px]:pt-1.5">
                      <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Скачать: ${sheet.filename}`}
                        title="Скачать"
                        onClick={() =>
                          request({ id: sheet.id, questions: sheet.counts.questions, open: sheet.counts.open })
                        }
                      >
                        <Download />
                      </Button>
                      {sheet.can_delete ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Удалить: ${sheet.filename}`}
                          title="Удалить"
                          onClick={() => setDoomed(sheet)}
                        >
                          <Trash2 />
                        </Button>
                      ) : (
                        <span className="size-8 max-[700px]:hidden" aria-hidden />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </RecalcOverlay>

      <AlertDialog open={doomed !== null} onOpenChange={(open) => !open && setDoomed(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить ведомость?</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              «{doomed?.filename}» и все решения по ней будут удалены без возможности вернуть.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => {
                if (doomed) remove.mutate(doomed.id);
                setDoomed(null);
              }}
            >
              Удалить
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SheetTargetDialog sheet={aiming} onClose={() => setAiming(null)} />
      {dialog}
    </>
  );
}
