import { Link } from "react-router-dom";
import { Building2, MoreVertical, Pencil, Trash2 } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { roundDecimal } from "@/lib/format";
import { objectImageUrl } from "@/services/api/domain";
import type { ObjectItem } from "@/types/domain";

/** Причина, по которой «Удалить» недоступно (спека «Объект первым» §5). */
export const DELETE_BLOCKED_NOTE = "Удалить нельзя: у объекта есть тендеры или договоры";

/** Целые квадратные метры с неразрывными пробелами тысяч. */
function squareMeters(value: string): string {
  return `${roundDecimal(value, 0).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0")} м²`;
}

/** Доля надземной площади в общей, 0–100; нет общей — `null`. */
function abovegroundShare(object: ObjectItem): number | null {
  const total = Number(object.area_total_sp);
  if (object.area_total_sp === null || !Number.isFinite(total) || total <= 0) return null;
  const above = Number(object.area_aboveground_sp ?? 0);
  return Math.min(100, Math.max(0, (above / total) * 100));
}

/**
 * Плитка объекта (спека «Объект первым» §4.2, макет, экран 2): обложка, название, адрес, класс,
 * площади. Вся плитка — ссылка на карточку: растянута псевдоэлементом ссылки-названия, а меню «⋮»
 * лежит поверх неё (`z-20` против `z-10`) и стоит вне самой ссылки, поэтому нажатие на «⋮» меню
 * открывает и адрес не меняет. Меню — только admin.
 */
export function ObjectTile({
  object,
  isAdmin,
  onEdit,
  onDelete,
}: {
  object: ObjectItem;
  isAdmin: boolean;
  onEdit: (object: ObjectItem) => void;
  onDelete: (object: ObjectItem) => void;
}) {
  const share = abovegroundShare(object);

  return (
    <article
      data-testid={`object-tile-${object.id}`}
      className="relative flex flex-col overflow-hidden rounded-lg border border-border-subtle bg-surface transition-shadow focus-within:shadow-md hover:shadow-md"
    >
      <div className="relative h-[148px] shrink-0 border-b border-border-subtle bg-surface-sunken">
        {object.image ? (
          <img
            src={objectImageUrl(object.image.id, "preview")}
            loading="lazy"
            alt=""
            className="size-full object-cover"
          />
        ) : (
          <div
            data-testid="tile-cover-placeholder"
            className="grid size-full place-items-center text-fg-tertiary"
          >
            <Building2 className="size-14" strokeWidth={1.25} aria-hidden />
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-4 p-4">
        <div className="min-w-0">
          <h3 className="text-base leading-snug font-semibold text-fg">
            <Link
              to={`/objects/${object.id}`}
              className="rounded-sm outline-none after:absolute after:inset-0 after:z-10 focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {object.title}
            </Link>
          </h3>
          {object.address.trim() ? (
            <p className="mt-1 text-sm text-fg-secondary">{object.address}</p>
          ) : (
            <p className="mt-1 text-sm text-warning-text">Адрес не указан</p>
          )}
          {object.rate_class_title ? (
            <p className="text-sm text-fg-secondary">{object.rate_class_title}</p>
          ) : (
            <p className="text-sm text-warning-text">Класс не указан</p>
          )}
        </div>

        <div className="mt-auto border-t border-border-subtle pt-3.5">
          {object.area_total_sp === null ? (
            <p className="text-sm text-warning-text">Площадь не указана</p>
          ) : (
            <>
              <p className="text-sm text-fg-secondary tabular-nums">
                <b data-testid="tile-area-total" className="text-[22px] font-semibold text-fg">
                  {squareMeters(object.area_total_sp)}
                </b>
              </p>
              {share !== null && (
                <div
                  data-testid="tile-area-bar"
                  className="mt-2 flex h-1.5 gap-0.5 overflow-hidden rounded-[3px]"
                  aria-hidden
                >
                  <div className="bg-accent" style={{ width: `${share}%` }} />
                  <div
                    className="flex-1 opacity-80"
                    style={{
                      background:
                        "repeating-linear-gradient(135deg, var(--text-tertiary) 0 1.5px, transparent 1.5px 4px)",
                    }}
                  />
                </div>
              )}
              <div className="mt-1.5 flex justify-between gap-2 text-xs text-fg-tertiary tabular-nums">
                {object.area_aboveground_sp !== null && (
                  <span>Надземная {squareMeters(object.area_aboveground_sp)}</span>
                )}
                {object.area_underground_sp !== null && (
                  <span>Подземная {squareMeters(object.area_underground_sp)}</span>
                )}
              </div>
              {object.area_useful_sp !== null && (
                <p className="mt-2 text-xs text-fg-tertiary tabular-nums">
                  Полезная {squareMeters(object.area_useful_sp)}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {isAdmin && (
        <div className="absolute top-2.5 right-2.5 z-20">
          <DropdownMenu>
            <DropdownMenuTrigger
              type="button"
              aria-label={`Действия с объектом «${object.title}»`}
              className="inline-flex size-[30px] items-center justify-center rounded-lg bg-surface/90 text-fg shadow-[0_0_0_1px_var(--border-subtle)] hover:bg-surface hover:shadow-[0_0_0_1px_var(--border-strong)]"
            >
              <MoreVertical className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[200px]">
              <DropdownMenuItem onClick={() => onEdit(object)}>
                <Pencil className="size-4" /> Изменить
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                disabled={!object.can_delete}
                onClick={() => onDelete(object)}
              >
                <Trash2 className="size-4" /> Удалить
              </DropdownMenuItem>
              {!object.can_delete && (
                <p className="max-w-[230px] px-2 pt-0.5 pb-1.5 pl-[31px] text-xs leading-snug text-fg-tertiary">
                  {DELETE_BLOCKED_NOTE}
                </p>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </article>
  );
}
