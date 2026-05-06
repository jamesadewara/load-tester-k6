/**
 * ============================================================
 *  SOLID k6 BACKEND API LOAD TEST
 *  Tests: scalability, performance, reliability, error rates
 *  Stages: warm-up → 50 users → 100 users → spike → cool-down
 * ============================================================
 *
 *  HOW TO RUN:
 *    k6 run load-test.js
 *
 *  WITH HTML REPORT (requires k6 v0.43+):
 *    k6 run --out web-dashboard load-test.js
 *
 *  AGAINST A DIFFERENT BASE URL:
 *    k6 run -e BASE_URL=https://your-api.com load-test.js
 *
 *  TARGET SPECIFIC SCENARIO ONLY:
 *    k6 run --env SCENARIO=stress load-test.js
 * ============================================================
 */

import http from "k6/http";
import { check, group, sleep } from "k6";
import { Counter, Rate, Trend, Gauge } from "k6/metrics";
import { randomIntBetween, randomItem } from "https://jslib.k6.io/k6-utils/1.4.0/index.js";

// ─────────────────────────────────────────────
//  CONFIG — change BASE_URL to your API
// ─────────────────────────────────────────────
const BASE_URL = __ENV.BASE_URL || "https://test.k6.io";

const HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json",
  // Authorization: `Bearer ${__ENV.API_TOKEN}`,  // ← uncomment if needed
};

// ─────────────────────────────────────────────
//  CUSTOM METRICS
// ─────────────────────────────────────────────
const errorRate         = new Rate("custom_error_rate");         // % of failed requests
const authErrors        = new Counter("custom_auth_errors");     // 401/403 count
const serverErrors      = new Counter("custom_server_errors");   // 5xx count
const slowRequests      = new Counter("custom_slow_requests");   // requests > 1s
const throughput        = new Counter("custom_requests_total");  // total request count
const responseTime      = new Trend("custom_response_time_ms", true); // response time trend

// ─────────────────────────────────────────────
//  THRESHOLDS — test FAILS if these are breached
// ─────────────────────────────────────────────
export const options = {
  scenarios: {

    // ── STAGE 1: Smoke Test (sanity check, 1 user) ──
    smoke: {
      executor: "constant-vus",
      vus: 1,
      duration: "30s",
      tags: { scenario: "smoke" },
      env: { SCENARIO: "smoke" },
    },

    // ── STAGE 2: Load Test (scales 0 → 50 → 100 users) ──
    load: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 10  },  // gentle warm-up
        { duration: "1m",  target: 50  },  // ramp to 50 users
        { duration: "2m",  target: 50  },  // hold at 50 users
        { duration: "1m",  target: 100 },  // ramp to 100 users
        { duration: "2m",  target: 100 },  // hold at 100 users
        { duration: "30s", target: 0   },  // ramp down
      ],
      tags: { scenario: "load" },
      startTime: "35s", // starts after smoke test
    },

    // ── STAGE 3: Stress Test (pushes beyond normal load) ──
    stress: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 100 },  // fast ramp
        { duration: "1m",  target: 200 },  // push hard
        { duration: "1m",  target: 300 },  // find the breaking point
        { duration: "30s", target: 0   },  // recover
      ],
      tags: { scenario: "stress" },
      startTime: "8m", // starts after load test
    },

    // ── STAGE 4: Spike Test (sudden traffic burst) ──
    spike: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "10s", target: 5   },  // normal baseline
        { duration: "10s", target: 200 },  // SPIKE!
        { duration: "1m",  target: 200 },  // sustain spike
        { duration: "10s", target: 5   },  // drop back
        { duration: "30s", target: 5   },  // observe recovery
      ],
      tags: { scenario: "spike" },
      startTime: "13m", // starts after stress test
    },

  },

  thresholds: {
    // Response time
    http_req_duration: [
      "p(50)<300",   // 50% of requests under 300ms
      "p(90)<800",   // 90% of requests under 800ms
      "p(95)<1200",  // 95% of requests under 1.2s
      "p(99)<3000",  // 99% of requests under 3s
    ],

    // Error rates
    http_req_failed:        ["rate<0.02"],    // less than 2% HTTP failures
    custom_error_rate:      ["rate<0.05"],    // less than 5% custom errors
    custom_server_errors:   ["count<50"],     // fewer than 50 server errors total
    custom_auth_errors:     ["count<10"],     // fewer than 10 auth errors

    // Performance
    custom_response_time_ms: ["p(95)<1200"],  // 95th percentile under 1.2s
    http_req_waiting:        ["p(95)<800"],   // time to first byte under 800ms

    // Reliability
    checks: ["rate>0.95"],  // 95%+ of all checks must pass
  },
};

