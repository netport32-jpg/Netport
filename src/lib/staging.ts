/**
 * A test copy must look like one and must never talk to the live server. Shared by the app and the
 * captive portal, so it uses no framework.
 */
const LIVE_SERVERS = /^https:\/\/(?:api\.netport\.co\.ke|netport-api\.onrender\.com)(?:[/:]|$)/;

interface Page {
  appEnv: string | undefined;
  host: string;
  apiUrl: string;
}

const thisPage = (): Page => ({
  appEnv: import.meta.env.VITE_APP_ENV as string | undefined,
  host: window.location.hostname,
  apiUrl: (import.meta.env.VITE_API_URL ?? import.meta.env.VITE_API_BASE_URL ?? "") as string,
});

/** Adds the STAGING bar on a test copy. False when the page must not start. */
export function markStaging({ appEnv, host, apiUrl }: Page = thisPage()): boolean {
  const isStaging = appEnv === "staging";
  // An ISP may choose "staging" as its name on the live domain: that is a real site.
  const looksLikeIt = /(?:^|[.-])staging(?:[.-]|$)/.test(host) && !host.endsWith(".netport.co.ke");
  if (!isStaging && !looksLikeIt) return true;
  const wrongServer = isStaging && LIVE_SERVERS.test(apiUrl);

  const bar = document.createElement("div");
  bar.setAttribute("role", "status");
  bar.textContent = wrongServer
    ? "STAGING: stopped. This test copy is set to use the live server. Set VITE_API_URL to the staging server and build again."
    : "STAGING: test copy. Nothing here is real.";
  // Not covered by the app's own menus and dialogs, and not in the way of a tap.
  bar.style.cssText =
    "position:sticky;top:0;z-index:2147483647;pointer-events:none;background:#b45309;color:#fff;font:600 13px/1.4 system-ui,sans-serif;text-align:center;padding:4px 8px";
  document.body.prepend(bar);

  document.title = `STAGING ${document.title}`;
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow";
  document.head.append(robots);
  return !wrongServer;
}
