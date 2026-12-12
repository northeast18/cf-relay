import { hmac, b64, splitCsv } from "./crypto.js";
import { SOURCE_NAMES, LEVEL_EMOJI } from "./sources.js";

// In-memory access_token cache per Worker isolate
const tokenCache = new Map();

function escHtml(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

async function fetchWithRetry(url, init, retries = 1) {
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, init);
      if (res.status !== 429 && res.status < 500) return res;
      if (i === retries) return res;
    } catch (e) {
      lastErr = e;
      if (i === retries) throw e;
    }
    await new Promise((r) => setTimeout(r, 500 * (i + 1)));
  }
  throw lastErr;
}

async function getCachedToken(cacheKey, fetcher) {
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const { token, expiresIn } = await fetcher();
  tokenCache.set(cacheKey, { token, exp: Date.now() + (expiresIn || 7200) * 1000 });
  return token;
}

// ---------------- Channel Senders ----------------

async function sendFeishu(env, msg) {
  const url = env.FEISHU_WEBHOOK || (env.WEBHOOK_URL?.includes("/open-apis/bot/v2/hook/") ? env.WEBHOOK_URL : "");
  if (!url) return null;
  let body = { msg_type: "text", content: { text: msg.formatted } };
  if (env.FEISHU_SECRET) {
    const ts = Math.floor(Date.now() / 1000);
    body = { timestamp: String(ts), sign: b64(await hmac(`${ts}\n${env.FEISHU_SECRET}`, "")), ...body };
  }
  const r = await fetchWithRetry(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) return `HTTP ${r.status} ${txt.slice(0, 80)}`;
  try {
    const d = JSON.parse(txt);
    return d.code === 0 || d.StatusCode === 0 ? "OK" : `code ${d.code}: ${d.msg || txt.slice(0, 60)}`;
  } catch {
    return `HTTP ${r.status}`;
  }
}

