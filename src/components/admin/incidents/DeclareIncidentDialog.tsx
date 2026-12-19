import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { routerApi } from "@/lib/router-api";
import { incidentsApi, type Incident } from "@/lib/incidents-api";

const NONE = "__none";

/** Staff declare an outage the sensors can't see (a fibre cut, a dead power supply at a mast). */
export function DeclareIncidentDialog({ open, onOpenChange, onDeclared }: { open: boolean; onOpenChange: (o: boolean) => void; onDeclared: (i: Incident) => void }) {
  const sites = useQuery({ queryKey: ["admin", "sites"], queryFn: routerApi.listSites, enabled: open });
  const routers = useQuery({ queryKey: ["admin", "nas"], queryFn: routerApi.listNas, enabled: open });
  const [title, setTitle] = useState("");
  const [siteId, setSiteId] = useState(NONE);
  const [nasId, setNasId] = useState(NONE);
  const [message, setMessage] = useState("");

  const reset = () => {
    setTitle("");
    setSiteId(NONE);
    setNasId(NONE);
    setMessage("");
  };
  const declare = useMutation({
    mutationFn: () =>
      incidentsApi.declare({
        title: title.trim(),
        siteId: siteId === NONE ? null : siteId,
        nasIds: nasId === NONE ? [] : [nasId],
        publicMessage: message.trim() || null,
      }),
    onSuccess: (i) => {
      toast.success(`${i.ref} declared: ${i.affectedCount} customer(s) affected`);
      reset();
      onOpenChange(false);
      onDeclared(i);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const placeChosen = siteId !== NONE || nasId !== NONE;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Declare an outage</DialogTitle>
          <DialogDescription>
            It starts confirmed: affected customers see a notice in the app and on the Wi-Fi page, their payments won't lapse while it lasts, and the on-call technician is paged.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="dc-title">What's wrong (staff only)</Label>
            <Input id="dc-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={140} placeholder="Fibre cut on Thika Road" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Site</Label>
              <Select value={siteId} onValueChange={setSiteId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Not a whole site</SelectItem>
                  {(sites.data ?? []).map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Or one router</Label>
              <Select value={nasId} onValueChange={setNasId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>None</SelectItem>
                  {(routers.data ?? []).map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dc-msg">
              Message for customers <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea id="dc-msg" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={320} placeholder="Leave blank for the standard message with the area and start time." />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => declare.mutate()} disabled={declare.isPending || title.trim().length < 4 || !placeChosen || (message.trim().length > 0 && message.trim().length < 10)}>
            {declare.isPending ? "Declaring…" : "Declare outage"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
