// src/routes/todo.ts
import { Request, Response, Router } from "express";
import {
  authMiddleware,
  requirePrincipal,
} from "../middleware/auth.js";
import { summaryRateLimit } from "../middleware/rateLimit.js";
import { summarizeIRText } from "../services/ai.service.js";
import {
  getCompaniesWithDocument,
  getArchivedCompaniesWithDocument,
  getDocumentContent,
  getLatestDocumentWithContents,
} from "../services/company.service.js";
import type { CompanyId } from "../types/branded.js";

const router = Router();

type SummaryText = {
  driver: string | null;
  risks: string[];
  summaries: {
    text: string;
    sentiment: "positive" | "negative" | "neutral";
  }[];
  fiscalYear: number;
  quarter: number | null;
};
export type SummaryTextResponse =
  | {
      success: true;
      data: SummaryText;
    }
  | {
      success: false;
      error: string;
    };

// ウォッチ中の銘柄一覧（アーカイブ済みは含まない）
router.get("/companies", authMiddleware, async (req, res) => {
  try {
    const data = await getCompaniesWithDocument(requirePrincipal(req));
    return res.json(data);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "取得に失敗しました" });
  }
});

// アーカイブ済みの銘柄一覧
router.get("/companies/archived", authMiddleware, async (req, res) => {
  try {
    const data = await getArchivedCompaniesWithDocument(requirePrincipal(req));
    return res.json(data);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "取得に失敗しました" });
  }
});

router.get(
  "/detail/:documentId",
  authMiddleware,
  async (req: Request<{ documentId: string }>, res: any) => {
    const { documentId } = req.params;
    if (!documentId) {
      return res.status(400).json({ error: "記事情報が取得できませんでした" });
    }
    const document = await getDocumentContent(documentId);
    return res.json(document);
  },
);

router.get(
  "/summary/:companyId/text",
  authMiddleware,
  summaryRateLimit,
  async (
    req: Request<{ companyId: CompanyId }>,
    res: Response<SummaryTextResponse>,
  ) => {
    const { companyId } = req.params;
    if (!companyId) {
      return res
        .status(400)
        .json({ success: false, error: "企業情報が取得できませんでした" });
    }
    try {
      const document = await getLatestDocumentWithContents(companyId);
      console.log(document);
      if (!document) {
        return res.status(404).json({
          success: false,
          error: "ドキュメントが見つかりませんでした",
        });
      }
      const contentEn = document.contents[0]?.contentEn;
      if (!contentEn) {
        return res
          .status(400)
          .json({ success: false, error: "8K情報が取得できませんでした" });
      }

      const result = await summarizeIRText(contentEn);
      if (!result.success) {
        return res.json({ success: false, error: result.error });
      }
      return res.json({
        success: true,
        data: {
          ...result.data,
          fiscalYear: document.fiscalYear,
          quarter: document.quarter,
        },
      });
    } catch (err) {
      console.error(err);
      return res
        .status(500)
        .json({ success: false, error: "取得に失敗しました" });
    }
  },
);

export default router;
