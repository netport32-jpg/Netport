import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/connection-requests-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/connection-requests-api")>()),
  connectionRequestsApi: { settings: vi.fn(), setSettings: vi.fn() },
}));
import { connectionRequestsApi as requests } from "@/lib/connection-requests-api";
import { NewRequestsSection } from "./NewRequestsSection";

it("saves when customers pay, keeps the reminder between 1 and 48 hours, and shares the link", async () => {
  const link = "https://kasi.netport.test/connect";
  vi.mocked(requests.settings).mockResolvedValue({ payWhen: "after_install", remindAfterHours: 2, websiteForm: true, moveRefundPercent: 100, link });
  vi.mocked(requests.setSettings).mockImplementation(async (s) => ({ ...s, link }));
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><NewRequestsSection /></MemoryRouter></QueryClientProvider>);

  const save = await screen.findByRole("button", { name: "Save" });
  expect(save).toBeDisabled();
  expect(screen.getByText(link)).toBeInTheDocument();
  expect(decodeURIComponent(screen.getByRole("link", { name: /Share on WhatsApp/ }).getAttribute("href")!)).toContain(link);

  fireEvent.click(screen.getByRole("radio", { name: "Before the visit" }));
  fireEvent.change(screen.getByLabelText(/Remind us/), { target: { value: "60" } });
  expect(screen.getByText("Enter a whole number from 1 to 48.")).toBeInTheDocument();
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Remind us/), { target: { value: "4" } });
  fireEvent.click(save);
  await waitFor(() => expect(requests.setSettings).toHaveBeenCalledWith({ payWhen: "before_visit", remindAfterHours: 4, websiteForm: true, moveRefundPercent: 100 }));
});