async function sendWecomBot(env, msg) {
  const url =
    env.WECOM_BOT_WEBHOOK ||
    (env.WEBHOOK_URL && !env.WEBHOOK_URL.includes("/open-apis/bot/v2/hook/") ? env.WEBHOOK_URL : "");
  if (!url) return null;

  const src = SOURCE_NAMES[msg.source] || msg.source;
  const icon = LEVEL_EMOJI[msg.level] || "ℹ️";
  const md = [
    `${icon} **[${src}] ${msg.title}**`,
    msg.text ? msg.text : "",
    msg.url ? `[查看详情](${msg.url})` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const r = await fetchWithRetry(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ msgtype: "markdown", markdown: { content: md.slice(0, 4096) } }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return `HTTP ${r.status}`;
  return d.errcode === 0 ? "OK" : `err ${d.errcode}: ${d.errmsg || ""}`.slice(0, 80);
}

async function sendWecomApp(env, msg) {
  if (!env.WECOM_CORP_ID || !env.WECOM_CORP_SECRET || !env.WECOM_AGENT_ID) return null;
  const token = await getCachedToken(`wecom:${env.WECOM_CORP_ID}:${env.WECOM_AGENT_ID}`, async () => {
    const u = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(env.WECOM_CORP_ID)}&corpsecret=${encodeURIComponent(env.WECOM_CORP_SECRET)}`;
    const d = await (await fetch(u)).json();
    if (!d.access_token) throw new Error(`gettoken err ${d.errcode}: ${d.errmsg}`);
    return { token: d.access_token, expiresIn: d.expires_in };
  });

  const payload = {
    touser: env.WECOM_TO_USER || "@all",
    msgtype: "text",
    agentid: Number(env.WECOM_AGENT_ID),
    text: { content: msg.formatted.slice(0, 2048) },
  };
  const r = await fetchWithRetry(
    `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
  );
  const d = await r.json().catch(() => ({}));
  if (d.errcode === 40014 || d.errcode === 42001) tokenCache.delete(`wecom:${env.WECOM_CORP_ID}:${env.WECOM_AGENT_ID}`);
  return d.errcode === 0 ? "OK" : `err ${d.errcode || r.status}: ${d.errmsg || ""}`.slice(0, 80);
}

async function sendTelegram(env, msg) {
  if (!env.TG_BOT_TOKEN || !env.TG_CHAT_ID) return null;
  const base = (env.TG_API_BASE || "https://api.telegram.org").replace(/\/+$/, "");
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const icon = LEVEL_EMOJI[msg.level] || "ℹ️";
  const lines = [`${icon} <b>[${escHtml(src)}] ${escHtml(msg.title)}</b>`];
  if (msg.text) lines.push(escHtml(msg.text));
  if (msg.url) lines.push(`<a href="${escHtml(msg.url)}">查看详情</a>`);

  const r = await fetchWithRetry(`${base}/bot${env.TG_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: env.TG_CHAT_ID,
      text: lines.join("\n").slice(0, 4096),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  const d = await r.json().catch(() => ({}));
  return d.ok ? "OK" : `HTTP ${r.status} ${d.description || ""}`.slice(0, 80);
}

async function sendQQBot(env, msg) {
  if (!env.QQ_BOT_URL) return null;
  const rawUrl = env.QQ_BOT_URL.replace(/\/+$/, "");
  const isGroup = Boolean(env.QQ_GROUP_ID);
  const isFullEndpoint = /\/send_(group|private)_msg$/.test(rawUrl);
  const url = isFullEndpoint ? rawUrl : `${rawUrl}/${isGroup ? "send_group_msg" : "send_private_msg"}`;

  const body = { message: msg.formatted.slice(0, 3000) };
  if (env.QQ_GROUP_ID) body.group_id = Number(env.QQ_GROUP_ID) || env.QQ_GROUP_ID;
  if (env.QQ_USER_ID) body.user_id = Number(env.QQ_USER_ID) || env.QQ_USER_ID;

  const headers = { "content-type": "application/json" };
  if (env.QQ_BOT_TOKEN) headers.authorization = `Bearer ${env.QQ_BOT_TOKEN}`;

  const r = await fetchWithRetry(url, { method: "POST", headers, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return `HTTP ${r.status}`;
  return d.status === "ok" || d.retcode === 0 ? "OK" : `ret ${d.retcode}: ${d.message || d.wording || ""}`.slice(0, 80);
}

async function sendWechatTest(env, msg) {
  if (!env.WX_TEST_APPID || !env.WX_TEST_SECRET || !env.WX_TEST_TEMPLATE_ID || !env.WX_TEST_OPENID) return null;
  const token = await getCachedToken(`wxtest:${env.WX_TEST_APPID}`, async () => {
    const u = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(env.WX_TEST_APPID)}&secret=${encodeURIComponent(env.WX_TEST_SECRET)}`;
    const d = await (await fetch(u)).json();
    if (!d.access_token) throw new Error(`wx token err ${d.errcode}: ${d.errmsg}`);
    return { token: d.access_token, expiresIn: d.expires_in };
  });

  const timeStr = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19).replace("T", " ");
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const payload = {
    touser: env.WX_TEST_OPENID,
    template_id: env.WX_TEST_TEMPLATE_ID,
    url: msg.url || undefined,
    data: {
      title: { value: msg.title.slice(0, 60) },
      source: { value: src },
      content: { value: (msg.text || msg.title).slice(0, 180) },
      time: { value: timeStr },
    },
  };
  const r = await fetchWithRetry(
    `https://api.weixin.qq.com/cgi-bin/message/template/send?access_token=${encodeURIComponent(token)}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
  );
  const d = await r.json().catch(() => ({}));
  if (d.errcode === 40001 || d.errcode === 42001) tokenCache.delete(`wxtest:${env.WX_TEST_APPID}`);
  return d.errcode === 0 ? "OK" : `err ${d.errcode || r.status}: ${d.errmsg || ""}`.slice(0, 80);
}

async function sendEmail(env, msg) {
  if (!env.EMAIL_API_KEY || !env.EMAIL_FROM || !env.EMAIL_TO) return null;
  const endpoint = env.EMAIL_API_URL || "https://api.resend.com/emails";
  const to = splitCsv(env.EMAIL_TO);
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const subject = `[${src}] ${msg.title}`.slice(0, 120);

  const r = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.EMAIL_API_KEY}`,
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to,
      subject,
      text: msg.formatted,
    }),
  });
  const txt = await r.text();
  return r.ok ? "OK" : `HTTP ${r.status} ${txt.slice(0, 80)}`;
}

