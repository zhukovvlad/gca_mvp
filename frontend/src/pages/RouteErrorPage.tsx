import { Button } from "@/components/ui/button";
import { ROUTE_ERROR_RELOAD, ROUTE_ERROR_TEXT, ROUTE_ERROR_TITLE } from "@/pages/tenders/our-price/ourPriceCopy";

/** Экран на месте ошибки отрисовки: иначе роутер показал бы свой английский. */
export default function RouteErrorPage() {
  return (
    <div role="alert" className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center">
      <h1 className="text-3xl font-semibold text-fg">{ROUTE_ERROR_TITLE}</h1>
      <p className="max-w-md text-sm text-fg-secondary">{ROUTE_ERROR_TEXT}</p>
      <Button type="button" onClick={() => window.location.reload()}>
        {ROUTE_ERROR_RELOAD}
      </Button>
    </div>
  );
}
