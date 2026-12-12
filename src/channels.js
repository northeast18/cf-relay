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

// ---------------- Channel Definitions (shared by backend & web modal) ----------------

export const CHANNEL_DEFS = {
  telegram: {
    label: "Telegram Bot",
    fields: [
      { key: "chat_id", label: "Chat ID", type: "text", required: true, placeholder: "例如：-1001234567890 或 123456789" },
      { key: "bot_token", label: "Bot Token", type: "secret", required: true, placeholder: "例如：123456:ABC-DEF..." },
      { key: "api_base", label: "API 地址（可选）", type: "url", required: false, placeholder: "默认 https://api.telegram.org" },
    ],
  },
  feishu: {
    label: "飞书机器人",
    fields: [
      { key: "webhook", label: "Webhook 地址", type: "url", required: true, placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/..." },
      { key: "secret", label: "签名校验密钥（可选）", type: "secret", required: false, placeholder: "开启飞书签名校验时填写" },
    ],
  },
  wecom_bot: {
    label: "企业微信群机器人",
    fields: [
      { key: "webhook", label: "Webhook 地址", type: "url", required: true, placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..." },
    ],
  },
  wecom_app: {
    label: "企业微信自建应用",
    fields: [
      { key: "corpid", label: "企业 ID (CorpID)", type: "text", required: true, placeholder: "ww..." },
      { key: "agentid", label: "应用 AgentId", type: "text", required: true, placeholder: "例如：1000002" },
      { key: "touser", label: "接收人 UserID（可选）", type: "text", required: false, placeholder: "默认 @all，多人用 | 分隔" },
      { key: "corpsecret", label: "应用 Secret", type: "secret", required: true, placeholder: "自建应用 Secret" },
    ],
  },
  qq_bot: {
    label: "QQ 机器人 (OneBot v11)",
    fields: [
      { key: "url", label: "OneBot HTTP 地址", type: "url", required: true, placeholder: "https://qqbot.example.com 或 /send_group_msg" },
      { key: "group_id", label: "QQ 群号（与 QQ 号二选一）", type: "text", required: false, placeholder: "群消息填写群号" },
      { key: "user_id", label: "私聊 QQ 号（与群号二选一）", type: "text", required: false, placeholder: "私聊消息填写 QQ 号" },
      { key: "token", label: "Access Token（可选）", type: "secret", required: false, placeholder: "OneBot HTTP Bearer Token" },
    ],
  },
  wechat_test: {
    label: "微信个人测试号",
    fields: [
      { key: "appid", label: "AppID", type: "text", required: true, placeholder: "wx..." },
      { key: "template_id", label: "模板 ID", type: "text", required: true, placeholder: "可点击下方「自动获取模板」" },
      { key: "openid", label: "接收者 OpenID", type: "text", required: true, placeholder: "关注测试号后的微信号 OpenID" },
      { key: "secret", label: "AppSecret", type: "secret", required: true, placeholder: "测试号 AppSecret" },
      { key: "template_keys", label: "模板字段（自动匹配，可留空）", type: "text", required: false, placeholder: "如 title,source,content,time" },
    ],
  },
  email: {
    label: "邮箱 (Resend / HTTP API)",
    fields: [
      { key: "from", label: "发件人", type: "text", required: true, placeholder: "Relay <notify@yourdomain.com>" },
      { key: "to", label: "收件人（多个逗号分隔）", type: "text", required: true, placeholder: "you@example.com" },
      { key: "api_key", label: "API Key", type: "secret", required: true, placeholder: "re_..." },
      { key: "api_url", label: "API 地址（可选）", type: "url", required: false, placeholder: "默认 https://api.resend.com/emails" },
    ],
  },
  gotify: {
    label: "Gotify",
    fields: [
      { key: "url", label: "Gotify 服务地址", type: "url", required: true, placeholder: "https://gotify.example.com" },
      { key: "token", label: "App Token", type: "secret", required: true, placeholder: "Gotify 应用 Token" },
      { key: "priority", label: "默认优先级（可选）", type: "text", required: false, placeholder: "留空按级别 2/5/8，或填 1-10" },
    ],
  },
};

// ---------------- Channel Senders ----------------

async function sendFeishu(cfg, msg) {
  if (!cfg.webhook) return "缺少 Webhook 地址";
  let body = { msg_type: "text", content: { text: msg.formatted } };
  if (cfg.secret) {
    const ts = Math.floor(Date.now() / 1000);
    body = { timestamp: String(ts), sign: b64(await hmac(`${ts}\n${cfg.secret}`, "")), ...body };
  }
  const r = await fetchWithRetry(cfg.webhook, {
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

async function sendWecomBot(cfg, msg) {
  if (!cfg.webhook) return "缺少 Webhook 地址";
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const icon = LEVEL_EMOJI[msg.level] || "ℹ️";
  const md = [
    `${icon} **[${src}] ${msg.title}**`,
    msg.text ? msg.text : "",
    msg.url ? `[查看详情](${msg.url})` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const r = await fetchWithRetry(cfg.webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ msgtype: "markdown", markdown: { content: md.slice(0, 4096) } }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return `HTTP ${r.status}`;
  return d.errcode === 0 ? "OK" : `err ${d.errcode}: ${d.errmsg || ""}`.slice(0, 80);
}

async function sendWecomApp(cfg, msg) {
  if (!cfg.corpid || !cfg.corpsecret || !cfg.agentid) return "缺少企微应用参数";
  const cacheKey = `wecom:${cfg.corpid}:${cfg.agentid}`;
  const token = await getCachedToken(cacheKey, async () => {
    const u = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.corpid)}&corpsecret=${encodeURIComponent(cfg.corpsecret)}`;
    const d = await (await fetch(u)).json();
    if (!d.access_token) throw new Error(`gettoken err ${d.errcode}: ${d.errmsg}`);
    return { token: d.access_token, expiresIn: d.expires_in };
  });

  const payload = {
    touser: cfg.touser || "@all",
    msgtype: "text",
    agentid: Number(cfg.agentid),
    text: { content: msg.formatted.slice(0, 2048) },
  };
  const r = await fetchWithRetry(
    `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
  );
  const d = await r.json().catch(() => ({}));
  if (d.errcode === 40014 || d.errcode === 42001) tokenCache.delete(cacheKey);
  return d.errcode === 0 ? "OK" : `err ${d.errcode || r.status}: ${d.errmsg || ""}`.slice(0, 80);
}

async function sendTelegram(cfg, msg) {
  if (!cfg.bot_token || !cfg.chat_id) return "缺少 Bot Token 或 Chat ID";
  const base = (cfg.api_base || "https://api.telegram.org").replace(/\/+$/, "");
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const icon = LEVEL_EMOJI[msg.level] || "ℹ️";
  const lines = [`${icon} <b>[${escHtml(src)}] ${escHtml(msg.title)}</b>`];
  if (msg.text) lines.push(escHtml(msg.text));
  if (msg.url) lines.push(`<a href="${escHtml(msg.url)}">查看详情</a>`);

  const r = await fetchWithRetry(`${base}/bot${cfg.bot_token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: cfg.chat_id,
      text: lines.join("\n").slice(0, 4096),
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  const d = await r.json().catch(() => ({}));
  return d.ok ? "OK" : `HTTP ${r.status} ${d.description || ""}`.slice(0, 80);
}

async function sendQQBot(cfg, msg) {
  if (!cfg.url) return "缺少 OneBot HTTP 地址";
  const rawUrl = cfg.url.replace(/\/+$/, "");
  const isGroup = Boolean(cfg.group_id);
  const isFullEndpoint = /\/send_(group|private)_msg$/.test(rawUrl);
  const url = isFullEndpoint ? rawUrl : `${rawUrl}/${isGroup ? "send_group_msg" : "send_private_msg"}`;

  const body = { message: msg.formatted.slice(0, 3000) };
  if (cfg.group_id) body.group_id = Number(cfg.group_id) || cfg.group_id;
  if (cfg.user_id) body.user_id = Number(cfg.user_id) || cfg.user_id;

  const headers = { "content-type": "application/json" };
  if (cfg.token) headers.authorization = `Bearer ${cfg.token}`;

  const r = await fetchWithRetry(url, { method: "POST", headers, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return `HTTP ${r.status}`;
  return d.status === "ok" || d.retcode === 0 ? "OK" : `ret ${d.retcode}: ${d.message || d.wording || ""}`.slice(0, 80);
}

export function extractTemplateKeys(content) {
  const keys = [];
  const re = /\{\{\s*([a-zA-Z0-9_]+)\.DATA\s*\}\}/g;
  let m;
  while ((m = re.exec(content || "")) !== null) {
    if (!keys.includes(m[1])) keys.push(m[1]);
  }
  return keys;
}

export async function fetchWechatTemplates(appid, secret) {
  if (!appid || !secret) return { ok: false, error: "请先填写 AppID 和 AppSecret" };
  const cacheKey = `wxtest:${appid}`;
  try {
    const token = await getCachedToken(cacheKey, async () => {
      const u = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appid)}&secret=${encodeURIComponent(secret)}`;
      const d = await (await fetch(u)).json();
      if (!d.access_token) throw new Error(`err ${d.errcode}: ${d.errmsg}`);
      return { token: d.access_token, expiresIn: d.expires_in };
    });
    const r = await fetch(`https://api.weixin.qq.com/cgi-bin/template/get_all_private_template?access_token=${encodeURIComponent(token)}`);
    const d = await r.json();
    if (d.errcode && d.errcode !== 0) {
      if (d.errcode === 40001 || d.errcode === 42001) tokenCache.delete(cacheKey);
      return { ok: false, error: `err ${d.errcode}: ${d.errmsg}` };
    }
    const templates = (d.template_list || [])
      .map((t) => ({
        template_id: t.template_id,
        title: t.title || "未命名模板",
        content: t.content || "",
        keys: extractTemplateKeys(t.content),
      }))
      .sort((a, b) => b.keys.length - a.keys.length);
    return { ok: true, templates };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function buildWechatTemplateData(keys, msg) {
  const timeStr = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19).replace("T", " ");
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const bodyText = (msg.text || msg.title || "").slice(0, 180);
  const titleText = `[${src}] ${msg.title}`.slice(0, 60);

  if (!keys || !keys.length) {
    return {
      title: { value: titleText },
      source: { value: src },
      content: { value: bodyText },
      time: { value: timeStr },
      first: { value: titleText },
      keyword1: { value: src },
      keyword2: { value: bodyText },
      keyword3: { value: timeStr },
      remark: { value: msg.url || "来自 cf-relay 通知汇总台" },
    };
  }

  const data = {};
  const hasContentKey = keys.some((k) => k.toLowerCase().includes("content"));
  const fallbackPool = [titleText, src, bodyText, timeStr, msg.url || "来自 cf-relay"];
  keys.forEach((k, idx) => {
    const lk = k.toLowerCase();
    let val;
    if (keys.length === 1) {
      val = `${titleText}\n${bodyText}`.trim();
    } else if (lk === "first" || lk.includes("title") || lk === "thing1") {
      val = titleText;
    } else if (lk.includes("source") || lk === "keyword1") {
      val = hasContentKey ? `${src} · ${msg.kind || msg.title}` : bodyText;
    } else if (lk.includes("content") || lk.includes("msg") || lk.includes("detail") || lk === "thing2") {
      val = bodyText;
    } else if (lk === "keyword2") {
      val = hasContentKey ? timeStr : bodyText;
    } else if (lk.includes("time") || lk.includes("date") || lk === "keyword3") {
      val = timeStr;
    } else if (lk === "remark") {
      val = msg.url ? `详情：${msg.url}` : `时间：${timeStr}`;
    } else {
      val = fallbackPool[idx % fallbackPool.length];
    }
    data[k] = { value: String(val).slice(0, 180) };
  });
  return data;
}

async function sendWechatTest(cfg, msg) {
  if (!cfg.appid || !cfg.secret || !cfg.template_id || !cfg.openid) return "缺少微信测试号参数";
  const cacheKey = `wxtest:${cfg.appid}`;
  const token = await getCachedToken(cacheKey, async () => {
    const u = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(cfg.appid)}&secret=${encodeURIComponent(cfg.secret)}`;
    const d = await (await fetch(u)).json();
    if (!d.access_token) throw new Error(`wx token err ${d.errcode}: ${d.errmsg}`);
    return { token: d.access_token, expiresIn: d.expires_in };
  });

  let keys = splitCsv(cfg.template_keys);
  if (!keys.length) {
    // Auto-discover template keys once and cache in isolate
    const tplCacheKey = `wxtpl:${cfg.appid}:${cfg.template_id}`;
    const cached = tokenCache.get(tplCacheKey);
    if (cached && cached.exp > Date.now()) {
      keys = cached.token;
    } else {
      const res = await fetchWechatTemplates(cfg.appid, cfg.secret);
      const hit = res.ok && res.templates.find((t) => t.template_id === cfg.template_id);
      if (hit?.keys?.length) {
        keys = hit.keys;
        tokenCache.set(tplCacheKey, { token: keys, exp: Date.now() + 3600_000 });
      }
    }
  }

  const payload = {
    touser: cfg.openid,
    template_id: cfg.template_id,
    url: msg.url || msg.dashboardUrl || undefined,
    data: buildWechatTemplateData(keys, msg),
  };
  const r = await fetchWithRetry(
    `https://api.weixin.qq.com/cgi-bin/message/template/send?access_token=${encodeURIComponent(token)}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
  );
  const d = await r.json().catch(() => ({}));
  if (d.errcode === 40001 || d.errcode === 42001) tokenCache.delete(cacheKey);
  return d.errcode === 0 ? "OK" : `err ${d.errcode || r.status}: ${d.errmsg || ""}`.slice(0, 80);
}

async function sendEmail(cfg, msg) {
  if (!cfg.api_key || !cfg.from || !cfg.to) return "缺少邮箱配置参数";
  const endpoint = cfg.api_url || "https://api.resend.com/emails";
  const to = splitCsv(cfg.to);
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const subject = `[${src}] ${msg.title}`.slice(0, 120);

  const r = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.api_key}` },
    body: JSON.stringify({ from: cfg.from, to, subject, text: msg.formatted }),
  });
  const txt = await r.text();
  return r.ok ? "OK" : `HTTP ${r.status} ${txt.slice(0, 80)}`;
}

async function sendGotify(cfg, msg) {
  if (!cfg.url || !cfg.token) return "缺少 Gotify 地址或 App Token";
  const base = cfg.url.replace(/\/+$/, "").replace(/\/message$/, "");
  const src = SOURCE_NAMES[msg.source] || msg.source;
  const levelPriority = msg.level === "error" ? 8 : msg.level === "warn" ? 5 : 2;
  const priority = cfg.priority ? Number(cfg.priority) || levelPriority : levelPriority;
  const message = [msg.text, msg.url ? `🔗 ${msg.url}` : ""].filter(Boolean).join("\n") || msg.title;

  const r = await fetchWithRetry(`${base}/message`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gotify-key": cfg.token,
    },
    body: JSON.stringify({
      title: `[${src}] ${msg.title}`.slice(0, 120),
      message: message.slice(0, 4096),
      priority,
    }),
  });
  const txt = await r.text();
  return r.ok ? "OK" : `HTTP ${r.status} ${txt.slice(0, 80)}`;
}

const SENDERS = {
  feishu: sendFeishu,
  wecom_bot: sendWecomBot,
  wecom_app: sendWecomApp,
  telegram: sendTelegram,
  qq_bot: sendQQBot,
  wechat_test: sendWechatTest,
  email: sendEmail,
  gotify: sendGotify,
};

// ---------------- Env Fallback & DB Channels ----------------

function getEnvFallbackTargets(env) {
  const list = [];
  const feishuUrl = env.FEISHU_WEBHOOK || (env.WEBHOOK_URL?.includes("/open-apis/bot/v2/hook/") ? env.WEBHOOK_URL : "");
  if (feishuUrl) list.push({ type: "feishu", name: "飞书(Env)", cfg: { webhook: feishuUrl, secret: env.FEISHU_SECRET } });

  const wecomUrl = env.WECOM_BOT_WEBHOOK || (env.WEBHOOK_URL && !env.WEBHOOK_URL.includes("/open-apis/bot/v2/hook/") ? env.WEBHOOK_URL : "");
  if (wecomUrl) list.push({ type: "wecom_bot", name: "企微群(Env)", cfg: { webhook: wecomUrl } });

  if (env.WECOM_CORP_ID && env.WECOM_CORP_SECRET && env.WECOM_AGENT_ID) {
    list.push({ type: "wecom_app", name: "企微应用(Env)", cfg: { corpid: env.WECOM_CORP_ID, corpsecret: env.WECOM_CORP_SECRET, agentid: env.WECOM_AGENT_ID, touser: env.WECOM_TO_USER } });
  }
  if (env.TG_BOT_TOKEN && env.TG_CHAT_ID) {
    list.push({ type: "telegram", name: "Telegram(Env)", cfg: { bot_token: env.TG_BOT_TOKEN, chat_id: env.TG_CHAT_ID, api_base: env.TG_API_BASE } });
  }
  if (env.QQ_BOT_URL) {
    list.push({ type: "qq_bot", name: "QQ机器人(Env)", cfg: { url: env.QQ_BOT_URL, token: env.QQ_BOT_TOKEN, group_id: env.QQ_GROUP_ID, user_id: env.QQ_USER_ID } });
  }
  if (env.WX_TEST_APPID && env.WX_TEST_SECRET && env.WX_TEST_TEMPLATE_ID && env.WX_TEST_OPENID) {
    list.push({ type: "wechat_test", name: "微信测试号(Env)", cfg: { appid: env.WX_TEST_APPID, secret: env.WX_TEST_SECRET, template_id: env.WX_TEST_TEMPLATE_ID, openid: env.WX_TEST_OPENID } });
  }
  if (env.EMAIL_API_KEY && env.EMAIL_FROM && env.EMAIL_TO) {
    list.push({ type: "email", name: "邮箱(Env)", cfg: { api_key: env.EMAIL_API_KEY, from: env.EMAIL_FROM, to: env.EMAIL_TO, api_url: env.EMAIL_API_URL } });
  }
  if (env.GOTIFY_URL && env.GOTIFY_TOKEN) {
    list.push({ type: "gotify", name: "Gotify(Env)", cfg: { url: env.GOTIFY_URL, token: env.GOTIFY_TOKEN } });
  }
  return list;
}

export async function listDbChannels(env) {
  const { results } = await env.DB.prepare("SELECT * FROM channels ORDER BY id DESC").all();
  return results.map((r) => {
    const config = JSON.parse(r.config || "{}");
    const secrets = JSON.parse(r.secrets || "{}");
    const secretFlags = {};
    for (const [k, v] of Object.entries(secrets)) {
      if (v) secretFlags[k] = true;
    }
    return {
      id: r.id,
      type: r.type,
      typeLabel: CHANNEL_DEFS[r.type]?.label || r.type,
      name: r.name,
      enabled: Boolean(r.enabled),
      sources: r.sources || "*",
      config,
      secretFlags,
    };
  });
}

export async function testChannelById(env, id, msg) {
  const row = await env.DB.prepare("SELECT * FROM channels WHERE id=?").bind(id).first();
  if (!row) return { ok: false, result: "渠道不存在" };
  const sender = SENDERS[row.type];
  if (!sender) return { ok: false, result: "不支持的渠道类型" };
  const cfg = { ...JSON.parse(row.config || "{}"), ...JSON.parse(row.secrets || "{}") };
  try {
    const res = await sender(cfg, msg);
    return { ok: res === "OK", result: res };
  } catch (e) {
    return { ok: false, result: `异常: ${e.message}`.slice(0, 80) };
  }
}

export async function dispatchToChannels(env, msg) {
  const targets = [];

  // 1. Load enabled channels from D1
  try {
    const { results } = await env.DB.prepare("SELECT * FROM channels WHERE enabled=1").all();
    for (const r of results) {
      const scope = r.sources || "*";
      if (msg.source !== "test" && scope !== "*" && !splitCsv(scope).includes(msg.source)) continue;
      targets.push({
        type: r.type,
        name: r.name,
        cfg: { ...JSON.parse(r.config || "{}"), ...JSON.parse(r.secrets || "{}") },
      });
    }
  } catch {
    // Ignore if channels table not yet migrated
  }

  // 2. Also include any Wrangler env-secret channels (optional ROUTES filter applies to env targets)
  const envTargets = getEnvFallbackTargets(env);
  if (envTargets.length) {
    let allowedIds = null;
    if (env.ROUTES && env.ROUTES.trim() && msg.source !== "test") {
      const rules = new Map();
      for (const part of env.ROUTES.split(";")) {
        const [src, list] = part.split(":").map((s) => s?.trim());
        if (src && list) rules.set(src, splitCsv(list));
      }
      allowedIds = rules.get(msg.source) || rules.get("*") || null;
    }
    for (const t of envTargets) {
      if (!allowedIds || allowedIds.includes(t.type)) targets.push(t);
    }
  }

  if (targets.length === 0) {
    return { allOk: false, summary: "未配置或未启用任何匹配的推送渠道" };
  }

  const results = await Promise.all(
    targets.map(async (t) => {
      const sender = SENDERS[t.type];
      if (!sender) return { label: t.name, res: "未知类型" };
      try {
        const res = await sender(t.cfg, msg);
        return { label: t.name, res: res || "未配置" };
      } catch (e) {
        return { label: t.name, res: `异常: ${e.message}`.slice(0, 80) };
      }
    })
  );

  const allOk = results.every((r) => r.res === "OK");
  const summary = results.map((r) => `${r.label}:${r.res}`).join(" | ");
  return { allOk, summary };
}
