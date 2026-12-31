import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NasDevice, RouterIdentity } from "@/lib/router-types";

vi.mock("@/lib/router-api", () => ({ routerApi: { identity: vi.fn(), newKeys: vi.fn(), cancelNewKeys: vi.fn(), blockRouter: vi.fn() } }));
import { routerApi } from "@/lib/router-api";
import { BlockRouterDialog, NewKeysDialog, RouterIdentityLine } from "./RouterIdentity";

const nas = { id: "r1", name: "Kasarani" } as NasDevice;
const router = (over: Partial<RouterIdentity> = {}): RouterIdentity => ({
  id: "r1", name: "Kasarani", mode: "radius", tunnelIp: "10.64.0.11", state: "match", keyConfirmedAt: "2026-12-30T10:00:00Z", needsNewKey: false, change: null, oldKeyEndsAt: null, blocked: null,
  week: { matched: 9, unknownAddress: 0, otherRouter: 0, missing: 0, refused: 0, lastClaimed: null }, lastSeenAt: null, ...over,
});
const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe("RouterIdentityLine", () => {
  it.each<[string, Partial<RouterIdentity>, RegExp]>([
    ["confirmed", {}, /Tunnel key confirmed/],
    ["never connected", { state: "never_connected", keyConfirmedAt: null }, /not confirmed yet/],
    ["changing", { change: { state: "pending", startedAt: "2026-12-30T10:00:00Z" } }, /old keys still work/],
    ["shared key", { state: "duplicate" }, /same tunnel key/],
    ["wrong address", { week: { ...router().week, unknownAddress: 3, lastClaimed: "192.168.88.1" } }, /does not know \(192\.168\.88\.1\)\. Set its RADIUS source address to 10\.64\.0\.11/],
    ["another router's address", { week: { ...router().week, otherRouter: 1200, lastClaimed: "10.64.0.12" } }, /another router's address \(10\.64\.0\.12\) 1,200 times/],
  ])("%s", (_name, over, text) => {
    show(<RouterIdentityLine identity={router(over)} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("shows for each hub whether it confirmed the block", () => {
    show(<RouterIdentityLine identity={router({ state: "blocked", blocked: { at: "2026-12-30T10:00:00Z", hubs: [{ name: "nbo-1", confirmed: true }, { name: "nbo-2", confirmed: false }] } })} />);
    expect(screen.getByText(/nbo-1: confirmed · nbo-2: waiting/)).toBeInTheDocument();
  });

  it("says nothing about a router without a NetPort tunnel", () => {
    const { container } = show(<RouterIdentityLine identity={router({ state: "no_key" })} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("key dialogs", () => {
  it("gives the command once asked, and can stop the change", async () => {
    vi.mocked(routerApi.newKeys).mockResolvedValue({ command: "/tool fetch …", expiresAt: "2026-12-30T10:00:00Z" });
    vi.mocked(routerApi.cancelNewKeys).mockResolvedValue(undefined as never);
    const onClose = vi.fn();
    show(<NewKeysDialog nas={nas} changing={false} onClose={onClose} />);
    expect(routerApi.newKeys).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Make new keys" }));
    expect(await screen.findByText("/tool fetch …")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stop the change" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(routerApi.cancelNewKeys).toHaveBeenCalledWith("r1");
  });

  it("blocks only after a confirmation, and stays open when it fails", async () => {
    vi.mocked(routerApi.blockRouter).mockRejectedValueOnce(new Error("no")).mockResolvedValueOnce(undefined as never);
    const onClose = vi.fn();
    show(<BlockRouterDialog nas={nas} onClose={onClose} />);
    const go = screen.getByRole("button", { name: "Block this router" });
    fireEvent.click(go);
    await waitFor(() => expect(go).toBeEnabled());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(go);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
