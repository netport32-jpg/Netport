import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ListChecks, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage } from "@/lib/api";
import { assistantApi, type AssistantSettings, type WelcomeMenu, type WelcomeMenuItem } from "@/lib/s9-api";

const ACTION_LABEL: Record<WelcomeMenuItem["action"], string> = {
  answer: "Send a fixed reply (free)",
  ask: "Let the AI assistant answer",
  agent: "Pass to a person",
};

const STARTER: WelcomeMenu = {
  enabled: false,
  greeting: "Hello! How can we help you today?",
  items: [
    { title: "How to pay", action: "answer", answer: "Pay with M-Pesa: Paybill 000000, account number = your phone number. Your internet turns on as soon as it's paid." },
    { title: "Internet not working", action: "ask" },
    { title: "Talk to a person", action: "agent" },
  ],
};

/**
 * WhatsApp welcome menu: when a customer says "hi" (or "menu"), they get buttons. Fixed replies
 * and "pass to a person" cost no AI credit; only "let the AI answer" uses the assistant.
 */
export function WelcomeMenuCard({ s, canManage }: { s: AssistantSettings; canManage: boolean }) {
  const qc = useQueryClient();
  const initial = s.welcomeMenu?.items?.length ? s.welcomeMenu : { ...STARTER, enabled: s.welcomeMenu?.enabled ?? false };
  const [menu, setMenu] = useState<WelcomeMenu>(initial);
  useEffect(() => setMenu(s.welcomeMenu?.items?.length ? s.welcomeMenu : { ...STARTER, enabled: s.welcomeMenu?.enabled ?? false }), [s.welcomeMenu]);
  const save = useMutation({
    mutationFn: () => assistantApi.update({ welcomeMenu: { ...menu, items: menu.items.map((i) => ({ ...i, answer: i.action === "answer" ? i.answer : undefined })) } }),
    onSuccess: (data) => {
      qc.setQueryData(["assistant-settings"], data);
      toast.success("Welcome menu saved");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setItem = (i: number, patch: Partial<WelcomeMenuItem>) => setMenu({ ...menu, items: menu.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const move = (i: number, d: -1 | 1) => {
    const items = [...menu.items];
    const [it] = items.splice(i, 1);
    items.splice(i + d, 0, it);
    setMenu({ ...menu, items });
  };
  const disabled = !canManage;
  const invalid = menu.items.some((i) => !i.title.trim() || (i.action === "answer" && !i.answer?.trim()));

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <ListChecks className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-semibold">WhatsApp welcome menu</h2>
            <p className="text-sm text-muted-foreground">When a customer says "hi", "habari" or "menu", they get these options as buttons. Fixed replies and "pass to a person" use no AI credit.</p>
          </div>
        </div>
        <Switch checked={menu.enabled} disabled={disabled} onCheckedChange={(v) => setMenu({ ...menu, enabled: v })} aria-label="Welcome menu on" />
      </div>

      <div className="mt-4 space-y-4">
        <div className="grid gap-1.5">
          <Label htmlFor="wm-greeting">Greeting</Label>
          <Textarea id="wm-greeting" rows={2} maxLength={1000} value={menu.greeting} disabled={disabled} onChange={(e) => setMenu({ ...menu, greeting: e.target.value })} />
        </div>
        {menu.items.map((it, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid min-w-40 flex-1 gap-1.5">
                <Label>Option {i + 1}</Label>
                <Input value={it.title} maxLength={24} disabled={disabled} onChange={(e) => setItem(i, { title: e.target.value })} placeholder="e.g. How to pay" />
              </div>
              <div className="grid min-w-52 gap-1.5">
                <Label>When picked</Label>
                <Select value={it.action} disabled={disabled} onValueChange={(v) => setItem(i, { action: v as WelcomeMenuItem["action"] })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(ACTION_LABEL) as WelcomeMenuItem["action"][]).map((a) => (
                      <SelectItem key={a} value={a}>
                        {ACTION_LABEL[a]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!disabled && (
                <div className="flex gap-1">
                  <Button type="button" size="icon" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" disabled={i === menu.items.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" onClick={() => setMenu({ ...menu, items: menu.items.filter((_, j) => j !== i) })} aria-label="Remove option">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </div>
            {it.action === "answer" && (
              <Textarea rows={2} maxLength={1500} disabled={disabled} value={it.answer ?? ""} placeholder="The reply the customer gets" onChange={(e) => setItem(i, { answer: e.target.value })} />
            )}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Up to 3 short options show as buttons; 4 to 10 show as a list. Options are at most 24 characters. Customers on Twilio numbers get a numbered list and reply with a number.
        </p>
        {!disabled && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={menu.items.length >= 10} onClick={() => setMenu({ ...menu, items: [...menu.items, { title: "", action: "ask" }] })}>
              <Plus className="mr-1 h-4 w-4" /> Add option
            </Button>
            <Button size="sm" disabled={save.isPending || invalid || (menu.enabled && menu.items.length === 0)} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Save menu"}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
