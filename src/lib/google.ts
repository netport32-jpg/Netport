/** Continue with Google for ISP staff. The server does the work; this page only keeps a secret that proves it started. */
import { api, API_BASE, request } from "./api";
import type { SignInResult } from "./types";

export interface GoogleAccountView {
  enabled: boolean;
  hasPassword: boolean;
  connected: { email: string; connectedAt: string; lastUsedAt: string | null } | null;
}
export type GooglePurpose = "sign_in" | "invite" | "connect";
interface Started {
  purpose: GooglePurpose;
  secret: string;
  /** The page to open after signing in. */
  from?: string;
  /** Back to the invitation if it goes wrong. */
  back?: string;
}

const KEY = "netport-google";
/** 32 random bytes in the letters the server accepts. */
const newPageSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
const open = <T>(path: string, body: unknown) => request<T>(path, { method: "POST", body, noRefresh: true });

async function leave(started: Started, ask: Promise<{ url: string }>) {
  const { url } = await ask;
  if (!url.startsWith(`${API_BASE}/auth/google/go?`)) throw new Error("Google sign-in isn't set up correctly. Use your password.");
  sessionStorage.setItem(KEY, JSON.stringify(started));
  googleApi.goTo(url);
}

export const googleApi = {
  goTo: (url: string) => window.location.assign(url),
  config: () => request<{ enabled: boolean }>("/auth/google/config", { noRefresh: true }),
  signIn: (o: { tenantSlug?: string; from?: string }) => {
    const secret = newPageSecret();
    return leave({ purpose: "sign_in", secret, from: o.from }, open("/auth/google/start", { pageSecret: secret, ...(o.tenantSlug ? { tenantSlug: o.tenantSlug } : {}) }));
  },
  acceptInvite: (inviteToken: string) => {
    const secret = newPageSecret();
    return leave({ purpose: "invite", secret, back: `/auth/accept-invite?token=${encodeURIComponent(inviteToken)}` }, open("/auth/google/start", { pageSecret: secret, inviteToken }));
  },
  connect: (password?: string) => {
    const secret = newPageSecret();
    return leave({ purpose: "connect", secret }, api.post("/auth/google/connect", { pageSecret: secret, ...(password ? { password } : {}) }));
  },
  /** What this tab started, once. */
  started: (): Started | null => {
    try {
      const v = sessionStorage.getItem(KEY);
      sessionStorage.removeItem(KEY);
      return v ? (JSON.parse(v) as Started) : null;
    } catch {
      return null;
    }
  },
  finish: (code: string, pageSecret: string) => open<SignInResult>("/auth/google/finish", { code, pageSecret }),
  finishConnect: (code: string, pageSecret: string) => api.post<GoogleAccountView>("/auth/google/connect/finish", { code, pageSecret }),
  account: () => api.get<GoogleAccountView>("/auth/google/account"),
  disconnect: (password?: string) => api.post<GoogleAccountView>("/auth/google/disconnect", password ? { password } : {}),
};
