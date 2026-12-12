// 演示用「模拟飞书群」：没有现成飞书群时用来看推送效果。
// 按飞书自定义机器人的规则验签名（timestamp + "\n" + 密钥 → HmacSHA256 空串 → Base64，1 小时内有效），不对就回 19021，对了回 code 0 并存进 D1。
const enc = new TextEncoder();
async function sign(ts, secret) {
  const k = await crypto.subtle.importKey("raw", enc.encode(ts + "\n" + secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new Uint8Array()))));
}
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (req.method === "POST" && u.pathname.startsWith("/open-apis/bot/v2/hook/")) {
      const b = await req.json().catch(() => ({}));
      const ok = b.timestamp && Math.abs(Date.now() / 1000 - Number(b.timestamp)) < 3600 && b.sign === (await sign(b.timestamp, env.MOCK_SECRET));
      if (!ok) return Response.json({ code: 19021, msg: "sign match fail or timestamp is not within one hour from current time" });
      const text = b?.content?.text || JSON.stringify(b);
      await env.DB.prepare("INSERT INTO mock_inbox (ts,text,signed) VALUES (?,?,1)").bind(Date.now(), String(text).slice(0, 800)).run();
      return Response.json({ code: 0, msg: "success", data: {} });
    }
    if (u.searchParams.get("k") !== env.VIEW_KEY) return new Response("not found", { status: 404 });
    const { results } = await env.DB.prepare("SELECT * FROM mock_inbox ORDER BY id DESC LIMIT 20").all();
    const t8 = (ts) => new Date(ts + 8 * 3600e3).toISOString().slice(11, 16);
    const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
    const items = results.reverse().map((r) => `<div class="m"><div class="n">项目通知 <span>${t8(r.ts)}</span></div><div class="b">${esc(r.text)}</div></div>`).join("");
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>群消息</title><style>body{margin:0;background:#f2f3f5;font-family:system-ui,"Noto Sans CJK SC",sans-serif}h1{margin:0;padding:14px;font-size:18px;background:#fff;border-bottom:1px solid #ddd}.m{margin:12px}.n{font-size:13px;color:#646a73}.n span{margin-left:6px}.b{display:inline-block;margin-top:4px;background:#fff;border-radius:10px;padding:10px 12px;font-size:16px;line-height:1.5;max-width:85%;white-space:pre-wrap}</style><h1>项目通知群（模拟）</h1>${items}`, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};
