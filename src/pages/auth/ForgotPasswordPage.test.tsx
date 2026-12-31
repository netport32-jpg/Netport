import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import * as api from "@/lib/api";
import ForgotPasswordPage from "./ForgotPasswordPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("asks staff for their email only, never for a workspace", async () => {
  const forgot = vi.spyOn(api, "forgotPassword").mockResolvedValue({ success: true, message: "Link on its way" });
  render(<MemoryRouter initialEntries={["/auth/forgot-password?type=staff"]}><ForgotPasswordPage /></MemoryRouter>);
  expect(screen.queryByLabelText(/workspace/i)).toBeNull();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: " me@isp.test " } });
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
  await screen.findByText("Link on its way");
  expect(forgot).toHaveBeenCalledWith("me@isp.test", "staff", undefined);
});
