import { isAxiosError } from "axios";

import api from "@/lib/api";
import type {
  SheetCheck,
  SheetEntry,
  SheetEstimate,
  SheetListItem,
  SheetOutgoing,
  SheetOutgoingChange,
  SheetReplaceReport,
  SheetTarget,
} from "@/types/sheets";

const BASE = "/v1/sheets";

export interface SheetUploadInput {
  file: File;
  objectId?: number | null;
  area?: string;
  sheetName?: string;
}

export interface SheetDecisionInput {
  items: string[];
  action: "accept" | "keep" | "answer";
  value?: string;
  revision: number;
}

export interface SheetDownload {
  blob: Blob;
  filename: string | null;
}

/** Имя файла из `filename*=UTF-8''…` — сервер передаёт его процентами. */
export function filenameFrom(disposition: string | undefined): string | null {
  const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "");
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** При `responseType: "blob"` и тело отказа приходит блобом — возвращаем ему JSON, иначе причина потеряется. */
async function download(url: string): Promise<SheetDownload> {
  try {
    const response = await api.get<Blob>(url, { responseType: "blob" });
    return { blob: response.data, filename: filenameFrom(response.headers["content-disposition"]) };
  } catch (error) {
    if (isAxiosError(error) && error.response?.data instanceof Blob) {
      try {
        error.response.data = JSON.parse(await error.response.data.text());
      } catch {
        // Не JSON — остаётся как есть.
      }
    }
    throw error;
  }
}

function fileForm(file: File, sheetName: string | undefined): FormData {
  const form = new FormData();
  form.append("file", file, file.name);
  if (sheetName) form.append("sheet_name", sheetName);
  return form;
}

export const sheetsApi = {
  list: (objectId?: number): Promise<SheetListItem[]> =>
    api
      .get<SheetListItem[]>(BASE, { params: objectId === undefined ? undefined : { object_id: objectId } })
      .then((r) => r.data),

  get: (id: number): Promise<SheetCheck> => api.get<SheetCheck>(`${BASE}/${id}`).then((r) => r.data),

  upload: ({ file, objectId, area, sheetName }: SheetUploadInput): Promise<SheetCheck> => {
    const form = fileForm(file, sheetName);
    if (objectId != null) form.append("object_id", String(objectId));
    if (area?.trim()) form.append("area", area.trim());
    return api.post<SheetCheck>(BASE, form).then((r) => r.data);
  },

  replaceFile: (id: number, file: File, revision: number, sheetName?: string): Promise<SheetReplaceReport> => {
    const form = fileForm(file, sheetName);
    form.append("revision", String(revision));
    return api.put<SheetReplaceReport>(`${BASE}/${id}/file`, form).then((r) => r.data);
  },

  setTarget: (id: number, target: SheetTarget): Promise<SheetCheck> =>
    api.put<SheetCheck>(`${BASE}/${id}/target`, target).then((r) => r.data),

  remove: (id: number): Promise<void> => api.delete(`${BASE}/${id}`).then(() => undefined),

  decide: (id: number, input: SheetDecisionInput): Promise<SheetCheck> =>
    api.post<SheetCheck>(`${BASE}/${id}/decisions`, input).then((r) => r.data),

  undo: (id: number, items: string[], revision: number): Promise<SheetCheck> =>
    api.delete<SheetCheck>(`${BASE}/${id}/decisions`, { data: { items, revision } }).then((r) => r.data),

  outgoing: (id: number): Promise<SheetOutgoing> =>
    api.get<SheetOutgoing>(`${BASE}/${id}/outgoing`).then((r) => r.data),

  changeOutgoing: (id: number, change: SheetOutgoingChange): Promise<SheetOutgoing> =>
    api.put<SheetOutgoing>(`${BASE}/${id}/outgoing`, change).then((r) => r.data),

  releaseWord: (id: number, input: SheetEntry & { revision: number; rows_hash: string }): Promise<SheetOutgoing> =>
    api.post<SheetOutgoing>(`${BASE}/${id}/outgoing/release`, input).then((r) => r.data),

  sendToModel: (id: number, hashes: string[]): Promise<SheetCheck> =>
    api.post<SheetCheck>(`${BASE}/${id}/model`, { hashes }).then((r) => r.data),

  retryModel: (id: number, hashes: string[]): Promise<SheetCheck> =>
    api.post<SheetCheck>(`${BASE}/${id}/model/retry`, { hashes }).then((r) => r.data),

  estimate: (id: number, seriesId?: number): Promise<SheetEstimate> =>
    api
      .get<SheetEstimate>(`${BASE}/${id}/estimate`, {
        params: seriesId === undefined ? undefined : { series_id: seriesId },
      })
      .then((r) => r.data),

  downloadFile: (id: number): Promise<SheetDownload> => download(`${BASE}/${id}/file`),

  downloadChanges: (id: number): Promise<SheetDownload> => download(`${BASE}/${id}/changes`),
};
