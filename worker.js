import { same, splitCsv, verifyGithub, verifyInbound } from "./src/crypto.js";
import { safeJsonParse, parseGithubEvent, parseCustomEvent, formatEventText } from "./src/sources.js";
import { CHANNEL_DEFS, dispatchToChannels, listDbChannels, testChannelById, fetchWechatTemplates } from "./src/channels.js";
import { loginPage, dashboardPage } from "./src/ui.js";

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB (GitHub push/workflow payloads can exceed 64 KB)

const json = (d, s = 200) =>
  new Response(JSON.stringify(d, null, 1), {
    status: s,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function authed(req, env) {
  const t = env.RELAY_TOKEN;
  if (!t) return false;
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const c = (req.headers.get("cookie") || "").match(/(?:^|;\s*)rt=([^;]+)/);
  const cookieVal = c ? decodeURIComponent(c[1]) : "";
  return (bearer && same(bearer, t)) || (cookieVal && same(cookieVal, t));
}

async function logEvent(env, { ts, source, kind, level, status, dedup, text, push }) {
  const res = await env.DB.prepare(
    "INSERT OR IGNORE INTO events (ts,source,kind,level,status,dedup,text,push) VALUES (?,?,?,?,?,?,?,?)"
  )
    .bind(ts, source, kind, level || "info", status, dedup, text, push)
    .run();
  return res.meta?.last_row_id;
}

async function handleInbound(req, url, env, ctx, source) {
  const body = await req.text();
  const now = Date.now();
  if (body.length > MAX_BODY_BYTES) return json({ error: "请求体过大" }, 413);

  let ev;
  let dedup = null;

  if (source === "github") {
    const ghEvent = req.headers.get("x-github-event") || "?";
    if (!(await verifyGithub(req, body, env))) {
      await logEvent(env, { ts: now, source, kind: ghEvent, level: "warn", status: "bad_sig", dedup: null, text: null, push: null });
      return json({ error: "签名不对" }, 401);
    }
    const deliveryId = req.headers.get("x-github-delivery");
    dedup = deliveryId ? `gh:${deliveryId}` : null;

    const allowedEvents = splitCsv(env.GITHUB_EVENTS || "ping,push,issues,pull_request,release,star,workflow_run");
    if (!allowedEvents.includes(ghEvent)) {
      await logEvent(env, { ts: now, source, kind: ghEvent, level: "info", status: "skip", dedup, text: null, push: null });
      return json({ ok: true, skipped: ghEvent });
    }

    const parsed = safeJsonParse(body);
    if (!parsed.ok) return json({ error: "无效的 JSON" }, 400);
    ev = parseGithubEvent(ghEvent, parsed.data);
  } else {
    const auth = await verifyInbound(req, url, body, env);
    if (!auth.ok) {
      await logEvent(env, { ts: now, source, kind: "?", level: "warn", status: "bad_sig", dedup: null, text: auth.reason, push: null });
      return json({ error: auth.reason }, 401);
    }
    dedup = auth.dedup;

    const parsed = safeJsonParse(body);
    if (!parsed.ok) return json({ error: "无效的 JSON" }, 400);
    ev = parseCustomEvent(source, parsed.data);
  }

  if (dedup) {
    const dup = await env.DB.prepare("SELECT 1 FROM events WHERE dedup=?").bind(dedup).first();
    if (dup) return json({ ok: true, duplicate: true });
  }

  const formatted = formatEventText(source, ev);
  const rowId = await logEvent(env, {
    ts: now,
    source,
    kind: ev.kind,
    level: ev.level,
    status: "sent",
    dedup,
    text: formatted,
    push: "转发中…",
  });

  const msg = { source, ...ev, formatted };
  ctx.waitUntil(
    dispatchToChannels(env, msg)
      .then(({ allOk, summary }) =>
        env.DB.prepare("UPDATE events SET status=?, push=? WHERE id=?")
          .bind(allOk ? "sent" : "partial", summary, rowId)
          .run()
      )
      .then(() => maybePruneOldEvents(env))
  );

  return json({ ok: true, forwarded: formatted });
}

async function maybePruneOldEvents(env) {
  if (Math.random() > 0.02) return;
  const days = Math.max(Number(env.RETENTION_DAYS || 30), 1);
  const cutoff = Date.now() - days * 864e5;
  await env.DB.prepare("DELETE FROM events WHERE ts < ?").bind(cutoff).run();
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const { pathname } = url;

    const m = pathname.match(/^\/in\/([a-z0-9_-]+)$/);
    if (m) {
      if (req.method !== "POST") return json({ error: "只收 POST" }, 405);
      const allowedSources = splitCsv(env.SOURCES || "github,website,server,docker");
      if (!allowedSources.includes(m[1])) return json({ error: "没有这个来源" }, 404);
      return handleInbound(req, url, env, ctx, m[1]);
    }

    if (pathname === "/login" && req.method === "POST") {
      const form = await req.formData().catch(() => null);
      const t = form?.get("token") || "";
      if (!env.RELAY_TOKEN || !same(String(t), env.RELAY_TOKEN)) {
        return loginPage("口令不对");
      }
      const secureFlag = url.protocol === "https:" ? "; Secure" : "";
      return new Response(null, {
        status: 303,
        headers: {
          location: "/",
          "set-cookie": `rt=${encodeURIComponent(String(t))}; Path=/; HttpOnly${secureFlag}; SameSite=Lax; Max-Age=2592000`,
        },
      });
    }

    if (!authed(req, env)) {
      return pathname.startsWith("/api/") ? json({ error: "需要口令" }, 401) : loginPage();
    }

    if (pathname === "/" && req.method === "GET") return dashboardPage(env, url);

    if (pathname === "/api/events" && req.method === "GET") {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 20), 1), 100);
      const fSource = url.searchParams.get("source") || "";
      const fStatus = url.searchParams.get("status") || "";
      const where = [];
      const binds = [];
      if (fSource) { where.push("source=?"); binds.push(fSource); }
      if (fStatus) { where.push("status=?"); binds.push(fStatus); }
      const sql = `SELECT id,ts,source,kind,level,status,text,push FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`;
      const { results } = await env.DB.prepare(sql).bind(...binds, limit).all();
      return json(results);
    }

    if (pathname === "/test" && req.method === "POST") {
      const ev = { kind: "测试", level: "info", title: "渠道连通性测试", text: "收到这条消息说明该渠道配置正常。" };
      const formatted = formatEventText("test", ev);
      const { allOk, summary } = await dispatchToChannels(env, { source: "test", ...ev, formatted });
      await logEvent(env, {
        ts: Date.now(),
        source: "test",
        kind: "测试",
        level: "info",
        status: allOk ? "sent" : "partial",
        dedup: null,
        text: formatted,
        push: summary,
      });
      return new Response(null, { status: 303, headers: { location: "/" } });
    }

    const retryMatch = pathname.match(/^\/retry\/(\d+)$/);
    if (retryMatch && req.method === "POST") {
      const row = await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(Number(retryMatch[1])).first();
      if (row && row.text) {
        const msg = {
          source: row.source,
          kind: row.kind || "重试",
          level: row.level || "info",
          title: row.text.split("\n")[0] || "重试通知",
          text: row.text,
          formatted: row.text,
        };
        const { allOk, summary } = await dispatchToChannels(env, msg);
        await env.DB.prepare("UPDATE events SET status=?, push=? WHERE id=?")
          .bind(allOk ? "sent" : "partial", summary, row.id)
          .run();
      }
      return new Response(null, { status: 303, headers: { location: "/" } });
    }

    // Channel management APIs
    if (pathname === "/api/channels" && req.method === "GET") {
      return json({ defs: CHANNEL_DEFS, items: await listDbChannels(env) });
    }

    if (pathname === "/api/channels" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || !CHANNEL_DEFS[body.type]) return json({ error: "无效的渠道类型" }, 400);
      const def = CHANNEL_DEFS[body.type];
      const name = String(body.name || def.label).trim().slice(0, 60);
      const enabled = body.enabled === false ? 0 : 1;
      const sources = String(body.sources || "*").trim() || "*";
      const cfg = {};
      const sec = {};
      for (const f of def.fields) {
        const val = String(body.values?.[f.key] ?? "").trim();
        if (f.type === "secret") {
          if (val) sec[f.key] = val;
        } else {
          if (val) cfg[f.key] = val;
        }
      }
      const now = Date.now();
      const res = await env.DB.prepare(
        "INSERT INTO channels (type,name,enabled,sources,config,secrets,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)"
      )
        .bind(body.type, name, enabled, sources, JSON.stringify(cfg), JSON.stringify(sec), now, now)
        .run();
      return json({ ok: true, id: res.meta?.last_row_id });
    }

    const chMatch = pathname.match(/^\/api\/channels\/(\d+)$/);
    if (chMatch && req.method === "PUT") {
      const id = Number(chMatch[1]);
      const existing = await env.DB.prepare("SELECT * FROM channels WHERE id=?").bind(id).first();
      if (!existing) return json({ error: "渠道不存在" }, 404);
      const body = await req.json().catch(() => null);
      if (!body) return json({ error: "无效请求体" }, 400);
      const type = CHANNEL_DEFS[body.type] ? body.type : existing.type;
      const def = CHANNEL_DEFS[type];
      const name = String(body.name || existing.name).trim().slice(0, 60);
      const enabled = body.enabled === false ? 0 : 1;
      const sources = String(body.sources || "*").trim() || "*";
      const oldSec = type === existing.type ? JSON.parse(existing.secrets || "{}") : {};
      const clearList = Array.isArray(body.clearSecrets) ? body.clearSecrets : [];
      const cfg = {};
      const sec = {};
      for (const f of def.fields) {
        const val = String(body.values?.[f.key] ?? "").trim();
        if (f.type === "secret") {
          if (clearList.includes(f.key)) {
            // cleared
          } else if (val) {
            sec[f.key] = val;
          } else if (oldSec[f.key]) {
            sec[f.key] = oldSec[f.key];
          }
        } else {
          if (val) cfg[f.key] = val;
        }
      }
      await env.DB.prepare(
        "UPDATE channels SET type=?,name=?,enabled=?,sources=?,config=?,secrets=?,updated_at=? WHERE id=?"
      )
        .bind(type, name, enabled, sources, JSON.stringify(cfg), JSON.stringify(sec), Date.now(), id)
        .run();
      return json({ ok: true });
    }

    if (chMatch && req.method === "DELETE") {
      await env.DB.prepare("DELETE FROM channels WHERE id=?").bind(Number(chMatch[1])).run();
      return json({ ok: true });
    }

    const chTestMatch = pathname.match(/^\/api\/channels\/(\d+)\/test$/);
    if (chTestMatch && req.method === "POST") {
      const ev = { kind: "测试", level: "info", title: "单渠道连通性测试", text: "收到这条消息说明该渠道配置正常。" };
      const formatted = formatEventText("test", ev);
      const r = await testChannelById(env, Number(chTestMatch[1]), { source: "test", ...ev, formatted });
      return json(r, r.ok ? 200 : 400);
    }

    if (pathname === "/api/wechat/templates" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const appid = String(body.appid || "").trim();
      let secret = String(body.secret || "").trim();
      if (!secret && body.channelId) {
        const existing = await env.DB.prepare("SELECT secrets FROM channels WHERE id=?").bind(Number(body.channelId)).first();
        if (existing) secret = JSON.parse(existing.secrets || "{}").secret || "";
      }
      const r = await fetchWechatTemplates(appid, secret);
      return json(r, r.ok ? 200 : 400);
    }

    return new Response("not found", { status: 404 });
  },

  async scheduled(_event, env) {
    const days = Math.max(Number(env.RETENTION_DAYS || 30), 1);
    const cutoff = Date.now() - days * 864e5;
    await env.DB.prepare("DELETE FROM events WHERE ts < ?").bind(cutoff).run();
  },
};
