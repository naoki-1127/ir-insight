import { prisma } from "../lib/prisma.js";

export type FiscalPeriod = { fiscalYear: number; quarter: number };

// AI が返した会計期（例："FY2026 Q2"）を読む。読めなければ null
export const parseFiscalPeriod = (raw: unknown): FiscalPeriod | null => {
  if (typeof raw !== "string") return null;
  const year = raw.match(/\bFY\s*(\d{4})\b/i);
  const quarter = raw.match(/\bQ([1-4])\b/i);
  if (!year || !quarter) return null;
  return { fiscalYear: Number(year[1]), quarter: Number(quarter[1]) };
};

export type FilingInput = FiscalPeriod & {
  companyId: string;
  accessionNumber: string;
  fileUrl: string;
  bodyHtml: string;
  revenue: number | null;
  netIncomeGaap: number | null;
  netIncomeNonGaap: number | null;
};

// 取得済みかどうか。saveFiling はまとめて保存するので、Document があれば処理は終わっている
export const isFilingSaved = async (
  companyId: string,
  accessionNumber: string,
): Promise<boolean> =>
  (await prisma.document.findFirst({
    where: { companyId, title: accessionNumber },
    select: { id: true },
  })) !== null;

// 決算の本文と数値を 1 つのトランザクションで保存する。途中で失敗したら何も残さない。
// 同じ会計期の数値がすでにあるとき（速報と確報を別の 8-K で出す会社がある）は、
// 先に保存した数値を残し、本文だけを保存する
export const saveFiling = (
  input: FilingInput,
): Promise<{ financialSaved: boolean }> =>
  prisma.$transaction(async (tx) => {
    const { companyId, fiscalYear, quarter } = input;
    const document = await tx.document.create({
      data: {
        title: input.accessionNumber,
        fileUrl: input.fileUrl,
        companyId,
        fiscalYear,
        quarter,
        periodType: "Q",
        contents: { create: { contentEn: input.bodyHtml, orderIndex: 0 } },
      },
    });
    const samePeriod = await tx.financial.findFirst({
      where: { companyId, fiscalYear, fiscalQuarter: quarter, periodType: "Q" },
      select: { id: true },
    });
    if (samePeriod) return { financialSaved: false };

    await tx.financial.create({
      data: {
        companyId,
        documentId: document.id,
        fiscalYear,
        fiscalQuarter: quarter,
        periodType: "Q",
        revenue: input.revenue,
        netIncomeGaap: input.netIncomeGaap,
        netIncomeNonGaap: input.netIncomeNonGaap,
      },
    });
    return { financialSaved: true };
  });
