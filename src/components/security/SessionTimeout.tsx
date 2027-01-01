import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { logout } from "@/lib/api";
import { securityApi } from "@/lib/security";
import type { SessionTimeLeft } from "@/lib/types";
import { personOf, useAuth } from "@/stores/auth";

/** Tell the server at most this often that someone is using the page. */
const REPORT_MS = 60_000;
const WARN_MS = 60_000;
const SAVE_WORK_MS = 5 * 60_000;
const RETRY_MS = 10_000;
/** Things only a person does. Scrolling is left out: pages also scroll by themselves. */
const EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

type Shared = { person: string; left: SessionTimeLeft } | { support: true };

/**
 * Automatic sign-out for staff and the platform team. The server decides when a sign-in is over;
 * this tells it when a person used the page, and warns a minute ahead. Mounted once.
 */
export function SessionTimeout() {
  const person = useAuth((s) => (s.session?.limits && !s.session.support ? personOf(s.session) : null));
  const support = useAuth((s) => !!s.session?.support);
  if (support) return <SupportTab />;
  return person ? <Watch key={person} person={person} /> : null;
}

/** Working inside an ISP's console keeps the platform tab that opened it signed in. */
function SupportTab() {
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const tabs = new BroadcastChannel("netport-activity");
    let last = 0;
    const stop = onActivity(() => {
      if (Date.now() - last < REPORT_MS / 2) return;
      last = Date.now();
      tabs.postMessage({ support: true } satisfies Shared);
    });
    return () => {
      stop();
      tabs.close();
    };
  }, []);
  return null;
}

function onActivity(fn: () => void): () => void {
  let at = "";
  const heard = (e: Event) => {
    if (e.type === "pointermove") {
      // Browsers also send this when the page moves under a mouse nobody touches.
      const { screenX, screenY } = e as PointerEvent;
      const before = at;
      at = `${screenX},${screenY}`;
      if (!before || before === at) return;
    }
    fn();
  };
  for (const name of EVENTS) window.addEventListener(name, heard, { capture: true, passive: true });
  return () => EVENTS.forEach((name) => window.removeEventListener(name, heard, { capture: true }));
}

