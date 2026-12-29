import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv } from "./csv.js";

test("parses escaped quotes, commas, and multiline fields", () => {
  assert.deepEqual(
    parseCsv('Name,Notes\r\n"Acme, Inc.","Line 1\nHe said ""hello"""'),
    [["Name", "Notes"], ["Acme, Inc.", 'Line 1\nHe said "hello"']]
  );
});

test("rejects unterminated quoted fields", () => {
  assert.throws(() => parseCsv('Name\n"unfinished'), /unterminated quoted field/);
});
