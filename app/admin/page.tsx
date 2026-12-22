'use client';

/** 本地运营看板：账户 / 档案 / 订单 / 接口调用概览（演示数据） */
import { useCallback, useEffect, useState } from 'react';
import ThemeToggle from '@/components/ThemeToggle';
import { formatWhen } from '@/lib/vault/types';

interface AdminData {
  generatedAt: string;
  mode: string;
  cards: {
    users: number; members: number; charts: number; favorites: number;
    orders: number; paidOrders: number; revenueCents: number;
    todayCalls: number; datasetYears: number; datasetRange: string;
  };
  byScope: { key: string; label: string; today: number; free: number; member: number }[];
  series: { date: string; total: number; errors: number }[];
  plans: { key: string; title: string; count: number }[];
  recentOrders: { id: string; title: string; amountCents: number; status: string; createdAt: string }[];
  recentUsers: { username: string; member: boolean; createdAt: string }[];
}

const card: React.CSSProperties = {
  background: 'var(--bg-card)', border: '1px solid var(--bdr)',
  borderRadius: 'var(--r-md)', padding: 16,
};
const btn: React.CSSProperties = {
  padding: '6px 13px', cursor: 'pointer', fontSize: 12.5,
  border: '1px solid var(--bdr-med)', borderRadius: 8,
  background: 'var(--bg-card)', color: 'var(--tx-2)',
};

function StatCard({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div style={card}>
      <div style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 700, color: 'var(--tx-0)', margin: '6px 0 2px' }}>{value}</div>
      {hint && <div style={{ fontSize: 10.5, color: 'var(--tx-3)' }}>{hint}</div>}
    </div>
  );
}

