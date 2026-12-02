import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import jwt from "jsonwebtoken";

// ミドルウェアは読み込み時に JWT_SECRET を検証するため、先に設定してから import する
const SECRET = "test-jwt-secret";
process.env.JWT_SECRET = SECRET;
// 共有キーが環境に残っていても、それで通らないことを確かめる
process.env.MCP_API_KEY = "legacy-shared-key";
const authModule = await import("../src/middleware/auth.js");
const { authMiddleware } = authModule;

let server: Server;
let base: string;

before(async () => {
  const app = express();
  app.get("/protected", authMiddleware, (req, res) => res.json(req.principal));
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

describe("Web 用 API の認証（JWT のみ）", () => {
  test("共有キーの経路（authOrApiKeyMiddleware）はもうない", () => {
    assert.equal("authOrApiKeyMiddleware" in authModule, false);
  });

  test("x-api-key（旧共有キー）だけでは 401", async () => {
    const res = await fetch(`${base}/protected`, {
      headers: { "x-api-key": "legacy-shared-key" },
    });
    assert.equal(res.status, 401);
  });

  test("ユーザごとの API キー（iri_）を Bearer で送っても 401", async () => {
    const res = await fetch(`${base}/protected`, {
      headers: { authorization: "Bearer iri_not-a-jwt" },
    });
    assert.equal(res.status, 401);
  });

  test("有効な JWT なら通り、そのユーザの Principal になる", async () => {
    const token = jwt.sign({ userId: "user-a" }, SECRET);
    const res = await fetch(`${base}/protected`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.userId, "user-a");
  });
});
