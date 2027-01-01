import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { Role, Session, SessionTimeLeft } from "@/lib/types";

vi.mock("@/lib/security", () => ({ securityApi: { reportActivity: vi.fn(), timeLeft: vi.fn() } }));
vi.mock("@/lib/api", () => ({ logout: vi.fn() }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), dismiss: vi.fn() } }));

import { toast } from "sonner";
import { logout } from "@/lib/api";
import { securityApi } from "@/lib/security";
import { useAuth } from "@/stores/auth";
import { SessionTimeout } from "./SessionTimeout";

const IDLE = 1800;
/** The server's side: when the person was last there, and when they signed in. */
let usedAt: number;
let signedInAt: number;
let reachable: boolean;
const left = (): SessionTimeLeft => ({ idleSeconds: IDLE, idleLeft: Math.round(IDLE - (Date.now() - usedAt) / 1000), maxLeft: Math.round(86_400 - (Date.now() - signedInAt) / 1000) });
const answer = () => {
  if (!reachable) return Promise.reject(new Error("offline"));
  const l = left();
  if (l.idleLeft <= 0 || l.maxLeft <= 0) {
    useAuth.getState().clear(l.maxLeft <= 0 ? "max" : "idle"); // what src/lib/api.ts does when the server says so
    return Promise.reject(new Error("over"));
  }
  return Promise.resolve(l);
};

/** One BroadcastChannel for the tests: every other open channel hears a message. */
const channels = new Set<FakeChannel>();
class FakeChannel extends EventTarget {
  constructor(readonly name: string) {
    super();
    channels.add(this);
  }
  postMessage(data: unknown) {
    for (const c of channels) if (c !== this && c.name === this.name) c.dispatchEvent(new MessageEvent("message", { data }));
  }
  close() {
    channels.delete(this);
  }
}

const signIn = (role: Role = "staff", extra: Partial<Session> = {}) =>
  useAuth.getState().login({ role, accessToken: "t", user: { id: "u1" }, permissions: [], staffRoles: [], limits: left(), ...extra } as unknown as Session);
