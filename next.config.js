/**
 * 全站安全响应头。
 * 站点目前是公网 HTTP 直连：绝不能下发 Strict-Transport-Security（HSTS），
 * 也不能在 CSP 里写 upgrade-insecure-requests，否则浏览器会强制跳 HTTPS 导致站点不可用。
 * CSP 采用「允许本站 + 内联」的宽松策略：既能挡住外域脚本 / 外链提交 /
 * 点击劫持 / object 注入，又不会破坏 Next.js 首屏内联 bootstrap 与 html2canvas 导出。
 */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "media-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
      "frame-src 'self'",
      "worker-src 'self' blob:",
      "manifest-src 'self'",
    ].join('; '),
  },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // 去掉 X-Powered-By: Next.js，少给侦察者一条框架指纹
  poweredByHeader: false,
  transpilePackages: ['lunar-javascript'],
  // mysql2 是原生 Node 包（含动态 require），交给 Node 运行时直接加载，
  // 不要让 webpack 打进服务端 bundle，否则 standalone/容器构建会报模块解析错误。
  // nodemailer 同样是 Node 原生模块（动态加载 transport），一并外置。
  serverExternalPackages: ['mysql2', 'nodemailer'],
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

module.exports = nextConfig;
