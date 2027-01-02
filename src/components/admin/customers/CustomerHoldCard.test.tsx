import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/records-api", () => ({ recordsApi: { customerHold: vi.fn(), holdCustomer: vi.fn(), releaseCustomer: vi.fn() } }));
import { recordsApi } from "@/lib/records-api";
import { CustomerHoldCard } from "./CustomerHoldCard";

const api = vi.mocked(recordsApi);
const hold = { id: "h1", tenantId: "t1", customerId: "c1", reason: "Court case 12", placedBy: "Jane", placedAt: "2027-01-02T08:00:00.000Z" };

beforeEach(() => vi.clearAllMocks());

it("starts a hold with a reason, then ends it with a reason", async () => {
  api.customerHold.mockResolvedValue(null);
  api.holdCustomer.mockResolvedValue(hold);
  api.releaseCustomer.mockResolvedValue(null);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><CustomerHoldCard customerId="c1" /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Keep everything" }));
  expect(screen.getByRole("button", { name: "Keep everything" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Why?"), { target: { value: "Court case 12" } });
  fireEvent.click(screen.getByRole("button", { name: "Keep everything" }));
  expect(await screen.findByText(/by Jane: Court case 12/)).toBeInTheDocument();
  expect(api.holdCustomer).toHaveBeenCalledWith("c1", "Court case 12");

  fireEvent.click(screen.getByRole("button", { name: "End the hold" }));
  fireEvent.change(screen.getByLabelText("Why does it end?"), { target: { value: "Case closed" } });
  fireEvent.click(screen.getByRole("button", { name: "End the hold" }));
  await waitFor(() => expect(api.releaseCustomer).toHaveBeenCalledWith("c1", "Case closed"));
  expect(await screen.findByRole("button", { name: "Keep everything" })).toBeInTheDocument();
});

it("offers no button while it does not know whether there is a hold", async () => {
  api.customerHold.mockRejectedValue(new Error("No connection"));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><CustomerHoldCard customerId="c1" /></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText(/No connection|went wrong/i)).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});
