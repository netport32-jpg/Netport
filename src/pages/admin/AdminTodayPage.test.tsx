import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { TodayData } from "@/lib/control-api";
import type { PermissionCode } from "@/lib/rbac";
import type { Session } from "@/lib/types";

vi.mock("@/lib/connection-requests-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/connection-requests-api")>()),
  connectionRequestsApi: { summary: vi.fn() },
}));
vi.mock("@/lib/control-api", async (orig) => ({ ...(await orig<typeof import("@/lib/control-api")>()), controlApi: { today: vi.fn() } }));
import { controlApi } from "@/lib/control-api";
import { connectionRequestsApi as requests } from "@/lib/connection-requests-api";
import { useAuth } from "@/stores/auth";
import AdminTodayPage from "./AdminTodayPage";

const SUPPORT = { mode: "operate", timezone: "Africa/Nairobi", support: { open: 7, slaBreached: 0, mine: 0, oldestWaitingSince: null } } as unknown as TodayData;

function show(permissions: PermissionCode[]) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "Asha" }, permissions, staffRoles: [] } as unknown as Session });
  vi.mocked(controlApi.today).mockResolvedValue(SUPPORT);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><AdminTodayPage /></MemoryRouter></QueryClientProvider>);
}

describe("New requests on the Overview", () => {
  beforeEach(() => vi.clearAllMocks());

  it("counts who to call and who has waited too long", async () => {
    vi.mocked(requests.summary).mockResolvedValue({ new: 5, contacted: 0, booked: 0, installed: 0, noCoverage: 0, waitingTooLong: 2, noCoverageAreas: [] });
    show(["overview.view", "customers.view"]);
    expect(await screen.findByRole("link", { name: /5\s*To call/ })).toHaveAttribute("href", "/admin/requests?stage=new");
    expect(screen.getByRole("link", { name: /2\s*Waited too long/ })).toBeInTheDocument();
  });

  it("leaves the rest of the page alone when it fails", async () => {
    vi.mocked(requests.summary).mockRejectedValue(new Error("down"));
    show(["overview.view", "customers.view"]);
    expect(await screen.findByRole("heading", { name: "Support" })).toBeInTheDocument();
    await waitFor(() => expect(requests.summary).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("heading", { name: "New requests" })).toBeNull();
    expect(screen.queryByText("down")).toBeNull();
  });

  it("isn't asked for without permission", async () => {
    show(["overview.view"]);
    expect(await screen.findByRole("heading", { name: "Support" })).toBeInTheDocument();
    expect(requests.summary).not.toHaveBeenCalled();
  });
});
