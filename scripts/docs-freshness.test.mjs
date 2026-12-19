import assert from "node:assert/strict";
import { test } from "node:test";
import { staleDocs, toRegExp, waiver } from "./docs-freshness.mjs";

const rules = [
  { area: "Routers", code: ["backend/src/network/**", "hub/**/*.js"], docs: ["docs/ROUTERS.md", "hub/README.md"] },
  { area: "Billing", code: ["backend/src/platform/saas-*.ts"], docs: ["docs/SAAS_BILLING.md"] },
];

test("globs", () => {
  assert.ok(toRegExp("hub/**/*.js").test("hub/a.js"));
  assert.ok(toRegExp("hub/**/*.js").test("hub/service/src/a.js"));
  assert.ok(!toRegExp("hub/*.js").test("hub/service/a.js"));
  assert.ok(!toRegExp("docs/A.md").test("docs/AXmd"));
});

test("code without docs is stale; any listed doc clears it", () => {
  const code = "backend/src/network/takeover/parser.ts";
  assert.deepEqual(staleDocs([code], rules).map((s) => s.area), ["Routers"]);
  assert.deepEqual(staleDocs([code, "hub/README.md"], rules), []);
  assert.deepEqual(staleDocs([code, "docs/SAAS_BILLING.md"], rules).map((s) => s.area), ["Routers"]);
});

test("tests and snapshots alone never need docs", () => {
  assert.deepEqual(staleDocs(["backend/src/network/a.spec.ts", "backend/src/network/__snapshots__/a.snap"], rules), []);
});

test("a waiver needs a reason", () => {
  assert.equal(waiver("S10\n\nDocs-not-needed: renamed a helper\n"), "renamed a helper");
  assert.equal(waiver("Docs-not-needed:\n\nbody text"), null);
  assert.equal(waiver("mentions Docs-not-needed: in prose"), null);
});
