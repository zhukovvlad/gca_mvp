import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Download, ListChecks } from "lucide-react";

import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { apiErrorStatus } from "@/services/queries";
import type { SheetCheck } from "@/types/sheets";

import { SheetTargetDialog } from "./SheetTargetDialog";
import { isOpen } from "./findingsModel";
import { formatArea, sectionsText, workRowsText } from "./sheetCopy";
import type { useReplaceFile } from "./useReplaceFile";
import { useSheetDownload } from "./useSheetDownload";

/** «Замечания | Ориентир стоимости»: адресные параметры едут с переходом. */
function ViewSwitch({ id }: { id: number }) {
  const { pathname, search } = useLocation();
  const estimate = pathname.endsWith("/estimate");
  const item = (label: string, to: string, current: boolean) => (
    <Link
      to={`${to}${search}`}
      replace
      aria-current={current ? "page" : undefined}
      className={cn(buttonVariants({ variant: current ? "default" : "outline" }), "rounded-none first:rounded-l-lg last:rounded-r-lg")}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Раздел экрана" className="mb-3.5 flex">
      {item("Замечания", `/sheets/${id}`, !estimate)}
      {item("Ориентир стоимости", `/sheets/${id}/estimate`, estimate)}
    </nav>
  );
}

/** Шапка ведомости: общая для замечаний и ориентира. */
export function SheetHeader({
  sheet,
  replace,
}: {
  sheet: SheetCheck;
  replace: ReturnType<typeof useReplaceFile>;
}) {
  const download = useSheetDownload();
  const [aiming, setAiming] = useState(false);
  const target = sheet.object?.title ?? (sheet.area ? formatArea(sheet.area) : null);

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

  return (
    <>
      <Breadcrumbs items={[{ label: "Ведомости", to: "/sheets" }, { label: sheet.filename }]} />
      <div className="mt-1.5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-4">
        <div className="grid min-w-0 flex-[1_1_420px] gap-0.5">
          <h1 className="text-3xl font-semibold text-fg">Проверка ведомости</h1>
          <p className="max-w-[80ch] text-md [overflow-wrap:anywhere]">{sheet.filename}</p>
          <p className="text-sm text-fg-secondary [overflow-wrap:anywhere]">
            {workRowsText(sheet.work_rows)}, {sectionsText(sheet.sections.length)}
            {target && ` · ${target}`}
            {" · "}
            <Button
              variant="link"
              className="h-auto p-0 text-sm font-normal text-fg underline"
              onClick={() => setAiming(true)}
            >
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

      <ViewSwitch id={sheet.id} />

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

      <SheetTargetDialog sheet={aiming ? sheet : null} onClose={() => setAiming(false)} />
      {download.dialog}
    </>
  );
}

/** Ведомость ещё читается, не нашлась или не прочиталась. */
export function SheetPlaceholder({ id, pending, error }: { id: number; pending: boolean; error: unknown }) {
  const missing = !Number.isInteger(id) || apiErrorStatus(error) === 404;
  if (!missing && pending) {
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
