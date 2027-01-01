import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/components/admin/useAdminPermissions", () => ({ useAdminPermissions: () => ({ can: () => true }) }));
vi.mock("@/lib/incidents-api", async (orig) => {
  const real = await orig<typeof import("@/lib/incidents-api")>();
  return { ...real, incidentsApi: { ...real.incidentsApi, detail: vi.fn(), affected: vi.fn(), notifyEstimate: vi.fn(), notify: vi.fn() } };
});
import { incidentsApi, type IncidentDetail } from "@/lib/incidents-api";
import { IncidentDetailPanel } from "./IncidentDetailPanel";

const api = vi.mocked(incidentsApi);
const detail = { id: "i1", number: 1, ref: "INC-1", scope: "site", signal: "manual", siteId: null, siteName: null, nasIds: [], title: "Fibre cut", status: "confirmed", severity: "minor", customerImpact: true, affectedCount: 5, publicMessage: null, eta: null, rootCause: null, forceMajeure: false, pauseSuspensions: true, startedAt: new Date().toISOString(), confirmedAt: null, resolvedAt: null, lastSignalAt: null, pagedAt: null, notifiedAt: null, resolvedBy: null, defaultPublicMessage: "We know.", routers: [], linkedTickets: 0, events: [] } as IncidentDetail;
const estimate = { recipients: 3, smsOnly: 0, update: false, alreadyTold: 1, knowElsewhere: 1, message: "We know.", sms: "x", segmentsPerMessage: 1, totalSegments: 3, costKes: 1.8, balanceKes: 50 };
const open = async () => {
  api.detail.mockResolvedValue(detail);
  api.affected.mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 50 } } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><IncidentDetailPanel id="i1" onBack={() => undefined} /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /Tell affected customers/ }));
};

it("says who gets the outage message and what it costs before it is sent", async () => {
  api.notifyEstimate.mockResolvedValue(estimate);
  api.notify.mockResolvedValue({ recipients: 5, sent: 3 });
  await open();
  expect(await screen.findByText("3 customers")).toBeInTheDocument();
  expect(screen.getByText(/1 already had it\. 1 already know from another outage\./)).toBeInTheDocument();
  expect(screen.getByText(/3 messages.*KES 1\.8/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(api.notify).toHaveBeenCalledWith("i1", { inApp: true, sms: false }));
});

it("reaches those who were told in the app only once SMS is ticked", async () => {
  api.notifyEstimate.mockResolvedValue({ ...estimate, recipients: 0, smsOnly: 4, alreadyTold: 4 });
  await open();
  expect(await screen.findByText(/4 were told in the app only/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /SMS/ }));
  expect(screen.getByText("4 customers")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
});

it("cannot send when everybody already knows, and explains how to send an update", async () => {
  api.notifyEstimate.mockResolvedValue({ ...estimate, recipients: 0, alreadyTold: 5, costKes: 0 });
  await open();
  expect(await screen.findByText(/Everyone affected already knows/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});
