import { useEffect } from "react";
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { api, openStream } from "./api";

/** Counts per menu link (only links this person may open), e.g. { "/admin/tickets": 2 }. */
export const liveApi = {
  navCounts: () => api.get<{ counts: Record<string, number> }>("/live/nav-counts"),
};

/** What each "something changed" signal makes stale. Only lists on screen are refetched. */
const TOPIC_KEYS: Record<string, QueryKey[]> = {
  tickets: [["tickets"], ["admin", "customer"], ["dashboard"]],
  inbox: [["inbox"], ["inbox-conv"], ["inbox-waiting"], ["dashboard"]],
  payments: [["admin", "payments"], ["admin", "reversals"], ["admin", "customer"], ["dashboard"], ["admin", "kpis"]],
  approvals: [["approvals"], ["dashboard"]],
  incidents: [["admin", "incidents"], ["network-outage-areas"], ["dashboard"]],
  jobs: [["admin", "jobs"], ["admin", "job"], ["dashboard"]],
  requests: [["admin", "connection-requests"]],
  customers: [["admin", "customer"], ["admin", "job"], ["network-map"]],
};

/** Menu badges: refreshed by live signals, and every 2 minutes as a safety net. */
export function useNavCounts(enabled = true) {
  const { data } = useQuery({ queryKey: ["nav-counts"], queryFn: liveApi.navCounts, enabled, refetchInterval: 120_000, staleTime: 10_000 });
  return data?.counts ?? {};
}

/**
 * Keeps the console current without refreshing the page: one stream per tab tells us what
 * changed (tickets, chats, payments…) and only those lists are fetched again. If the stream
 * drops, it reconnects with a growing pause; while the tab is hidden it is closed.
 */
export function useLiveConsole(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let ctrl: AbortController | null = null;
    let retry = 2_000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const pending = new Set<string>();
    let flush: ReturnType<typeof setTimeout> | null = null;

    const apply = () => {
      flush = null;
      const topics = [...pending];
      pending.clear();
      void qc.invalidateQueries({ queryKey: ["nav-counts"] });
      for (const t of topics) for (const key of TOPIC_KEYS[t] ?? []) void qc.invalidateQueries({ queryKey: key });
    };
    // Bursts (an M-Pesa batch, a bulk resolve) become one refetch.
    const signal = (topic: string) => {
      pending.add(topic);
      flush ??= setTimeout(apply, 1_000);
    };

    const connect = async () => {
      if (stopped || document.hidden) return;
      ctrl = new AbortController();
      try {
        const res = await openStream("/live/stream", ctrl.signal);
        retry = 2_000;
        // Anything may have changed while we were away.
        void qc.invalidateQueries({ queryKey: ["nav-counts"] });
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = block.split("\n").find((l) => l.startsWith("data: "));
            if (!data || block.includes("event: ready")) continue;
            try {
              const msg = JSON.parse(data.slice(6)) as { topic?: string };
              if (msg.topic) signal(msg.topic);
            } catch {
              /* ignore a malformed line */
            }
          }
        }
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
      }
      if (stopped || document.hidden) return;
      timer = setTimeout(() => void connect(), retry);
      retry = Math.min(retry * 2, 60_000);
    };

    const onVisibility = () => {
      if (document.hidden) {
        ctrl?.abort();
        ctrl = null;
      } else if (!ctrl) {
        if (timer) clearTimeout(timer);
        retry = 2_000;
        void connect();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    void connect();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      ctrl?.abort();
      if (timer) clearTimeout(timer);
      if (flush) clearTimeout(flush);
    };
  }, [enabled, qc]);
}
