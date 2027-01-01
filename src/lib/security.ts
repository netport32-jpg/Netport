/**
 * Two-step sign-in, step-up and signed-in devices (MASTER_PLAN §7.3). The WebAuthn browser
 * library is loaded only when someone actually uses a passkey.
 */
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { api, request } from "./api";
import type { MfaMethod, SessionTimeLeft, SignInResult, UUID } from "./types";

export type Proof =
  | { method: "totp"; code: string }
  | { method: "recovery"; code: string }
  | { method: "passkey"; challengeId: UUID; response: unknown };

const step = <T>(path: string, body: unknown) => request<T>(path, { method: "POST", body, noRefresh: true, noStepUp: true });

// ---------------------------------------------------------------- WebAuthn

export const passkeysSupported = () => typeof window !== "undefined" && !!window.PublicKeyCredential;

export async function passkeyAssertion(options: unknown) {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  return startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON });
}

export async function passkeyAttestation(options: unknown) {
  const { startRegistration } = await import("@simplewebauthn/browser");
  return startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON });
}

/** Turns WebAuthn's DOMExceptions into something a person can act on. */
export function passkeyErrorMessage(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") return "The passkey prompt was closed or timed out. Try again.";
  if (name === "InvalidStateError") return "This device already has a passkey for your account.";
  if (name === "SecurityError") return "Passkeys can't be used on this address. Open the console on its usual web address.";
  return "That passkey didn't work. Try again or use another method.";
}

// ---------------------------------------------------------------- sign-in steps (no session yet)

export interface TotpSetup {
  factorId: UUID;
  secret: string;
  uri: string;
}
export interface RegistrationOptions {
  challengeId: UUID;
  options: unknown;
}

export const signInSteps = {
  chooseWorkspace: (challenge: string, tenantSlug: string) => step<SignInResult>("/auth/login/workspace", { challenge, tenantSlug }),
  verify: (challenge: string, proof: Proof) => step<SignInResult>("/auth/login/mfa", { challenge, proof }),
  passkeyOptions: (challenge: string) => step<{ challengeId: UUID; options: unknown }>("/auth/login/mfa/passkey-options", { challenge }),
  enrollTotp: (challenge: string) => step<TotpSetup>("/auth/login/enroll/totp", { challenge }),
  confirmTotp: (challenge: string, factorId: UUID, code: string) =>
    step<SignInResult>("/auth/login/enroll/totp/confirm", { challenge, factorId, code }),
  enrollPasskeyOptions: (challenge: string) => step<RegistrationOptions>("/auth/login/enroll/passkey/options", { challenge }),
  enrollPasskey: (challenge: string, challengeId: UUID, response: unknown, label?: string) =>
    step<SignInResult>("/auth/login/enroll/passkey", { challenge, challengeId, response, ...(label ? { label } : {}) }),
};

// ---------------------------------------------------------------- signed in

export interface MfaFactor {
  id: UUID;
  kind: "totp" | "passkey";
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface MfaOverview {
  enrolled: boolean;
  required: boolean;
  totp: number;
  passkeys: number;
  recoveryCodesLeft: number;
  factors: MfaFactor[];
}
export interface DeviceSession {
  id: UUID;
  userAgent: string | null;
  ip: string | null;
  signedInAt: string;
  lastUsedAt: string;
  current: boolean;
  methods: string[] | null;
}

const withPassword = (password?: string) => (password ? { password } : {});

export const securityApi = {
  overview: () => api.get<MfaOverview>("/auth/mfa"),
  startTotp: (password?: string) => api.post<TotpSetup>("/auth/mfa/totp", withPassword(password)),
  confirmTotp: (factorId: UUID, code: string, label?: string) =>
    api.post<{ recoveryCodes: string[] | null }>("/auth/mfa/totp/confirm", { factorId, code, ...(label ? { label } : {}) }),
  passkeyOptions: (password?: string) => api.post<RegistrationOptions>("/auth/mfa/passkeys/options", withPassword(password)),
  addPasskey: (challengeId: UUID, response: unknown, label?: string) =>
    api.post<{ recoveryCodes: string[] | null }>("/auth/mfa/passkeys", { challengeId, response, ...(label ? { label } : {}) }),
  rename: (id: UUID, label: string) => api.patch("/auth/mfa/factors/" + id, { label }),
  remove: (id: UUID) => api.del("/auth/mfa/factors/" + id),
  regenerateRecoveryCodes: () => api.post<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes"),

  stepUpOptions: () =>
    request<{ enrolled: boolean; methods: MfaMethod[]; passkey: { challengeId: UUID; options: unknown } | null }>("/auth/step-up/options", {
      method: "POST",
      body: {},
      noStepUp: true,
    }),
  stepUp: (proof: Proof) => request<{ success: true; validForSeconds: number }>("/auth/step-up", { method: "POST", body: proof, noStepUp: true }),

  /** A person used the page `ago` seconds ago. Answers with the time left. */
  reportActivity: (ago: number) => api.post<SessionTimeLeft | null>("/auth/activity", { ago }),
  timeLeft: () => api.get<SessionTimeLeft | null>("/auth/activity"),

  sessions: async () => (await api.get<{ data: DeviceSession[] }>("/auth/sessions")).data,
  endSession: (id: UUID) => api.del("/auth/sessions/" + id),
  endOtherSessions: () => api.post<{ revoked: number }>("/auth/sessions/revoke-others"),
  setHomeRoute: (homeRoute: string | null) => api.patch<{ homeRoute: string | null }>("/auth/preferences", { homeRoute }),
};

/** "Chrome on Windows" from a user-agent string; mirrors the backend's new-device email. */
export function describeDevice(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser\//.test(ua) ? "Samsung Internet" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : null;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}

/** Inline SVG markup for a QR code (otpauth:// URIs for authenticator apps). */
export async function qrSvg(text: string): Promise<string> {
  const { encode } = await import("uqr");
  const { data, size } = encode(text, { ecc: "M", border: 2 });
  let d = "";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y][x]) d += `M${x} ${y}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code for your authenticator app"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
