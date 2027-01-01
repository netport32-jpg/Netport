import { RateStaffCard } from "@/components/customer/RateStaffCard";
import { Link, useLocation } from "react-router-dom";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, MessageCircle, Phone, Mail, Loader2, Send, CheckCircle2, Clock, ChevronRight,
} from "lucide-react";
import { categoryIcon } from "@/components/customer/category-icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { telHref, whatsappHref, formatAppDate } from "@/components/customer/helpers";
import { useBranding } from "@/hooks/use-branding";
import { errorMessage } from "@/lib/api";
import {
  commentOnTicket, createMyTicket, getMyTicket, listMyTickets, listTicketCategories,
  type PortalTicketCategory, type TicketDetail,
} from "@/lib/portal-api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useAuth } from "@/stores/auth";
import type { TicketTemplateField } from "@/lib/advanced-types";
import type { Ticket } from "@/lib/types";

type Step = "list" | "categories" | "form" | "detail";

export default function SupportPage() {
  const qc = useQueryClient();
  const { branding } = useBranding();
  const payOnly = useAuth((s) => s.session?.payOnly);
  // From "Why am I offline?": what the check found goes along with the request.
  const finding = (useLocation().state as { finding?: string } | null)?.finding ?? "";
  const [step, setStep] = useState<Step>(finding ? "categories" : "list");
  const [category, setCategory] = useState<PortalTicketCategory | null>(null);
  const [data, setData] = useState<Record<string, string>>({});
  const [extraDesc, setExtraDesc] = useState("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [comment, setComment] = useState("");

  const { data: tickets, isLoading: ticketsLoading, error: ticketsError, refetch } = useQuery({
    queryKey: ["my-tickets"],
    queryFn: listMyTickets,
  });

  const { data: categories, isLoading: catsLoading, error: catsError, refetch: refetchCats } = useQuery({
    queryKey: ["ticket-categories"],
    queryFn: listTicketCategories,
    enabled: step === "categories" || step === "form",
  });

  const { data: detail, isLoading: detailLoading } = useQuery({
    queryKey: ["my-ticket", detailId],
    queryFn: () => getMyTicket(detailId!),
    enabled: !!detailId && step === "detail",
  });

  const submit = useMutation({
    mutationFn: async () => {
      if (!category) throw new Error("Pick a category first");
      const hasFields = !!category.template?.fields?.length;
      // Without a template, subject/description fields are free-text notes — fold into description.
      const freeform = !hasFields
        ? [data.subject?.trim(), data.description?.trim()].filter(Boolean).join("\n\n")
        : "";
      return createMyTicket({
        categoryId: category.id,
        templateData: hasFields ? data : {},
        description: (hasFields ? extraDesc.trim() : freeform) || undefined,
        priority: category.defaultPriority,
      });
    },
    onSuccess: () => {
      toast({ title: "Ticket submitted", description: "You'll get a notification when there's an update." });
      qc.invalidateQueries({ queryKey: ["my-tickets"] });
      setStep("list");
      setCategory(null);
      setData({});
      setExtraDesc("");
    },
    onError: (err) =>
      toast({ title: "Couldn't submit", description: errorMessage(err), variant: "destructive" }),
  });

  const sendComment = useMutation({
    mutationFn: () => commentOnTicket(detailId!, comment.trim()),
    onSuccess: () => {
      setComment("");
      qc.invalidateQueries({ queryKey: ["my-ticket", detailId] });
      toast({ title: "Reply sent" });
    },
    onError: (err) =>
      toast({ title: "Couldn't send reply", description: errorMessage(err), variant: "destructive" }),
  });

  const activeCategories = (categories ?? []).filter((c) => c.isActive).sort((a, b) => a.sortOrder - b.sortOrder);
  const hasFields = !!category?.template?.fields?.length;
  const missing = category?.template?.fields.filter((f) => f.required && !data[f.key]?.trim()) ?? [];
  const canSubmit = !!category && (
    hasFields
      ? missing.length === 0
      : !!(data.subject?.trim() && data.description?.trim())
  );

  const wa = whatsappHref(branding?.whatsappNumber);
  const phone = telHref(branding?.supportPhone);
  const email = branding?.supportEmail ? `mailto:${branding.supportEmail}` : null;

  const openDetail = (t: Ticket) => {
    setDetailId(t.id);
    setStep("detail");
  };

  const goBack = () => {
    if (step === "form") setStep("categories");
    else if (step === "categories" || step === "detail") {
      setStep("list");
      setDetailId(null);
      setCategory(null);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex items-start gap-2">
        {step !== "list" && (
          <Button variant="ghost" size="icon" className="mt-0.5 h-11 w-11" onClick={goBack} aria-label="Back">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        )}
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {step === "list" && "Support"}
            {step === "categories" && "What do you need?"}
            {step === "form" && (category?.name ?? "New ticket")}
            {step === "detail" && "Ticket"}
          </h1>
          <p className="text-base text-muted-foreground">
            {step === "list" && "Report a fault or ask your ISP for help."}
            {step === "categories" && "Pick a topic — we'll ask the right questions."}
            {step === "form" && (category?.description || "Fill in the details.")}
            {step === "detail" && "Conversation with your ISP."}
          </p>
        </div>
      </header>

      {step === "list" && (
        <>
          <Link
            to="/app/chat"
            className="flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4 transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
              <MessageCircle className="h-5 w-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">Chat with us</span>
              <span className="block text-sm text-muted-foreground">Quick answers, payments and fault checks, any time.</span>
            </span>
            <ChevronRight className="h-5 w-5 text-muted-foreground" aria-hidden />
          </Link>
          {(wa || phone || email) && (
            <section className="grid gap-3 sm:grid-cols-3">
              {wa && (
                <ContactCard icon={MessageCircle} label="WhatsApp" value="Chat now" href={wa} accent="bg-success-soft text-success" />
              )}
              {phone && branding?.supportPhone && (
                <ContactCard icon={Phone} label="Call" value={branding.supportPhone} href={phone} accent="bg-info-soft text-info" />
              )}
              {email && branding?.supportEmail && (
                <ContactCard icon={Mail} label="Email" value={branding.supportEmail} href={email} accent="bg-primary-soft text-primary" />
              )}
            </section>
          )}

          {branding?.supportBanner && (
            <Alert variant="info">
              <AlertDescription>{branding.supportBanner}</AlertDescription>
            </Alert>
          )}

          <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Open a ticket</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  We'll route it to the right team with an SLA target.
                </p>
              </div>
              <Button size="lg" onClick={() => setStep("categories")}>Start</Button>
            </div>
          </section>

          {!payOnly && <RateStaffCard />}

          <section className="rounded-xl border border-border bg-card shadow-xs">
            <div className="border-b border-border px-5 py-4">
              <h2 className="text-lg font-semibold">Your tickets</h2>
            </div>
            {ticketsLoading ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 rounded-lg" />)}
              </div>
            ) : ticketsError ? (
              <div className="p-4">
                <Alert variant="destructive">
                  <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <span>{errorMessage(ticketsError, "Couldn't load tickets.")}</span>
                    <Button size="lg" variant="outline" onClick={() => refetch()}>Retry</Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : !tickets?.length ? (
              <EmptyState
                icon={MessageCircle}
                title="No tickets yet"
                description="When something's wrong with your internet, open a ticket and track progress here."
                className="m-4 border-0"
              />
            ) : (
              <ul className="divide-y divide-border">
                {tickets.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => openDetail(t)}
                      className="flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-accent/40"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{t.subject}</p>
                        <p className="line-clamp-1 text-sm text-muted-foreground">{t.categoryName ?? t.description}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span>{relativeTime(t.createdAt)}</span>
                          {t.slaDueAt && (
                            <span className={cn("inline-flex items-center gap-1", t.slaBreached && "text-danger font-medium")}>
                              <Clock className="h-3 w-3" />
                              SLA {t.slaBreached ? "breached" : `due ${formatAppDate(t.slaDueAt)}`}
                            </span>
                          )}
                        </div>
                      </div>
                      <StatusBadge status={t.slaBreached && t.status !== "resolved" && t.status !== "closed" ? "breached" : t.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {step === "categories" && (
        <section>
          {catsLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}
            </div>
          ) : catsError ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span>{errorMessage(catsError, "Couldn't load categories.")}</span>
                <Button size="lg" variant="outline" onClick={() => refetchCats()}>Retry</Button>
              </AlertDescription>
            </Alert>
          ) : !activeCategories.length ? (
            <EmptyState
              icon={MessageCircle}
              title="Support isn't set up yet"
              description="Your ISP hasn't published ticket categories. Use the phone, WhatsApp, or email contacts above."
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {activeCategories.map((c) => {
                const Icon = categoryIcon(c.icon);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => { setCategory(c); setData(finding && !c.template?.fields?.length ? { description: finding } : {}); setExtraDesc(c.template?.fields?.length ? finding : ""); setStep("form"); }}
                    className="flex min-h-[72px] items-start gap-3 rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary-soft/30"
                  >
                    <span
                      className={cn(
                        "grid h-11 w-11 shrink-0 place-items-center rounded-lg",
                        c.defaultPriority === "high" || c.defaultPriority === "urgent"
                          ? "bg-danger-soft text-danger"
                          : "bg-primary-soft text-primary",
                      )}
                    >
                      <Icon className="h-5 w-5" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold">{c.name}</p>
                      <p className="line-clamp-2 text-sm text-muted-foreground">{c.description}</p>
                      <p className="mt-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                        SLA {c.slaHours}h
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {step === "form" && !category && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>Pick a category before writing a ticket.</span>
            <Button size="lg" variant="outline" onClick={() => setStep("categories")}>Choose category</Button>
          </AlertDescription>
        </Alert>
      )}

      {step === "form" && category && (
        <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs">
          {category.template?.instructions && (
            <Alert variant="info">
              <CheckCircle2 className="h-4 w-4" />
              <AlertDescription>{category.template.instructions}</AlertDescription>
            </Alert>
          )}

          {hasFields ? (
            <div className="space-y-4">
              {category.template!.fields.map((f) => (
                <FieldInput
                  key={f.key}
                  field={f}
                  value={data[f.key] ?? ""}
                  onChange={(v) => setData((d) => ({ ...d, [f.key]: v }))}
                />
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="subject">Subject</Label>
                <Input
                  id="subject"
                  className="h-12 text-base"
                  value={data.subject ?? ""}
                  onChange={(e) => setData((d) => ({ ...d, subject: e.target.value }))}
                  placeholder="e.g. No internet since morning"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="description">Describe the problem</Label>
                <Textarea
                  id="description"
                  rows={4}
                  className="text-base"
                  value={data.description ?? ""}
                  onChange={(e) => setData((d) => ({ ...d, description: e.target.value }))}
                  placeholder="What happens, when it started, anything you've tried…"
                />
              </div>
            </div>
          )}

          {hasFields && (
            <div className="space-y-1.5">
              <Label htmlFor="extra">Anything else? <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Textarea
                id="extra"
                rows={2}
                className="text-base"
                value={extraDesc}
                onChange={(e) => setExtraDesc(e.target.value)}
              />
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Target response: within {category.slaHours} hour{category.slaHours === 1 ? "" : "s"}.
          </p>

          <div className="flex gap-2 pt-2">
            <Button variant="outline" size="lg" onClick={goBack} className="flex-1">Back</Button>
            <Button size="lg" onClick={() => submit.mutate()} disabled={!canSubmit || submit.isPending} className="flex-1">
              {submit.isPending ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Submitting…</>
              ) : (
                <>Submit <Send className="ml-1 h-4 w-4" /></>
              )}
            </Button>
          </div>
        </section>
      )}

      {step === "detail" && (
        <TicketDetailView
          detail={detail}
          loading={detailLoading}
          comment={comment}
          setComment={setComment}
          onSend={() => sendComment.mutate()}
          sending={sendComment.isPending}
        />
      )}
    </div>
  );
}

function TicketDetailView({
  detail, loading, comment, setComment, onSend, sending,
}: {
  detail?: TicketDetail;
  loading: boolean;
  comment: string;
  setComment: (v: string) => void;
  onSend: () => void;
  sending: boolean;
}) {
  if (loading || !detail) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{detail.subject}</h2>
            {detail.categoryName && (
              <p className="text-sm text-muted-foreground">{detail.categoryName}</p>
            )}
          </div>
          <StatusBadge status={detail.slaBreached && detail.status !== "resolved" ? "breached" : detail.status} />
        </div>
        <p className="mt-3 whitespace-pre-wrap text-base">{detail.description}</p>
        {detail.slaDueAt && (
          <p className={cn("mt-3 text-sm", detail.slaBreached ? "text-danger font-medium" : "text-muted-foreground")}>
            <Clock className="mr-1 inline h-3.5 w-3.5" />
            SLA {detail.slaBreached ? "breached" : `due ${formatAppDate(detail.slaDueAt, true)}`}
          </p>
        )}
      </section>

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="border-b border-border px-5 py-3">
          <h3 className="text-base font-semibold">Updates</h3>
        </div>
        <ul className="divide-y divide-border max-h-80 overflow-y-auto">
          {(detail.events ?? []).length === 0 ? (
            <li className="p-5 text-sm text-muted-foreground">No updates yet.</li>
          ) : (
            detail.events.map((e) => (
              <li key={e.id} className="p-4 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="font-semibold">
                    {e.actorName ?? (e.actorType === "customer" ? "You" : e.actorType === "system" ? "System" : "Support")}
                  </p>
                  <span className="text-xs text-muted-foreground">{relativeTime(e.createdAt)}</span>
                </div>
                {e.body && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{e.body}</p>}
              </li>
            ))
          )}
        </ul>
        {detail.status !== "closed" && detail.status !== "resolved" && (
          <div className="border-t border-border p-4 space-y-2">
            <Label htmlFor="reply">Add a reply</Label>
            <Textarea
              id="reply"
              rows={2}
              className="text-base"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Add more detail…"
            />
            <Button
              size="lg"
              className="w-full"
              disabled={!comment.trim() || sending}
              onClick={onSend}
            >
              {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
              Send reply
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: TicketTemplateField; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={field.key}>
        {field.label} {field.required && <span className="text-danger">*</span>}
      </Label>
      {field.type === "textarea" ? (
        <Textarea id={field.key} rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} className="text-base" />
      ) : field.type === "select" ? (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id={field.key} className="h-12 text-base"><SelectValue placeholder="Select…" /></SelectTrigger>
          <SelectContent>
            {(field.options ?? []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={field.key}
          type={field.type === "number" ? "number" : field.type === "date" ? "date" : field.type === "tel" ? "tel" : "text"}
          inputMode={field.type === "tel" ? "numeric" : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder}
          className="h-12 text-base"
        />
      )}
      {field.helpText && <p className="text-xs text-muted-foreground">{field.helpText}</p>}
    </div>
  );
}

function ContactCard({
  icon: Icon, label, value, href, accent,
}: {
  icon: typeof MessageCircle;
  label: string;
  value: string;
  href: string;
  accent: string;
}) {
  return (
    <a
      href={href}
      target={href.startsWith("http") ? "_blank" : undefined}
      rel="noreferrer"
      className="flex min-h-[56px] items-center gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:bg-accent/40"
    >
      <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg ${accent}`}>
        <Icon className="h-5 w-5" aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate text-sm font-semibold">{value}</p>
      </div>
    </a>
  );
}