function Watch({ person }: { person: string }) {
  /** Seconds shown in the dialog; null while it is closed. */
  const [left, setLeft] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const [staying, setStaying] = useState(false);
  const stay = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("netport-activity");
    // Moments on this device's clock, set from lengths of time the server gave. If the clock jumps
    // or the laptop slept, the server is asked before anything happens.
    let idleAt = Infinity;
    let maxAt = Infinity;
    let usedAt = 0;
    let sentAt = 0;
    let asking = false;
    let askAgainAt = 0;
    let open = false;
    let stopped = false;

    const show = (seconds: number | null) => {
      open = seconds !== null;
      setLeft(seconds);
    };
    const set = (l: SessionTimeLeft | null | undefined) => {
      if (!l) return;
      idleAt = Date.now() + l.idleLeft * 1000;
      maxAt = Date.now() + l.maxLeft * 1000;
      if (idleAt - Date.now() > WARN_MS) show(null);
    };
    /** Asks the server; it signs us out in src/lib/api.ts when it says the session is over. */
    const ask = async (call: () => Promise<SessionTimeLeft | null>): Promise<boolean> => {
      asking = true;
      try {
        const l = await call();
        if (stopped) return true;
        set(l);
        setOffline(false);
        if (l) tabs?.postMessage({ person, left: l } satisfies Shared);
        return true;
      } catch {
        // Ended in another tab first: the reason is the same one.
        if (!useAuth.getState().session) useAuth.setState((s) => ({ ended: s.ended ?? (Date.now() >= maxAt ? "max" : "idle") }));
        else if (!stopped) setOffline(true);
        return false;
      } finally {
        asking = false;
      }
    };
    const report = async () => {
      const used = usedAt;
      sentAt = Date.now();
      // Not heard by the server: say it again at the next turn.
      if ((await ask(() => securityApi.reportActivity(Math.min(3600, Math.max(0, Math.round((Date.now() - used) / 1000)))))) && usedAt === used) usedAt = 0;
    };
    const check = () => ask(securityApi.timeLeft);
    stay.current = async () => {
      usedAt = Date.now();
      await report();
    };

    const tick = async () => {
      if (asking || stopped) return;
      const now = Date.now();
      if (usedAt && now - sentAt >= REPORT_MS && !open) return void report();
      const end = Math.min(idleAt, maxAt);
      if (now >= end) {
        if (now < askAgainAt) return;
        askAgainAt = now + RETRY_MS;
        // Nobody to ask: what is on the screen must not stay there for the next person.
        if (!(await check()) && !stopped && useAuth.getState().session) useAuth.getState().clear(now >= maxAt ? "max" : "idle");
        return;
      }
      if (maxAt - now <= SAVE_WORK_MS) {
        toast.warning("You will be signed out soon", {
          id: "session-max",
          description: "You have been signed in for a long time. Save your work, then sign in again.",
          duration: Infinity,
          closeButton: true,
        });
        maxWarned = true;
      }
      if (idleAt - now > WARN_MS) return open ? show(null) : undefined;
      if (!open && now >= askAgainAt) {
        // Another tab or a slept laptop may have changed the answer.
        askAgainAt = now + RETRY_MS;
        await check();
        if (stopped || idleAt - Date.now() > WARN_MS) return;
      }
      show(Math.max(0, Math.ceil((idleAt - Date.now()) / 1000)));
    };
    let maxWarned = false;

    const stopListening = onActivity(() => {
      // While the question is on the screen, only its button is an answer.
      if (open) return;
      usedAt = Date.now();
      if (usedAt - sentAt >= REPORT_MS && !asking) void report();
    });
    tabs?.addEventListener("message", ({ data }: MessageEvent<Shared>) => {
      if ("support" in data) {
        if (person.startsWith("platform_owner:")) void stay.current();
      } else if (data.person === person) set(data.left);
    });
    const unsubscribe = useAuth.subscribe((s, before) => s.session !== before.session && set(s.session?.limits));
    const timer = setInterval(() => void tick(), 1000);
    const now = () => void tick();
    document.addEventListener("visibilitychange", now);
    window.addEventListener("focus", now);
    window.addEventListener("online", now);

    set(useAuth.getState().session?.limits);
    // Also starts the clock of a sign-in from before these limits existed.
    void check();
    return () => {
      stopped = true;
      clearInterval(timer);
      stopListening();
      unsubscribe();
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener("focus", now);
      window.removeEventListener("online", now);
      tabs?.close();
      if (maxWarned) toast.dismiss("session-max");
    };
  }, [person]);

  const onStay = async () => {
    setStaying(true);
    await stay.current();
    setStaying(false);
  };
  const open = left !== null;
  // Seen on the tab when they are looking at another one.
  useEffect(() => {
    if (!open) return;
    const title = document.title;
    document.title = "Signing out soon";
    return () => void (document.title = title);
  }, [open]);

  return (
    <AlertDialog open={open}>
      <AlertDialogContent
        className="max-w-md"
        onEscapeKeyDown={(e) => {
          e.preventDefault();
          void onStay();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>You will be signed out in 1 minute</AlertDialogTitle>
          <AlertDialogDescription>You have been away for a while. Stay signed in to keep what you are working on.</AlertDialogDescription>
        </AlertDialogHeader>
        {/* Not read out every second: the title already says how long. */}
        <p className="text-center text-3xl font-semibold tabular-nums sm:text-left" aria-hidden>
          {left} s
        </p>
        {offline && (
          <p role="alert" className="text-sm text-danger">
            We can't reach the server. Check your connection, then press Stay signed in again.
          </p>
        )}
        <AlertDialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => void logout()}>
            Sign out now
          </Button>
          <Button autoFocus disabled={staying} onClick={() => void onStay()}>
            {staying ? "One moment…" : "Stay signed in"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