export default function AdminPage() {
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [needsToken, setNeedsToken] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // 令牌只走请求头，且从不在 URL 里出现：URL 令牌会进浏览器历史、
      // 服务器访问日志与 Referer，在纯 HTTP 链路上还会明文经过每一个中间节点。
      const token = sessionStorage.getItem('zw_admin_token') || '';
      if (!token) {
        setNeedsToken(true);
        setData(null);
        setError('');
        setLoading(false);
        return;
      }
      const r = await fetch('/api/admin', { headers: { 'x-admin-token': token } });
      if (r.status === 401) {
        sessionStorage.removeItem('zw_admin_token');
        setNeedsToken(true);
        setData(null);
        setError('令牌无效，请重新输入');
        setLoading(false);
        return;
      }
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '读取失败');
      setData(j as AdminData);
      setNeedsToken(false);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const submitToken = (e: React.FormEvent) => {
    e.preventDefault();
    const value = tokenInput.trim();
    if (!value) return;
    sessionStorage.setItem('zw_admin_token', value);
    setTokenInput('');
    setNeedsToken(false);
    void load();
  };

  const maxDay = Math.max(1, ...(data?.series.map(d => d.total) || [1]));
  const statusText: Record<string, string> = { paid: '已支付', pending: '待支付', cancelled: '已取消' };

  return (
    <main style={{ maxWidth: 1100, margin: '0 auto', padding: '28px 18px 60px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: 'var(--tx-0)', margin: 0 }}>运营看板</h1>
          <div style={{ fontSize: 12, color: 'var(--tx-3)', marginTop: 6 }}>
            本地演示 · 账户 / 档案 / 订单 / 接口调用 · 数据实时读自 MySQL zhiwei
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={btn} onClick={() => void load()}>↻ 刷新</button>
          <a href="/chart" style={{ ...btn, textDecoration: 'none' }}>← 返回排盘</a>
          <ThemeToggle compact />
        </div>
      </div>

      {needsToken && (
        <form onSubmit={submitToken} style={{ ...card, marginBottom: 16 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 6 }}>
            请输入运营看板令牌
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--tx-3)', lineHeight: 1.7, marginBottom: 12 }}>
            令牌只保存在本浏览器会话（sessionStorage），不会出现在地址栏、历史记录、Referer 或服务器访问日志里。
            可在服务器 <code>.env.local</code> 的 <code>ADMIN_TOKEN</code> 查看。
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              type="password" value={tokenInput} autoComplete="off"
              onChange={e => setTokenInput(e.target.value)}
              placeholder="ADMIN_TOKEN"
              style={{
                flex: '1 1 260px', minWidth: 0, padding: '8px 11px', fontSize: 13,
                border: '1px solid var(--bdr-med)', borderRadius: 8,
                background: 'var(--bg-1)', color: 'var(--tx-0)',
              }}
            />
            <button type="submit" style={btn}>确认并读取</button>
          </div>
        </form>
      )}
      {error && <div style={{ ...card, color: '#c0392b', fontSize: 13, marginBottom: 16 }}>⚠ {error}</div>}
      {loading && !data && !needsToken && <div style={{ ...card, fontSize: 13, color: 'var(--tx-3)' }}>正在读取数据库…</div>}

      {data && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 18 }}>
            <StatCard label="注册用户" value={data.cards.users} hint={`其中有效会员 ${data.cards.members}`} />
            <StatCard label="命盘档案" value={data.cards.charts} hint={`收藏 ${data.cards.favorites} 张`} />
            <StatCard label="累计订单" value={data.cards.orders} hint={`已支付 ${data.cards.paidOrders} 笔`} />
            <StatCard label="模拟流水" value={`¥${(data.cards.revenueCents / 100).toFixed(0)}`} hint="仅演示，无真实扣费" />
            <StatCard label="今日接口调用" value={data.cards.todayCalls} hint={`生成于 ${formatWhen(data.generatedAt, 'time')}`} />
            <StatCard label="解读数据集" value={`${data.cards.datasetYears} 年`} hint={data.cards.datasetRange} />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, marginBottom: 18 }}>
            <div style={card}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 4 }}>近 7 天调用趋势</div>
              <div style={{ fontSize: 10.5, color: 'var(--tx-3)', marginBottom: 16 }}>按本地日期统计，含全部接口</div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, height: 130 }}>
                {data.series.map(d => (
                  <div key={d.date} style={{ flex: 1, textAlign: 'center', minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: 'var(--tx-3)', marginBottom: 4 }}>{d.total || ''}</div>
                    <div style={{
                      height: `${Math.max(3, (d.total / maxDay) * 92)}px`,
                      borderRadius: '4px 4px 0 0',
                      background: d.total ? 'var(--ac)' : 'var(--bdr)',
                      opacity: d.total ? 0.85 : 1,
                    }} />
                    <div style={{ fontSize: 9.5, color: 'var(--tx-3)', marginTop: 5, whiteSpace: 'nowrap' }}>
                      {d.date.slice(5)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div style={card}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 4 }}>今日各接口调用</div>
              <div style={{ fontSize: 10.5, color: 'var(--tx-3)', marginBottom: 12 }}>免费 / 会员每日配额</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                {data.byScope.map(s => (
                  <div key={s.key}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--tx-2)' }}>
                      <span>{s.label}</span>
                      <span>{s.today} <span style={{ color: 'var(--tx-3)' }}>· 配额 {s.free}/{s.member}</span></span>
                    </div>
                    <div style={{ height: 4, borderRadius: 2, background: 'var(--bg-1)', marginTop: 5 }}>
                      <div style={{
                        height: '100%', borderRadius: 2, background: 'var(--ac)',
                        width: `${Math.min(100, (s.today / Math.max(1, s.member)) * 100)}%`,
                      }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, marginBottom: 18 }}>
            <div style={card}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 12 }}>最近订单</div>
              {data.recentOrders.length === 0
                ? <div style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>暂无订单</div>
                : data.recentOrders.map(o => (
                  <div key={o.id} style={{
                    display: 'flex', justifyContent: 'space-between', gap: 8,
                    padding: '8px 0', borderBottom: '1px solid var(--bdr)', fontSize: 11.5,
                  }}>
                    <div style={{ color: 'var(--tx-2)', minWidth: 0 }}>
                      <div>{o.title} · ¥{(o.amountCents / 100).toFixed(0)}</div>
                      <div style={{ fontSize: 10, color: 'var(--tx-3)', marginTop: 3 }}>
                        {o.id} · {formatWhen(o.createdAt)}
                      </div>
                    </div>
                    <span style={{ color: o.status === 'paid' ? 'var(--ac)' : 'var(--tx-3)', whiteSpace: 'nowrap' }}>
                      {statusText[o.status] || o.status}
                    </span>
                  </div>
                ))}
            </div>

            <div style={card}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 12 }}>套餐分布 / 最近用户</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                {data.plans.map(p => (
                  <span key={p.key} style={{
                    fontSize: 11, padding: '4px 9px', borderRadius: 999,
                    border: '1px solid var(--bdr-med)', color: 'var(--tx-2)',
                  }}>{p.title} {p.count} 笔</span>
                ))}
              </div>
              {data.recentUsers.length === 0
                ? <div style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>暂无注册用户</div>
                : data.recentUsers.map((u, i) => (
                  <div key={`${u.username}-${i}`} style={{
                    display: 'flex', justifyContent: 'space-between',
                    padding: '7px 0', borderBottom: '1px solid var(--bdr)', fontSize: 11.5, color: 'var(--tx-2)',
                  }}>
                    <span>{u.username} {u.member && <span style={{ color: 'var(--ac)' }}>· 会员</span>}</span>
                    <span style={{ color: 'var(--tx-3)' }}>{formatWhen(u.createdAt, 'date')}</span>
                  </div>
                ))}
            </div>
          </div>

          <div style={{ fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.8, padding: '0 2px' }}>
            ⚠ {data.mode}。金额、订单、会员均为本地模拟，不构成真实经营数据；接口调用统计为单机内存/文件口径，多实例部署需换成集中式计数。
          </div>
        </>
      )}
    </main>
  );
}
