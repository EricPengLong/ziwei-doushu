export const metadata = { title: '隐私政策 · 紫微命盘', description: '紫微命盘隐私政策' };

export default function PrivacyPage() {
  return (
    <>
      <header style={{ position: 'sticky', top: 0, zIndex: 50, background: 'var(--bg-0)', borderBottom: '1px solid var(--bdr)', padding: '14px 24px', display: 'flex', alignItems: 'center', gap: '16px' }}>
        <a href="/" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: 'var(--tx-3)', textDecoration: 'none' }}>
          <span style={{ fontSize: '16px' }}>‹</span>
          <span>返回首页</span>
        </a>
        <div style={{ width: '1px', height: '20px', background: 'var(--bdr-med)' }} />
        <span style={{ fontSize: '12px', color: 'var(--ac)', letterSpacing: '0.2em' }}>紫微命盘</span>
      </header>
      <main style={{ maxWidth: 800, margin: '0 auto', padding: '60px 24px 80px', color: 'var(--tx-1)', lineHeight: 1.8 }}>
        <h1 style={{ fontSize: 28, fontWeight: 600, marginBottom: 8 }}>隐私政策</h1>
        <p style={{ fontSize: 12, color: 'var(--tx-3)', marginBottom: 18 }}>最后更新：2026年11月（自托管 MySQL 全库化版）</p>
        <div style={{ background: 'var(--bg-1)', border: '1px solid var(--ac-bdr)', padding: 16, borderRadius: 10, marginBottom: 24, fontSize: 13, lineHeight: 1.9 }}>
          <strong>自托管说明</strong>：本部署把账号、登录会话、命盘档案、完整排盘盘面、AI 对话、签到足迹、订单、公开分享、用户设置、断语缓存与调用统计<strong>全部保存在你自己机器上 MySQL 8.4 的 <code>zhiwei</code> 库</strong>，不经过任何第三方云服务，刷新、重启容器都不会丢，也不需要登录。
          在「☁ 云同步」里注册时需要<strong>邮箱 + 密码 + 一次性图形验证码 + 6 位邮箱验证码</strong>，登录用邮箱与密码（同样要过图形验证码）；登录后本机档案会与该账号在数据库中的云端档案幂等合并，用于在其他设备继续查看；退出登录后本机副本仍保留。
          邮件服务可用时（本机自托管直投或标准 SMTP），注册与找回密码还会发送 6 位<strong>邮箱验证码</strong>；仅当站长主动关闭发信时为演示模式，注册只依赖图形验证码，找回密码暂不可用。
          AI 解读与流年简报会把命盘结构化摘要发送给你自己配置的模型服务商（默认 DeepSeek）；不配置 Key 时这些功能不可用。
          本部署没有短信验证、实名认证或真实支付。
        </div>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>1. 我们收集的信息</h2>
      <p>为提供紫微命盘排盘与解读服务，我们可能收集以下信息：</p>
      <ul style={{ paddingLeft: 24 }}>
        <li><strong>命盘必要信息</strong>：姓名（选填）、出生公历年月日、出生时辰、性别、出生地经度</li>
        <li><strong>本机账号信息（注册后）</strong>：用户名、scrypt 加盐口令哈希；会话令牌只以 SHA-256 摘要存 <code>zw_user_sessions</code>，不含手机号或实名信息</li>
        <li><strong>云同步账号（主动注册后）</strong>：邮箱地址、昵称（选填）、scrypt 加盐口令哈希；会话令牌同样只存摘要，浏览器只持有 httpOnly cookie</li>
        <li><strong>命盘档案 / 盘面 / 订单 / 用户资产库</strong>：出生信息、完整排盘结果、备注、标签、收藏、AI 对话、流年简报、签到积分、模拟订单，保存在 <code>zw_history</code> / <code>zw_chart_snapshots</code> / <code>zw_orders</code> / <code>zw_local_vault</code> / <code>zw_cloud_*</code> 表</li>
        <li><strong>用户设置与缓存</strong>：排盘流派配置、公告已读版本保存在 <code>zw_user_settings</code>；13 维断语缓存保存在 <code>zw_reading_cache</code></li>
        <li><strong>调用统计与限流</strong>：按天记录的接口调用次数、按分钟记录的限流窗口，保存在 <code>zw_api_usage</code> / <code>zw_rate_limits</code>，用于运营看板与每日配额判断</li>
        <li><strong>验证与防攻击记录</strong>：图形验证码挑战、邮箱验证码摘要、失败次数与锁定状态、认证审计日志（时间、账号、IP、User-Agent、结果），保存在 <code>zw_captcha</code> / <code>zw_email_codes</code> / <code>zw_auth_guard</code> / <code>zw_auth_audit</code>。验证码在库中只存加盐哈希，不含明文；审计日志保留 30 天</li>
        <li><strong>公开分享（仅在你主动生成后）</strong>：分享标题、命格标签 / 缘分分数等快照内容，任何人拿到链接都可以查看</li>
      </ul>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>2. 我们如何使用信息</h2>
      <ul style={{ paddingLeft: 24 }}>
        <li>命盘信息用于本地排盘、断语检索，以及你账号下的档案与盘面记录</li>
        <li>本机用户名用于登录与账户识别；匿名访客由浏览器 cookie 中的随机编号区分</li>
        <li>邮箱仅用于云同步账号的登录识别；仅在你主动请求验证码时，才会向该地址发送一封验证码邮件，不做营销</li>
        <li>调用统计仅用于本机运营看板展示与每日配额判断，限流与认证审计仅用于防止接口被刷、撞库与爆破</li>
        <li>本部署不做广告归因、不做用户画像、不向运营方回传数据</li>
      </ul>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>3. 信息共享与第三方</h2>
      <p>除以下情形外，我们不会向第三方共享你的个人信息：</p>
      <ul style={{ paddingLeft: 24 }}>
        <li>模型服务商（默认 DeepSeek，可在 <code>.env.local</code> 改为任意 OpenAI 兼容服务）：仅在生成 AI 解读 / 合盘 / 流年简报时接收命盘结构化摘要与提问内容</li>
        <li>公开分享链接一旦生成，其中的命格标签 / 缘分分数即属于主动公开内容，任何拿到链接的人都能查看</li>
        <li>默认由本站服务器直接投递到收件方邮件服务器，不经第三方；若站长配置了 SMTP 中继，所选服务商会收到收件地址与验证码内容，用于投递验证邮件</li>
        <li>除此之外，本部署不接入云身份服务、支付、短信或广告统计服务商</li>
        <li>司法机关或政府部门基于法律法规的合法要求</li>
      </ul>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>4. 信息安全</h2>
      <p>口令以 scrypt 加盐哈希存储；本机账号与云同步账号的会话都是随机令牌 + 数据库 SHA-256 摘要（30 天有效，退出即删、过期即失效），登录时会轮换令牌，不再使用无法撤销的无状态签名 cookie。注册、登录、重置密码强制一次性图形验证码（答案只存加盐哈希、2 分钟过期、用完即废），邮件服务开启时注册与找回密码还需 6 位邮箱验证码（本机自托管直投或标准 SMTP）；密码有强度策略，账号与来源 IP 连续失败会指数退避锁定，跨站提交被同源校验拦截，认证尝试全部记入审计日志。命盘接口有请求体校验、数据库限流与每日配额；所有数据库查询均参数化，客户端不传账号 ID，身份一律由服务端判定。本部署默认通过本机 HTTP 访问，未配置 HTTPS；如需对外提供服务，请自行加反向代理与证书，并开启会话 cookie 的 <code>secure</code> 属性。数据库文件位于宿主机 <code>mysql-data</code> 目录，请自行控制磁盘与数据库账号的访问权限。</p>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>5. 你的权利</h2>
      <ul style={{ paddingLeft: 24 }}>
        <li><strong>查询</strong>：可通过账号中心、「我的命盘」查看所有历史命盘、订单与行为足迹</li>
        <li><strong>导出</strong>：在「我的数据」中导出全部数据 JSON，也可导出 Markdown / HTML 命盘报告</li>
        <li><strong>删除</strong>：可删除单条公开分享、清空本机档案并退出云同步（云端资产行一并清空），或<strong>彻底注销云同步账号</strong>——级联删除账号、会话、云端档案与该账号创建的分享</li>
        <li><strong>退出登录</strong>：本机账号与云同步账号退出后，数据库中的会话行会立即删除</li>
        <li><strong>关闭云同步</strong>：完全不使用该功能时，所有数据仍在你自己的 MySQL 库里，不会上传到任何外部服务</li>
      </ul>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>6. Cookie 与本地存储</h2>
      <p>本站使用 httpOnly cookie 保存匿名访客编号、本机账号会话令牌与云同步会话令牌；所有业务数据（账号、盘面、档案、设置、缓存、统计）都只存在数据库中。浏览器 localStorage 里仅保留<strong>暗黑/亮色主题偏好</strong>——它需要在首屏渲染前同步读取，等不了数据库往返；清除浏览器数据只会重置主题，不会丢失任何档案。你可在浏览器设置中关闭 cookie，但匿名档案与登录功能会受影响。</p>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>7. 未成年人</h2>
      <p>本平台命理内容面向 18 岁以上成年用户。未成年人请在监护人同意下使用，并不得将解读用于重大人生决策。</p>

      <h2 style={{ fontSize: 18, marginTop: 32, marginBottom: 12 }}>8. 政策变更</h2>
      <p>本政策可能不定期更新。重大变更将以显著方式通知。继续使用即表示同意更新后的版本。</p>

        <p style={{ marginTop: 48, fontSize: 12, color: 'var(--tx-3)' }}>
          <a href="/terms" style={{ color: 'var(--ac)' }}>服务条款</a> · <a href="/" style={{ color: 'var(--ac)' }}>返回首页</a>
        </p>
      </main>
    </>
  );
}
