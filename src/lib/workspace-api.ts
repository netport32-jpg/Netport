import { api } from "./api";

export type RecycleKind = "customer" | "plan" | "voucher" | "campaign";

export interface DeletedItem {
  kind: RecycleKind;
  id: string;
  name: string;
  detail: string | null;
  deletedAt: string;
  deletedBy: string | null;
  restorableUntil: string | null;
}

/** The ISP's own data: export everything, and bring back what was deleted by mistake. */
export const workspaceApi = {
  exportZip: () => api.blob("/workspace/export.zip"),
  deleted: async () => (await api.page<DeletedItem>("/workspace/deleted")).data,
  restore: (kind: RecycleKind, id: string) =>
    api.post<{ restored: true; note: string }>(`/workspace/deleted/${kind}/${encodeURIComponent(id)}/restore`),
};

/** Saves a downloaded file under the given name. */
export function saveBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
