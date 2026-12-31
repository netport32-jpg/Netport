import assert from "node:assert/strict";
import { test } from "node:test";
import { migrationProblems } from "./release-check.mjs";

const entry = (/** @type {number} */ idx, /** @type {number} */ when, /** @type {string} */ tag) => ({ idx, when, tag });
const good = {
  journal: [entry(0, 100, "0000_a"), entry(1, 200, "0001_b")],
  files: { "0000_a.sql": "create table a (id int);", "0001_b.sql": "alter table a add column b int;" },
  released: ["0000_a.sql"],
  changed: ["0001_b.sql"],
};
const problems = (/** @type {object} */ change) => migrationProblems({ ...good, ...change }).join("\n");

test("a good set passes", () => assert.equal(problems({}), ""));

test("a file outside the journal would never run", () => {
  assert.match(problems({ files: { ...good.files, "0002_c.sql": "select 2;" } }), /0002_c\.sql.*journal/);
  assert.match(problems({ files: { "0000_a.sql": "x" } }), /0001_b.*missing/);
});

test("a migration dated before the last one is skipped by the live database", () => {
  assert.match(problems({ journal: [entry(0, 100, "0000_a"), entry(1, 100, "0001_b")] }), /0001_b.*later/);
});

test("a released migration never changes", () => {
  assert.match(problems({ changed: ["0000_a.sql"] }), /0000_a\.sql.*released/);
});

test("the previous version must still run: removing needs a written reason", () => {
  const files = (/** @type {string} */ sql) => ({ ...good.files, "0001_b.sql": sql });
  assert.match(problems({ files: files("ALTER TABLE a DROP COLUMN b;") }), /0001_b\.sql.*release-check:/);
  assert.match(problems({ files: files("alter table a rename column b to c;") }), /0001_b/);
  assert.equal(problems({ files: files("-- release-check: b was never read by any version\nalter table a drop column b;") }), "");
  assert.equal(problems({ files: files("-- we do not drop column b here\nselect 2;") }), "");
});

test("an empty placeholder is not released", () => {
  assert.match(problems({ files: { ...good.files, "0001_b.sql": "-- later\nSELECT 1;\n" } }), /0001_b\.sql.*placeholder/);
});