const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
const dialog = () => screen.queryByRole("alertdialog", { name: "You will be signed out in 1 minute" });
const use = () => fireEvent.keyDown(window, { key: "a" });
const signedIn = () => useAuth.getState().session !== null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  usedAt = signedInAt = Date.now();
  reachable = true;
  vi.clearAllMocks();
  vi.mocked(securityApi.timeLeft).mockImplementation(answer);
  vi.mocked(securityApi.reportActivity).mockImplementation((ago) => {
    if (reachable && left().idleLeft > 0) usedAt = Math.max(usedAt, Date.now() - ago * 1000);
    return answer();
  });
});
afterEach(() => {
  cleanup();
  useAuth.getState().clear();
  channels.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("automatic sign-out", () => {
  it("warns a minute ahead, then signs out and says why", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(IDLE - 65);
    expect(dialog()).toBeNull();
    await wait(10);
    expect(dialog()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stay signed in" })).toHaveFocus();
    await wait(60);
    expect(signedIn()).toBe(false);
    expect(useAuth.getState().ended).toBe("idle");
    expect(dialog()).toBeNull();
  });

  it("an untouched tab reports nothing; neither does a mouse nobody moves", async () => {
    signIn();
    render(<SessionTimeout />);
    for (let i = 0; i < 20; i++) {
      await wait(60);
      const e = new Event("pointermove") as Event & { screenX: number; screenY: number };
      Object.assign(e, { screenX: 10, screenY: 10 });
      window.dispatchEvent(e);
      fireEvent.scroll(window);
    }
    expect(securityApi.reportActivity).not.toHaveBeenCalled();
  });

  it("reports use at most once a minute, and the last use in between too", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(120);
    for (let i = 0; i < 30; i++) {
      use();
      await wait(1);
    }
    expect(securityApi.reportActivity).toHaveBeenCalledTimes(1);
    await wait(40);
    expect(securityApi.reportActivity).toHaveBeenCalledTimes(2);
    expect(vi.mocked(securityApi.reportActivity).mock.calls[1][0]).toBeGreaterThanOrEqual(29);
    await wait(300);
    expect(securityApi.reportActivity).toHaveBeenCalledTimes(2);
  });

  it("Stay signed in, or Escape, keeps the form that was open", async () => {
    signIn();
    render(
      <>
        <SessionTimeout />
        <Dialog defaultOpen>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>New customer</DialogTitle>
            <input aria-label="Name" defaultValue="" />
          </DialogContent>
        </Dialog>
      </>,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Half written" } });
    for (const answerIt of [() => fireEvent.click(screen.getByRole("button", { name: "Stay signed in" })), () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })]) {
      await wait(IDLE - 30);
      expect(dialog()).toBeInTheDocument();
      answerIt();
      await wait(1);
      expect(dialog()).toBeNull();
      expect(screen.getByLabelText("Name")).toHaveValue("Half written");
    }
    expect(signedIn()).toBe(true);
  });

  it("while the question is open, moving the mouse is not an answer", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(IDLE - 30);
    use();
    await wait(40);
    expect(signedIn()).toBe(false);
  });

  it("use in another tab keeps this one signed in and closes its question", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(IDLE - 30);
    expect(dialog()).toBeInTheDocument();
    usedAt = Date.now();
    act(() => new FakeChannel("netport-activity").postMessage({ person: "staff:u1:", left: left() }));
    expect(dialog()).toBeNull();
    await wait(120);
    expect(signedIn()).toBe(true);
  });

  it("use the other tab could not tell us about is found by asking the server first", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(IDLE - 120);
    usedAt = Date.now();
    await wait(70);
    expect(dialog()).toBeNull();
    expect(signedIn()).toBe(true);
  });

  it("a laptop that slept through it is signed out on waking; one that slept a little goes on", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(10);
    vi.setSystemTime(Date.now() + 600_000);
    await wait(2);
    expect(signedIn()).toBe(true);
    vi.setSystemTime(Date.now() + 8 * 3_600_000);
    fireEvent(document, new Event("visibilitychange"));
    await wait(0);
    expect(signedIn()).toBe(false);
  });

  it("a device clock that jumps ahead signs nobody out", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(10);
    vi.setSystemTime(Date.now() + 86_400_000 * 2);
    // The server's clock did not jump.
    usedAt += 86_400_000 * 2;
    signedInAt += 86_400_000 * 2;
    await wait(5);
    expect(signedIn()).toBe(true);
    expect(dialog()).toBeNull();
  });

  it("without a connection it warns, says so, and clears the screen in the end", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(5);
    reachable = false;
    await wait(IDLE - 40);
    expect(dialog()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await wait(0);
    expect(screen.getByRole("alert")).toHaveTextContent("can't reach the server");
    await wait(45);
    expect(signedIn()).toBe(false);
    expect(useAuth.getState().ended).toBe("idle");
  });

  it("the longest sign-in: a warning to save work five minutes ahead, whatever they do", async () => {
    signedInAt = Date.now() - 86_400_000 + 400_000;
    signIn();
    render(<SessionTimeout />);
    await wait(60);
    expect(toast.warning).not.toHaveBeenCalled();
    await wait(60);
    expect(toast.warning).toHaveBeenCalled();
    use();
    await wait(300);
    expect(signedIn()).toBe(false);
    expect(useAuth.getState().ended).toBe("max");
  });

  it("Sign out now signs out", async () => {
    signIn();
    render(<SessionTimeout />);
    await wait(IDLE - 30);
    fireEvent.click(screen.getByRole("button", { name: "Sign out now" }));
    expect(logout).toHaveBeenCalled();
  });

  it("customers are left alone", async () => {
    signIn("subscriber", { limits: undefined });
    render(<SessionTimeout />);
    use();
    await wait(7 * 86_400);
    expect(signedIn()).toBe(true);
    expect(securityApi.reportActivity).not.toHaveBeenCalled();
    expect(securityApi.timeLeft).not.toHaveBeenCalled();
  });

  it("a support visit keeps the platform tab signed in, and reports nothing itself", async () => {
    signIn("platform_owner");
    const { unmount } = render(<SessionTimeout />);
    await wait(120);
    act(() => new FakeChannel("netport-activity").postMessage({ support: true }));
    await wait(0);
    expect(securityApi.reportActivity).toHaveBeenCalledWith(0);
    unmount();
    vi.clearAllMocks();
    signIn("staff", { limits: undefined, support: { grantId: "g", level: "view", expiresAt: "" } });
    render(<SessionTimeout />);
    const heard = vi.fn();
    new FakeChannel("netport-activity").addEventListener("message", heard);
    use();
    use();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(securityApi.reportActivity).not.toHaveBeenCalled();
  });
});
