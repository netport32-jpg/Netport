import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/security", async (orig) => {
  const real = await orig<typeof import("@/lib/security")>();
  return { ...real, securityApi: { ...real.securityApi, sessions: vi.fn(), endSession: vi.fn(), endOtherSessions: vi.fn() } };
});
import { securityApi } from "@/lib/security";
import { SignedInDevices } from "./SignedInDevices";

const device = (id: string, userAgent: string, current = false) => ({ id, userAgent, ip: "1.2.3.4", signedInAt: new Date().toISOString(), lastUsedAt: new Date().toISOString(), current, methods: ["pwd"] });
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SignedInDevices />
    </QueryClientProvider>,
  );

describe("where you're signed in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(securityApi.endSession).mockResolvedValue({ success: true } as never);
    vi.mocked(securityApi.endOtherSessions).mockResolvedValue({ revoked: 1 });
  });

  it("lists devices, signs one out, and signs all others out", async () => {
    vi.mocked(securityApi.sessions).mockResolvedValue([
      device("here", "Mozilla/5.0 (Windows NT 10.0) Chrome/130", true),
      device("phone", "Mozilla/5.0 (Linux; Android 14) SamsungBrowser/25.0 Chrome/121"),
    ]);
    show();
    expect(await screen.findByText("This device")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out Samsung Internet on Android" }));
    await waitFor(() => expect(vi.mocked(securityApi.endSession).mock.calls[0][0]).toBe("phone"));
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere else" }));
    await waitFor(() => expect(securityApi.endOtherSessions).toHaveBeenCalled());
  });

  it("can be tried again when it could not load", async () => {
    vi.mocked(securityApi.sessions).mockRejectedValueOnce(new Error("No connection")).mockResolvedValue([device("here", "Chrome/130 Windows", true)]);
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("No connection");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("This device")).toBeInTheDocument();
  });
});
