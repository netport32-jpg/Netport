import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { STATUS_COMPONENTS, statusApi, type StatusComponent, type StatusPost, type StatusSeverity } from "@/lib/s10-api";

const KEY = ["plat", "status-posts"];
const SEVERITY: Record<StatusSeverity, string> = { maintenance: "Planned maintenance", minor: "Some problems", major: "Not working" };
const at = (iso: string) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });

/** Notices on NetPort's public status page. */
export default function PlatformStatusPage() {
  const q = useQuery({ queryKey: KEY, queryFn: statusApi.posts });
  const [editing, setEditing] = useState<StatusPost | "new" | null>(null);
  const [closing, setClosing] = useState<StatusPost | null>(null);
  const rows = q.data ?? [];
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Status page</h1>
          <p className="text-sm text-muted-foreground">Anyone can read these notices. The router line turns red by itself when no hub answers.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <a href="/status/netport" target="_blank" rel="noreferrer">
              <ExternalLink className="mr-2 h-4 w-4" /> View page
            </a>
          </Button>
          <Button onClick={() => setEditing("new")}>
            <Plus className="mr-2 h-4 w-4" /> New notice
          </Button>
        </div>
      </header>
      {q.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : q.isError ? (
        <EmptyState title="Could not load notices" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Retry</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState title="No notices" description="Post one when something is down or you plan maintenance." />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border/60 bg-card">
          {rows.map((p) => (
            <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {p.title}
                  <StatusBadge status="lead" label={p.resolvedAt ? "Over" : SEVERITY[p.severity]} tone={p.resolvedAt ? "neutral" : p.severity === "major" ? "danger" : p.severity === "minor" ? "warning" : "info"} />
                </p>
                <p className="text-xs text-muted-foreground">
                  {at(p.startsAt)}
                  {p.resolvedAt ? ` to ${at(p.resolvedAt)}` : ""} · {p.components.map((c) => STATUS_COMPONENTS[c]).join(", ")}
                </p>
              </div>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                  Edit
                </Button>
                {!p.resolvedAt && (
                  <Button size="sm" variant="outline" onClick={() => setClosing(p)}>
                    Mark as over
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>{editing && <PostForm post={editing === "new" ? null : editing} onDone={() => setEditing(null)} />}</DialogContent>
      </Dialog>
      <Dialog open={!!closing} onOpenChange={(o) => !o && setClosing(null)}>
        <DialogContent>{closing && <CloseForm post={closing} onDone={() => setClosing(null)} />}</DialogContent>
      </Dialog>
    </div>
  );
}

function useSave(fn: () => Promise<StatusPost>, done: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast.success("Status page updated");
      void qc.invalidateQueries({ queryKey: KEY });
      done();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

function PostForm({ post, onDone }: { post: StatusPost | null; onDone: () => void }) {
  const [title, setTitle] = useState(post?.title ?? "");
  const [body, setBody] = useState(post?.body ?? "");
  const [severity, setSeverity] = useState<StatusSeverity>(post?.severity ?? "minor");
  const [components, setComponents] = useState<StatusComponent[]>(post?.components ?? []);
  const [startsAt, setStartsAt] = useState("");
  const save = useSave(() => {
    const b = { title: title.trim(), body: body.trim(), severity, components };
    return post ? statusApi.updatePost(post.id, b) : statusApi.createPost({ ...b, ...(startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}) });
  }, onDone);
  const ok = title.trim().length >= 3 && body.trim().length >= 3 && components.length > 0;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{post ? "Edit notice" : "New notice"}</DialogTitle>
        <DialogDescription>Say what isn't working and what to do meanwhile. Don't name an ISP.</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="sp-title">Title</Label>
          <Input id="sp-title" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sp-body">Message</Label>
          <Textarea id="sp-body" maxLength={2000} rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sp-sev">How bad</Label>
          <Select value={severity} onValueChange={(v) => setSeverity(v as StatusSeverity)}>
            <SelectTrigger id="sp-sev">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(SEVERITY) as StatusSeverity[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {SEVERITY[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">What is affected</legend>
          {(Object.keys(STATUS_COMPONENTS) as StatusComponent[]).map((c) => (
            <div key={c} className="flex items-center gap-2">
              <Checkbox id={`sp-${c}`} checked={components.includes(c)} onCheckedChange={(on) => setComponents((s) => (on ? [...s, c] : s.filter((x) => x !== c)))} />
              <Label htmlFor={`sp-${c}`} className="font-normal">
                {STATUS_COMPONENTS[c]}
              </Label>
            </div>
          ))}
        </fieldset>
        {!post && (
          <div className="space-y-1.5">
            <Label htmlFor="sp-start">Starts (leave empty for now)</Label>
            <Input id="sp-start" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </div>
        )}
      </div>
      <DialogFooter>
        <Button disabled={!ok || save.isPending} onClick={() => save.mutate()}>
          {post ? "Save" : "Post"}
        </Button>
      </DialogFooter>
    </>
  );
}

function CloseForm({ post, onDone }: { post: StatusPost; onDone: () => void }) {
  const [resolution, setResolution] = useState("");
  const save = useSave(() => statusApi.updatePost(post.id, { resolved: true, resolution: resolution.trim() || null }), onDone);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{post.title}</DialogTitle>
        <DialogDescription>It moves to the history on the public page.</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="sp-res">What was fixed (optional)</Label>
        <Textarea id="sp-res" maxLength={2000} value={resolution} onChange={(e) => setResolution(e.target.value)} />
      </div>
      <DialogFooter>
        <Button disabled={save.isPending} onClick={() => save.mutate()}>
          Mark as over
        </Button>
      </DialogFooter>
    </>
  );
}
