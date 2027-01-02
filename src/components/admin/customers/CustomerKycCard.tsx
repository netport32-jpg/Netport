import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Eye, IdCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { CustomerKyc, CustomerIdType } from "@/lib/types";

const ID_LABEL: Record<CustomerIdType, string> = {
  national_id: "National ID",
  passport: "Passport",
  alien_id: "Alien ID",
  company_reg: "Company registration",
  other: "Other document",
};

/** Identity document for the customer: type, number (encrypted, shown as last 4), and a "checked" mark. */
export function CustomerKycCard({ customerId, kyc, canEdit }: { customerId: string; kyc: CustomerKyc | null | undefined; canEdit: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [idType, setIdType] = useState<CustomerIdType>(kyc?.idType ?? "national_id");
  const [idNumber, setIdNumber] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
  const save = useMutation({
    mutationFn: (clear: boolean) => api.put(`/customers/${customerId}/kyc`, clear ? { idType: null, idNumber: null } : { idType, idNumber }),
    onSuccess: () => {
      toast({ title: "ID saved", description: "Stored encrypted. Only the last 4 characters are shown." });
      setEditing(false);
      setIdNumber("");
      setShown(null);
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });
  const verify = useMutation({
    mutationFn: () => api.post(`/customers/${customerId}/kyc/verify`),
    onSuccess: () => {
      toast({ title: "Marked as checked" });
      refresh();
    },
    onError: (e) => toast({ title: "Couldn't mark", description: errorMessage(e), variant: "destructive" }),
  });
  const reveal = useMutation({
    mutationFn: () => api.get<{ idNumber: string | null }>(`/customers/${customerId}/kyc/number`),
    onSuccess: (r) => setShown(r.idNumber),
    onError: (e) => toast({ title: "Couldn't show", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            <IdCard className="h-4 w-4 text-primary" /> Identity (KYC)
          </h2>
          <GuideLink guide="idChecks" about="Identity (KYC)" className="mt-1" />
        </div>
        {canEdit && !editing && (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {kyc ? "Change" : "Add ID"}
          </Button>
        )}
      </div>
      {!editing ? (
        kyc ? (
          <div className="mt-3 space-y-2 text-sm">
            <p>
              {ID_LABEL[kyc.idType]} ending <span className="font-mono">{kyc.idNumberLast4}</span>
              {shown && (
                <span className="ml-2 rounded bg-muted px-1.5 py-0.5 font-mono text-xs" aria-live="polite">
                  {shown}
                </span>
              )}
            </p>
            {kyc.verifiedAt ? (
              <p className="flex items-center gap-1.5 text-success">
                <BadgeCheck className="h-4 w-4" /> Checked against the original on {formatDate(kyc.verifiedAt)}
              </p>
            ) : (
              <p className="text-muted-foreground">Not checked against the original document yet.</p>
            )}
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                {!shown && (
                  <Button size="sm" variant="outline" disabled={reveal.isPending} onClick={() => reveal.mutate()}>
                    <Eye className="mr-1 h-3.5 w-3.5" /> Show full number
                  </Button>
                )}
                {!kyc.verifiedAt && (
                  <Button size="sm" variant="outline" disabled={verify.isPending} onClick={() => verify.mutate()}>
                    <BadgeCheck className="mr-1 h-3.5 w-3.5" /> I've seen the original
                  </Button>
                )}
              </div>
            )}
            {canEdit && <p className="text-xs text-muted-foreground">Showing the full number is recorded in the activity log.</p>}
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">No ID recorded.</p>
        )
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label>Document</Label>
            <Select value={idType} onValueChange={(v) => setIdType(v as CustomerIdType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(ID_LABEL) as CustomerIdType[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {ID_LABEL[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="kyc-number">Number</Label>
            <Input id="kyc-number" autoComplete="off" value={idNumber} maxLength={40} onChange={(e) => setIdNumber(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button size="sm" disabled={save.isPending || idNumber.trim().length < 4} onClick={() => save.mutate(false)}>
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            {kyc && (
              <Button size="sm" variant="ghost" className="ml-auto text-danger" disabled={save.isPending} onClick={() => save.mutate(true)}>
                Remove ID
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
