import type { NextFunction, Request, Response } from "express";

// Web からのユーザ登録は、REGISTRATION_ENABLED=true のときだけ受け付ける（ADR 0007）。
// 未設定なら閉じる。閉じているときのユーザは `npm run user -- create` で作る
export const requireRegistrationEnabled = (
  _req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (process.env.REGISTRATION_ENABLED !== "true") {
    return res
      .status(403)
      .json({ error: "現在、新規登録は受け付けていません" });
  }
  next();
};
