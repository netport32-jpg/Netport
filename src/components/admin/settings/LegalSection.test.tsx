import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/lib/legal-api", async (orig) => ({ ...(await orig<typeof import("@/lib/legal-api")>()), legalApi: { adminGet: vi.fn(), adminSave: vi.fn() } }));
import { legalApi } from "@/lib/legal-api";
import { LegalSection } from "./LegalSection";

const api = vi.mocked(legalApi);
const empty = { terms: "", privacy: "", refunds: "", complaints: "", outageCredit: "", version: 0, publishedAt: null, requireAcceptance: false };
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><LegalSection slug="baraka" facts={{ name: "Baraka Fibre", phone: "0712 000 111", email: "help@baraka.test" }} /></MemoryRouter></QueryClientProvider>);

beforeEach(() => {
  vi.clearAllMocks();
  api.adminGet.mockResolvedValue(empty as never);
  api.adminSave.mockImplementation(async (b) => ({ ...empty, ...b, version: 1 }) as never);
});

it("fills a draft, and cannot publish while something is left to fill in", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: /^Complaints/ }));
  fireEvent.click(screen.getByRole("button", { name: "Use the ready draft" }));
  const box = screen.getByLabelText<HTMLTextAreaElement>("Complaints");
  expect(box.value).toContain("Baraka Fibre");
  expect(screen.getByText(/left to fill in/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Publish new version" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save small corrections" })).toBeDisabled();

  fireEvent.change(box, { target: { value: "# Complaints\nCall us on 0712 000 111." } });
  fireEvent.click(screen.getByRole("button", { name: "Publish new version" }));
  await waitFor(() => expect(api.adminSave).toHaveBeenCalledWith({ ...{ terms: "", privacy: "", refunds: "", outageCredit: "" }, complaints: "# Complaints\nCall us on 0712 000 111.", requireAcceptance: false, publish: true }));
});

it("asks before it replaces the ISP's own text", async () => {
  api.adminGet.mockResolvedValue({ ...empty, terms: "Our own terms", version: 2 } as never);
  show();
  await waitFor(() => expect(screen.getByLabelText("Terms of service")).toHaveValue("Our own terms"));
  fireEvent.click(screen.getByRole("button", { name: "Use the ready draft" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));
  expect(screen.getByLabelText("Terms of service")).toHaveValue("Our own terms");
});
