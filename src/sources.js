// Source adapters: normalize incoming webhooks into a uniform notification event

export const SOURCE_NAMES = {
  github: "GitHub",
  website: "网站监控",
  server: "服务器",
  docker: "本地 Docker",
  form: "表单",
  monitor: "监控",
  test: "测试",
};

export const LEVEL_EMOJI = {
  info: "ℹ️",
  warn: "⚠️",
  error: "🚨",
};

export function safeJsonParse(raw) {
  if (!raw || !raw.trim()) return { ok: true, data: {} };
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    return { ok: false, data: null };
  }
}

export function parseGithubEvent(ev, p) {
  const repo = p.repository?.full_name || "unknown/repo";

  if (ev === "ping") {
    return {
      kind: "ping",
      level: "info",
      title: `GitHub 已连通：${repo}`,
      text: p.zen ? `说明：${p.zen}` : "Webhook 配置成功",
      url: p.repository?.html_url,
    };
  }

  if (ev === "push") {
    const br = (p.ref || "").replace("refs/heads/", "");
    const cs = p.commits || [];
    const lines = cs.slice(0, 5).map((c) => `· ${(c.message || "").split("\n")[0]}`);
    if (cs.length > 5) lines.push(`… 另有 ${cs.length - 5} 个提交`);
    return {
      kind: "push",
      level: "info",
      title: `${repo} (${br}) 收到 ${cs.length} 个提交`,
      text: `推送者：${p.pusher?.name || p.sender?.login || "unknown"}\n${lines.join("\n")}`.trim(),
      url: p.compare || p.repository?.html_url,
    };
  }

  if (ev === "issues") {
    const actionMap = { opened: "新开", closed: "关闭", reopened: "重新打开", edited: "编辑" };
    const act = actionMap[p.action] || p.action || "更新";
    return {
      kind: "issues",
      level: p.action === "opened" ? "warn" : "info",
      title: `${repo} Issue #${p.issue?.number || "?"} ${act}`,
      text: p.issue?.title || "",
      url: p.issue?.html_url,
    };
  }

  if (ev === "pull_request") {
    const merged = p.pull_request?.merged;
    const act = merged ? "已合并" : p.action || "更新";
    return {
      kind: "pull_request",
      level: "info",
      title: `${repo} PR #${p.pull_request?.number || p.number || "?"} ${act}`,
      text: p.pull_request?.title || "",
      url: p.pull_request?.html_url,
    };
  }

  if (ev === "release") {
    return {
      kind: "release",
      level: "info",
      title: `${repo} 发布 ${p.release?.tag_name || ""} (${p.action || "published"})`,
      text: p.release?.name || p.release?.body?.slice(0, 200) || "",
      url: p.release?.html_url,
    };
  }

  if (ev === "star") {
    const created = p.action === "created";
    return {
      kind: "star",
      level: "info",
      title: `${repo} ${created ? "收到新 Star ⭐" : "取消了 Star"}`,
      text: `操作者：${p.sender?.login || "?"}，当前总计：${p.repository?.stargazers_count ?? "?"}`,
      url: p.repository?.html_url,
    };
  }

  if (ev === "workflow_run") {
    const conc = p.workflow_run?.conclusion || p.workflow_run?.status || p.action || "unknown";
    const ok = conc === "success";
    const fail = conc === "failure" || conc === "timed_out";
    return {
      kind: "workflow_run",
      level: fail ? "error" : ok ? "info" : "warn",
      title: `${repo} 流水线「${p.workflow_run?.name || "Workflow"}」${ok ? "成功 ✅" : conc}`,
      text: `分支：${p.workflow_run?.head_branch || "?"} · 触发：${p.sender?.login || "?"}`,
      url: p.workflow_run?.html_url,
    };
  }

  // Fallback for any other event listed in GITHUB_EVENTS
  return {
    kind: ev,
    level: "info",
    title: `${repo} 收到事件 ${ev}${p.action ? ` (${p.action})` : ""}`,
    text: `触发者：${p.sender?.login || "unknown"}`,
    url: p.repository?.html_url,
  };
}

