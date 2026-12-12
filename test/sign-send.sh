#!/bin/bash
# 自定义来源（报名表、网站监控、NAS 脚本……）往汇总服务发通知
# 用法：./sign-send.sh <来源> '<JSON>'      需要先 export RELAY=https://relay.你的域名  RELAY_SECRET=你的密钥
TS=${TS:-$(date +%s)}; BODY=$2
SIG=$(printf '%s' "$TS.$BODY" | openssl dgst -sha256 -hmac "$RELAY_SECRET" | awk '{print $NF}')
curl -s -X POST "$RELAY/in/$1" -H "content-type: application/json" \
  -H "x-relay-timestamp: $TS" -H "x-relay-signature: $SIG" -d "$BODY"
