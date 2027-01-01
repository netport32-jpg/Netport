import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleAccountCard } from "@/components/security/GoogleAccountCard";
import { googleApi } from "@/lib/google";
import type { Session } from "@/lib/types";
import { useAuth } from "@/stores/auth";
import GoogleReturnPage from "./GoogleReturnPage";
import StaffLoginPage from "./StaffLoginPage";

const session = { role: "staff", accessToken: "a.b.c", expiresAt: new Date(Date.now() + 900_000).toISOString(), user: { id: "s1", email: "asha@isp.test" }, tenant: { slug: "isp", name: "ISP" }, permissions: [], staffRoles: [] } as unknown as Session;
let answers: Record<string, { status?: number; body: unknown }>;
let sent: { path: string; body: Record<string, unknown> }[];
const assign = vi.fn();

beforeEach(() => {
  sent = [];
  answers = { "/auth/google/config": { body: { enabled: true } }, "/auth/captcha": { body: { enabled: false, siteKey: null, provider: "none" } } };
  sessionStorage.clear();
  assign.mockClear();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    sent.push({ path, body: init.body ? JSON.parse(init.body as string) : {} });
    const a = answers[path] ?? { status: 404, body: { error: "NOT_FOUND", message: "Not found" } };
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  });
  // jsdom has none; the code field asks for it.
  document.elementFromPoint = () => null;
  vi.spyOn(googleApi, "goTo").mockImplementation(assign);
  useAuth.setState({ session: null, status: "anonymous", ended: null });
});
afterEach(() => vi.unstubAllGlobals());

function Where() {
  const l = useLocation();
  return <p>at {l.pathname}</p>;
}
const show = (element: React.ReactNode, state?: unknown) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[{ pathname: "/here", state }]}>
        <Routes>
          <Route path="/here" element={element} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
const started = (v: object) => sessionStorage.setItem("netport-google", JSON.stringify({ secret: "s".repeat(43), ...v }));
const returnWith = (hash: string) => window.history.replaceState(null, "", `/auth/google#${hash}`);

describe("Continue with Google on the sign-in page", () => {
  it("is hidden when the server has it off, and for the platform team", async () => {
    answers["/auth/google/config"].body = { enabled: false };
    const first = show(<StaffLoginPage />);
    await waitFor(() => expect(sent.some((s) => s.path === "/auth/google/config")).toBe(true));
    expect(screen.queryByRole("button", { name: /Google/ })).toBeNull();
    first.unmount();
    answers["/auth/google/config"].body = { enabled: true };
    show(<StaffLoginPage variant="platform" />);
    expect(screen.queryByRole("button", { name: /Google/ })).toBeNull();
  });

  it("goes to the server's address and remembers where the person was", async () => {
    answers["/auth/google/start"] = { body: { url: "http://localhost:3000/auth/google/go?token=abc" } };
    show(<StaffLoginPage />, { from: "/admin/tickets?status=open" });
    fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("http://localhost:3000/auth/google/go?token=abc"));
    const kept = JSON.parse(sessionStorage.getItem("netport-google")!);
    expect(kept).toMatchObject({ purpose: "sign_in", from: "/admin/tickets?status=open" });
    expect(sent.find((s) => s.path === "/auth/google/start")!.body.pageSecret).toBe(kept.secret);
  });

  it("never opens another address", async () => {
    answers["/auth/google/start"] = { body: { url: "https://evil.test/auth/google/go?token=abc" } };
    show(<StaffLoginPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Use your password");
    expect(assign).not.toHaveBeenCalled();
  });

  it("says why an automatic sign-out happened", () => {
    useAuth.setState({ ended: "idle" });
    show(<StaffLoginPage />);
    expect(screen.getByRole("status")).toHaveTextContent("You were signed out because you were away");
  });
});

describe("coming back from Google", () => {
  it("signs in, returns to the page they were on, and leaves no code in the address", async () => {
    started({ purpose: "sign_in", from: "/admin/tickets" });
    returnWith("code=the-code");
    answers["/auth/google/finish"] = { body: session };
    show(<GoogleReturnPage />);
    expect(await screen.findByText("at /admin/tickets")).toBeInTheDocument();
    expect(useAuth.getState().session?.user.id).toBe("s1");
    expect(window.location.hash).toBe("");
    expect(sent.filter((s) => s.path === "/auth/google/finish").map((s) => s.body)).toEqual([{ code: "the-code", pageSecret: "s".repeat(43) }]);
  });

  it("asks for the second step", async () => {
    started({ purpose: "sign_in" });
    returnWith("code=the-code");
    answers["/auth/google/finish"] = { body: { step: "mfa", challenge: "c".repeat(30), methods: ["totp"], passkey: null } };
    show(<GoogleReturnPage />);
    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    expect(useAuth.getState().session).toBeNull();
  });

  it("tells an unknown account what to do", async () => {
    started({ purpose: "sign_in" });
    returnWith("code=the-code");
    answers["/auth/google/finish"] = { status: 403, body: { error: "GOOGLE_NOT_CONNECTED", message: "This Google account is not connected to a staff account here." } };
    show(<GoogleReturnPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("not connected to a staff account");
    expect(screen.getByRole("link", { name: "Go back" })).toHaveAttribute("href", "/auth/staff");
  });

  it("does nothing with a code this tab did not ask for", async () => {
    returnWith("code=someone-elses");
    show(<GoogleReturnPage />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(sent.some((s) => s.path.startsWith("/auth/google/"))).toBe(false);
  });

  it("finishes connecting for the signed-in person", async () => {
    useAuth.setState({ session, status: "authenticated" });
    started({ purpose: "connect" });
    returnWith("code=the-code");
    answers["/auth/google/connect/finish"] = { body: {} };
    show(<GoogleReturnPage />);
    expect(await screen.findByText("at /admin/security")).toBeInTheDocument();
  });
});

describe("the Google card in Sign-in & security", () => {
  beforeEach(() => useAuth.setState({ session, status: "authenticated" }));
  it("connects after the password, and shows what is wrong", async () => {
    answers["/auth/google/account"] = { body: { enabled: true, hasPassword: true, connected: null } };
    answers["/auth/google/connect"] = { status: 400, body: { error: "INVALID_CREDENTIALS", message: "Password is incorrect" } };
    show(<GoogleAccountCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect Google" }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Password is incorrect");
    answers["/auth/google/connect"] = { body: { url: "http://localhost:3000/auth/google/go?token=abc" } };
    fireEvent.click(screen.getByRole("button", { name: "Continue to Google" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
  });
  it("offers a password first when Google is the only way in", async () => {
    answers["/auth/google/account"] = { body: { enabled: true, hasPassword: false, connected: { email: "a@gmail.test", connectedAt: new Date().toISOString(), lastUsedAt: null } } };
    show(<GoogleAccountCard />);
    expect(await screen.findByRole("button", { name: "Email me a link to set a password" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });
});
