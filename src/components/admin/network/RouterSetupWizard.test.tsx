import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NasDevice, NasNetworkConfig, OnboardingStatus } from "@/lib/router-types";

vi.mock("@/lib/router-api", () => ({
  routerApi: {
    setupInfo: vi.fn(),
    listSites: vi.fn(),
    checkConfig: vi.fn(),
    setupRouter: vi.fn(),
    createSite: vi.fn(),
    reissueSetupCommand: vi.fn(),
    onboardingStatus: vi.fn(),
  },
}));
import { routerApi } from "@/lib/router-api";
import { RouterSetupWizard } from "./RouterSetupWizard";

const api = vi.mocked(routerApi);

const pppoe: NasNetworkConfig = {
  wanInterface: "ether1",
  wan2Interface: null,
  pppoe: { interface: "bridge-pppoe", poolCidr: "10.20.0.0/16" },
  hotspot: null,
  dnsServers: ["1.1.1.1"],
};
const hotspot: NasNetworkConfig = {
  ...pppoe,
  pppoe: null,
  hotspot: { interface: "bridge-hotspot", poolCidr: "10.50.0.0/22", dnsName: "wifi.netport.local", leaseTime: "1h" },
};
const nas = { id: "nas-1", name: "Kasarani tower", role: "pppoe", mode: "radius", onboarding: "pending" } as NasDevice;
const online: OnboardingStatus = {
  nasId: "nas-1",
  onboarding: "adopted",
  tokenExpiresAt: null,
  checks: [
    { key: "script", label: "Router downloaded the setup script", done: true },
    { key: "registered", label: "Secure tunnel key received", done: true },
    { key: "heartbeat", label: "Router is reporting in", done: true },
  ],
  router: { version: "7.16.1", board: "hAP ax2", serial: null, tunnelIp: "10.64.0.11", lastHeartbeatAt: null, online: true },
  lastSample: { at: "", cpuLoad: 4, uptimeSeconds: 60, activePppoe: 2, activeHotspot: 0 },
  lastError: null,
};

function renderWizard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <RouterSetupWizard open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

describe("RouterSetupWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.setupInfo.mockResolvedValue({ available: true, tunnelCidr: "10.64.0.0/16", tokenTtlMinutes: 30, defaults: { pppoe, hotspot, both: { ...pppoe, hotspot: hotspot.hotspot } } });
    api.listSites.mockResolvedValue([]);
  });

  it("validates live, blocks on server-reported conflicts, then creates and follows the router until it reports in", async () => {
    // First design overlaps the tunnel; the corrected one is clean.
    api.checkConfig.mockImplementation(async (_role, cfg) => ({
      config: cfg,
      issues: cfg.pppoe?.poolCidr.startsWith("10.64.")
        ? [{ level: "error" as const, field: "pppoe.poolCidr", message: "PPPoE pool overlaps the NetPort tunnel range (10.64.0.0/16)." }]
        : [],
    }));
    api.setupRouter.mockResolvedValue({ router: nas, command: '/tool fetch url="https://api.test/r/abc.rsc"', expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), warnings: [] });
    api.onboardingStatus.mockResolvedValue(online);

    renderWizard();
    const next = await screen.findByRole("button", { name: "Next: network" });
    expect(next).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Router name"), { target: { value: "Kasarani tower" } });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);

    const pool = await screen.findByDisplayValue("10.20.0.0/16");
    expect(screen.getByText("65,533 addresses for subscribers.")).toBeInTheDocument();
    fireEvent.change(pool, { target: { value: "10.64.0.0/24" } });
    expect(await screen.findByText(/overlaps the NetPort tunnel range/)).toBeInTheDocument();
    const create = screen.getByRole("button", { name: /Create & get command/ });
    expect(create).toBeDisabled();

    fireEvent.change(pool, { target: { value: "10.30.0.0/20" } });
    await waitFor(() => expect(screen.queryByText(/overlaps the NetPort tunnel range/)).not.toBeInTheDocument());
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);

    await waitFor(() => expect(api.setupRouter).toHaveBeenCalledTimes(1));
    expect(api.setupRouter.mock.calls[0][0]).toMatchObject({
      name: "Kasarani tower",
      siteId: null,
      role: "pppoe",
      mode: "radius",
      networkConfig: { pppoe: { poolCidr: "10.30.0.0/20" }, hotspot: null },
    });
    expect(api.createSite).not.toHaveBeenCalled();

    expect(await screen.findByText("Kasarani tower is connected")).toBeInTheDocument();
    expect(screen.getByText("hAP ax2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("switching to hotspot swaps the PPPoE settings for hotspot ones", async () => {
    api.checkConfig.mockImplementation(async (_role, cfg) => ({ config: cfg, issues: [] }));
    renderWizard();
    fireEvent.change(await screen.findByLabelText("Router name"), { target: { value: "Mall Wi-Fi" } });
    fireEvent.click(screen.getByRole("radio", { name: /Hotspot/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next: network" }));
    expect(await screen.findByDisplayValue("wifi.netport.local")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("10.20.0.0/16")).not.toBeInTheDocument();
    await waitFor(() => expect(api.checkConfig).toHaveBeenCalledWith("hotspot", expect.objectContaining({ pppoe: null }), undefined));
  });
});
