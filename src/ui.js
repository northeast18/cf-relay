import { splitCsv } from "./crypto.js";
import { SOURCE_NAMES, LEVEL_EMOJI } from "./sources.js";
import { CHANNEL_DEFS, listDbChannels } from "./channels.js";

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
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Noto Sans CJK SC",sans-serif;background:#eef2ff;color:#1e1b4b}
main{max-width:820px;margin:auto;padding:16px 16px 48px}
h1{font-size:22px;margin:6px 0 6px}h2{font-size:16px;margin:20px 0 10px;color:#312e81}
.card{background:#fff;border-radius:14px;padding:14px 16px;margin-bottom:10px;box-shadow:0 1px 4px #0001}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
@media(max-width:600px){.grid{grid-template-columns:repeat(2,1fr)}}
.n{font-size:24px;font-weight:700;color:#4338ca}.s{font-size:12px;color:#64748b;line-height:1.5}
.pill{display:inline-block;font-size:12px;padding:3px 9px;border-radius:99px;background:#e0e7ff;color:#3730a3;margin-right:6px;margin-bottom:4px}
.tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:99px;font-weight:600}
.ok{background:#dcfce7;color:#166534}.warn{background:#fef3c7;color:#92400e}.bad{background:#fee2e2;color:#991b1b}.mid{background:#f1f5f9;color:#475569}
.t{margin:8px 0 4px;white-space:pre-wrap;font-size:14px;line-height:1.5;word-break:break-word}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.between{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
input,select,button{font-size:14px;padding:9px 12px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:#1e1b4b}
input:focus,select:focus{outline:2px solid #6366f1;border-color:transparent}
button{background:#3749d6;color:#fff;border:0;font-weight:600;cursor:pointer}
button:hover{filter:brightness(1.06)}
button.sec{background:#475569}button.ghost{background:#f1f5f9;color:#334155}button.danger{background:#fee2e2;color:#991b1b}
button.sm{padding:5px 10px;font-size:12px;border-radius:8px}
/* Modal */
.backdrop{position:fixed;inset:0;background:rgba(15,23,42,.45);display:none;align-items:center;justify-content:center;padding:16px;z-index:50}
.backdrop.open{display:flex}
.modal{background:#fff;border-radius:18px;width:100%;max-width:600px;max-height:90vh;overflow-y:auto;padding:22px;box-shadow:0 20px 50px #0003}
.modal-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
.modal-title{font-size:18px;font-weight:700}
.close-x{background:transparent;color:#64748b;font-size:20px;padding:4px 8px}
.field{margin-top:12px}
.field label{display:block;font-size:13px;font-weight:600;color:#334155;margin-bottom:6px}
.field input,.field select{width:100%;background:#f1f5f9;border-color:#e2e8f0}
.scope-grid{display:flex;flex-wrap:wrap;gap:8px}
.scope-item{display:flex;align-items:center;gap:6px;background:#f1f5f9;padding:7px 12px;border-radius:12px;font-size:13px;cursor:pointer;user-select:none}
.scope-item input{width:auto;margin:0;accent-color:#3749d6}
.param-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:560px){.param-grid{grid-template-columns:1fr}}
.sec-wrap{position:relative;display:flex;align-items:center}
.sec-wrap input{padding-right:36px}
.eye-btn{position:absolute;right:6px;background:transparent;color:#64748b;padding:4px 6px;font-size:14px}
.clear-lbl{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:#64748b;margin-top:4px;cursor:pointer}
.clear-lbl input{width:auto;margin:0}
.hr{border:0;border-top:1px solid #e2e8f0;margin:16px 0}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1e1b4b;color:#fff;padding:10px 18px;border-radius:10px;font-size:13px;z-index:80;display:none}
</style></head><body><main>${body}</main><div id="toast" class="toast"></div></body></html>`,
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
  if (fSource) { where.push("source=?"); binds.push(fSource); }
  if (fStatus) { where.push("status=?"); binds.push(fStatus); }
  const sql = `SELECT * FROM events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT 30`;
  const { results: evs } = await env.DB.prepare(sql).bind(...binds).all();

  const sources = splitCsv(env.SOURCES || "github,website,server,docker");
  let dbChannels = [];
  try {
    dbChannels = await listDbChannels(env);
  } catch {
    dbChannels = [];
  }

  let h = `<h1>📥 通知汇总台</h1><div class="s">统一接收 GitHub、网站、服务器、本地 Docker 通知，支持网页配置多渠道与按来源分发</div>`;

  h += `<h2>最近 24 小时</h2><div class="grid">
    <div class="card"><div class="n">${c.sent || 0}</div><div class="s">已转发</div></div>
    <div class="card"><div class="n" style="color:#d97706">${c.partial || 0}</div><div class="s">部分失败</div></div>
    <div class="card"><div class="n" style="color:#dc2626">${c.bad_sig || 0}</div><div class="s">鉴权失败</div></div>
    <div class="card"><div class="n" style="color:#64748b">${c.skip || 0}</div><div class="s">已忽略</div></div>
  </div>`;

  // Channels management section
  h += `<div class="between" style="margin:20px 0 10px">
    <h2 style="margin:0">通知渠道 (${dbChannels.length})</h2>
    <button type="button" onclick="openChModal()">+ 添加通知渠道</button>
  </div>`;

  if (!dbChannels.length) {
    h += `<div class="card s">暂未在网页配置推送渠道，点击右上角「+ 添加通知渠道」即可添加飞书、企微、Telegram、QQ 机器人、微信测试号或邮箱。</div>`;
  } else {
    h += dbChannels
      .map((ch) => {
        const scopes = ch.sources === "*" ? ["全部来源"] : splitCsv(ch.sources).map((s) => SOURCE_NAMES[s] || s);
        return `<div class="card">
          <div class="between">
            <div>
              <strong>${esc(ch.name)}</strong>
              <span class="pill" style="margin-left:6px">${esc(ch.typeLabel)}</span>
              <span class="tag ${ch.enabled ? "ok" : "mid"}">${ch.enabled ? "已启用" : "已停用"}</span>
            </div>
            <div class="row">
              <button type="button" class="sm ghost" onclick="testCh(${ch.id})">测试</button>
              <button type="button" class="sm ghost" onclick="editCh(${ch.id})">编辑</button>
              <button type="button" class="sm danger" onclick="delCh(${ch.id}, '${esc(ch.name)}')">删除</button>
            </div>
          </div>
          <div class="s" style="margin-top:6px">通知范围：${scopes.map((s) => `<span class="pill">${esc(s)}</span>`).join("")}</div>
        </div>`;
      })
      .join("");
  }

  h += `<div class="card s"><strong>收件接口：</strong>${sources.map((s) => `<span class="pill">${esc(SOURCE_NAMES[s] || s)} (/in/${esc(s)})</span>`).join("")}</div>`;

  h += `<div class="card"><form class="row" method="get" action="/">
    <select name="source"><option value="">全部来源</option>${sources.map((s) => `<option value="${esc(s)}"${fSource === s ? " selected" : ""}>${esc(SOURCE_NAMES[s] || s)}</option>`).join("")}</select>
    <select name="status"><option value="">全部状态</option>${Object.entries(STATUS_META).map(([k, [lbl]]) => `<option value="${k}"${fStatus === k ? " selected" : ""}>${lbl}</option>`).join("")}</select>
    <button type="submit">筛选</button>
    <a href="/" class="s" style="text-decoration:none;padding:6px">重置</a>
    <span style="flex:1"></span>
    <button formaction="/test" formmethod="post" class="sec">发全局测试通知</button>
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
          <div class="between">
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

  // Channel Add/Edit Modal
  h += `
  <div id="chBackdrop" class="backdrop" onclick="if(event.target===this)closeChModal()">
    <div class="modal">
      <div class="modal-head">
        <div class="modal-title" id="chModalTitle">添加通知渠道</div>
        <button type="button" class="close-x" onclick="closeChModal()">✕</button>
      </div>
      <div class="s">凭据不会回填到表单。留空表示保持当前值，勾选清除才会移除已保存凭据。</div>
      <form id="chForm" onsubmit="return saveCh(event)">
        <input type="hidden" id="chId" value="">
        <div class="field">
          <label>渠道类型</label>
          <select id="chType" onchange="renderParams()"></select>
        </div>
        <div class="field">
          <label>渠道名称</label>
          <input id="chName" placeholder="例如：运维通知" required>
        </div>
        <div class="field">
          <label class="scope-item" style="display:inline-flex;background:transparent;padding:4px 0">
            <input type="checkbox" id="chEnabled" checked> 启用渠道
          </label>
        </div>
        <hr class="hr">
        <div class="field" style="margin-top:0">
          <label>通知范围</label>
          <div class="scope-grid" id="chScopes"></div>
        </div>
        <hr class="hr">
        <div id="chParamTitle" style="font-size:14px;font-weight:700;margin-bottom:8px">参数</div>
        <div class="param-grid" id="chParams"></div>
        <div id="wxTplHelper" style="display:none;margin-top:12px;padding:10px 12px;background:#eef2ff;border-radius:10px">
          <div class="between">
            <span class="s" style="color:#312e81">填写 AppID 与 AppSecret 后可自动拉取测试号里的模板并匹配字段：</span>
            <button type="button" class="sm" onclick="fetchWxTemplates()">🔍 自动获取模板</button>
          </div>
          <select id="wxTplSelect" style="display:none;width:100%;margin-top:8px" onchange="applyWxTemplate()"></select>
        </div>
        <div class="row" style="justify-content:flex-end;margin-top:20px">
          <button type="button" class="ghost" onclick="closeChModal()">取消</button>
          <button type="submit" id="chSaveBtn">保存渠道</button>
        </div>
      </form>
    </div>
  </div>
  <script>
    const DEFS = ${JSON.stringify(CHANNEL_DEFS)};
    const ITEMS = ${JSON.stringify(dbChannels)};
    const ALL_SOURCES = ${JSON.stringify(sources.map((s) => ({ id: s, label: SOURCE_NAMES[s] || s })))};

    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      clearTimeout(window._tTimer);
      window._tTimer = setTimeout(() => { el.style.display = 'none'; }, 3200);
    }

    function initSelect() {
      const sel = document.getElementById('chType');
      sel.innerHTML = Object.entries(DEFS).map(([k, d]) => '<option value="' + k + '">' + d.label + '</option>').join('');
    }
    initSelect();

    function renderScopes(selectedCsv) {
      const all = !selectedCsv || selectedCsv === '*';
      const set = new Set((selectedCsv || '').split(',').map(s => s.trim()).filter(Boolean));
      document.getElementById('chScopes').innerHTML = ALL_SOURCES.map(s =>
        '<label class="scope-item"><input type="checkbox" name="scope" value="' + s.id + '"' + (all || set.has(s.id) ? ' checked' : '') + '> ' + s.label + '</label>'
      ).join('');
    }

    function renderParams(existing) {
      const type = document.getElementById('chType').value;
      const def = DEFS[type];
      document.getElementById('chParamTitle').textContent = def.label + ' 参数';
      const isEdit = Boolean(document.getElementById('chId').value);
      const wxHelper = document.getElementById('wxTplHelper');
      const wxSel = document.getElementById('wxTplSelect');
      wxHelper.style.display = type === 'wechat_test' ? 'block' : 'none';
      wxSel.style.display = 'none';
      wxSel.innerHTML = '';
      document.getElementById('chParams').innerHTML = def.fields.map(f => {
        const val = existing?.config?.[f.key] || '';
        const hasSec = Boolean(existing?.secretFlags?.[f.key]);
        const req = f.required && !(isEdit && f.type === 'secret' && hasSec) ? 'required' : '';
        if (f.type === 'secret') {
          const ph = isEdit && hasSec ? '已保存（留空保持当前值）' : (f.placeholder || '输入凭据');
          return '<div class="field" style="margin:0"><label>' + f.label + (f.required ? ' <span style="color:#dc2626">*</span>' : '') + '</label>' +
            '<div class="sec-wrap"><input type="password" id="pf_' + f.key + '" placeholder="' + ph + '" ' + req + '>' +
            '<button type="button" class="eye-btn" onclick="toggleEye(\\'pf_' + f.key + '\\')">👁</button></div>' +
            (isEdit && hasSec ? '<label class="clear-lbl"><input type="checkbox" id="clr_' + f.key + '"> 清除已保存凭据</label>' : '') +
            '</div>';
        }
        return '<div class="field" style="margin:0"><label>' + f.label + (f.required ? ' <span style="color:#dc2626">*</span>' : '') + '</label>' +
          '<input type="' + (f.type === 'url' ? 'url' : 'text') + '" id="pf_' + f.key + '" value="' + String(val).replace(/"/g, '&quot;') + '" placeholder="' + (f.placeholder || '') + '" ' + req + '></div>';
      }).join('');
    }

    function toggleEye(id) {
      const inp = document.getElementById(id);
      inp.type = inp.type === 'password' ? 'text' : 'password';
    }

    function openChModal() {
      document.getElementById('chModalTitle').textContent = '添加通知渠道';
      document.getElementById('chId').value = '';
      document.getElementById('chType').value = 'telegram';
      document.getElementById('chName').value = '';
      document.getElementById('chEnabled').checked = true;
      renderScopes('*');
      renderParams(null);
      document.getElementById('chBackdrop').classList.add('open');
    }

    function editCh(id) {
      const item = ITEMS.find(x => x.id === id);
      if (!item) return;
      document.getElementById('chModalTitle').textContent = '编辑通知渠道';
      document.getElementById('chId').value = String(id);
      document.getElementById('chType').value = item.type;
      document.getElementById('chName').value = item.name;
      document.getElementById('chEnabled').checked = item.enabled;
      renderScopes(item.sources);
      renderParams(item);
      document.getElementById('chBackdrop').classList.add('open');
    }

    function closeChModal() {
      document.getElementById('chBackdrop').classList.remove('open');
    }

    async function saveCh(e) {
      e.preventDefault();
      const id = document.getElementById('chId').value;
      const type = document.getElementById('chType').value;
      const def = DEFS[type];
      const checked = [...document.querySelectorAll('input[name="scope"]:checked')].map(el => el.value);
      const sources = checked.length === ALL_SOURCES.length ? '*' : (checked.join(',') || '*');
      const values = {};
      const clearSecrets = [];
      for (const f of def.fields) {
        const el = document.getElementById('pf_' + f.key);
        if (el) values[f.key] = el.value.trim();
        const clr = document.getElementById('clr_' + f.key);
        if (clr && clr.checked) clearSecrets.push(f.key);
      }
      const payload = {
        type,
        name: document.getElementById('chName').value.trim(),
        enabled: document.getElementById('chEnabled').checked,
        sources,
        values,
        clearSecrets,
      };
      const btn = document.getElementById('chSaveBtn');
      btn.disabled = true;
      try {
        const res = await fetch(id ? '/api/channels/' + id : '/api/channels', {
          method: id ? 'PUT' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const d = await res.json();
        if (!res.ok) { toast(d.error || '保存失败'); btn.disabled = false; return false; }
        location.reload();
      } catch (err) {
        toast('网络错误：' + err.message);
        btn.disabled = false;
      }
      return false;
    }

    async function delCh(id, name) {
      if (!confirm('确定删除渠道「' + name + '」吗？')) return;
      await fetch('/api/channels/' + id, { method: 'DELETE' });
      location.reload();
    }

    async function testCh(id) {
      toast('正在发送测试消息…');
      const res = await fetch('/api/channels/' + id + '/test', { method: 'POST' });
      const d = await res.json();
      toast(d.ok ? '测试成功：OK' : '测试失败：' + (d.result || '未知错误'));
    }

    window._wxTpls = [];
    async function fetchWxTemplates() {
      const appid = (document.getElementById('pf_appid')?.value || '').trim();
      const secret = (document.getElementById('pf_secret')?.value || '').trim();
      const channelId = document.getElementById('chId').value;
      if (!appid) { toast('请先填写 AppID'); return; }
      toast('正在从微信拉取模板…');
      const res = await fetch('/api/wechat/templates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appid, secret, channelId: channelId || null }),
      });
      const d = await res.json();
      if (!res.ok || !d.ok) { toast('拉取失败：' + (d.error || '请检查 AppID/AppSecret')); return; }
      window._wxTpls = d.templates || [];
      if (!window._wxTpls.length) { toast('测试号后台暂无模板，请先在微信测试号页面新增一个模板'); return; }
      const sel = document.getElementById('wxTplSelect');
      sel.innerHTML = window._wxTpls.map((t, i) => '<option value="' + i + '">' + t.title + ' (' + t.template_id.slice(0, 12) + '…) · 字段: ' + (t.keys.join(',') || '默认') + '</option>').join('');
      sel.style.display = 'block';
      sel.value = '0';
      applyWxTemplate();
      toast('已拉取 ' + window._wxTpls.length + ' 个模板并自动填入第 1 个');
    }

    function applyWxTemplate() {
      const idx = Number(document.getElementById('wxTplSelect').value || 0);
      const t = window._wxTpls[idx];
      if (!t) return;
      const idEl = document.getElementById('pf_template_id');
      const keysEl = document.getElementById('pf_template_keys');
      if (idEl) idEl.value = t.template_id;
      if (keysEl) keysEl.value = (t.keys || []).join(',');
    }
  </script>`;

  return layout(h);
}
