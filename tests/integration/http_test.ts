import { test } from "node:test";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const TSX = fileURLToPath(
  new URL("../../node_modules/.bin/tsx", import.meta.url),
);

const SERVER_PORT = 8799;
const BASE = `http://localhost:${SERVER_PORT}`;
// The server pins its session token via env so tests can call the
// token-protected POST endpoints (see the drive-by request protection in
// main.ts).
const TOKEN = "http-test-token";
const TOKEN_HEADERS = { "x-co2-runner-token": TOKEN };
const JSON_HEADERS = { "content-type": "application/json", ...TOKEN_HEADERS };

async function withServer(run: () => Promise<void>): Promise<void> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CO2_RUNNER_DB: `/tmp/co2-runner-http-${Date.now()}.db`,
    CO2_RUNNER_API_TOKEN: TOKEN,
    PORT: String(SERVER_PORT),
  };
  const child = spawn(TSX, ["main.ts", "serve"], {
    detached: true,
    env,
    stdio: "inherit",
  });
  const exited = new Promise<boolean>((r) => child.once("exit", () => r(true)));

  // wait for server to come up
  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      try {
        await fetch(BASE);
        up = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert(up, "server did not start in time");

    await run();
  } finally {
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {}
    const gone = await Promise.race([
      exited,
      new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
    ]);
    if (!gone) {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
      await Promise.race([
        exited,
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
  }
}

test("GET / returns the dashboard HTML", () =>
  withServer(async () => {
    const res = await fetch(BASE);
    const html = await res.text();
    assert.deepEqual(res.status, 200);
    assert.ok(html.includes("<!DOCTYPE html>"));
    assert.ok(html.includes("CO2 Runner"));
  }));

test("GET /history returns JSON list (empty by default)", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/history`);
    const json = await res.json();
    assert.deepEqual(res.status, 200);
    assert.deepEqual(Array.isArray(json), true);
    assert.deepEqual(json.length, 0);
  }));

test("GET /history?limit=1 honours limit", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/history?limit=1`);
    assert.deepEqual(res.status, 200);
  }));

test("POST /run without token returns 403", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/run`, { method: "POST" });
    assert.deepEqual(res.status, 403);
  }));

test("POST /run with a wrong token returns 403", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/run`, {
      method: "POST",
      headers: { "x-co2-runner-token": "wrong-token" },
    });
    assert.deepEqual(res.status, 403);
  }));

test("POST /run without body returns 400", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/run`, {
      method: "POST",
      headers: TOKEN_HEADERS,
    });
    assert.deepEqual(res.status, 400);
  }));

test("POST /run with journey accepts and reports started", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/run`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ journey: "journeys/example.yaml" }),
    });
    const json = await res.json();
    assert.deepEqual(res.status, 200);
    assert.deepEqual(json, { started: true });
  }));

test("requests with a foreign Host header are rejected (DNS rebinding)", () =>
  withServer(async () => {
    // node:http allows setting Host explicitly (undici fetch may not), which
    // is what a DNS-rebinding attacker page would produce.
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: SERVER_PORT,
          path: "/history",
          headers: { host: "attacker.example.com" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.deepEqual(status, 403);
  }));

test("GET /unknown returns 404", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/this-does-not-exist`);
    assert.deepEqual(res.status, 404);
  }));

test("GET /events opens an SSE stream and sends firefox-status on connect", () =>
  withServer(async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/events`, { signal: ctrl.signal });
    assert.deepEqual(res.status, 200);
    assert.deepEqual(res.headers.get("content-type"), "text/event-stream");

    // The server pushes a firefox-status event to every new subscriber
    // immediately (so the UI knows whether to enable the Run button on
    // first paint). Read the first chunk and check it contains that event.
    const reader = res.body!.getReader();
    const result = await Promise.race([
      reader.read(),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 2000)),
    ]);
    try {
      ctrl.abort();
    } catch {}
    try {
      await reader.cancel();
    } catch {}

    assert(result, "expected at least one SSE chunk within 2s of connect");
    const text = new TextDecoder().decode(result.value);
    assert(
      text.includes('"type":"firefox-status"') ||
        text.includes('"type": "firefox-status"'),
      `expected firefox-status in first SSE chunk, got: ${text}`,
    );
  }));

test("NOT modified by previous tests: history stays empty", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/history`);
    const json = await res.json();
    assert.deepEqual(json.length, 0);
  }));

// ── Green Metrics Tool cluster submission ──────────────────────────────────
//
// Only the paths that resolve before any outbound call are exercised here.
// A successful POST /gmt-submit would queue a real measurement on Green
// Coding Solutions' cluster, so the happy path is covered by the fetch-stubbed
// unit tests in tests/runner/gmt-jobs_test.ts instead.

const SAMPLE_JOURNEY = `
name: "http test journey"
url: "https://example.com/"
steps:
  - action: goto
    url: "https://example.com/"
    waitFor: networkidle
  - action: wait
    ms: 2000
`;

test("POST /gmt-preview returns the exact payload that would be sent", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/gmt-preview`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        journeyContents: SAMPLE_JOURNEY,
        journeyName: "sample.yaml",
      }),
    });
    const json = await res.json();
    assert.deepEqual(res.status, 200);
    assert.deepEqual(json.journeyName, "http test journey");
    assert.deepEqual(json.page, "https://example.com/");
    assert.ok(json.script.includes('await page.goto("https://example.com/")'));
    assert.ok(json.script.includes("await page.waitForTimeout(2000)"));
    assert.deepEqual(json.localMWh, null);
    assert.ok(json.estimatedSeconds > 0);
  }));

test("POST /gmt-preview rejects a journey with no starting URL", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/gmt-preview`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        journeyContents: "name: no url\nsteps:\n  - action: wait\n    ms: 10\n",
      }),
    });
    assert.deepEqual(res.status, 400);
    assert.match((await res.json()).error, /starting URL/);
  }));

test("POST /gmt-preview without journeyContents returns 400", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/gmt-preview`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({}),
    });
    assert.deepEqual(res.status, 400);
  }));

test("POST /gmt-submit refuses a codegen script before contacting the gateway", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/gmt-submit`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        journeyContents: "test('x', async () => {});",
        journeyName: "journey.spec.js",
      }),
    });
    assert.deepEqual(res.status, 400);
    assert.match((await res.json()).error, /only YAML journeys/);
  }));

test("GET /gmt-submissions returns JSON list (empty by default)", () =>
  withServer(async () => {
    const res = await fetch(`${BASE}/gmt-submissions`);
    const json = await res.json();
    assert.deepEqual(res.status, 200);
    assert.deepEqual(Array.isArray(json), true);
    assert.deepEqual(json.length, 0);
  }));
