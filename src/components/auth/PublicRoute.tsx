import { RedirectIfSignedIn } from "./guards";

/** Wraps auth screens: signed-in users are sent to their own home. */
export function PublicRoute({ children }: { children: React.ReactNode }) {
  return <RedirectIfSignedIn>{children}</RedirectIfSignedIn>;
}
