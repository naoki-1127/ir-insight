import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";

process.env.JWT_SECRET ??= "test-jwt-secret";
const { rateLimit } = await import("../src/middleware/rateLimit.js");
const { requireRegistrationEnabled } = await import(
  "../src/middleware/registration.js"
);
const { redis } = await import("../src/lib/redis.js");
redis.on("error", () => {});
redis.disconnect(); // このテストでは Redis を使わない

let server: Server;
let base: string;

before(async () => {
  const counts = new Map<string, number>();
  const limited = (name: string, counter: Parameters<typeof rateLimit>[0]["counter"]) =>
    rateLimit({
      name,
      limit: 2,
      windowSec: 60,
      keyOf: (req) => req.header("x-key") ?? "",
      counter,
    });
  const app = express();
  app.get(
    "/limited",
    limited("t", async (key) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { count: counts.get(key)!, retryAfterSec: 42 };
    }),
    (_req, res) => res.json({ ok: true }),
  );
  app.get(
    "/broken",
    limited("b", async () => {
      throw new Error("redis down");
    }),
    (_req, res) => res.json({ ok: true }),
  );
  app.post("/register", requireRegistrationEnabled, (_req, res) => res.json({ ok: true }));
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

const get = (path: string, key: string) =>
  fetch(base + path, { headers: { "x-key": key } });

describe("レート制限", () => {
  test("上限を超えると 429 と Retry-After を返し、ほかの利用者には影響しない", async () => {
    assert.equal((await get("/limited", "a")).status, 200);
    assert.equal((await get("/limited", "a")).status, 200);
    const over = await get("/limited", "a");
    assert.equal(over.status, 429);
    assert.equal(over.headers.get("retry-after"), "42");
    assert.equal((await get("/limited", "b")).status, 200);
  });

  test("回数を数えられないときは通さない", async () => {
    assert.equal((await get("/broken", "a")).status, 503);
  });
});

describe("ユーザ登録の制限", () => {
  test("REGISTRATION_ENABLED が true のときだけ通る", async () => {
    const register = async () =>
      (await fetch(`${base}/register`, { method: "POST" })).status;
    delete process.env.REGISTRATION_ENABLED;
    assert.equal(await register(), 403);
    process.env.REGISTRATION_ENABLED = "false";
    assert.equal(await register(), 403);
    process.env.REGISTRATION_ENABLED = "true";
    assert.equal(await register(), 200);
  });
});
