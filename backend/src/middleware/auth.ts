import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { asUserId } from "../types/branded.js";
import { ALL_SCOPES, type Principal } from "../types/principal.js";

const SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  throw new Error("JWT_SECRET is not set");
}

export type AuthRequest<T = any> = Request<{}, {}, T> & {
  userId?: string;
};

export const authMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const token = authHeader.split(" ")[1];
  try {
    const payload = jwt.verify(token, SECRET) as { userId: string };
    req.userId = payload.userId;
    // Web のログインユーザは自分のデータをすべて操作できる
    req.principal = { userId: asUserId(payload.userId), scopes: ALL_SCOPES };
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid token" });
  }
};

// 認証ミドルウェアの後で使う。Principal が無ければ認証ミドルウェアの付け忘れなので例外にする
export const requirePrincipal = (req: Request): Principal => {
  if (!req.principal) {
    throw new Error("principal is not set. Is the auth middleware missing?");
  }
  return req.principal;
};
