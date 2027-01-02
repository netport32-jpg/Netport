import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { usePermissions } from "@/hooks/use-permissions";
import { SETTINGS_PARTS } from "@/lib/rbac";
import type { Session } from "@/lib/types";
import { useAuth } from "@/stores/auth";

const as = (permissions: string[]) => {
  useAuth.setState({ status: "authenticated", session: { role: "staff", accessToken: "t", user: { id: "s1", fullName: "Asha" }, permissions, staffRoles: [] } as unknown as Session });
  return renderHook(() => usePermissions()).result.current;
};

it("an owner keeps Settings while the server still sends the old permission", () => {
  expect(as(["settings.manage"]).can([...SETTINGS_PARTS, "requests.manage"])).toBe(true);
});
it("one part of Settings does not open the others", () => {
  const p = as(["settings.brand"]);
  expect([p.can("settings.brand"), p.can("settings.payments")]).toEqual([true, false]);
});
