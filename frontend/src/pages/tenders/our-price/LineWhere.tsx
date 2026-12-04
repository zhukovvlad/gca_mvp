import { ExternalLink } from "lucide-react";

import { cn } from "@/lib/utils";
import type { OurPriceArticleRef, OurPriceChapterStep } from "@/types/domain";

import { OPEN_IN_ESTIMATE } from "@/pages/contracts/contractLineCopy";

import { WHERE_ARTICLE, WHERE_PATH } from "./ourPriceCopy";

export interface LineWhereProps {
  /** Статья раздела строки; `null` - «Нераспределённое», `undefined` - ответ её не принёс. */
  article: OurPriceArticleRef | null | undefined;
  /** Путь по смете от её корня; может быть пустым. */
  chapterPath: OurPriceChapterStep[];
  /** Чья смета: строка КП (по умолчанию) или договор аналога. */
  scope?: "kp" | "contract";
  /** Ссылка «Открыть в смете» (страница строки в смете договора); справа от подписи пути. */
  openHref?: string;
  className?: string;
}

const LABEL = "text-[0.6875rem] font-medium uppercase tracking-wide text-fg-tertiary";

/**
 * «Где строка» (спека упрощения каталога §2.11): цепочка статей классификатора с кодом и названием
 * и полный путь по смете с номерами разделов. Общий для строки КП и карточки аналога: у аналога —
 * статья и путь ЕГО раздела в смете договора, а не строки КП. Нет ни статьи, ни пути — не рисуется.
 */
export function LineWhere({ article, chapterPath, scope = "kp", openHref, className }: LineWhereProps) {
  const hasArticle = article !== null && article !== undefined;
  if (!hasArticle && chapterPath.length === 0 && openHref === undefined) return null;
  return (
    <div data-testid="line-where" className={cn("space-y-1.5", className)}>
      {hasArticle && (
        <div className="space-y-0.5">
          <p className={LABEL}>{WHERE_ARTICLE}</p>
          <ol data-testid="where-article" className="flex flex-wrap items-center gap-x-1 text-xs">
            {article.chain.map((step, index) => (
              <li
                key={step.id}
                className={cn(
                  "after:ml-1 after:text-fg-tertiary after:content-['›'] last:after:content-none",
                  index === article.chain.length - 1 && "rounded-md bg-accent-soft px-1.5 py-0.5 text-accent-text"
                )}
              >
                {step.code === null ? step.title : `${step.code} ${step.title}`}
              </li>
            ))}
          </ol>
        </div>
      )}
      {(chapterPath.length > 0 || openHref !== undefined) && (
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <p className={LABEL}>{WHERE_PATH[scope]}</p>
            {openHref !== undefined && (
              <a
                href={openHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-accent-text underline-offset-2 hover:underline"
              >
                {OPEN_IN_ESTIMATE}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </div>
          {chapterPath.length > 0 && (
            <ul data-testid="where-path" className="text-xs text-fg-secondary">
              {chapterPath.map((step, depth) => (
                <li key={step.chapter_item_id} style={{ paddingLeft: depth * 14 }}>
                  {step.number !== null && (
                    <>
                      <span className="font-mono text-fg-tertiary">п. {step.number}</span>
                      {" — "}
                    </>
                  )}
                  {step.title}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
