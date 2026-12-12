import { splitCsv } from "./crypto.js";
import { SOURCE_NAMES, LEVEL_EMOJI } from "./sources.js";
import { getConfiguredChannels } from "./channels.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const t8 = (ts) => new Date(ts + 8 * 3600e3).toISOString().slice(5, 19).replace("T", " ");

const STATUS_META = {
  sent: ["已转发", "ok"],
  partial: ["部分失败", "warn"],
  bad_sig: ["鉴权失败", "bad"],
  skip: ["忽略", "mid"],
};

function layout(body) {
  return new Response(
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>通知汇总台 · cf-relay</title><style>
body{margin:0;font-family:system-ui,"Noto Sans CJK SC",sans-serif;background:#eef2ff;color:#1e1b4b}
main{max-width:760px;margin:auto;padding:16px}
h1{font-size:22px;margin:6px 0 8px}h2{font-size:16px;margin:18px 0 8px;color:#312e81}
.card{background:#fff;border-radius:14px;padding:12px 14px;margin-bottom:10px;box-shadow:0 1px 4px #0001}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
@media(max-width:560px){.grid{grid-template-columns:repeat(2,1fr)}}
.n{font-size:24px;font-weight:700;color:#4338ca}.s{font-size:12px;color:#64748b;line-height:1.5}
.pill{display:inline-block;font-size:12px;padding:2px 8px;border-radius:99px;background:#e0e7ff;color:#3730a3;margin-right:6px;margin-bottom:4px}
.tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:99px;font-weight:600}
.ok{background:#dcfce7;color:#166534}.warn{background:#fef3c7;color:#92400e}.bad{background:#fee2e2;color:#991b1b}.mid{background:#f1f5f9;color:#475569}
.t{margin:8px 0 4px;white-space:pre-wrap;font-size:14px;line-height:1.5;word-break:break-word}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
input,select,button{font-size:14px;padding:8px 12px;border:1px solid #c7d2fe;border-radius:10px;box-sizing:border-box}
button{background:#4f46e5;color:#fff;border:0;font-weight:600;cursor:pointer}
button.sec{background:#475569}button.sm{padding:4px 10px;font-size:12px;border-radius:8px}
</style></head><body><main>${body}</main></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

export function loginPage(err = "") {
  return layout(
    `<h1>📥 通知汇总台</h1><div class="card"><form method="post" action="/login">${err ? `<p style="color:#dc2626">${esc(err)}</p>` : ""}<p class="s">输入后台口令（RELAY_TOKEN）</p><div class="row"><input style="flex:1" type="password" name="token" autofocus><button>进入</button></div></form></div>`
  );
}

export async function dashboardPage(env, url) {
  const since = Date.now() - 864e5;
  const fSource = url.searchParams.get("source") || "";
  const fStatus = url.searchParams.get("status") || "";

  const { results: cnt } = await env.DB.prepare(
    "SELECT status, COUNT(*) c FROM events WHERE ts>=? GROUP BY status"
  )
    .bind(since)
    .all();
  const c = Object.fromEntries(cnt.map((r) => [r.status, r.c]));

  const where = [];
  const binds = [];
  if (fSource) {
    where.push("source=?");
    binds.push(fSource);
  }
  if (fStatus) {
    where.push("status=?");
    binds.push(fStatus);
  }
  const sql = `SELECT * FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT 30`;
  const { results: evs } = await env.DB.prepare(sql)
    .bind(...binds)
    .all();

  const sources = splitCsv(env.SOURCES || "github,website,server,docker");
  const channels = getConfiguredChannels(env);

  let h = `<h1>📥 通知汇总台</h1><div class="s">统一接收 GitHub、网站、服务器、本地 Docker 通知，多渠道按路由分发</div>`;

  h += `<h2>最近 24 小时</h2><div class="grid">
    <div class="card"><div class="n">${c.sent || 0}</div><div class="s">已转发</div></div>
    <div class="card"><div class="n" style="color:#d97706">${c.partial || 0}</div><div class="s">部分失败</div></div>
    <div class="card"><div class="n" style="color:#dc2626">${c.bad_sig || 0}</div><div class="s">鉴权失败</div></div>
    <div class="card"><div class="n" style="color:#64748b">${c.skip || 0}</div><div class="s">已忽略</div></div>
  </div>`;

  h += `<div class="card s">
    <div><strong>已启用来源：</strong>${sources.map((s) => `<span class="pill">${esc(SOURCE_NAMES[s] || s)} (/in/${esc(s)})</span>`).join("")}</div>
    <div style="margin-top:6px"><strong>已配置渠道：</strong>${channels.length ? channels.map((ch) => `<span class="pill">${esc(ch.label)} (${esc(ch.id)})</span>`).join("") : '<span style="color:#dc2626">暂无（请配置渠道 Secrets）</span>'}</div>
    ${env.ROUTES ? `<div style="margin-top:6px"><strong>路由规则：</strong><code>${esc(env.ROUTES)}</code></div>` : ""}
  </div>`;

  h += `<div class="card"><form class="row" method="get" action="/">
    <select name="source"><option value="">全部来源</option>${sources.map((s) => `<option value="${esc(s)}"${fSource === s ? " selected" : ""}>${esc(SOURCE_NAMES[s] || s)}</option>`).join("")}</select>
    <select name="status"><option value="">全部状态</option>${Object.entries(STATUS_META).map(([k, [lbl]]) => `<option value="${k}"${fStatus === k ? " selected" : ""}>${lbl}</option>`).join("")}</select>
    <button type="submit">筛选</button>
    <a href="/" class="s" style="text-decoration:none;padding:6px">重置</a>
    <span style="flex:1"></span>
    <button formaction="/test" formmethod="post" class="sec">发测试通知</button>
  </form></div>`;

  h += `<h2>最近记录 (${evs.length})</h2>`;
  if (!evs.length) {
    h += `<div class="card s">暂无匹配记录</div>`;
  } else {
    h += evs
      .map((e) => {
        const [lbl, cls] = STATUS_META[e.status] || [e.status, "mid"];
        const icon = LEVEL_EMOJI[e.level] || "";
        const canRetry = e.text && (e.status === "sent" || e.status === "partial");
        return `<div class="card">
          <div class="row" style="justify-content:space-between">
            <div>
              <span class="pill">${esc(SOURCE_NAMES[e.source] || e.source)}</span>
              <span class="pill">${esc(e.kind || "-")}</span>
              <span class="tag ${cls}">${icon ? icon + " " : ""}${lbl}</span>
            </div>
            ${canRetry ? `<form method="post" action="/retry/${e.id}" style="margin:0"><button class="sm sec">重推</button></form>` : ""}
          </div>
          <div class="t">${esc(e.text || "")}</div>
          <div class="s">${t8(e.ts)}${e.push ? " · 推送结果：" + esc(e.push) : ""}</div>
        </div>`;
      })
      .join("");
  }

  return layout(h);
}
