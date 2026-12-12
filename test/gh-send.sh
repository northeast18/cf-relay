#!/bin/bash
# 按 GitHub 的规则模拟一次 Webhook 投递（签名算法和 GitHub 一样：X-Hub-Signature-256 = sha256=HMAC_SHA256(密钥, 原始请求体)）
# 用法：./gh-send.sh <事件名> <投递ID> <payload.json>
BODY=$(cat "$3")
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$GITHUB_SECRET" | awk '{print $NF}')
curl -s -X POST "$RELAY/in/github" -H "content-type: application/json" \
  -H "x-github-event: $1" -H "x-github-delivery: $2" -H "x-hub-signature-256: sha256=$SIG" -d "$BODY"
