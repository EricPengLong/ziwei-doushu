# 默认走国内镜像源：本机直连 Docker Hub / deb.debian.org / registry.npmjs.org 超时，
# 且 Docker 守护进程在 WSL VM 内无法使用只监听 127.0.0.1 的本机代理。
# 切回官方源示例：
#   docker compose build \
#     --build-arg BASE_IMAGE=node:22-bookworm-slim \
#     --build-arg APT_SCHEME=http --build-arg APT_HOST=deb.debian.org \
#     --build-arg NPM_REGISTRY=https://registry.npmjs.org
ARG BASE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim
# node:22-bookworm-slim 未预装 ca-certificates，https 源会报证书不受信任；
# 改用 http（Debian 仓库本身由 Release.gpg 签名保证完整性）。
ARG APT_SCHEME=http
ARG APT_HOST=mirrors.aliyun.com
ARG NPM_REGISTRY=https://registry.npmmirror.com

# ── 构建阶段 ────────────────────────────────────────────────────────
# 用 Debian slim（glibc）而非 alpine：Next.js 16 的 sharp 等预编译二进制
# 在 musl 下需要额外下载，slim 的兼容性最稳。
FROM ${BASE_IMAGE} AS builder
ARG APT_SCHEME
ARG APT_HOST
ARG NPM_REGISTRY
RUN for f in /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list; do \
      if [ -f "$f" ]; then sed -i "s|http://deb.debian.org|${APT_SCHEME}://${APT_HOST}|g" "$f"; fi; \
    done \
 && apt-get update \
 && apt-get install -y --no-install-recommends zstd \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY package.json package-lock.json ./
# 仓库自带的 package-lock.json 与 package.json 不同步（picomatch 冲突），
# npm ci 会直接拒绝；用 npm install 让容器重算依赖树。
RUN npm config set registry "${NPM_REGISTRY}" \
 && npm config set replace-registry-host always \
 && npm install --no-audit --no-fund

COPY . .

# npm ci 装回的是原版 server-only 哨兵包（Node 直接 import 会抛错）。
# 本地靠这个补丁跑 tsx 回归测试，容器内同样打上，避免产物里残留引用。
RUN node scripts/patch-server-only.mjs

# NEXT_PUBLIC_* 会被 Next.js 在构建时内联到产物里，必须在 build 阶段注入
ARG NEXT_PUBLIC_SITE_URL=http://localhost:3000
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production
RUN npm run build

# ── 运行阶段 ────────────────────────────────────────────────────────
FROM ${BASE_IMAGE} AS runner
ARG APT_SCHEME
ARG APT_HOST
RUN for f in /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list; do \
      if [ -f "$f" ]; then sed -i "s|http://deb.debian.org|${APT_SCHEME}://${APT_HOST}|g" "$f"; fi; \
    done \
 && apt-get update \
 && apt-get install -y --no-install-recommends zstd \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    NEXT_TELEMETRY_DISABLED=1 \
    ZSTD_PATH=/usr/bin/zstd \
    ZIWEI_DATASET_DIR=/app/dataset-v4 \
    ZIWEI_DATA_DIR=/app/data

COPY --from=builder /app /app
# 容器默认以 root 运行，一旦应用层被打穿就是宿主机 root 权限。
# node 官方镜像自带 uid 1000 的 node 用户，这里只给它数据目录的写权限，
# 其余产物只读即可（/app/data 是 named volume，首次挂载会继承此处的属主）。
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
