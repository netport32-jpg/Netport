import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ExternalLink, Eye, Globe, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import {
  BLANK_HTTP_SPEC,
  connectorKeys,
  SENDER_STATUS_LABEL,
  SMS_ROUTE_CLASSES,
  smsGatewaysApi,
  type HttpSmsSpec,
  type SenderIdStatus,
  type SmsGateway,
  type SmsPreset,
  type SmsRouteClass,
} from "@/lib/sms-gateways-api";

const MASK = "••••••••";

/** JSON text the editor holds for headers, query and body. */
function parseObject(label: string, text: string, flat: boolean): Record<string, unknown> {
  const t = text.trim();
  if (!t) return {};
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${label} must be a JSON object, like {"to": "{{to}}"}`);
  if (flat && Object.values(v).some((x) => typeof x === "object" && x !== null)) throw new Error(`${label} must be flat (no nested objects)`);
  return v as Record<string, unknown>;
}
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const pretty = (v: unknown) => (v && Object.keys(v as object).length ? JSON.stringify(v, null, 2) : "");

interface EditorState {
  method: "GET" | "POST";
  url: string;
  bodyFormat: "json" | "form" | "none";
  headers: string;
  query: string;
  body: string;
  authType: "none" | "basic" | "bearer";
  authUser: string;
  authPass: string;
  authToken: string;
  successPaths: string;
  successEquals: string;
  messageIdPaths: string;
  inboundFrom: string;
  inboundText: string;
  dlrId: string;
  dlrStatus: string;
  dlrDelivered: string;
  dlrFailed: string;
}

function toEditor(spec: HttpSmsSpec): EditorState {
  const auth = spec.auth ?? { type: "none" };
  return {
    method: spec.method,
    url: spec.url,
    bodyFormat: spec.bodyFormat,
    headers: pretty(spec.headers),
    query: pretty(spec.query),
    body: pretty(spec.body),
    authType: auth.type,
    authUser: auth.type === "basic" ? auth.username : "",
    authPass: auth.type === "basic" ? auth.password : "",
    authToken: auth.type === "bearer" ? auth.token : "",
    successPaths: (spec.success?.paths ?? []).join(", "),
    successEquals: (spec.success?.equals ?? []).join(", "),
    messageIdPaths: (spec.messageIdPaths ?? []).join(", "),
    inboundFrom: spec.inbound?.from ?? "",
    inboundText: spec.inbound?.text ?? "",
    dlrId: spec.dlr?.id ?? "",
    dlrStatus: spec.dlr?.status ?? "",
    dlrDelivered: (spec.dlr?.delivered ?? []).join(", "),
    dlrFailed: (spec.dlr?.failed ?? []).join(", "),
  };
}

function fromEditor(e: EditorState): HttpSmsSpec {
  const spec: HttpSmsSpec = {
    method: e.method,
    url: e.url.trim(),
    bodyFormat: e.method === "GET" ? "none" : e.bodyFormat,
    headers: parseObject("Headers", e.headers, true) as Record<string, string>,
    query: parseObject("Query", e.query, true) as Record<string, string>,
  };
  if (spec.bodyFormat !== "none") spec.body = parseObject("Body", e.body, spec.bodyFormat === "form") as HttpSmsSpec["body"];
  if (e.authType === "basic") spec.auth = { type: "basic", username: e.authUser, password: e.authPass };
  else if (e.authType === "bearer") spec.auth = { type: "bearer", token: e.authToken };
  else spec.auth = { type: "none" };
  if (list(e.successPaths).length) spec.success = { paths: list(e.successPaths), equals: list(e.successEquals) };
  if (list(e.messageIdPaths).length) spec.messageIdPaths = list(e.messageIdPaths);
  if (e.inboundFrom.trim() && e.inboundText.trim()) spec.inbound = { from: e.inboundFrom.trim(), text: e.inboundText.trim() };
  if (e.dlrId.trim() && e.dlrStatus.trim()) spec.dlr = { id: e.dlrId.trim(), status: e.dlrStatus.trim(), delivered: list(e.dlrDelivered), failed: list(e.dlrFailed) };
  return spec;
}

export interface SmsGatewayDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Editing how an existing gateway connects; absent = adding a new one. */
  gateway?: SmsGateway | null;
  onSaved: (g: SmsGateway) => void;
}

/**
 * Add an SMS gateway, or change how one connects (§18). Pick a checked provider preset, or describe
 * any HTTP API with placeholders. Keys are write-only: a saved key is never shown again.
 */
export function SmsGatewayDialog({ open, onOpenChange, gateway, onSaved }: SmsGatewayDialogProps) {
  const editing = !!gateway;
  const { data: presets } = useQuery({ queryKey: ["admin", "sms-presets"], queryFn: smsGatewaysApi.presets, enabled: open, staleTime: 3600_000 });
  const [provider, setProvider] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [config, setConfig] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [senderId, setSenderId] = useState("");
  const [senderStatus, setSenderStatus] = useState<SenderIdStatus>("unknown");
  const [classes, setClasses] = useState<SmsRouteClass[]>(["transactional", "marketing"]);
  const [editor, setEditor] = useState<EditorState>(() => toEditor(BLANK_HTTP_SPEC));
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProvider(gateway?.provider ?? null);
    setName(gateway?.name ?? "");
    setConfig(gateway?.config ?? {});
    setSecrets({});
    setSenderId(gateway?.senderId ?? "");
    setSenderStatus(gateway?.senderIdStatus ?? "unknown");
    setClasses(gateway?.classes ?? ["transactional", "marketing"]);
    setEditor(toEditor(gateway?.spec ?? BLANK_HTTP_SPEC));
    setPreview(null);
  }, [open, gateway]);

  const preset: SmsPreset | null = useMemo(() => (provider && provider !== "http" ? (presets?.find((p) => p.key === provider) ?? null) : null), [presets, provider]);

  /** For the generic connector the needed values follow from the placeholders typed so far. */
  const httpKeys = useMemo(() => {
    try {
      return connectorKeys(fromEditor(editor));
    } catch {
      return { config: [] as string[], secret: [] as string[] };
    }
  }, [editor]);
  const savedSecret = (key: string) => !!gateway?.secretKeys.includes(key);

  const buildConnection = () => {
    const spec = provider === "http" ? fromEditor(editor) : null;
    const cfgKeys = provider === "http" ? httpKeys.config : (preset?.fields.filter((f) => !f.secret).map((f) => f.key) ?? []);
    const cleanConfig = Object.fromEntries(cfgKeys.map((k) => [k, (config[k] ?? "").trim()]).filter(([, v]) => v !== ""));
    // Only keys typed in this dialog are sent; blank means "keep the saved one".
    const changedSecrets = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== ""));
    return { provider: provider!, spec, config: cleanConfig, ...(Object.keys(changedSecrets).length ? { secrets: changedSecrets } : {}), senderId: senderId.trim() || null };
  };

  const save = useMutation({
    mutationFn: async () => {
      const conn = buildConnection();
      if (editing) return smsGatewaysApi.connection(gateway!.id, conn);
      return smsGatewaysApi.create({ ...conn, name: name.trim(), classes, senderIdStatus: senderStatus });
    },
    onSuccess: (g) => {
      toast({ title: editing ? "Connection saved" : `“${g.name}” added`, description: "Send a test SMS to switch it on." });
      onSaved(g);
      onOpenChange(false);
    },
    onError: (e) => toast({ title: "Couldn't save the gateway", description: errorMessage(e), variant: "destructive" }),
  });

  const runPreview = useMutation({
    mutationFn: () => smsGatewaysApi.preview(fromEditor(editor), config),
    onSuccess: (r) => setPreview(r.url ?? `Can't build the address: ${r.error ?? "check the placeholders"}`),
    onError: (e) => setPreview(errorMessage(e)),
  });

  const set = <K extends keyof EditorState>(k: K, v: EditorState[K]) => {
    setEditor((s) => ({ ...s, [k]: v }));
    setPreview(null);
  };

  const missingRequired = (() => {
    if (!provider) return true;
    if (!editing && name.trim().length < 2) return true;
    if (preset) {
      for (const f of preset.fields) {
        if (!f.required) continue;
        if (f.secret ? !(secrets[f.key] || savedSecret(f.key)) : !(config[f.key] ?? "").trim()) return true;
      }
      if (preset.senderRequired && !senderId.trim()) return true;
    }
    if (provider === "http") {
      if (!editor.url.startsWith("https://")) return true;
      if (httpKeys.config.some((k) => !(config[k] ?? "").trim())) return true;
      if (httpKeys.secret.some((k) => !(secrets[k] || savedSecret(k)))) return true;
    }
    return classes.length === 0;
  })();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? `Change how “${gateway!.name}” connects` : "Add an SMS gateway"}</DialogTitle>
          <DialogDescription>
            {provider === null
              ? "Pick your SMS provider. If it isn't listed, describe its API with the generic connector."
              : "Keys are stored encrypted and never shown again. The gateway stays off until a test SMS gets through."}
          </DialogDescription>
        </DialogHeader>

        {provider === null ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {(presets ?? []).map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => {
                  setProvider(p.key);
                  if (!name) setName(p.name);
                }}
                className="rounded-lg border border-border p-3 text-left transition-colors hover:border-primary hover:bg-primary-soft/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <p className="font-semibold">{p.name}</p>
                <p className="text-xs text-muted-foreground">
                  {p.supportsInbound ? "Sends and receives replies" : "Sends only"} · checked against their docs {p.checkedOn}
                </p>
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setProvider("http");
                if (!name) setName("My SMS provider");
              }}
              className="rounded-lg border border-dashed border-border p-3 text-left transition-colors hover:border-primary hover:bg-primary-soft/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:col-span-2"
            >
              <p className="flex items-center gap-2 font-semibold">
                <Globe className="h-4 w-4" /> Other provider (generic HTTP)
              </p>
              <p className="text-xs text-muted-foreground">Onfon, Mobitech, TalkSasa or any provider with an HTTPS API: fill in its address and fields.</p>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {!editing && (
              <Button variant="ghost" size="sm" className="-ml-2" onClick={() => setProvider(null)}>
                <ArrowLeft className="mr-1 h-4 w-4" /> Choose another provider
              </Button>
            )}
            {!editing && (
              <div className="space-y-1.5">
                <Label htmlFor="gw-name">Name</Label>
                <Input id="gw-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
              </div>
            )}

            {preset && (
              <div className="space-y-3">
                <a href={preset.docsUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                  {preset.name} API docs <ExternalLink className="h-3 w-3" />
                </a>
                {preset.fields.map((f) => (
                  <div key={f.key} className="space-y-1.5">
                    <Label htmlFor={`f-${f.key}`}>
                      {f.label}
                      {!f.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
                    </Label>
                    {f.secret ? (
                      <Input
                        id={`f-${f.key}`}
                        type="password"
                        autoComplete="off"
                        placeholder={savedSecret(f.key) ? `${MASK} (saved; type to replace)` : ""}
                        value={secrets[f.key] ?? ""}
                        onChange={(e) => setSecrets((s) => ({ ...s, [f.key]: e.target.value }))}
                      />
                    ) : (
                      <Input id={`f-${f.key}`} value={config[f.key] ?? ""} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} />
                    )}
                    {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
                  </div>
                ))}
              </div>
            )}

            {provider === "http" && (
              <HttpConnectorEditor
                editor={editor}
                set={set}
                onPreview={() => runPreview.mutate()}
                previewing={runPreview.isPending}
                preview={preview}
              />
            )}

            {provider === "http" && (httpKeys.config.length > 0 || httpKeys.secret.length > 0) && (
              <div className="space-y-3 rounded-lg border border-border bg-surface-sunken p-3">
                <p className="text-xs font-semibold text-muted-foreground">Values for your placeholders</p>
                {httpKeys.config.map((k) => (
                  <div key={`c-${k}`} className="space-y-1.5">
                    <Label htmlFor={`c-${k}`}>
                      <code className="text-xs">{`{{config.${k}}}`}</code>
                    </Label>
                    <Input id={`c-${k}`} value={config[k] ?? ""} onChange={(e) => setConfig((c) => ({ ...c, [k]: e.target.value }))} />
                  </div>
                ))}
                {httpKeys.secret.map((k) => (
                  <div key={`s-${k}`} className="space-y-1.5">
                    <Label htmlFor={`s-${k}`}>
                      <code className="text-xs">{`{{secret.${k}}}`}</code> <span className="font-normal text-muted-foreground">(stored encrypted)</span>
                    </Label>
                    <Input
                      id={`s-${k}`}
                      type="password"
                      autoComplete="off"
                      placeholder={savedSecret(k) ? `${MASK} (saved; type to replace)` : ""}
                      value={secrets[k] ?? ""}
                      onChange={(e) => setSecrets((s) => ({ ...s, [k]: e.target.value }))}
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="gw-sender">
                  Sender ID{preset && !preset.senderRequired && <span className="font-normal text-muted-foreground"> (optional)</span>}
                </Label>
                <Input id="gw-sender" value={senderId} maxLength={20} onChange={(e) => setSenderId(e.target.value)} placeholder="e.g. ACME_NET" />
              </div>
              {!editing && (
                <div className="space-y-1.5">
                  <Label>Is the sender ID registered?</Label>
                  <Select value={senderStatus} onValueChange={(v) => setSenderStatus(v as SenderIdStatus)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(SENDER_STATUS_LABEL) as SenderIdStatus[]).map((s) => (
                        <SelectItem key={s} value={s}>
                          {SENDER_STATUS_LABEL[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {!editing && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Use it for</legend>
                {SMS_ROUTE_CLASSES.map((c) => (
                  <label key={c.value} className="flex cursor-pointer items-start gap-2 text-sm">
                    <Checkbox
                      checked={classes.includes(c.value)}
                      onCheckedChange={(v) => setClasses((cur) => (v ? [...new Set([...cur, c.value])] : cur.filter((x) => x !== c.value)))}
                      className="mt-0.5"
                    />
                    <span>
                      {c.label} <span className="text-xs text-muted-foreground">— {c.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        )}

        {provider !== null && (
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                try {
                  buildConnection();
                  save.mutate();
                } catch (e) {
                  toast({ title: "Check the connector", description: errorMessage(e), variant: "destructive" });
                }
              }}
              disabled={missingRequired || save.isPending}
            >
              <MessageSquare className="mr-1 h-4 w-4" />
              {save.isPending ? "Saving…" : editing ? "Save connection" : "Add gateway"}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

function HttpConnectorEditor({
  editor: e,
  set,
  onPreview,
  previewing,
  preview,
}: {
  editor: EditorState;
  set: <K extends keyof EditorState>(k: K, v: EditorState[K]) => void;
  onPreview: () => void;
  previewing: boolean;
  preview: string | null;
}) {
  return (
    <div className="space-y-3">
      <p className="rounded-lg border border-border bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
        Placeholders: <code>{"{{to}}"}</code> (2547…), <code>{"{{to_e164}}"}</code> (+2547…), <code>{"{{to_local}}"}</code> (07…), <code>{"{{message}}"}</code>,{" "}
        <code>{"{{sender}}"}</code>, <code>{"{{ref}}"}</code>, <code>{"{{config.name}}"}</code> for settings and <code>{"{{secret.name}}"}</code> for keys.
      </p>
      <div className="grid gap-3 sm:grid-cols-[110px_1fr]">
        <div className="space-y-1.5">
          <Label>Method</Label>
          <Select value={e.method} onValueChange={(v) => set("method", v as EditorState["method"])}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="POST">POST</SelectItem>
              <SelectItem value="GET">GET</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gw-url">Address (https only)</Label>
          <div className="flex gap-2">
            <Input id="gw-url" value={e.url} onChange={(ev) => set("url", ev.target.value)} placeholder="https://api.provider.co.ke/sms/send" />
            <Button type="button" variant="outline" size="icon" onClick={onPreview} disabled={previewing} aria-label="Preview the address">
              <Eye className="h-4 w-4" />
            </Button>
          </div>
          {preview && <p className="break-all font-mono text-xs text-muted-foreground">{preview}</p>}
        </div>
      </div>
      {e.method === "POST" && (
        <div className="space-y-1.5">
          <Label>Body format</Label>
          <Select value={e.bodyFormat} onValueChange={(v) => set("bodyFormat", v as EditorState["bodyFormat"])}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="json">JSON</SelectItem>
              <SelectItem value="form">Form (application/x-www-form-urlencoded)</SelectItem>
              <SelectItem value="none">No body</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {e.method === "POST" && e.bodyFormat !== "none" && (
        <JsonField label="Body" value={e.body} onChange={(v) => set("body", v)} rows={6} placeholder={'{\n  "to": "{{to}}",\n  "message": "{{message}}"\n}'} />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <JsonField label="Query parameters (optional)" value={e.query} onChange={(v) => set("query", v)} rows={3} placeholder={'{ "username": "{{config.username}}" }'} />
        <JsonField label="Headers (optional)" value={e.headers} onChange={(v) => set("headers", v)} rows={3} placeholder={'{ "X-API-Key": "{{secret.apiKey}}" }'} />
      </div>
      <div className="grid gap-3 sm:grid-cols-[150px_1fr]">
        <div className="space-y-1.5">
          <Label>Sign-in</Label>
          <Select value={e.authType} onValueChange={(v) => set("authType", v as EditorState["authType"])}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None / in fields</SelectItem>
              <SelectItem value="basic">Basic auth</SelectItem>
              <SelectItem value="bearer">Bearer token</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {e.authType === "basic" && (
          <div className="grid grid-cols-2 gap-2 self-end">
            <Input aria-label="Username" value={e.authUser} onChange={(ev) => set("authUser", ev.target.value)} placeholder="{{config.username}}" />
            <Input aria-label="Password" value={e.authPass} onChange={(ev) => set("authPass", ev.target.value)} placeholder="{{secret.password}}" />
          </div>
        )}
        {e.authType === "bearer" && (
          <Input aria-label="Token" className="self-end" value={e.authToken} onChange={(ev) => set("authToken", ev.target.value)} placeholder="{{secret.token}}" />
        )}
      </div>
      <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
        <legend className="px-1 text-xs font-semibold text-muted-foreground">How to read the reply</legend>
        <TextField label="Success field (path)" value={e.successPaths} onChange={(v) => set("successPaths", v)} placeholder="responses.0.response-code" hint="Leave blank to trust the HTTP status alone." />
        <TextField label="…equals one of" value={e.successEquals} onChange={(v) => set("successEquals", v)} placeholder="200, Success" />
        <TextField label="Message ID field" value={e.messageIdPaths} onChange={(v) => set("messageIdPaths", v)} placeholder="responses.0.messageid" />
      </fieldset>
      <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
        <legend className="px-1 text-xs font-semibold text-muted-foreground">Replies and delivery reports (optional)</legend>
        <TextField label="Reply: sender field" value={e.inboundFrom} onChange={(v) => set("inboundFrom", v)} placeholder="from" hint="Lets customers reply STOP or BAL." />
        <TextField label="Reply: text field" value={e.inboundText} onChange={(v) => set("inboundText", v)} placeholder="text" />
        <TextField label="Report: message ID field" value={e.dlrId} onChange={(v) => set("dlrId", v)} placeholder="id" />
        <TextField label="Report: status field" value={e.dlrStatus} onChange={(v) => set("dlrStatus", v)} placeholder="status" />
        <TextField label="Delivered values" value={e.dlrDelivered} onChange={(v) => set("dlrDelivered", v)} placeholder="DeliveredToTerminal, Success" />
        <TextField label="Failed values" value={e.dlrFailed} onChange={(v) => set("dlrFailed", v)} placeholder="Failed, Rejected" />
      </fieldset>
    </div>
  );
}

function JsonField({ label, value, onChange, rows, placeholder }: { label: string; value: string; onChange: (v: string) => void; rows: number; placeholder: string }) {
  const id = `json-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} rows={rows} placeholder={placeholder} className="font-mono text-xs" spellCheck={false} />
    </div>
  );
}

function TextField({ label, value, onChange, placeholder, hint }: { label: string; value: string; onChange: (v: string) => void; placeholder: string; hint?: string }) {
  const id = `tf-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-8 font-mono text-xs" />
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}
