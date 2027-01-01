import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth } from "@/stores/auth";
import LoginPage from "./LoginPage";
import StaffLoginPage from "./StaffLoginPage";
import { passwordProblem, STAFF_MIN } from "./shared";

type Box = { action: string; callback: (t: string) => void; "error-callback": () => void };
let sent: { path: string; body: Record<string, unknown> }[];
let answer: { status: number; body: unknown };
let boxes: Box[];

const show = (page: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  );
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const tries = (path: string) => sent.filter((s) => s.path === path);
const press = () => fireEvent.submit(document.querySelector("form")!);

beforeEach(() => {
  sent = [];
  boxes = [];
  answer = { status: 401, body: { error: "INVALID_CREDENTIALS", message: "Incorrect email or password" } };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/auth/captcha") return new Response(JSON.stringify({ enabled: true, siteKey: "site-key", provider: "turnstile" }));
    sent.push({ path, body: init?.body ? JSON.parse(init.body as string) : {} });
    return new Response(JSON.stringify(path.startsWith("/auth/") ? answer.body : {}), { status: path.startsWith("/auth/") ? answer.status : 404 });
  });
  window.turnstile = { render: (_el, o) => String(boxes.push(o as Box)), remove: vi.fn(), reset: vi.fn() };
  useAuth.setState({ session: null, status: "anonymous", ended: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  delete window.turnstile;
});

describe("the robot check", () => {
  it("names the form, sends each token once, and draws a new box after a wrong password", async () => {
    show(<StaffLoginPage />);
    await waitFor(() => expect(boxes).toHaveLength(1));
    expect(boxes[0].action).toBe("staff-login");
    type(/email/i, "asha@isp.test");
    type(/^password/i, "Not-The-Password-1");
    press();
    expect(await screen.findByText(/wait for the check below/i)).toBeInTheDocument();
    expect(tries("/auth/staff/login")).toHaveLength(0);

    act(() => boxes[0].callback("token-1"));
    press();
    await waitFor(() => expect(boxes).toHaveLength(2));
    expect(tries("/auth/staff/login").map((s) => s.body.captchaToken)).toEqual(["token-1"]);
    press();
    expect(tries("/auth/staff/login")).toHaveLength(1);
  });

  it("does not stop the form when the box cannot load: the server decides", async () => {
    show(<StaffLoginPage />);
    await waitFor(() => expect(boxes).toHaveLength(1));
    act(() => boxes[0]["error-callback"]());
    expect(await screen.findByText(/did not load/i)).toBeInTheDocument();
    type(/email/i, "asha@isp.test");
    type(/^password/i, "Not-The-Password-1");
    press();
    await waitFor(() => expect(tries("/auth/staff/login")).toHaveLength(1));
    expect(tries("/auth/staff/login")[0].body).not.toHaveProperty("captchaToken");
  });

  it("asks a customer with a password only after three wrong tries, and says what happens next", async () => {
    window.history.replaceState(null, "", "/?tenant=acme");
    show(<LoginPage />);
    await waitFor(() => expect(screen.getByLabelText(/^password/i)).toBeInTheDocument());
    const before = boxes.length;
    type(/phone|account/i, "0712345678");
    type(/^password/i, "Not-The-Password-1");
    for (let i = 1; i <= 3; i++) {
      expect(boxes).toHaveLength(before);
      press();
      await waitFor(() => expect(tries("/auth/subscriber/login")).toHaveLength(i));
      await waitFor(() => expect(document.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false));
    }
    await waitFor(() => expect(boxes.at(-1)?.action).toBe("customer-login"));
    expect(screen.getByText(/after 5 wrong tries/i)).toBeInTheDocument();
  });
});

it("accepts plain words for long passwords and asks staff for fifteen characters", () => {
  expect(passwordProblem("maji tamu sana leo", STAFF_MIN)).toBeNull();
  expect(passwordProblem("Samaki-4821x", STAFF_MIN)).toMatch(/15/);
  expect(passwordProblem("Samaki-482")).toBeNull();
  expect(passwordProblem("samakisamaki")).toMatch(/numbers/);
});
