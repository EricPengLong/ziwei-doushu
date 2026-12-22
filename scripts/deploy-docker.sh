#!/usr/bin/env bash
# One-shot deployment for the local full edition.
# Usage:  bash scripts/deploy-docker.sh
#         HOST_PORT=3001 bash scripts/deploy-docker.sh   # 临时改用其他端口
#         NEXT_PUBLIC_SITE_URL=https://your-domain bash scripts/deploy-docker.sh  # 公网域名
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker CLI not found." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "ERROR: Docker daemon is not reachable." >&2
  echo "       Start Docker Desktop (or your Docker engine) and retry." >&2
  exit 1
fi

# 用户信息与云同步都落在宿主机的 MySQL zhiwei 库，先确认它在跑。
# local-mysql 由用户自行管理（bind 挂载 mysql-data），不在本 compose 里。
if docker ps --format '{{.Names}}' | grep -qx 'local-mysql'; then
  echo "MySQL:  local-mysql 正在运行（zhiwei 库）"
else
  echo "WARNING: 未检测到 local-mysql 容器，账户 / 档案 / 云同步接口将不可用。" >&2
  echo "         请先启动 MySQL 8.4 容器，端口映射到 127.0.0.1:3306。" >&2
fi

# 安全配置自检：ADMIN_TOKEN 缺失时运营看板会直接拒绝服务（不再默认公开），
# AUTH_PEPPER 缺失时验证码摘要退化为进程内随机值（重启后旧验证码失效）。
# 只提示不阻断，方便临时起本地调试环境；绝不回显密钥内容。
if [ -f .env.local ]; then
  for security_key in ADMIN_TOKEN AUTH_PEPPER E2E_PEEK_TOKEN; do
    security_val="$(sed -n "s/^[[:space:]]*${security_key}=//p" .env.local | tail -1 | tr -d '\r')"
    security_val="${security_val%\"}"; security_val="${security_val#\"}"
    if [ -z "$security_val" ] || [[ "$security_val" == \#* ]]; then
      echo "WARNING: .env.local 未配置 ${security_key}，安全能力与自检会受限。" >&2
      echo "         建议生成随机值：openssl rand -hex 32" >&2
    fi
  done
else
  echo "WARNING: 缺少 .env.local，ADMIN_TOKEN / AUTH_PEPPER / 数据库口令均未注入。" >&2
fi

# 默认 8001 对应路由器端口映射；容器内部端口固定 3000 不变
export HOST_PORT="${HOST_PORT:-8001}"
# NEXT_PUBLIC_* 是构建期变量：命令行环境变量 > .env.local > 按端口兜底。
# 从 .env.local 读取后，站点根地址（canonical / sitemap / OG / JSON-LD）只需改一处。
if [ -z "${NEXT_PUBLIC_SITE_URL:-}" ] && [ -f .env.local ]; then
  site_cfg="$(sed -n 's/^[[:space:]]*NEXT_PUBLIC_SITE_URL=//p' .env.local | tail -1 | tr -d '\r')"
  site_cfg="${site_cfg%\"}"; site_cfg="${site_cfg#\"}"
  if [ -n "$site_cfg" ] && [[ "$site_cfg" != \#* ]]; then
    export NEXT_PUBLIC_SITE_URL="$site_cfg"
  fi
fi
export NEXT_PUBLIC_SITE_URL="${NEXT_PUBLIC_SITE_URL:-http://localhost:${HOST_PORT}}"

echo "[1/3] Building image (first run takes a few minutes)..."
docker compose build

echo "[2/3] Starting container..."
docker compose up -d

echo "[3/3] Waiting for health check..."
for _ in $(seq 1 40); do
  cid="$(docker compose ps -q ziwei 2>/dev/null || true)"
  status="$(docker inspect --format='{{.State.Health.Status}}' "$cid" 2>/dev/null || echo starting)"
  if [ "$status" = "healthy" ]; then
    echo "      healthy"
    break
  fi
  if [ "$status" = "unhealthy" ]; then
    echo "      unhealthy - recent logs:" >&2
    docker compose logs --tail=30 ziwei >&2
    exit 1
  fi
  sleep 3
done

echo
docker compose ps
echo
echo "  Site:  ${NEXT_PUBLIC_SITE_URL}"
echo "  Local: http://localhost:${HOST_PORT}"
echo "  Chart: ${NEXT_PUBLIC_SITE_URL}/chart"
echo "  DB:    MySQL zhiwei @ host.docker.internal:3306（用户 / 档案 / 云同步）"
echo "  Logs:  docker compose logs -f ziwei"
echo "  Stop:  docker compose down"
