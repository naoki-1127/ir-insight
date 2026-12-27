// SEC EDGAR への HTTP アクセス。連絡先を入れた User-Agent が必須で、ないとブロックされることがある。
// 利用者のトークンなどは送らない。EDGAR へは必ずこの関数を通す
const SEC_USER_AGENT = process.env.SEC_USER_AGENT?.trim();
if (!SEC_USER_AGENT) {
  throw new Error("SEC_USER_AGENT is not set");
}

export const secFetch = (url: string): Promise<Response> =>
  fetch(url, { headers: { "User-Agent": SEC_USER_AGENT } });
