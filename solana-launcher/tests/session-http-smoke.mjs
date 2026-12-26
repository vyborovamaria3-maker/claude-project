import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";

// Disposable loopback backend only; no configured production backend, users,
// wallet/RPC provider or browser credential is used by this rehearsal.
const credential = `offline-session-${randomUUID()}`;
let backendCalls = 0;
const backend = createServer(async (req, res) => {
  backendCalls++;
  res.setHeader("content-type", "application/json");
  if (req.url === "/api/v1/auth/login-password" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (input.login !== "fixture_user" || input.password !== "A".repeat(32)) {
      res.writeHead(401).end('{"detail":"Invalid credentials"}');
      return;
    }
    res.end(JSON.stringify({ access_token: credential, expires_in: 3600 }));
    return;
  }
  if (req.headers.authorization !== `Bearer ${credential}`) {
    res.writeHead(401).end('{}');
    return;
  }
  if (req.url === "/api/v1/users/me" && req.method === "GET") {
    res.end(JSON.stringify({ id: randomUUID(), is_active: true, email: "fixture_user", telegram_id: "123" }));
    return;
  }
  if (req.url === "/api/v1/telegram/channels?limit=10") {
    res.end('{"items":[]}');
    return;
  }
  res.writeHead(404).end('{}');
});

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const backendPort = await listen(backend);
const reserve = createServer();
const port = await listen(reserve);
await new Promise((resolve) => reserve.close(resolve));
const base = `http://127.0.0.1:${port}`;
let logs = "";
const next = spawn(process.execPath, [".next/standalone/server.js"], {
  env: { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(port),
    BACKEND_URL: `http://127.0.0.1:${backendPort}`, NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
next.stdout.on("data", (chunk) => { logs = (logs + chunk).slice(-6000); });
next.stderr.on("data", (chunk) => { logs = (logs + chunk).slice(-6000); });

async function request(path, { method = "GET", cookie, origin = base, body } = {}) {
  return fetch(`${base}${path}`, {
    method, redirect: "manual",
    headers: { origin, "sec-fetch-site": "same-origin", ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

try {
  let ready = false;
  let readiness = "No response";
  for (let i = 0; i < 100; i++) {
    if (next.exitCode !== null) throw new Error("Isolated frontend exited before readiness");
    try {
      const response = await request("/api/v1/auth/logout", { method: "POST" });
      ready = response.ok;
      if (!ready) readiness = `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`;
    } catch (error) { readiness = error.message; }
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert(ready, `Isolated production frontend did not become ready: ${readiness}`);

  const credentials = { login: "fixture_user", password: "A".repeat(32) };
  assert.deepEqual(await (await request("/api/auth/session")).json(), { authenticated: false });
  assert.equal((await request("/api/social-intelligence/telegram/channels?limit=10")).status, 401);
  assert.equal((await request("/api/v1/auth/login-password", {
    method: "POST", body: credentials, origin: "https://foreign.fixture",
  })).status, 403);
  assert.equal(backendCalls, 0);

  const login = await request("/api/v1/auth/login-password", { method: "POST", body: credentials });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { authenticated: true, expires_in: 3600 });
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=strict/i);
  assert.match(setCookie, /Secure/i);
  const cookie = setCookie.split(";", 1)[0];
  const identity = await request("/api/auth/session", { cookie });
  assert.equal(identity.status, 200);
  assert.match(identity.headers.get("cache-control"), /no-store/i);
  assert.deepEqual(await identity.json(), { authenticated: true, username: "fixture_user" });
  const expired = await request("/api/auth/session", { cookie: "potapoff_access_token=expired" });
  assert.deepEqual(await expired.json(), { authenticated: false });
  const channels = await request("/api/social-intelligence/telegram/channels?limit=10", { cookie });
  assert.equal(channels.status, 200);
  assert.deepEqual(await channels.json(), { items: [] });

  const calls = backendCalls;
  assert.equal((await request("/api/social-intelligence/telegram/scan", {
    method: "POST", cookie, body: {}, origin: "https://foreign.fixture",
  })).status, 403);
  assert.equal((await request("/api/social-intelligence/auth/register-password", { cookie })).status, 404);
  assert.equal(backendCalls, calls);

  assert.equal((await request("/api/social-intelligence/telegram/scan", {
    method: "POST", cookie, body: { message: "x".repeat(64_001) },
  })).status, 413);
  const chunked = await fetch(`${base}/api/social-intelligence/telegram/scan`, {
    method: "POST", duplex: "half",
    headers: { origin: base, "sec-fetch-site": "same-origin", cookie, "content-type": "application/json" },
    body: new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(32_001));
      controller.enqueue(new Uint8Array(32_001));
      controller.close();
    } }),
  });
  assert.equal(chunked.status, 413);
  assert.equal(backendCalls, calls, "Oversized uploads must not reach the backend");

  const logout = await request("/api/v1/auth/logout", { method: "POST", cookie });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0/i);
  assert.deepEqual(await (await request("/api/auth/session")).json(), { authenticated: false });
  assert.equal((await request("/api/social-intelligence/telegram/channels?limit=10")).status, 401);
  console.log("SESSION_HTTP_SMOKE_OK login cookie, protected read, scope/origin checks, upload bounds and logout");
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  next.kill("SIGTERM");
  await Promise.race([once(next, "exit"), new Promise((resolve) => setTimeout(resolve, 5000))]);
  if (next.exitCode === null && next.signalCode === null) next.kill("SIGKILL");
  await new Promise((resolve) => backend.close(resolve));
}
