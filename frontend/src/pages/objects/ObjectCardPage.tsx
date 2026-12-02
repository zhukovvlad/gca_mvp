import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { isAxiosError } from "axios";
import { FilePlus2, Gavel, Pencil, Trash2 } from "lucide-react";

import { ContractFormDialog } from "@/components/contracts/ContractFormDialog";
import { ObjectFormDialog } from "@/components/objects/ObjectFormDialog";
import { TenderFormDialog } from "@/components/tenders/TenderFormDialog";
import { Breadcrumbs } from "@/components/ui-domain/Breadcrumbs";
import { EmptyState } from "@/components/ui-domain/EmptyState";
import { MoneyCell } from "@/components/ui-domain/MoneyCell";
import { PageHeader } from "@/components/ui-domain/PageHeader";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Surface } from "@/components/ui-domain/Surface";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCurrentUser } from "@/hooks/useAuth";
import { objectImageUrl } from "@/services/api/domain";
import { useObjectCard } from "@/services/queries";

import { ObjectDeleteDialog } from "./ObjectDeleteDialog";
import { ObjectWorksSection } from "./ObjectWorksSection";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-fg-tertiary">{label}</dt>
      <dd className="mt-0.5 text-sm text-fg">{children}</dd>
    </div>
  );
}

/**
 * Карточка объекта (спека «Объект первым» §4.3): обложка, данные, работы по видам.
 *
 * Чтение — любой вошедший; изменить объект, завести тендер или договор, удалить пустой объект,
 * взять смету из КП — только `admin` (сервер всё равно отвечает 403).
 */
export default function ObjectCardPage() {
  const { objectId } = useParams();
  const id = objectId ? Number(objectId) : undefined;
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const navigate = useNavigate();

  const [editOpen, setEditOpen] = useState(false);
  const [tenderOpen, setTenderOpen] = useState(false);
  const [contractOpen, setContractOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const cardQ = useObjectCard(id);
  const card = cardQ.data;

  if (cardQ.isPending) {
    return (
      <div className="container-page py-8">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="mt-4 h-40 w-full" />
      </div>
    );
  }

  if (cardQ.isError || !card) {
    const notFound = isAxiosError(cardQ.error) && cardQ.error.response?.status === 404;
    return (
      <div className="container-page py-8">
        {notFound ? (
          <EmptyState
            title="Объект не найден"
            description="Возможно, он удалён."
            action={
              <Link to="/objects" className={buttonVariants({ variant: "outline" })}>
                К списку объектов
              </Link>
            }
          />
        ) : (
          <EmptyState title="Ошибка загрузки" description="Не удалось получить объект." />
        )}
      </div>
    );
  }

  const { object } = card;

  return (
    <div className="container-page py-8">
      <Breadcrumbs items={[{ label: "Объекты", to: "/objects" }, { label: object.title }]} />

      {object.image && (
        <img
          data-testid="object-cover"
          src={objectImageUrl(object.image.id, "cover")}
          alt=""
          className="mt-4 h-[200px] w-full rounded-lg object-cover"
        />
      )}

      <div className="mt-4">
        <PageHeader
          serif
          title={object.title}
          subtitle={object.address.trim() ? object.address : "Адрес не указан"}
          actions={
            isAdmin && (
              <>
                <Button variant="outline" onClick={() => setEditOpen(true)}>
                  <Pencil className="size-4" /> Изменить объект
                </Button>
                <Button variant="outline" onClick={() => setTenderOpen(true)}>
                  <Gavel className="size-4" /> Новый тендер
                </Button>
                <Button variant="outline" onClick={() => setContractOpen(true)}>
                  <FilePlus2 className="size-4" /> Новый договор
                </Button>
                {object.can_delete && (
                  <Button variant="outline" onClick={() => setDeleteOpen(true)}>
                    <Trash2 className="size-4" /> Удалить
                  </Button>
                )}
              </>
            )
          }
        />
      </div>

      <Surface className="mt-6" data-testid="object-data">
        <h2 className="text-sm font-medium text-fg-secondary">Данные объекта</h2>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Класс объектов">
            {object.rate_class_title ? (
              <>
                <Badge variant="secondary">{object.rate_class_title}</Badge>
                <span className="mt-1 block text-xs text-fg-tertiary">
                  Договор хранит класс на момент своего создания
                </span>
              </>
            ) : (
              <span className="text-warning-text">Класс не указан</span>
            )}
          </Field>
          <Field label="Надземная площадь, м²">
            <MoneyCell value={object.area_aboveground_sp} currency="" />
          </Field>
          <Field label="Подземная площадь, м²">
            <MoneyCell value={object.area_underground_sp} currency="" />
          </Field>
          <Field label="Общая площадь, м²">
            <MoneyCell value={object.area_total_sp} currency="" />
          </Field>
          <Field label="Полезная площадь, м²">
            <MoneyCell value={object.area_useful_sp} currency="" />
          </Field>
        </dl>
      </Surface>

      <ObjectWorksSection
        card={card}
        isAdmin={isAdmin}
        onCreateTender={() => setTenderOpen(true)}
        onCreateContract={() => setContractOpen(true)}
      />

      {isAdmin && (
        <>
          <ObjectFormDialog open={editOpen} onOpenChange={setEditOpen} objectId={object.id} />
          {/* Объект известен: поле заперто, после создания пользователь остаётся на карточке. */}
          <TenderFormDialog
            open={tenderOpen}
            onOpenChange={setTenderOpen}
            lockedObject={{ id: object.id, title: object.title }}
          />
          <ContractFormDialog
            open={contractOpen}
            onOpenChange={setContractOpen}
            lockedObject={{ id: object.id, title: object.title }}
          />
          <ObjectDeleteDialog
            object={deleteOpen ? object : null}
            onOpenChange={setDeleteOpen}
            onDeleted={() => navigate("/objects")}
          />
        </>
      )}
    </div>
  );
}
