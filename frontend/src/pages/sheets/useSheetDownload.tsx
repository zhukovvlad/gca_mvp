import { useState } from "react";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useDownloadSheet } from "@/services/queries";

export interface DownloadSummary {
  id: number;
  /** Нерешённых вопросов и всего нерешённых замечаний. */
  questions: number;
  open: number;
  /** Известно только на экране проверки. */
  details?: { fixed: number; kept: number; important: number };
}

/**
 * «Скачать» доступно всегда. Остались вопросы — сначала окно с их числом; иначе файл сразу, даже если
 * не разобраны опечатки и статьи.
 */
export function useSheetDownload() {
  const download = useDownloadSheet();
  const [asked, setAsked] = useState<DownloadSummary | null>(null);

  const request = (summary: DownloadSummary) => {
    if (summary.questions > 0) setAsked(summary);
    else download.mutate({ id: summary.id, what: "file" });
  };

  const dialog = (
    <Dialog open={asked !== null} onOpenChange={(open) => !open && setAsked(null)}>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        <DialogTitle>Скачать ведомость</DialogTitle>
        {asked && (
          <>
            <p className="font-semibold text-warning-text">Остались вопросы без решения: {asked.questions}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3.5 gap-y-1.5">
              {asked.details && (
                <>
                  <dt className="text-right font-semibold">{asked.details.fixed}</dt>
                  <dd>исправлено, войдёт в файл</dd>
                  <dt className="text-right font-semibold">{asked.details.kept}</dt>
                  <dd>оставили как есть</dd>
                </>
              )}
              <dt className="text-right font-semibold">{asked.open}</dt>
              <dd>
                не разобрано, эти строки не изменятся
                {!!asked.details?.important && (
                  <span className="block text-sm text-warning-text">из них важных вопросов: {asked.details.important}</span>
                )}
              </dd>
            </dl>
            <DialogDescription>
              Строки, формулы и оформление останутся как в исходном файле. Список правок скачивается отдельно,
              чтобы не ушёл участникам.
            </DialogDescription>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setAsked(null)}>Вернуться</Button>
              <Button
                onClick={() => {
                  download.mutate({ id: asked.id, what: "file" });
                  setAsked(null);
                }}
              >
                <Download /> Скачать
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );

  return { request, dialog, download };
}
