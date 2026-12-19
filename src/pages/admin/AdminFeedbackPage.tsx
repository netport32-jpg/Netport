import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis,
} from "recharts";
import { Smile, Star, TrendingUp, MessageSquare, Send, Loader2, BellRing, Users } from "lucide-react";
import { StatCard } from "@/components/admin/StatCard";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { opsApi, type CustomerSegment, type FeedbackSubjectType } from "@/lib/ops-api";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";

const CAT_LABELS: Record<string, string> = {
  internet_quality: "Internet quality",
  speed: "Speed",
  billing: "Billing",
  app: "App experience",
  support: "Support",
};

export default function AdminFeedbackPage() {
  const qc = useQueryClient();
  const { data: kpis, isLoading } = useQuery({ queryKey: ["ops", "feedback-kpis"], queryFn: () => opsApi.feedbackKpis() });
  const { data: listPage } = useQuery({
    queryKey: ["ops", "feedback-list"],
    queryFn: () => opsApi.listFeedbackResponses({ limit: 50 }),
  });
  const { data: customers } = useQuery({
    queryKey: ["admin", "customers-light"],
    queryFn: () => adminApi.listCustomers(),
  });

  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const [recipientMode, setRecipientMode] = useState<"individual" | "segment">("individual");
  const [segment, setSegment] = useState<CustomerSegment>("active");
  const [subjectType, setSubjectType] = useState<FeedbackSubjectType>("service");
  const [prompt, setPrompt] = useState("How are you finding our service so far?");
  const [filter, setFilter] = useState("");
  const pendingRequests = useMemo(() => listPage?.data ?? [], [listPage]);

  const filteredCustomers = (customers ?? []).filter((c) =>
    !filter ? true : `${c.fullName} ${c.accountNumber}`.toLowerCase().includes(filter.toLowerCase()),
  );

  const sendRequest = useMutation({
    mutationFn: () => {
      if (recipientMode === "segment") {
        return opsApi.createFeedbackRequestForSegment({
          segment,
          subjectType,
          prompt: prompt.trim() || "How are we doing?",
          expiresAt: new Date(Date.now() + 14 * 86400000).toISOString(),
          trigger: "manual",
        });
      }
      if (!customerId) throw new Error("Pick a customer first");
      return opsApi.createFeedbackRequest({
        customerId,
        trigger: "manual",
        subjectType,
        prompt: prompt.trim() || "How are we doing?",
        expiresAt: new Date(Date.now() + 14 * 86400000).toISOString(),
      });
    },
    onSuccess: () => {
      toast({
        title: recipientMode === "segment" ? "Segment feedback queued" : "Feedback request sent",
        description:
          recipientMode === "segment"
            ? "Eligible customers will now see the prompt."
            : "Customer will see it on their dashboard.",
      });
      qc.invalidateQueries({ queryKey: ["ops"] });
      setOpen(false);
      setCustomerId("");
      setRecipientMode("individual");
      setSegment("active");
      setFilter("");
      setPrompt("How are you finding our service so far?");
    },
    onError: (e) => toast({ title: "Couldn't send", description: errorMessage(e), variant: "destructive" }),
  });

  const sendReminders = useMutation({
    mutationFn: () => opsApi.sendFeedbackReminders(),
    onSuccess: ({ count }) => {
      toast({
        title: count ? "Reminders sent" : "No reminders due",
        description: count ? `${count} pending request${count === 1 ? "" : "s"} nudged.` : "All pending requests were reminded recently or already expired.",
      });
      qc.invalidateQueries({ queryKey: ["ops"] });
    },
    onError: (e) => toast({ title: "Couldn't send reminders", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Customer feedback</h1>
          <p className="text-sm text-muted-foreground">CSAT, NPS, and qualitative signals across the service.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => sendReminders.mutate()} disabled={sendReminders.isPending}>
            <BellRing className="h-4 w-4" /> {sendReminders.isPending ? "Sending…" : "Send reminders"}
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button ><Send className="h-4 w-4" /> Request feedback</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Send a feedback request</DialogTitle>
                <DialogDescription>
                  The customer will see a CSAT prompt on their dashboard until they respond.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label>Recipients</Label>
                  <Select value={recipientMode} onValueChange={(v) => setRecipientMode(v as "individual" | "segment")}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="individual">Individual customer</SelectItem>
                      <SelectItem value="segment">Customer segment</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {recipientMode === "segment" ? (
                  <div className="space-y-1.5">
                    <Label>Segment</Label>
                    <Select value={segment} onValueChange={(v) => setSegment(v as CustomerSegment)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All customers</SelectItem>
                        <SelectItem value="active">Active customers</SelectItem>
                        <SelectItem value="expiring">Expiring soon</SelectItem>
                        <SelectItem value="suspended">Suspended customers</SelectItem>
                        <SelectItem value="new">New signups</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
                      <div className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <Users className="h-3.5 w-3.5 text-primary" /> Segment requests skip duplicate pending prompts automatically.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label>Customer</Label>
                    <Input
                      placeholder="Search by name or account…"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    />
                    <div className="max-h-48 overflow-y-auto rounded-lg border border-border/60">
                      {filteredCustomers.slice(0, 30).map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setCustomerId(c.id)}
                          className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-muted ${customerId === c.id ? "bg-primary/10 text-primary" : ""}`}
                        >
                          <span>{c.fullName}</span>
                          <span className="font-mono text-xs text-muted-foreground">{c.accountNumber}</span>
                        </button>
                      ))}
                      {!filteredCustomers.length && (
                        <p className="p-3 text-center text-xs text-muted-foreground">No customers match.</p>
                      )}
                    </div>
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label>Subject</Label>
                  <Select value={subjectType} onValueChange={(v) => setSubjectType(v as FeedbackSubjectType)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="service">Service quality</SelectItem>
                      <SelectItem value="app">App experience</SelectItem>
                      <SelectItem value="billing">Billing</SelectItem>
                      <SelectItem value="staff">Staff interaction</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Prompt</Label>
                  <Textarea
                    rows={3}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    maxLength={200}
                    placeholder="How are we doing?"
                  />
                </div>
              </div>
              <div className="rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">
                {pendingRequests.length} response{pendingRequests.length === 1 ? "" : "s"} captured so far. Duplicate pending requests are automatically blocked.
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                <Button  disabled={(recipientMode === "individual" && !customerId) || sendRequest.isPending} onClick={() => sendRequest.mutate()}>
                  {sendRequest.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Sending…</> : "Send request"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </header>

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Avg rating" value={`${kpis?.avgRating ?? 0} / 5`} icon={Star} accent="warning" />
          <StatCard label="NPS score" value={kpis?.npsScore ?? 0} icon={TrendingUp} accent={(kpis?.npsScore ?? 0) >= 30 ? "success" : "warning"} />
          <StatCard label="CSAT" value={`${kpis?.csatRate ?? 0}%`} icon={Smile} accent="success" />
          <StatCard label="Ticket satisfaction" value={`${kpis?.ticketSatisfactionRate ?? 0}%`} icon={MessageSquare} accent="info" />
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-border/60 bg-card p-5">
          <h2 className="font-display text-lg font-bold">Trend (last 8 weeks)</h2>
          <div className="mt-4 h-64">
            <ResponsiveContainer>
              <LineChart data={kpis?.trend ?? []}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="week" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12 }} />
                <Legend />
                <Line type="monotone" dataKey="avg" name="Avg rating" stroke="hsl(var(--primary))" strokeWidth={2.5} />
                <Line type="monotone" dataKey="nps" name="NPS" stroke="hsl(var(--accent))" strokeWidth={2.5} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-border/60 bg-card p-5">
          <h2 className="font-display text-lg font-bold">By category</h2>
          <div className="mt-4 h-64">
            <ResponsiveContainer>
              <BarChart data={(kpis?.byCategory ?? []).map((c) => ({ name: CAT_LABELS[c.category as string] ?? c.category, avg: c.avg, count: c.count }))}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="name" stroke="hsl(var(--muted-foreground))" fontSize={10} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} domain={[0, 5]} />
                <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 12 }} />
                <Bar dataKey="avg" name="Avg rating" fill="hsl(var(--primary))" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-border/60 bg-card">
        <div className="border-b border-border/60 px-5 py-4">
          <h2 className="font-display text-lg font-bold">Recent responses</h2>
          <p className="text-xs text-muted-foreground">{listPage?.meta.total ?? pendingRequests.length} total responses</p>
        </div>
        <ul className="divide-y divide-border/60">
          {pendingRequests.slice(0, 12).map((r) => (
            <li key={r.id} className="flex items-start gap-3 p-4">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-muted text-xs font-bold">
                {(r.customerName ?? "?").split(" ").map((n) => n[0]).join("").slice(0, 2)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold">{r.customerName ?? "Unknown"}</span>
                  {r.rating != null && (
                    <span className="inline-flex items-center gap-0.5 text-warning">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Star key={i} className={`h-3.5 w-3.5 ${i < r.rating! ? "fill-warning" : "opacity-30"}`} />
                      ))}
                    </span>
                  )}
                  {r.npsScore != null && (
                    <span className="rounded-full bg-info/10 px-2 py-0.5 text-[10px] font-bold uppercase text-info">NPS {r.npsScore}</span>
                  )}
                  {r.category && (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                      {CAT_LABELS[r.category]}
                    </span>
                  )}
                </div>
                {r.comment && <p className="mt-1 text-sm text-muted-foreground">"{r.comment}"</p>}
                <p className="mt-1 text-xs text-muted-foreground">{relativeTime(r.submittedAt)}</p>
              </div>
            </li>
          ))}
          {!pendingRequests.length && (
            <li className="p-10 text-center text-sm text-muted-foreground">No responses yet.</li>
          )}
        </ul>
      </section>
    </div>
  );
}
