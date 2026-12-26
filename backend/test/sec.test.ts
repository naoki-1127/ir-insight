import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";

// 読み込み時に SEC_USER_AGENT を検証するため、先に設定してから import する
const USER_AGENT = "IRInsightTest test@example.com";
process.env.SEC_USER_AGENT = USER_AGENT;
const { get8k, get8KPressReleaseHtml } = await import(
  "../src/services/edgar.service.js"
);

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

// 外部には接続せず、送ろうとしたリクエストを記録する
const stubFetch = (respond: (url: string) => Response) => {
  const calls: { url: string; userAgent: string | null }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, userAgent: new Headers(init?.headers).get("user-agent") });
    return respond(url);
  };
  return calls;
};

describe("SEC へのリクエストの User-Agent", () => {
  test("提出書類の一覧の取得に付く", async () => {
    const calls = stubFetch(() =>
      Response.json({ filings: { recent: { form: [] } } }),
    );
    await get8k("CIK0000000001");
    assert.deepEqual(calls.map((c) => c.userAgent), [USER_AGENT]);
  });

  test("8-K の取得のすべてのリクエストに付く", async () => {
    const calls = stubFetch((url) => {
      if (url.endsWith("-index.htm")) {
        return new Response(
          `<table><tr><td>1</td><td></td><td><a href="/x/ex99.htm">ex99.htm</a></td><td>EX-99.1</td></tr></table>`,
        );
      }
      return new Response("<html><body>ok</body></html>");
    });
    const { ex991Url } = await get8KPressReleaseHtml(
      "CIK0000000001",
      "0000000001-26-000001",
    );
    assert.ok(ex991Url.endsWith("/ex99.htm"));
    assert.ok(calls.some((c) => c.url === ex991Url));
    assert.ok(calls.every((c) => c.userAgent === USER_AGENT));
  });
});
