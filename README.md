# 自建多渠道 Webhook 通知汇总台（Cloudflare Workers + D1）

统一接收 **GitHub、网站监控、服务器、本地 Docker** 等来源的通知，支持 **HMAC 签名** 与 **静态 Token** 两种鉴权方式，按来源路由分发到 **飞书、企业微信群机器人、企业微信自建应用、Telegram、QQ 机器人、微信个人测试号、邮箱**，并记录在 D1 中提供网页后台查看、筛选与失败重推。

---

## 一、支持的消息来源（`/in/<source>`）

在 [wrangler.toml](wrangler.toml) 的 `SOURCES` 中配置（默认 `github,website,server,docker`）：

| 来源 | 接口 | 鉴权方式 | 典型场景 |
|---|---|---|---|
| **GitHub** | `POST /in/github` | `X-Hub-Signature-256` (`GITHUB_SECRET`) | `ping / push / issues / pull_request / release / star / workflow_run` |
| **网站监控** | `POST /in/website` | HMAC 签名 或 `RELAY_INBOUND_TOKEN` | Uptime Kuma / UptimeRobot / 网站探针回调 |
| **服务器** | `POST /in/server` | HMAC 签名 或 `RELAY_INBOUND_TOKEN` | CPU/内存/磁盘告警、SSH 登录、systemd / cron 脚本 |
| **本地 Docker** | `POST /in/docker` | HMAC 签名 或 `RELAY_INBOUND_TOKEN` | Watchtower / Diun 更新通知、容器挂掉/重启告警 |

> **两种鉴权方式说明**（非 GitHub 来源二选一即可）：
> 1. **HMAC 签名（最安全）**：请求头带 `x-relay-timestamp`（秒）和 `x-relay-signature`（`hex(HMAC-SHA256(RELAY_SECRET, ts + "." + body))`），见 `test/sign-send.sh`。
> 2. **静态 Token（最省事，适合第三方工具/Docker/监控）**：支持 `Authorization: Bearer <RELAY_INBOUND_TOKEN>`、`x-relay-token: <token>` 或 URL 参数 `?token=<token>`。

### 常用推送示例

```bash
# 1. 服务器告警（Token 模式）
curl -s -X POST "https://relay.example.com/in/server" \
  -H "Authorization: Bearer $RELAY_INBOUND_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"host":"hk-vps-01","level":"error","kind":"磁盘告警","disk":"92%","text":"/var/log 空间不足"}'

# 2. 本地 Docker 容器异常
curl -s -X POST "https://relay.example.com/in/docker?token=$RELAY_INBOUND_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"host":"nas","container":"nginx-proxy","action":"die","level":"error","text":"容器异常退出 (exit 137)"}'

# 3. 网站监控
curl -s -X POST "https://relay.example.com/in/website?token=$RELAY_INBOUND_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"site":"我的博客","status":"down","url":"https://example.com","text":"连续 3 次探测超时"}'
```

---

## 二、支持的接收渠道（按需配置 Secret，配了哪个自动启用哪个）

1. **飞书机器人 (`feishu`)**
   - `FEISHU_WEBHOOK`：飞书自定义机器人 Webhook 地址
   - `FEISHU_SECRET`（可选）：飞书开启「签名校验」后的密钥
2. **企业微信群机器人 (`wecom_bot`)**
   - `WECOM_BOT_WEBHOOK`：企业微信群机器人 Webhook 地址
3. **企业微信自建应用 (`wecom_app`)**
   - `WECOM_CORP_ID`：企业 ID
   - `WECOM_CORP_SECRET`：应用 Secret
   - `WECOM_AGENT_ID`：应用 AgentId
   - `WECOM_TO_USER`（可选，默认 `@all`）：接收人账号，多个用 `|` 分隔
4. **Telegram 机器人 (`telegram`)**
   - `TG_BOT_TOKEN`：BotFather 获取的 Token
   - `TG_CHAT_ID`：接收消息的 Chat ID / 群组 ID
   - `TG_API_BASE`（可选）：默认 `https://api.telegram.org`
5. **QQ 机器人 (`qq_bot`，OneBot v11 HTTP API，如 NapCat / Lagrange / Go-CQHTTP)**
   - `QQ_BOT_URL`：OneBot HTTP 服务地址（例如 `https://qqbot.example.com` 或完整 `/send_group_msg` 地址）
   - `QQ_GROUP_ID` / `QQ_USER_ID`：目标 QQ 群号或私聊 QQ 号
   - `QQ_BOT_TOKEN`（可选）：OneBot Access Token
6. **微信个人测试号 / 试用公众号 (`wechat_test`)**
   - `WX_TEST_APPID`、`WX_TEST_SECRET`：测试号 AppID 与 AppSecret
   - `WX_TEST_TEMPLATE_ID`：模板 ID（模板内容建议包含 `{{title.DATA}}`、`{{source.DATA}}`、`{{content.DATA}}`、`{{time.DATA}}`）
   - `WX_TEST_OPENID`：关注测试号的用户 OpenID
7. **邮箱 (`email`)**
   - `EMAIL_API_KEY`：Resend API Key（或兼容的 HTTP 邮件 API Key）
   - `EMAIL_FROM`：发件人（例如 `Relay <notify@yourdomain.com>`）
   - `EMAIL_TO`：收件人，多个用逗号分隔
   - `EMAIL_API_URL`（可选）：默认 `https://api.resend.com/emails`

### 渠道路由（`ROUTES`）
在 [wrangler.toml](wrangler.toml) 中设置 `ROUTES` 可以按来源分发到不同渠道；**不设置则默认推给所有已配置渠道**：
```toml
ROUTES = "*:feishu,telegram;server:feishu,telegram,email;docker:feishu,qq_bot"
```

---

## 三、部署步骤

```bash
npm i -D wrangler && npx wrangler login
npx wrangler d1 create tangent-relay          # 把 database_id 填进 wrangler.toml
npx wrangler d1 execute tangent-relay --remote --file=schema.sql
npx wrangler deploy

# 基础安全密钥
openssl rand -hex 20 | npx wrangler secret put RELAY_TOKEN          # 后台登录口令
openssl rand -hex 20 | npx wrangler secret put GITHUB_SECRET        # GitHub Webhook Secret
openssl rand -hex 20 | npx wrangler secret put RELAY_SECRET         # HMAC 脚本签名密钥
openssl rand -hex 20 | npx wrangler secret put RELAY_INBOUND_TOKEN  # 通用 Bearer/Query Token

# 按需配置你要启用的接收渠道 Secret，例如：
npx wrangler secret put FEISHU_WEBHOOK
npx wrangler secret put TG_BOT_TOKEN
npx wrangler secret put TG_CHAT_ID
```

> 如果是从旧版本升级到新版，请先执行一次表结构补充（或重建表）：
> `npx wrangler d1 execute tangent-relay --remote --command="ALTER TABLE events ADD COLUMN level TEXT DEFAULT 'info';"`

MIT License
