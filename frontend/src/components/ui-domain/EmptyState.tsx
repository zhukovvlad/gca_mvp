import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
  /** Уровень заголовка: 2 — прямо под `h1` страницы, 3 — внутри раздела с `h2`. */
  headingLevel?: 2 | 3;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  headingLevel = 2,
}: EmptyStateProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-border-subtle bg-surface px-6 py-16 text-center",
        className
      )}
    >
      {icon && (
        <div className="mb-3 grid h-10 w-10 place-items-center rounded-md bg-surface-sunken text-fg-tertiary">
          {icon}
        </div>
      )}
      <Heading className="text-md font-medium text-fg">{title}</Heading>
      {description && (
        <p className="mt-1 max-w-md text-sm text-fg-secondary">{description}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
