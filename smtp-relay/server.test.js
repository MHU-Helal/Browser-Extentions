import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let baseUrl;
let server;
let dataDir;
const token = "test-secret-012345678901234567890123456789";
const extensionOrigin = "chrome-extension://leadmarket-test";

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "leadmarket-relay-test-"));
  process.env.RELAY_TOKEN = token;
  process.env.RELAY_ALLOWED_ORIGINS = extensionOrigin;
  process.env.RELAY_DATA_DIR = dataDir;
  process.env.SMTP_USER = "";
  process.env.SMTP_PASS = "";

  const { app } = await import("./server.js");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

test("protects lead APIs and saves multiline leads to the local CSV", async () => {
  const unauthorized = await fetch(`${baseUrl}/leads/upsert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ leads: [] })
  });
  assert.equal(unauthorized.status, 401);

  const saved = await fetch(`${baseUrl}/leads/upsert`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-relay-token": token,
      Origin: extensionOrigin
    },
    body: JSON.stringify({
      leads: [{
        leadKey: "maps:https://www.google.com/maps/place/brightline",
        name: "Brightline\nDental, LLC",
        country: "United States",
        state: "California",
        email: "hello@example.org"
      }]
    })
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("access-control-allow-origin"), extensionOrigin);
  assert.equal((await saved.json()).added, 1);

  const unavailable = await fetch(`${baseUrl}/leads/send`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-relay-token": token
    },
    body: JSON.stringify({ leadKeys: ["maps:https://www.google.com/maps/place/brightline"] })
  });
  assert.equal(unavailable.status, 503);

  const result = await fetch(`${baseUrl}/leads`, {
    headers: { "x-relay-token": token }
  });
  const body = await result.json();
  assert.equal(body.total, 1);
  assert.equal(body.leads[0].Name, "Brightline\nDental, LLC");
  assert.equal(body.leads[0]["State / Province"], "California");
  assert.equal(body.leads[0]["Email Status"], "pending");

  const csv = await readFile(path.join(dataDir, "leads.csv"), "utf8");
  assert.match(csv, /"Brightline\nDental, LLC"/);
});
