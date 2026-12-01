import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Building2, Search } from "lucide-react";

import { Pager } from "@/components/domain/Pager";
import { ObjectFormDialog } from "@/components/objects/ObjectFormDialog";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { PageHeader } from "@/components/ui-domain/PageHeader";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { useCurrentUser } from "@/hooks/useAuth";
import { useDebounce } from "@/lib/useDebounce";
import { useObjects } from "@/services/queries";
import { RecalcOverlay } from "@/pages/tenders/our-price/RecalcOverlay";
import type { ObjectItem } from "@/types/domain";

import { ObjectDeleteDialog } from "./ObjectDeleteDialog";
import { ObjectTile } from "./ObjectTile";

const PAGE_SIZE = 24;
const GRID = "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";

/**
 * Экран «Объекты», список плитками (спека «Объект первым» §4.2).
 *
 * Чтение — любой вошедший; «Новый объект» и меню «⋮» на плитке — только `admin`. Это не единственная
 * защита: запись любого нового эндпоинта сервер отклоняет 403 независимо от экрана.
 */
export default function ObjectsPage() {
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const navigate = useNavigate();

  const [searchInput, setSearchInput] = useState("");
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [toDelete, setToDelete] = useState<ObjectItem | null>(null);

  const search = useDebounce(searchInput, 300);
  const objectsQ = useObjects(
    { q: search.trim() || undefined, page, page_size: PAGE_SIZE },
    { keepPrevious: true }
  );
  const data = objectsQ.data;

  return (
    <div className="container-page py-8">
      <PageHeader
        serif
        title="Объекты"
        subtitle={data ? `Всего: ${data.total}` : undefined}
        actions={
          isAdmin && (
            <Button onClick={() => setCreateOpen(true)}>
              <Building2 className="size-4" /> Новый объект
            </Button>
          )
        }
      />

      <div className="mt-6">
        <InputGroup className="max-w-sm">
          <InputGroupInput
            aria-label="Поиск объектов"
            placeholder="Название или адрес"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(1);
            }}
          />
          <InputGroupAddon align="inline-start">
            <Search size={13} />
          </InputGroupAddon>
        </InputGroup>
      </div>

      <div className="mt-4">
        {objectsQ.isPending && (
          <div className={GRID}>
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-[330px] w-full" />
            ))}
          </div>
        )}

        {objectsQ.isError && (
          <EmptyState title="Ошибка загрузки" description="Не удалось получить список объектов." />
        )}

        {data && data.items.length === 0 && (
          <EmptyState
            title={search.trim() ? "Ничего не найдено" : "Объектов нет"}
            description={
              search.trim() || !isAdmin
                ? undefined
                : "Заведите первый объект кнопкой «Новый объект»."
            }
          />
        )}

        {data && data.items.length > 0 && (
          <>
            <RecalcOverlay active={objectsQ.isPlaceholderData} label="Загрузка…">
              <div className={GRID}>
                {data.items.map((object) => (
                  <ObjectTile
                    key={object.id}
                    object={object}
                    isAdmin={isAdmin}
                    onEdit={(o) => setEditId(o.id)}
                    onDelete={setToDelete}
                  />
                ))}
              </div>
            </RecalcOverlay>
            <Pager page={page} total={data.total} pageSize={PAGE_SIZE} onPageChange={setPage} />
          </>
        )}
      </div>

      {isAdmin && (
        <>
          <ObjectFormDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            onCreated={(object) => navigate(`/objects/${object.id}`)}
          />
          <ObjectFormDialog
            open={editId !== null}
            onOpenChange={(open) => !open && setEditId(null)}
            objectId={editId ?? undefined}
          />
          <ObjectDeleteDialog
            object={toDelete}
            onOpenChange={(open) => !open && setToDelete(null)}
          />
        </>
      )}
    </div>
  );
}