// ---------------- Registry & Routing ----------------

export const CHANNELS = {
  feishu: { label: "飞书机器人", send: sendFeishu, configured: (e) => Boolean(e.FEISHU_WEBHOOK || e.WEBHOOK_URL?.includes("/open-apis/bot/v2/hook/")) },
  wecom_bot: { label: "企微群机器人", send: sendWecomBot, configured: (e) => Boolean(e.WECOM_BOT_WEBHOOK || (e.WEBHOOK_URL && !e.WEBHOOK_URL.includes("/open-apis/bot/v2/hook/"))) },
  wecom_app: { label: "企微自建应用", send: sendWecomApp, configured: (e) => Boolean(e.WECOM_CORP_ID && e.WECOM_CORP_SECRET && e.WECOM_AGENT_ID) },
  telegram: { label: "Telegram", send: sendTelegram, configured: (e) => Boolean(e.TG_BOT_TOKEN && e.TG_CHAT_ID) },
  qq_bot: { label: "QQ 机器人", send: sendQQBot, configured: (e) => Boolean(e.QQ_BOT_URL) },
  wechat_test: { label: "微信测试号", send: sendWechatTest, configured: (e) => Boolean(e.WX_TEST_APPID && e.WX_TEST_SECRET && e.WX_TEST_TEMPLATE_ID && e.WX_TEST_OPENID) },
  email: { label: "邮箱", send: sendEmail, configured: (e) => Boolean(e.EMAIL_API_KEY && e.EMAIL_FROM && e.EMAIL_TO) },
};

export function getConfiguredChannels(env) {
  return Object.entries(CHANNELS)
    .filter(([, ch]) => ch.configured(env))
    .map(([id, ch]) => ({ id, label: ch.label }));
}

/**
 * Parse ROUTES env var, e.g. "*:feishu,telegram;server:feishu,email;docker:qq_bot"
 * Falls back to all configured channels when ROUTES is unset or no rule matches.
 */
export function resolveTargets(source, env) {
  const configured = new Set(getConfiguredChannels(env).map((c) => c.id));
  if (!env.ROUTES || !env.ROUTES.trim()) return [...configured];

  const rules = new Map();
  for (const part of env.ROUTES.split(";")) {
    const [src, list] = part.split(":").map((s) => s?.trim());
    if (src && list) rules.set(src, splitCsv(list));
  }
  const picked = rules.get(source) || rules.get("*");
  if (!picked) return [...configured];
  return picked.filter((id) => configured.has(id));
}

export async function dispatchToChannels(env, msg) {
  const targets = resolveTargets(msg.source, env);
  if (targets.length === 0) {
    return { allOk: false, summary: "未配置任何可用的推送渠道" };
  }

  const results = await Promise.all(
    targets.map(async (id) => {
      try {
        const res = await CHANNELS[id].send(env, msg);
        return { id, res: res || "未配置" };
      } catch (e) {
        return { id, res: `异常: ${e.message}`.slice(0, 80) };
      }
    })
  );

  const allOk = results.every((r) => r.res === "OK");
  const summary = results.map((r) => `${r.id}:${r.res}`).join(" | ");
  return { allOk, summary };
}
