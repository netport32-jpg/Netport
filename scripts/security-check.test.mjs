import assert from "node:assert/strict";
import { test } from "node:test";
import { neverCommitted, problemsIn, problemsInHistory, unsafePackages } from "./security-check.mjs";

// Put together here, so that this file does not trip the check itself.
const live = ["sk", "live", "a1B2".repeat(6)].join("_");
const key = `-----BEGIN ${"PRIVATE"} KEY-----`;

test("finds secrets anywhere, and never prints them", () => {
  const found = problemsIn("docs/x.md", `ok\nkey = ${live}\n${key}`);
  assert.equal(found.length, 2);
  assert.match(found[0], /^docs\/x\.md:2 /);
  assert.ok(!found.join().includes(live));
  assert.equal(problemsIn("a.md", `postgres://${"someone"}:${"Xk29dkslw92kd"}@db.host.com/x`).length, 1);
  assert.deepEqual(problemsIn("a.md", "sk_test_0123456789abcdefABCDEF postgres://user:password@db.example.com/x"), []);
});

test("finds a secret that was added and removed again", () => {
  const log = `commit 0123456789abcdef\n+++ b/src/a.ts\n+const k = "${live}"\ncommit fedcba9876543210\n+++ b/src/a.ts\n-const k = "${live}"\n`;
  assert.deepEqual(problemsInHistory(log).length, 1);
  assert.match(problemsInHistory(log)[0], /src\/a\.ts in commit 01234567/);
});

test("finds risky code in our own code only, unless a reason is given", () => {
  const risky = "el.innerHTML = name;";
  assert.equal(problemsIn("src/a.ts", risky).length, 1);
  assert.equal(problemsIn("backend/src/b.ts", "await tx.execute(sql.raw(name));").length, 1);
  assert.deepEqual(problemsIn("backend/src/b.spec.ts", risky), []);
  assert.deepEqual(problemsIn("src/a.ts", `// security-check: the name is escaped above\n${risky}`), []);
  assert.equal(problemsIn("src/a.ts", `// security-check: ok\n${risky}`).length, 1);
});

test("refuses files that hold secrets", () => {
  assert.equal(neverCommitted([".env", "backend/.env.local", "keys/app.keystore", ".env.example", "src/env.ts"]).length, 3);
});

test("stops for high and critical package problems", () => {
  const v = (severity) => ({ severity, name: severity });
  assert.equal(unsafePackages({ vulnerabilities: { a: v("low"), b: v("moderate"), c: v("high"), d: v("critical") } }).length, 2);
  assert.deepEqual(unsafePackages({}), []);
});
