import "dotenv/config";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import authRoutes from "./routes/auth.js";
import irRoutes from "./routes/ir.js";
import companyRoutes from "./routes/company.js";
import internalRoutes from "./routes/internal.js";
import "./queues/earningsWorker.js";
import { assertRlsEnforced } from "./lib/prisma.js";

// RLS をバイパスできるロールで接続していたら起動しない（ADR 0005）
await assertRlsEnforced();

const app = express();
// 本番は caddy の 1 段だけを信頼し、X-Forwarded-For から利用者の IP を得る（レート制限で使う）
app.set("trust proxy", 1);
app.use(
  cors({
    origin: process.env.FRONTEND_URL, // Vue の開発サーバーの URL
    credentials: true, // Cookie を使う場合
  }),
);

app.use(express.json());
app.use(cookieParser());
app.use("/", authRoutes);
app.use("/ir", irRoutes);
app.use("/api/companies", companyRoutes);
// mcp-server 向けの内部 API。本番では caddy で外部からの到達を拒否する
app.use("/internal", internalRoutes);

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
