import { beforeEach, expect, it } from "vitest";
import { markStaging } from "./staging";

const LIVE_HOST = "netport.co.ke";

beforeEach(() => {
  document.head.innerHTML = "<title>NetPort</title>";
  document.body.innerHTML = '<div id="root"></div>';
});

it("the live site shows no bar and starts", () => {
  for (const host of [LIVE_HOST, `my-isp.${LIVE_HOST}`, `staging.${LIVE_HOST}`, "wifi.isp.test"]) {
    expect(markStaging({ appEnv: undefined, host, apiUrl: `https://api.${LIVE_HOST}` })).toBe(true);
  }
  expect(document.body.children).toHaveLength(1);
  expect(document.title).toBe("NetPort");
});

it("staging shows the bar above the page and stays out of search engines", () => {
  expect(markStaging({ appEnv: "staging", host: "test-copy.test", apiUrl: "https://api.test-copy.test" })).toBe(true);
  expect(document.body.firstElementChild?.textContent).toContain("STAGING");
  expect(document.title).toBe("STAGING NetPort");
  expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toContain("noindex");
});

it("an address called staging shows the bar even when the build setting was forgotten", () => {
  markStaging({ appEnv: undefined, host: "netport-staging.onrender.com", apiUrl: "https://api.test-copy.test" });
  expect(document.body.textContent).toContain("STAGING");
});

it("a staging site that points at the live server does not start", () => {
  for (const apiUrl of [`https://api.${LIVE_HOST}`, "https://netport-api.onrender.com"]) {
    expect(markStaging({ appEnv: "staging", host: "test-copy.test", apiUrl })).toBe(false);
  }
  expect(document.body.textContent).toContain("live server");
});
