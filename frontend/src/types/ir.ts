import type { CompanyId, DocumentId } from "./branded";
export type IRDocument = {
  id: DocumentId;
  fiscalYear: number;
  quarter: number;
  financials?: Financial[];
  [key: string]: any;
};

export type Financial = {
  fiscalYear: number;
  fiscalQuarter: number;
  revenue: number;
  [key: string]: any;
};

export type Company = {
  id: CompanyId;
  name: string;
  ticker: string;
  documents: IRDocument[];
};

export type IRSummaryItem = {
  text: string;
  sentiment: "positive" | "negative" | "neutral";
};

export type IRSummaryText = {
  driver: string;
  risks: string[];
  summaries: IRSummaryItem[];
  fiscalYear: number;
  quarter: number | null;
};

// バックエンドのレスポンス全体(成功/失敗)
export type IRSummaryResult =
  | { success: true; data: IRSummaryText }
  | { success: false; error: string };

// localStorageに保存する形
export type CachedIRSummary = {
  companyId: CompanyId;
  documentId: DocumentId;
  cachedAt: string;
  data: IRSummaryText;
};
