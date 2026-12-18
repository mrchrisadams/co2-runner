import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDashboard } from "../../ui/components.ts";

// renderDashboard() inlines the dashboard JavaScript into the HTML
// response. The JS is read from disk at module-load time (relative to
// ui/components.ts) — packaged builds (SEA/Electron) must embed it at
// build time, which the Phase 5 esbuild bundling does.

test("renderDashboard produces a complete HTML document", () => {
  const html = renderDashboard();
  assert.ok(html.includes("<!DOCTYPE html>"));
  assert.ok(html.includes("</html>"));
  assert.ok(html.includes("<title>CO2 Runner</title>"));
});

test("renderDashboard inlines the dashboard JavaScript", () => {
  // The dashboard JS is inlined into the HTML response (<script>...</script>
  // rather than <script src=/dashboard.js>) so the page works from a single
  // document in packaged builds.
  const html = renderDashboard();
  assert.ok(html.includes('EventSource("/events")'));
  // Mutating requests go through apiFetch (which attaches the session
  // token header); GETs stay plain fetch.
  assert.ok(html.includes('apiFetch("/run"'));
  assert.ok(html.includes('fetch("/firefox-status"'));
  assert.ok(html.includes('apiFetch("/install"'));
  assert.ok(html.includes('fetch("/history'));
  assert.ok(html.includes('id="journey-input"'));
  assert.ok(html.includes('id="run-btn"'));
  // The JS body is inline (no external script src):
  assert.ok(html.includes("<script>\n"));
});

test("renderDashboard embeds the session API token", () => {
  const html = renderDashboard("test-token-123");
  assert.ok(html.includes('window.__CO2_RUNNER_TOKEN__ = "test-token-123"'));
  assert.ok(html.includes('"x-co2-runner-token"'));
});

test("renderDashboard renders both mWh and Joules metric slots", () => {
  const html = renderDashboard();
  assert.ok(html.includes("mWh"));
  assert.ok(html.includes("Joules"));
});

test("renderDashboard displays app title", () => {
  assert.ok(renderDashboard().includes("🌱 CO2 Runner"));
});

test("renderDashboard wires up the GMT cluster submission flow", () => {
  const html = renderDashboard();
  assert.ok(html.includes('id="gmt-btn"'));
  assert.ok(html.includes('id="gmt-modal"'));
  assert.ok(html.includes('id="gmt-results"'));
  assert.ok(html.includes('apiFetch("/gmt-preview"'));
  assert.ok(html.includes('apiFetch("/gmt-submit"'));
  assert.ok(html.includes('fetch("/gmt-submissions'));
});

test("renderDashboard warns before anything leaves the machine", () => {
  // Cluster submission is co2-runner's only third-party call. The modal has
  // to say so, and has to show the script that would be sent.
  const html = renderDashboard();
  assert.ok(html.includes("This leaves your machine."));
  assert.ok(html.includes("gateway.green-coding.io"));
  assert.ok(html.includes('id="gmt-preview-script"'));
});

test("renderDashboard qualifies the local-vs-cluster comparison", () => {
  // Showing two energy figures side by side without saying they measure
  // different things would invite a false before/after reading.
  const html = renderDashboard();
  assert.ok(html.includes("not a before/after"));
});
