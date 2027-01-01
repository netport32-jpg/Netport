import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/types";

vi.mock("@/lib/ops-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/ops-api")>()),
  opsApi: { ticketCategories: vi.fn().mockResolvedValue([]), listStaff: vi.fn().mockResolvedValue([]), ticketKpis: vi.fn(), listTickets: vi.fn(), listTicketsPage: vi.fn(), getTicket: vi.fn(), commentOnTicket: vi.fn() },
}));

import { opsApi } from "@/lib/ops-api";
import { useAuth } from "@/stores/auth";
import AdminSmartTicketsPage from "./AdminSmartTicketsPage";

const now = new Date().toISOString();
const ticket = { id: "t1", subject: "Slow internet", description: "Slow", status: "open", priority: "normal", customerId: "c1", customerName: "Jane", customerAccount: "A1", categoryName: "Other", createdAt: now, updatedAt: now } as never;
const event = (id: string, body: string, internal: boolean) => ({ id, ticketId: "t1", type: "comment", actorType: "staff", actorId: "s", actorName: "Asha", body, data: null, internal, createdAt: now });

async function openTicket(permissions: string[]) {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1" }, permissions, staffRoles: [] } as unknown as Session });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><AdminSmartTicketsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Details" }));
  return within(await screen.findByRole("dialog"));
}

describe("private notes on a ticket", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(opsApi.listTickets).mockResolvedValue([ticket]);
    vi.mocked(opsApi.listTicketsPage).mockResolvedValue({ data: [ticket], meta: { page: 1, limit: 100, total: 1, hasMore: false } });
    vi.mocked(opsApi.ticketKpis).mockResolvedValue({ total: 1, open: 1, inProgress: 0, resolved: 0, resolvedToday: 0, breachedSla: 0, byCategory: [] } as never);
    vi.mocked(opsApi.getTicket).mockResolvedValue({ ...(ticket as object), events: [event("e1", "We are checking", false), event("e2", "Owes two months", true)] } as never);
    vi.mocked(opsApi.commentOnTicket).mockResolvedValue({} as never);
  });

  it("marks them in the thread", async () => {
    const d = await openTicket(["tickets.view", "tickets.respond"]);
    const note = (await d.findByText("Owes two months")).closest("li")!;
    expect(note).toHaveTextContent("Private note · only staff see this");
    expect(d.getByText("We are checking").closest("li")).not.toHaveTextContent("Private note");
  });

  it("sends a reply unless Private note is chosen", async () => {
    const d = await openTicket(["tickets.view", "tickets.respond"]);
    const box = await d.findByLabelText("The customer sees this and gets a message.");
    fireEvent.change(box, { target: { value: "Hello" } });
    fireEvent.click(d.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(opsApi.commentOnTicket).toHaveBeenCalledWith("t1", "Hello", false));
    await waitFor(() => expect(d.getByRole("textbox")).toHaveValue(""));

    fireEvent.click(d.getByRole("button", { name: "Private note" }));
    expect(d.getByRole("button", { name: "Private note" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(d.getByLabelText(/Only staff can see this/), { target: { value: "Call the area lead" } });
    expect(d.queryByRole("button", { name: "Send reply" })).toBeNull();
    fireEvent.click(d.getByRole("button", { name: "Save private note" }));
    await waitFor(() => expect(opsApi.commentOnTicket).toHaveBeenLastCalledWith("t1", "Call the area lead", true));
  });

  it("offers neither to staff who cannot answer tickets", async () => {
    const d = await openTicket(["tickets.view"]);
    await d.findByText("We are checking");
    expect(d.queryByRole("button", { name: "Private note" })).toBeNull();
  });
});
