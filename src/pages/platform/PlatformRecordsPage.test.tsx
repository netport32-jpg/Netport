import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/records-api", () => ({ recordsApi: { rules: vi.fn(), setRule: vi.fn(), holds: vi.fn(), hold: vi.fn(), release: vi.fn(), notices: vi.fn(), notify: vi.fn() } }));
vi.mock("@/lib/platform-api", () => ({ platformApi: { listTenants: vi.fn().mockResolvedValue([]) } }));
import { recordsApi, type RecordRule } from "@/lib/records-api";
import PlatformRecordsPage from "./PlatformRecordsPage";

const api = vi.mocked(recordsApi);
const rule: RecordRule = { key: "activity_log", label: "Activity and security logs", keep: "2 years", enabled: false, changedBy: null, changedAt: null, wouldRemove: 1240, keptByHold: 3 };

beforeEach(() => {
  vi.clearAllMocks();
  api.rules.mockResolvedValue([rule]);
  api.setRule.mockResolvedValue([{ ...rule, enabled: true }]);
  api.holds.mockResolvedValue({ isps: [], customerHolds: [] });
  api.notices.mockResolvedValue({ isps: 12, noticeDays: { terms: 30, privacy: 14, refunds: 30, processing: 30 }, sent: [] });
  api.notify.mockResolvedValue({ isps: 12, noticeDays: { terms: 30, privacy: 14, refunds: 30, processing: 30 }, sent: [], failed: [] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><PlatformRecordsPage /></MemoryRouter></QueryClientProvider>);
});

it("says how much a rule removes, and asks before it starts removing", async () => {
  expect(await screen.findByText(/1,240 old enough to remove now. 3 more kept by a legal hold/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch", { name: /Activity and security logs/ }));
  expect(await screen.findByText(/The first run removes 1,240/)).toBeInTheDocument();
  expect(api.setRule).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Switch on" }));
  await waitFor(() => expect(api.setRule).toHaveBeenCalledWith("activity_log", true));
});

it("sends no email to ISPs before a second yes", async () => {
  const send = await screen.findByRole("button", { name: "Email 12 ISPs" });
  expect(send).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Document"), { target: { value: "privacy" } });
  expect(screen.getByText("At least 14 days from today.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Applies from"), { target: { value: "2027-03-01" } });
  fireEvent.change(screen.getByLabelText("What changes, in plain words"), { target: { value: "Tickets are kept for 3 years after closing." } });
  fireEvent.click(send);
  expect(await screen.findByText("Email 12 ISP owners now?")).toBeInTheDocument();
  expect(api.notify).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send the emails" }));
  await waitFor(() => expect(api.notify).toHaveBeenCalledWith({ document: "privacy", appliesOn: "2027-03-01", summary: "Tickets are kept for 3 years after closing." }));
});