// ─────────────────────────────────────────────
//  HELPER: make a request and record metrics
// ─────────────────────────────────────────────
function request(method, path, body, label) {
  const url = `${BASE_URL}${path}`;
  const payload = body ? JSON.stringify(body) : null;

  const res = http.request(method, url, payload, {
    headers: HEADERS,
    tags: { name: label || path }, // groups results by endpoint in reports
    timeout: "10s",
  });

  // Record to custom metrics
  throughput.add(1);
  responseTime.add(res.timings.duration);

  const isError = res.status === 0 || res.status >= 400;
  errorRate.add(isError);

  if (res.status === 401 || res.status === 403) authErrors.add(1);
  if (res.status >= 500) serverErrors.add(1);
  if (res.timings.duration > 1000) slowRequests.add(1);

  return res;
}

// ─────────────────────────────────────────────
//  HELPER: check response and log on failure
// ─────────────────────────────────────────────
function assertResponse(res, checks, label) {
  const passed = check(res, checks);
  if (!passed) {
    console.warn(`[FAIL] ${label} | status=${res.status} | duration=${res.timings.duration}ms | body=${res.body?.substring(0, 200)}`);
  }
  return passed;
}

// ─────────────────────────────────────────────
//  SETUP — runs once before the test
//  Use this to seed data, get auth tokens, etc.
// ─────────────────────────────────────────────
export function setup() {
  console.log(`\n🚀 Starting load test against: ${BASE_URL}`);
  console.log(`   Scenarios: smoke → load (50→100 VUs) → stress (300 VUs) → spike\n`);

  // Example: get an auth token and pass to VUs
  // const loginRes = request("POST", "/auth/login", { username: "test", password: "test" }, "auth-login");
  // const token = loginRes.json("token");
  // return { token };

  return {};
}

// ─────────────────────────────────────────────
//  MAIN VU FUNCTION
//  Each virtual user runs this in a loop
// ─────────────────────────────────────────────
export default function (data) {

  // ── GROUP 1: Health & Readiness ──────────────
  group("Health Checks", () => {

    const res = request("GET", "/", null, "health-check");

    assertResponse(res, {
      "health: status is 200 or 301": (r) => [200, 301, 302].includes(r.status),
      "health: response time < 500ms": (r) => r.timings.duration < 500,
      "health: has response body":     (r) => r.body && r.body.length > 0,
    }, "health-check");

  });

  sleep(randomIntBetween(1, 2));

  // ── GROUP 2: GET Endpoints ───────────────────
  group("GET Requests", () => {

    // Example endpoint 1
    const listRes = request("GET", "/contacts/", null, "GET-list");
    assertResponse(listRes, {
      "GET list: status 200":           (r) => r.status === 200,
      "GET list: response time < 800ms":(r) => r.timings.duration < 800,
      "GET list: not empty body":       (r) => r.body?.length > 0,
    }, "GET-list");

    sleep(randomIntBetween(1, 2));

    // Example endpoint 2 — parameterized ID
    const itemRes = request("GET", `/contacts/${randomIntBetween(1, 100)}`, null, "GET-item");
    assertResponse(itemRes, {
      "GET item: status 200 or 404":    (r) => [200, 404].includes(r.status),
      "GET item: response time < 800ms":(r) => r.timings.duration < 800,
    }, "GET-item");

  });

  sleep(randomIntBetween(1, 2));

  // ── GROUP 3: POST Endpoints ──────────────────
  group("POST Requests", () => {

    const payload = {
      name:  `User-${randomIntBetween(1000, 9999)}`,
      email: `test${randomIntBetween(1, 9999)}@example.com`,
      timestamp: new Date().toISOString(),
    };

    const res = request("POST", "/contacts/", payload, "POST-create");

    assertResponse(res, {
      "POST: status 200, 201, or 422":  (r) => [200, 201, 422].includes(r.status),
      "POST: response time < 1000ms":   (r) => r.timings.duration < 1000,
      "POST: has response body":        (r) => r.body?.length > 0,
    }, "POST-create");

  });

  sleep(randomIntBetween(1, 3));

  // ── GROUP 4: Concurrency Check ───────────────
  // Fires multiple requests at the same time to simulate concurrent load
  group("Concurrent Requests", () => {

    const responses = http.batch([
      ["GET", `${BASE_URL}/`,          null, { headers: HEADERS, tags: { name: "batch-1" } }],
      ["GET", `${BASE_URL}/contacts/`, null, { headers: HEADERS, tags: { name: "batch-2" } }],
      ["GET", `${BASE_URL}/`,          null, { headers: HEADERS, tags: { name: "batch-3" } }],
    ]);

    responses.forEach((res, i) => {
      throughput.add(1);
      responseTime.add(res.timings.duration);
      errorRate.add(res.status >= 400);
      if (res.status >= 500) serverErrors.add(1);

      check(res, {
        [`batch-${i + 1}: status OK`]:          (r) => r.status < 400,
        [`batch-${i + 1}: time < 1000ms`]:      (r) => r.timings.duration < 1000,
      });
    });

  });

  sleep(randomIntBetween(1, 2));
}

// ─────────────────────────────────────────────
//  TEARDOWN — runs once after the test
// ─────────────────────────────────────────────
export function teardown(data) {
  console.log("\n✅ Load test complete. Check the summary above for results.");
  console.log("   💡 Tip: run with --out web-dashboard for a live browser UI.");
  console.log("   💡 Tip: run with --out json=results.json to export raw data.\n");
}
