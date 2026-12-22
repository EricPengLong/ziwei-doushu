'use client';

/**
 * 账户 / 会员中心 / 命盘档案
 *
 * 实现：scrypt 口令 + 数据库会话 + 一次性图形验证码，用户/历史/订单全部存 MySQL zhiwei；
 * 收银台是模拟流程，不接任何第三方支付。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import CaptchaField, { EMPTY_CAPTCHA, type CaptchaPayload } from './CaptchaField';
import type { BirthInfo } from '@/lib/ziwei/types';
import { HOUR_NAMES } from '@/lib/dataset/meta';
import { entitlementActive, formatWhen, type VaultEntitlement } from '@/lib/vault/types';
import { useVault } from './VaultProvider';
import { useModalA11y } from '@/lib/client/use-modal-a11y';

interface PublicUser {
  id: string;
  username: string;
  member: boolean;
  memberActive?: boolean;
  plan?: string;
  memberExpireAt?: string | null;
  createdAt: string;
}
interface HistoryItem {
  id: string; name: string; label: string; birth: BirthInfo; key: string; createdAt: string;
  note?: string; tags?: string[]; favorite?: boolean;
}
interface Plan {
  key: string; title: string; priceLabel: string; priceCents: number;
  days: number | null; badge?: string; perks: string[];
}
interface Order {
  id: string; plan: string; title: string; amountCents: number;
  status: 'pending' | 'paid' | 'cancelled'; createdAt: string; paidAt?: string;
}

type Tab = 'account' | 'member' | 'history';
const TAG_PRESETS = ['自己', '家人', '朋友', '客户', '案例'];

interface Props {
  open: boolean;
  onClose: () => void;
  onRestore: (birth: BirthInfo) => void;
  onUserChange?: (user: PublicUser | null) => void;
  initialTab?: Tab;
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '10px 12px', borderRadius: 8, fontSize: 13,
  border: '1px solid var(--bdr-med)', background: 'var(--bg-1)',
  color: 'var(--tx-0)', outline: 'none', boxSizing: 'border-box',
};
const ghostBtn: React.CSSProperties = {
  fontSize: 11.5, padding: '5px 10px', borderRadius: 6, cursor: 'pointer',
  border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-3)',
};

export default function AccountModal({ open, onClose, onRestore, onUserChange, initialTab }: Props) {
  const { vault, update, afterLogout } = useVault();
  useModalA11y(open, onClose);
  const entRef = useRef(vault.entitlement);
  entRef.current = vault.entitlement;

  /** 本地权益变更后写进 Vault，随云同步带到其他设备；内容相同则不触发写入 */
  const syncEntitlement = useCallback((e: VaultEntitlement | null | undefined) => {
    if (!e) return;
    update(v => {
      const cur = v.entitlement;
      if (cur && cur.active === e.active && cur.plan === e.plan && cur.expireAt === e.expireAt) return v;
      return { ...v, entitlement: e };
    });
  }, [update]);

  const [tab, setTab] = useState<Tab>(initialTab || 'account');
  const [user, setUser] = useState<PublicUser | null>(null);
  /** 云账号登录时显示邮箱与来源；此时 user 是服务端懒绑定的影子身份 */
  const [cloudAccount, setCloudAccount] = useState<{ email: string; name: string | null } | null>(null);
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [usage, setUsage] = useState<Record<string, number>>({});
  const [quotas, setQuotas] = useState<Record<string, { free: number; member: number; label: string }>>({});
  const [historyCount, setHistoryCount] = useState(0);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaPayload>(EMPTY_CAPTCHA);
  const [capReset, setCapReset] = useState(0);
  const [search, setSearch] = useState('');
  const [onlyFavorite, setOnlyFavorite] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const load = useCallback(async () => {
    try {
      const [a, h, o] = await Promise.all([
        fetch('/api/auth').then(r => r.json()),
        fetch('/api/history').then(r => r.json()),
        fetch('/api/orders').then(r => r.json()),
      ]);
      // 云同步来的权益优先于本地账户表，让会员中心与服务端门禁显示一致
      const ent = entRef.current;
      const raw = a.user || null;
      const normalized = raw && ent ? {
        ...raw,
        member: entitlementActive(ent),
        memberActive: entitlementActive(ent),
        plan: ent.plan || undefined,
        memberExpireAt: ent.expireAt,
      } : raw;
      setUser(normalized);
      setCloudAccount(a.cloudAccount || null);
      // 云账号的影子身份只用于本弹窗展示，不能冒充「另登录了一个本机账号」
      // 污染顶部账号菜单的状态，所以此时不对父组件上报本机用户。
      onUserChange?.(a.accountType === 'cloud' ? null : normalized);
      syncEntitlement(a.entitlement);
      setItems(h.items || []);
      setUsage(a.usage || {});
      setQuotas(a.quotas || {});
      setHistoryCount(a.historyCount ?? 0);
      setPlans(o.plans || []);
      setOrders(o.orders || []);
    } catch {
      setError('无法连接本地服务');
    }
  }, [onUserChange, syncEntitlement]);

  useEffect(() => {
    if (!open) return;
    setError('');
    setNotice('');
    if (initialTab) setTab(initialTab);
    void load();
  }, [open, initialTab, load]);

  const post = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await fetch('/api/auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action, username, password,
          captchaId: captcha.captchaId, captchaAnswer: captcha.captchaAnswer,
          ...extra,
        }),
      });
      const j = await r.json();
      if (!r.ok) { setError(j.error || '操作失败'); return; }
      setUser(j.user || null);
      onUserChange?.(j.user || null);
      if (action === 'logout') {
        // /api/auth 会一并销毁云会话；这里同步清掉前端的云账号状态，
        // 否则顶部菜单还停留在「已登录」，刷新后才发现退出。
        setCloudAccount(null);
        afterLogout();
      }
      setNotice(j.note || (action === 'register' ? '注册成功，已自动登录'
        : action === 'login' ? '登录成功' : action === 'logout' ? '已退出登录' : '操作成功'));
      syncEntitlement(j.entitlement);
      setPassword('');
      await load();
    } catch {
      setError('请求失败，请稍后再试');
    } finally {
      // 无论成功失败都换一张：服务端的一次性验证码已经被消费
      setCaptcha(EMPTY_CAPTCHA); setCapReset(n => n + 1);
      setBusy(false);
    }
  };

  const orderAction = async (action: 'create' | 'pay' | 'cancel', extra: { plan?: string; orderId?: string } = {}) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await fetch('/api/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const j = await r.json();
      if (!r.ok) { setError(j.error || '操作失败'); return; }
      setNotice(j.hint || (action === 'pay' ? '模拟支付成功，会员权益已生效'
        : action === 'cancel' ? '订单已取消' : '订单已创建'));
      syncEntitlement(j.entitlement);
      await load();
    } catch {
      setError('请求失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const patchItem = async (id: string, patch: Record<string, unknown>) => {
    await fetch('/api/history', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...patch }),
    }).catch(() => {});
    await load();
  };

  const remove = async (id?: string) => {
    const ok = window.confirm(
      id
        ? '确定删除这条命盘档案？此操作不可撤销。'
        : '确定清空全部命盘档案？此操作不可撤销，建议先导出备份。',
    );
    if (!ok) return;
    const url = id ? `/api/history?id=${encodeURIComponent(id)}` : '/api/history?all=1';
    await fetch(url, { method: 'DELETE' });
    await load();
  };

  const filtered = useMemo(() => items.filter(it => {
    if (onlyFavorite && !it.favorite) return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return [it.name, it.label, it.note || '', ...(it.tags || [])].join(' ').toLowerCase().includes(q);
  }), [items, search, onlyFavorite]);

  if (!open) return null;

  // 服务端门禁以 Vault 权益为准，界面保持一致；未同步过时回退本地账户
  const effectiveMember = vault.entitlement
    ? entitlementActive(vault.entitlement)
    : !!user?.memberActive;

  const tabs: [Tab, string][] = [
    ['account', '账户'],
    ['member', effectiveMember ? '✦ 会员中心' : '会员中心'],
    ['history', `命盘档案${historyCount ? ` (${historyCount})` : ''}`],
  ];

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 110, display: 'flex',
      alignItems: 'center', justifyContent: 'center', padding: 16,
      background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(3px)',
    }}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="账户与会员中心" style={{
        width: 'min(540px, 100%)', maxHeight: '88vh', display: 'flex', flexDirection: 'column',
        background: 'var(--bg-card)', border: '1px solid var(--bdr-med)',
        borderRadius: 14, boxShadow: '0 24px 60px rgba(0,0,0,0.35)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px 10px' }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--tx-0)' }}>✦ 我的命盘</div>
          <button type="button" onClick={onClose} style={{
            border: 'none', background: 'transparent', color: 'var(--tx-2)',
            fontSize: 20, cursor: 'pointer', lineHeight: 1,
          }}>×</button>
        </div>

        <div style={{ display: 'flex', gap: 4, padding: 4, borderRadius: 9, background: 'var(--bg-1)', margin: '0 20px 12px' }}>
          {tabs.map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)} style={{
              flex: 1, padding: '7px 4px', border: 'none', borderRadius: 6, cursor: 'pointer',
              fontSize: 12, background: tab === k ? 'var(--bg-card)' : 'transparent',
              color: tab === k ? 'var(--tx-0)' : 'var(--tx-3)', fontWeight: tab === k ? 600 : 400,
              whiteSpace: 'nowrap',
            }}>{label}</button>
          ))}
        </div>

        <div className="chat-scroll" style={{ overflowY: 'auto', padding: '0 20px 20px', flex: 1, minHeight: 0 }}>
          {error && <div style={{ fontSize: 12, color: '#c0392b', marginBottom: 10 }}>⚠ {error}</div>}
          {notice && <div style={{ fontSize: 12, color: 'var(--ac)', marginBottom: 10 }}>✓ {notice}</div>}

          {/* ── 账户 ── */}
          {tab === 'account' && (user ? (
            <div>
              <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-1)', border: '1px solid var(--bdr)', marginBottom: 14 }}>
                <div style={{ fontSize: 14, color: 'var(--tx-0)', fontWeight: 600 }}>
                  {user.username}
                  {cloudAccount && (
                    <span style={{
                      marginLeft: 8, fontSize: 10, padding: '2px 8px', borderRadius: 999,
                      border: '1px solid var(--ac-bdr)', color: 'var(--ac)',
                    }}>☁ 云同步账号</span>
                  )}
                  <span style={{
                    marginLeft: 8, fontSize: 10, padding: '2px 8px', borderRadius: 999,
                    border: `1px solid ${user.memberActive ? 'var(--ac-bdr)' : 'var(--bdr-med)'}`,
                    color: user.memberActive ? 'var(--ac)' : 'var(--tx-3)',
                  }}>{user.memberActive ? '会员' : '免费用户'}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--tx-3)', marginTop: 8, lineHeight: 1.8 }}>
                  注册于 {formatWhen(user.createdAt, 'date')} · 命盘档案 {historyCount} 张
                  {cloudAccount && <> · {cloudAccount.email}</>}
                  {user.memberActive && (
                    <> · 权益至 {user.memberExpireAt ? formatWhen(user.memberExpireAt, 'date') : '永久'}</>
                  )}
                </div>
              </div>

              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 8 }}>今日用量</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8, marginBottom: 14 }}>
                {(['interpret', 'heming', 'fortune', 'duanyu'] as const).map(k => {
                  const q = quotas[k];
                  if (!q) return null;
                  const limit = user.memberActive ? q.member : q.free;
                  const used = usage[k] || 0;
                  return (
                    <div key={k} style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--bg-1)', border: '1px solid var(--bdr)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--tx-2)' }}>
                        <span>{q.label}</span><span>{used}/{limit}</span>
                      </div>
                      <div style={{ height: 3, borderRadius: 2, background: 'var(--bdr)', marginTop: 6 }}>
                        <div style={{ height: '100%', width: `${Math.min(100, (used / limit) * 100)}%`, background: 'var(--ac)', borderRadius: 2 }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {!user.memberActive && (
                <button type="button" disabled={busy} onClick={() => setTab('member')} style={{
                  width: '100%', padding: '10px', borderRadius: 8, cursor: 'pointer',
                  border: '1px solid var(--ac-bdr)', background: 'transparent',
                  color: 'var(--ac)', fontSize: 12.5, marginBottom: 8,
                }}>✦ 查看会员套餐 / 解锁 13 维全文</button>
              )}
              <button type="button" disabled={busy} onClick={() => post(user.memberActive ? 'downgrade' : 'upgrade')} style={{
                width: '100%', padding: '9px', borderRadius: 8, cursor: 'pointer',
                border: '1px solid var(--bdr-med)', background: 'transparent',
                color: 'var(--tx-2)', fontSize: 12, marginBottom: 8,
              }}>
                {user.memberActive ? '取消体验权益' : '领取 30 天体验权益（免下单）'}
              </button>
              <div style={{ fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.7, marginBottom: 12 }}>
                所有套餐与支付均为本地模拟，不产生真实扣费、订单或发票。
              </div>
              <button type="button" disabled={busy} onClick={() => post('logout')} style={{
                width: '100%', padding: '10px', borderRadius: 8, cursor: 'pointer',
                border: '1px solid var(--bdr-med)', background: 'transparent',
                color: 'var(--tx-2)', fontSize: 12.5,
              }}>{cloudAccount ? '退出登录（含云同步）' : '退出登录'}</button>
            </div>
          ) : (
            <div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                {(['login', 'register'] as const).map(m => (
                  <button key={m} type="button" onClick={() => {
                    setMode(m); setError(''); setCaptcha(EMPTY_CAPTCHA); setCapReset(n => n + 1);
                  }} style={{
                    flex: 1, padding: '8px', borderRadius: 8, cursor: 'pointer', fontSize: 12.5,
                    border: `1px solid ${mode === m ? 'var(--ac)' : 'var(--bdr-med)'}`,
                    background: mode === m ? 'var(--ac)' : 'transparent',
                    color: mode === m ? '#fff' : 'var(--tx-2)',
                  }}>{m === 'login' ? '登录' : '注册'}</button>
                ))}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input value={username} onChange={e => setUsername(e.target.value)}
                  placeholder="用户名（2–20 个中英文字符）" style={inputStyle} />
                <input value={password} onChange={e => setPassword(e.target.value)}
                  type="password" placeholder="密码（8–64 位，含字母和数字）" style={inputStyle}
                  onKeyDown={e => { if (e.key === 'Enter' && !busy) void post(mode); }} />
                <CaptchaField scene={`local:${mode}`} value={captcha} onChange={setCaptcha} resetSignal={capReset} />
                <button type="button"
                  disabled={busy || !username || !password || captcha.captchaAnswer.length !== 4}
                  onClick={() => post(mode)} style={{
                    padding: '11px', borderRadius: 8, border: 'none', cursor: 'pointer',
                    background: 'var(--ac)', color: '#fff', fontSize: 13,
                    opacity: busy || !username || !password || captcha.captchaAnswer.length !== 4 ? 0.6 : 1,
                  }}>{busy ? '处理中…' : mode === 'login' ? '登录' : '注册并登录'}</button>
              </div>
              <div style={{ fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.8, marginTop: 14 }}>
                未登录时命盘保存在匿名访客编号下；注册或登录后会自动合并。密码以 scrypt 加盐哈希存于本机 MySQL，不上传第三方。
                图形验证码用完即作废，连续输错会临时锁定账号与来源 IP。免费用户每日可看 3 维断语全文 + 10 维试读、AI 解读 5 次。
              </div>
            </div>
          ))}

          {/* ── 会员中心 ── */}
          {tab === 'member' && (
            <div>
              {!user ? (
                <div style={{ padding: '28px 10px', textAlign: 'center', fontSize: 12.5, color: 'var(--tx-3)', lineHeight: 1.9 }}>
                  登录后即可查看套餐与订单。
                  <div style={{ marginTop: 14 }}>
                    <button type="button" onClick={() => setTab('account')} style={{
                      padding: '8px 16px', borderRadius: 8, border: '1px solid var(--ac-bdr)',
                      background: 'transparent', color: 'var(--ac)', fontSize: 12.5, cursor: 'pointer',
                    }}>去登录 / 注册</button>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{
                    padding: 12, borderRadius: 10, marginBottom: 14,
                    background: user.memberActive ? 'var(--bg-1)' : 'transparent',
                    border: `1px solid ${user.memberActive ? 'var(--ac-bdr)' : 'var(--bdr)'}`,
                  }}>
                    <div style={{ fontSize: 12.5, color: 'var(--tx-0)', fontWeight: 600 }}>
                      当前权益：{user.memberActive
                        ? `${plans.find(p => p.key === user.plan)?.title || '会员'} · ${user.memberExpireAt ? `至 ${formatWhen(user.memberExpireAt, 'date')}` : '永久有效'}`
                        : '免费用户'}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--tx-3)', marginTop: 6, lineHeight: 1.7 }}>
                      {user.memberActive
                        ? '13 维断语全文、完整报告导出与会员额度已解锁。'
                        : '免费：3 维断语全文 + 10 维试读、AI 解读 5 次/日、流年 2 次/日。'}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10, marginBottom: 16 }}>
                    {plans.map(p => (
                      <div key={p.key} style={{
                        padding: 12, borderRadius: 10, background: 'var(--bg-1)',
                        border: `1px solid ${p.badge ? 'var(--ac-bdr)' : 'var(--bdr)'}`,
                        display: 'flex', flexDirection: 'column',
                      }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--tx-0)' }}>
                          {p.title}
                          {p.badge && <span style={{ marginLeft: 6, fontSize: 9.5, color: 'var(--ac)' }}>{p.badge}</span>}
                        </div>
                        <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--ac)', margin: '6px 0 2px' }}>{p.priceLabel}</div>
                        <div style={{ fontSize: 10.5, color: 'var(--tx-3)', marginBottom: 8 }}>
                          {p.days ? `${p.days} 天` : '长期有效'} · 模拟支付
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--tx-3)', lineHeight: 1.7, flex: 1 }}>
                          {p.perks.map(x => <div key={x}>· {x}</div>)}
                        </div>
                        <button type="button" disabled={busy} onClick={() => orderAction('create', { plan: p.key })} style={{
                          marginTop: 10, padding: '7px', borderRadius: 7, cursor: 'pointer',
                          border: `1px solid ${p.badge ? 'var(--ac)' : 'var(--bdr-med)'}`,
                          background: p.badge ? 'var(--ac)' : 'transparent',
                          color: p.badge ? '#fff' : 'var(--tx-2)', fontSize: 11.5,
                        }}>选择套餐</button>
                      </div>
                    ))}
                  </div>

                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 8 }}>我的订单</div>
                  {orders.length === 0 ? (
                    <div style={{ fontSize: 11.5, color: 'var(--tx-3)', padding: '10px 0' }}>暂无订单，选择上方套餐后点「模拟支付」即可开通。</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {orders.map(o => (
                        <div key={o.id} style={{
                          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
                          padding: '9px 11px', borderRadius: 9, border: '1px solid var(--bdr)', background: 'var(--bg-1)',
                        }}>
                          <div style={{ flex: 1, minWidth: 130 }}>
                            <div style={{ fontSize: 12, color: 'var(--tx-0)', fontWeight: 600 }}>
                              {o.title} · ¥{(o.amountCents / 100).toFixed(0)}
                            </div>
                            <div style={{ fontSize: 10.5, color: 'var(--tx-3)', marginTop: 3 }}>
                              {o.id} · {formatWhen(o.createdAt)}
                            </div>
                          </div>
                          <span style={{
                            fontSize: 10, padding: '2px 7px', borderRadius: 999, whiteSpace: 'nowrap',
                            color: o.status === 'paid' ? 'var(--ac)' : 'var(--tx-3)',
                            border: '1px solid var(--bdr-med)',
                          }}>{o.status === 'paid' ? '已支付' : o.status === 'pending' ? '待支付' : '已取消'}</span>
                          {o.status === 'pending' && (
                            <>
                              <button type="button" disabled={busy} onClick={() => orderAction('pay', { orderId: o.id })} style={{
                                fontSize: 11, padding: '5px 9px', borderRadius: 6, cursor: 'pointer',
                                border: '1px solid var(--ac-bdr)', background: 'transparent', color: 'var(--ac)',
                              }}>模拟支付</button>
                              <button type="button" disabled={busy} onClick={() => orderAction('cancel', { orderId: o.id })} style={ghostBtn}>取消</button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ fontSize: 10.5, color: 'var(--tx-3)', lineHeight: 1.8, marginTop: 12 }}>
                    ⚠ 演示收银台：金额仅作展示，点击「模拟支付」不会调用微信/支付宝，也不会产生真实扣费或发票。
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── 命盘档案 ── */}
          {tab === 'history' && (
            <div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <input value={search} onChange={e => setSearch(e.target.value)}
                  placeholder="搜索姓名 / 日期 / 备注 / 标签" style={{ ...inputStyle, padding: '8px 10px', fontSize: 12 }} />
                <button type="button" onClick={() => setOnlyFavorite(v => !v)} style={{
                  ...ghostBtn, whiteSpace: 'nowrap',
                  color: onlyFavorite ? 'var(--ac)' : 'var(--tx-3)',
                  borderColor: onlyFavorite ? 'var(--ac-bdr)' : 'var(--bdr-med)',
                }}>★ 收藏</button>
              </div>
              {filtered.length === 0 ? (
                <div style={{ padding: '26px 10px', textAlign: 'center', fontSize: 12.5, color: 'var(--tx-3)', lineHeight: 1.8 }}>
                  {items.length === 0
                    ? <>还没有保存的命盘。<br />在排盘页起盘后会自动记录到这里。</>
                    : '没有符合条件的档案。'}
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {filtered.map(it => (
                      <div key={it.id} style={{
                        padding: '10px 12px', borderRadius: 9,
                        border: '1px solid var(--bdr)', background: 'var(--bg-1)',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, color: 'var(--tx-0)', fontWeight: 600 }}>
                              {it.favorite ? '★ ' : ''}{it.name}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--tx-3)', marginTop: 3 }}>
                              {it.birth.year}-{String(it.birth.month).padStart(2, '0')}-{String(it.birth.day).padStart(2, '0')}
                              {' · '}{HOUR_NAMES[it.birth.hour] || it.birth.hour}时
                              {' · '}{it.birth.gender === 'male' ? '男' : '女'}
                            </div>
                          </div>
                          <button type="button" onClick={() => void patchItem(it.id, { favorite: !it.favorite })}
                            title="收藏" style={{ ...ghostBtn, color: it.favorite ? 'var(--ac)' : 'var(--tx-3)' }}>★</button>
                          <button type="button" onClick={() => { onRestore(it.birth); onClose(); }} style={{
                            fontSize: 11.5, padding: '5px 10px', borderRadius: 6, cursor: 'pointer',
                            border: '1px solid var(--ac-bdr)', background: 'transparent', color: 'var(--ac)',
                          }}>恢复</button>
                          <button type="button" onClick={() => void remove(it.id)} style={ghostBtn}>删除</button>
                        </div>

                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 9 }}>
                          {TAG_PRESETS.map(t => {
                            const on = (it.tags || []).includes(t);
                            return (
                              <button key={t} type="button" onClick={() => void patchItem(it.id, {
                                tags: on ? (it.tags || []).filter(x => x !== t) : [...(it.tags || []), t],
                              })} style={{
                                fontSize: 10.5, padding: '2px 8px', borderRadius: 999, cursor: 'pointer',
                                border: `1px solid ${on ? 'var(--ac-bdr)' : 'var(--bdr-med)'}`,
                                background: on ? 'transparent' : 'var(--bg-card)',
                                color: on ? 'var(--ac)' : 'var(--tx-3)',
                              }}>{on ? '✓ ' : '+ '}{t}</button>
                            );
                          })}
                        </div>

                        {editing === it.id ? (
                          <div style={{ display: 'flex', gap: 6, marginTop: 9 }}>
                            <input autoFocus value={noteDraft} onChange={e => setNoteDraft(e.target.value)}
                              placeholder="写点备注（最多 500 字）" style={{ ...inputStyle, padding: '6px 9px', fontSize: 11.5 }} />
                            <button type="button" onClick={() => { void patchItem(it.id, { note: noteDraft }); setEditing(null); }} style={{
                              fontSize: 11.5, padding: '5px 10px', borderRadius: 6, cursor: 'pointer',
                              border: '1px solid var(--ac-bdr)', background: 'transparent', color: 'var(--ac)',
                            }}>保存</button>
                          </div>
                        ) : (
                          <button type="button" onClick={() => { setEditing(it.id); setNoteDraft(it.note || ''); }}
                            style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'transparent', padding: 0,
                              fontSize: 11.5, color: it.note ? 'var(--tx-2)' : 'var(--tx-3)', marginTop: 9, cursor: 'pointer', lineHeight: 1.7 }}>
                            ✎ {it.note || '点击添加备注…'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <button type="button" onClick={() => void remove()} style={{
                    width: '100%', marginTop: 12, padding: '8px', borderRadius: 8,
                    border: '1px solid var(--bdr-med)', background: 'transparent',
                    color: 'var(--tx-3)', fontSize: 12, cursor: 'pointer',
                  }}>清空全部档案</button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
