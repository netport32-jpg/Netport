import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DiscoveryDetail } from "@/lib/discovery-api";

vi.mock("@/lib/discovery-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/discovery-api")>()),
  discoveryApi: { create: vi.fn(), list: vi.fn(), get: vi.fn(), import: vi.fn() },
}));
vi.mock("@/lib/router-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/router-api")>()),
  routerApi: { listNas: vi.fn().mockResolvedValue([{ id: "n1", name: "Kasarani core" }]) },
}));
import { discoveryApi } from "@/lib/discovery-api";
import { SwitchSystemPanel } from "./SwitchSystemPanel";

const DISC = { id: "d1", nasId: "n1", status: "ready" as const, error: null, expiresAt: "", fetchedAt: "2026-12-16T09:00:00Z", completedAt: "2026-12-16T09:01:00Z", importedAt: null, importSummary: null, createdAt: "2026-12-16T09:00:00Z" };
const DETAIL: DiscoveryDetail = {
  discovery: DISC,
  report: {
    router: { identity: "KasaraniCore", version: "7.16.1", model: null, serial: null },
    foreign: [{ kind: "radius", label: "RADIUS server", detail: "41.90.1.2", path: "/radius" }],
    usesRadius: { ppp: true, hotspot: false },
    network: { bridges: [], addresses: [], pools: [], dhcpServers: [], pppoeServers: [], hotspotServers: [] },
    profiles: [
      { name: "10Mbps", rateLimit: "10M/10M", speedMbps: 10, users: 1 },
      { name: "Home5", rateLimit: "5M/5M", speedMbps: 5, users: 1 },
    ],
    pppUsers: [
      { username: "john", profile: "10Mbps", service: "pppoe", disabled: false, comment: "John 0712345678", phoneGuess: "254712345678", nameGuess: "John Kamau", remoteAddress: null },
      { username: "mary", profile: "Home5", service: "pppoe", disabled: false, comment: null, phoneGuess: null, nameGuess: null, remoteAddress: null },
    ],
    hotspotUsers: 0,
    netportItems: 0,
  },
  plan: {
    profiles: [{ profile: "10Mbps", suggestedPlanId: "p10" }, { profile: "Home5", suggestedPlanId: null }],
    existingUsernames: [],
    plans: [{ id: "p10", name: "Home 10", speedMbps: 10, price: 2500 }],
    cutover: { steps: [], script: '/radius disable [find where address="41.90.1.2"]', rollback: '/radius enable [find where address="41.90.1.2"]', warnings: [] },
  },
};

function renderPanel() {
  vi.mocked(discoveryApi.list).mockResolvedValue([DISC]);
  vi.mocked(discoveryApi.get).mockResolvedValue(DETAIL);
  vi.mocked(discoveryApi.import).mockResolvedValue({ created: 1, linkedExisting: 0, skippedExisting: 0, errors: [] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><SwitchSystemPanel /></QueryClientProvider>);
}

describe("SwitchSystemPanel", () => {
  it("reviews a scan, preselects matching packages and guessed phones, and imports only ready users", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /Ready to review/ }));

    expect(await screen.findByText("41.90.1.2")).toBeInTheDocument();
    expect(screen.getByText(/disable \[find where address="41.90.1.2"\]/)).toBeInTheDocument();
    expect(screen.getByText(/enable \[find where address="41.90.1.2"\]/)).toBeInTheDocument();
    // john: phone guessed (local format) and included; mary has no phone, so she's left out.
    expect(screen.getByLabelText("Phone for john")).toHaveValue("0712345678");
    expect(screen.getByLabelText("Import john")).toBeChecked();
    expect(screen.getByLabelText("Import mary")).not.toBeChecked();

    const go = screen.getByRole("button", { name: /Import 1 customer$/ });
    expect(go).toBeEnabled();
    fireEvent.click(go);
    await waitFor(() => expect(discoveryApi.import).toHaveBeenCalled());
    expect(discoveryApi.import).toHaveBeenCalledWith("d1", expect.objectContaining({
      nasId: "n1",
      profiles: [{ profile: "10Mbps", planId: "p10" }],
      users: [{ username: "john", phone: "0712345678", fullName: "John Kamau" }],
      serviceUntil: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    }));
    expect(await screen.findByText(/1 new, 0 linked/)).toBeInTheDocument();
  });

  it("asks for a package before importing a user on an unmapped profile", async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /Ready to review/ }));
    fireEvent.change(await screen.findByLabelText("Phone for mary"), { target: { value: "0722000111" } });
    expect(screen.getByLabelText("Import mary")).toBeChecked();
    expect(screen.getByRole("button", { name: /Import 2 customers/ })).toBeDisabled();
    expect(screen.getByText(/Choose a package for: Home5/)).toBeInTheDocument();
    // The unmapped profile offers to create the package right there; the mapped one doesn't.
    expect(screen.getByLabelText("Price for new Home5 package")).toBeInTheDocument();
    expect(screen.queryByLabelText("Price for new 10Mbps package")).not.toBeInTheDocument();
  });
});
