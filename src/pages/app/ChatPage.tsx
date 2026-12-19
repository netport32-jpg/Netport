import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Loader2, Send, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { errorMessage } from "@/lib/api";
import { myChatApi, type MyChat } from "@/lib/s9-api";
import { useBranding } from "@/hooks/use-branding";
import { cn } from "@/lib/utils";

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-KE", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit" });

/** In-app support chat (§19.4): the ISP's assistant first, a person when needed. */
export default function ChatPage() {
  const qc = useQueryClient();
  const { branding, tenant } = useBranding();
  const isp = branding?.appName || tenant?.name || "Support";
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  const chat = useQuery({
    queryKey: ["my-chat"],
    queryFn: () => myChatApi.get(),
    // Poll quickly while a reply is on its way, slowly otherwise.
    refetchInterval: (q) => (q.state.data?.conversation?.waitingForReply ? 2_000 : 10_000),
  });

  const send = useMutation({
    mutationFn: (text: string) => myChatApi.send(text),
    onMutate: async (text) => {
      await qc.cancelQueries({ queryKey: ["my-chat"] });
      const prev = qc.getQueryData<MyChat>(["my-chat"]);
      if (prev) {
        const seq = (prev.messages.at(-1)?.seq ?? 0) + 0.5;
        qc.setQueryData<MyChat>(["my-chat"], {
          ...prev,
          messages: [...prev.messages, { seq, author: "customer", staffName: null, body: text, createdAt: new Date().toISOString() }],
        });
      }
      setDraft("");
      return { prev, text };
    },
    onError: (_err, _text, ctxt) => {
      if (ctxt?.prev) qc.setQueryData(["my-chat"], ctxt.prev);
      if (ctxt?.text) setDraft(ctxt.text);
    },
    onSuccess: (data) => qc.setQueryData(["my-chat"], data),
  });

  const messages = useMemo(() => chat.data?.messages ?? [], [chat.data]);
  const waiting = chat.data?.conversation?.waitingForReply || send.isPending;
  const withPerson = chat.data?.conversation?.status === "human" || chat.data?.conversation?.status === "waiting";
  const agentName = chat.data?.persona || `${isp} assistant`;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, waiting]);

  const submit = () => {
    const text = draft.trim();
    if (text && !send.isPending) send.mutate(text);
  };

  return (
    <div className="flex h-[calc(100dvh-10rem)] flex-col md:h-[calc(100dvh-6rem)]">
      <header className="pb-3">
        <h1 className="text-2xl font-semibold tracking-tight">Chat with us</h1>
        <p className="text-sm text-muted-foreground">
          {withPerson
            ? "A member of our support team is handling this chat."
            : chat.data?.assistantOn === false
              ? "Our support team reads every message and replies here."
              : `${agentName} answers right away and passes you to a person when needed.`}
        </p>
      </header>

      <div className="flex-1 overflow-y-auto rounded-xl border border-border bg-card p-4" role="log" aria-live="polite" aria-label="Conversation">
        {chat.isLoading ? (
          <div className="space-y-3">{[1, 2].map((i) => <Skeleton key={i} className="h-12 w-2/3 rounded-2xl" />)}</div>
        ) : chat.error ? (
          <Alert variant="destructive"><AlertDescription>{errorMessage(chat.error, "Couldn't load the chat.")}</AlertDescription></Alert>
        ) : messages.length === 0 ? (
          <div className="grid h-full place-items-center text-center">
            <div className="max-w-xs space-y-2">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-primary/10 text-primary"><Bot className="h-6 w-6" /></span>
              <p className="font-medium">How can we help?</p>
              <p className="text-sm text-muted-foreground">Try "my internet is down", "send me my receipt" or "nataka kulipa".</p>
            </div>
          </div>
        ) : (
          <ul className="space-y-3">
            {messages.map((m) => {
              const mine = m.author === "customer";
              return (
                <li key={m.seq} className={cn("flex gap-2", mine ? "justify-end" : "justify-start")}>
                  {!mine && (
                    <span className="mt-1 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground" aria-hidden>
                      {m.author === "staff" ? <UserRound className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                    </span>
                  )}
                  <div className={cn("max-w-[80%] rounded-2xl px-3.5 py-2 text-sm", mine ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm bg-muted")}>
                    {!mine && <p className="mb-0.5 text-xs font-medium text-muted-foreground">{m.author === "staff" ? (m.staffName ?? "Support") : agentName}</p>}
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    <p className={cn("mt-1 text-right text-[11px]", mine ? "text-primary-foreground/70" : "text-muted-foreground")}>{time(m.createdAt)}</p>
                  </div>
                </li>
              );
            })}
            {waiting && (
              <li className="flex items-center gap-2 text-sm text-muted-foreground" aria-label="Reply on its way">
                <Loader2 className="h-4 w-4 animate-spin" /> {withPerson ? "Waiting for our team…" : "Typing…"}
              </li>
            )}
          </ul>
        )}
        <div ref={endRef} />
      </div>

      {send.error && <p className="mt-2 text-sm text-danger">{errorMessage(send.error, "Message not sent. Try again.")}</p>}
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value.slice(0, 2000))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Type your message"
          rows={1}
          className="min-h-11 resize-none"
          aria-label="Message"
        />
        <Button type="submit" size="icon" className="h-11 w-11 shrink-0" disabled={!draft.trim() || send.isPending} aria-label="Send">
          {send.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </form>
    </div>
  );
}
