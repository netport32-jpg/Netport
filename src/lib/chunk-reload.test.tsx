import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";
import { categoryIcon } from "@/components/customer/category-icons";
import { MessageCircle, WifiOff } from "lucide-react";
import { isChunkError, reloadForNewVersion } from "./chunk-reload";

describe("after an update or a crash", () => {
  beforeEach(() => sessionStorage.clear());

  it("recognises a page file that no longer exists", () => {
    expect(isChunkError(new TypeError("Failed to fetch dynamically imported module: /assets/a.js"))).toBe(true);
    expect(isChunkError(new Error("x is undefined"))).toBe(false);
  });

  it("reloads once, then not again within a minute", () => {
    const reload = vi.fn();
    expect(reloadForNewVersion(1_000_000, reload)).toBe(true);
    expect(reloadForNewVersion(1_030_000, reload)).toBe(false);
    expect(reloadForNewVersion(1_070_000, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("shows a message instead of a blank screen", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error("boom");
    };
    render(<ErrorBoundary><Broken /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    quiet.mockRestore();
  });

  it("falls back to the message icon for unknown ticket categories", () => {
    expect(categoryIcon("WifiOff")).toBe(WifiOff);
    expect(categoryIcon("NoSuchIcon")).toBe(MessageCircle);
  });
});
