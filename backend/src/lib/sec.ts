// SEC EDGAR への HTTP アクセスの窓口。
// SEC は連絡先を含む User-Agent のないリクエストを拒否することがあるため、
// sec.gov へは fetch を直接使わず、必ず secFetch を使う。
const SEC_USER_AGENT = process.env.SEC_USER_AGENT?.trim();
if (!SEC_USER_AGENT) {
  throw new Error("SEC_USER_AGENT is not set");
}

export const secFetch = (url: string) =>
  fetch(url, { headers: { "User-Agent": SEC_USER_AGENT } });
