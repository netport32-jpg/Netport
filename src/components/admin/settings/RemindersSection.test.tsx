import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/reminders-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/reminders-api")>()),
  remindersApi: { settings: vi.fn(), setSettings: vi.fn(), planned: vi.fn() },
}));
import { remindersApi } from "@/lib/reminders-api";
import { RemindersSection } from "./RemindersSection";

const api = vi.mocked(remindersApi);
const prefs = { before: [3, 1], after: [], quiet: true, quietFrom: 20, quietTo: 7 };
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><RemindersSection /></MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  api.settings.mockResolvedValue(prefs);
  api.setSettings.mockImplementation(async (p) => p);
  api.planned.mockResolvedValue({ reminders: 1240, bySms: true, costKes: 744.5, quietUntil: null });
});

it("shows the chosen days and what goes out in the next 24 hours, and saves a change", async () => {
  show();
  const save = await screen.findByRole("button", { name: "Save" });
  expect(save).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "3 days before" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "7 days before" })).not.toBeChecked();
  expect(await screen.findByText("Next 24 hours: about 1,240 reminders")).toBeInTheDocument();
  expect(screen.getByText(/About KES 744.5 for SMS/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("checkbox", { name: "7 days before" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "1 day after" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "3 days before" }));
  fireEvent.click(screen.getByRole("switch", { name: "Quiet hours" }));
  expect(screen.queryByLabelText("From")).toBeNull();
  fireEvent.click(save);
  await waitFor(() => expect(api.setSettings).toHaveBeenCalledWith({ before: [1, 7], after: [1], quiet: false, quietFrom: 20, quietTo: 7 }));
  // The forecast follows the saved days.
  await waitFor(() => expect(api.planned).toHaveBeenCalledTimes(2));
});

it("warns when no day is left, and says when nothing costs anything", async () => {
  api.planned.mockResolvedValue({ reminders: 2, bySms: true, costKes: null, quietUntil: "2027-01-10T04:00:00.000Z" });
  show();
  fireEvent.click(await screen.findByRole("checkbox", { name: "3 days before" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "1 day before" }));
  expect(screen.getByText(/no reminders will be sent/)).toBeInTheDocument();
  expect(await screen.findByText(/your own SMS gateway.*until 07:00/)).toBeInTheDocument();
});

it("offers another try when loading or saving fails", async () => {
  api.settings.mockRejectedValueOnce(new Error("offline"));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "5 days before" }));
  api.setSettings.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "5 days before" })).toBeChecked();
});