function normalizeLevel(raw, status) {
  const s = String(raw || status || "").toLowerCase();
  if (["error", "critical", "fatal", "down", "fail", "failed", "die", "oom"].includes(s)) return "error";
  if (["warn", "warning", "degraded", "restart", "unhealthy"].includes(s)) return "warn";
  return "info";
}

export function parseCustomEvent(source, p) {
  // Website / Uptime Kuma / UptimeRobot style
  if (source === "website") {
    const site = p.site || p.monitor?.name || p.host || "";
    const status = p.status || p.heartbeat?.status;
    const statusLabel = status === 0 || status === "down" ? "DOWN" : status === 1 || status === "up" ? "UP" : status || "";
    const level = normalizeLevel(p.level, status === 0 ? "down" : statusLabel);
    const kind = p.kind || (statusLabel ? `网站${statusLabel}` : "网站通知");
    const title = p.title || (site ? `${site}${statusLabel ? ` [${statusLabel}]` : ""}` : kind);
    const text = p.text || p.msg || p.message || p.heartbeat?.msg || "";
    return { kind, level, title, text, url: p.url || p.monitor?.url };
  }

  // Server metrics / systemd / SSH / cron alerts
  if (source === "server") {
    const host = p.host || p.hostname || p.server || p.ip || "";
    const level = normalizeLevel(p.level, p.status);
    const kind = p.kind || p.service || "服务器通知";
    const metrics = [
      p.cpu != null ? `CPU ${p.cpu}` : "",
      p.mem != null ? `内存 ${p.mem}` : "",
      p.disk != null ? `磁盘 ${p.disk}` : "",
    ].filter(Boolean);
    const title = p.title || (host ? `${host} · ${kind}` : kind);
    const bodyParts = [p.text || p.msg || p.message || ""];
    if (metrics.length) bodyParts.push(metrics.join(" | "));
    if (p.ip && host && host !== p.ip) bodyParts.push(`IP: ${p.ip}`);
    return { kind, level, title, text: bodyParts.filter(Boolean).join("\n"), url: p.url };
  }

  // Local Docker (Watchtower, Diun, docker events scripts, custom)
  if (source === "docker") {
    const container = p.container || p.name || p.image || "";
    const action = p.action || p.status || "";
    const level = normalizeLevel(p.level, action);
    const kind = p.kind || (action ? `容器 ${action}` : "Docker 通知");
    const host = p.host ? `[${p.host}] ` : "";
    const title = p.title || `${host}${container || "Docker"}${action ? ` · ${action}` : ""}`;
    const text = p.text || p.msg || p.message || (p.image && container !== p.image ? `镜像：${p.image}` : "");
    return { kind, level, title, text, url: p.url };
  }

  // Generic custom source (form, monitor, etc.)
  const kind = p.kind || "通知";
  const level = normalizeLevel(p.level, p.status);
  const title = p.title || `${SOURCE_NAMES[source] || source} · ${kind}`;
  const text = p.text || p.msg || p.message || "";
  return { kind, level, title, text, url: p.url };
}

export function formatEventText(source, ev, customName = "") {
  const srcName = customName || SOURCE_NAMES[source] || source;
  const icon = LEVEL_EMOJI[ev.level] || "ℹ️";
  const header = `${icon} [${srcName}] ${ev.title}`;
  const parts = [header];
  if (ev.text) parts.push(ev.text);
  if (ev.url) parts.push(`🔗 ${ev.url}`);
  return parts.join("\n").slice(0, 3500);
}

export async function listDbSources(env) {
  try {
    const { results } = await env.DB.prepare("SELECT * FROM sources ORDER BY id ASC").all();
    return results.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      adapter: r.adapter,
      auth_mode: r.auth_mode,
      hasSecret: Boolean(r.secret),
      enabled: Boolean(r.enabled),
    }));
  } catch {
    return [];
  }
}
