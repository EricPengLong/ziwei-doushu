'use client';

/**
 * 云同步 / 跨设备面板。
 *
 * 账号是本站自托管的 MySQL 账号：邮箱 + 密码 + 一次性图形验证码；
 * 邮件服务可用时（标准 SMTP 或服务器自托管直投）注册与找回密码还必须填 6 位邮箱验证码。
 * 登录后自动把本机存量档案与数据库里的云端档案幂等合并。
 */
import { useEffect, useState } from 'react';
import { useVault } from './VaultProvider';
import CaptchaField, { EMPTY_CAPTCHA, type CaptchaPayload } from './CaptchaField';
import {
  cloudAuth, cloudSignOut, cloudStorage, sendEmailCode,
  cloudResetPassword, authSecurity, type CloudStorageStatus,
} from '@/lib/cloud/sync';
import { formatWhen } from '@/lib/vault/types';
import { useModalA11y } from '@/lib/client/use-modal-a11y';

export type Mode = 'login' | 'register' | 'reset';
interface Props {
  open: boolean;
  onClose: () => void;
  /** 打开时停留的标签页；不传则默认「登录已有账号」 */
  initialMode?: Mode;
  /** 传入时，在未登录表单底部提供「改用本机账号」的次级入口 */
  onSwitchToLocal?: () => void;
}

const btn: React.CSSProperties = {
  padding: '9px 16px', borderRadius: 9, fontSize: 13, cursor: 'pointer',
  border: '1px solid var(--bdr-med)', background: 'var(--bg-card)', color: 'var(--tx-1)',
};
const input: React.CSSProperties = {
  width: '100%', padding: '10px 12px', borderRadius: 9, fontSize: 13,
  border: '1px solid var(--bdr-med)', background: 'var(--bg-1)',
  color: 'var(--tx-0)', outline: 'none', boxSizing: 'border-box',
};
const tiny: React.CSSProperties = { fontSize: 11.5, color: 'var(--tx-3)', lineHeight: 1.7 };

export default function CloudSyncModal({ open, onClose, initialMode, onSwitchToLocal }: Props) {
  const {
    vault, cloudUser, syncState, syncError, lastSyncAt, pending,
    syncNow, retrySync, afterLogin, afterLogout,
  } = useVault();
  useModalA11y(open, onClose);
  const [mode, setMode] = useState<Mode>(initialMode || 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaPayload>(EMPTY_CAPTCHA);
  const [codeCaptcha, setCodeCaptcha] = useState<CaptchaPayload>(EMPTY_CAPTCHA);
  const [capReset, setCapReset] = useState(0);
  const [codeCapReset, setCodeCapReset] = useState(0);
  const [showCodeCaptcha, setShowCodeCaptcha] = useState(false);
  const [sending, setSending] = useState(false);
  const [mailFailed, setMailFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [storage, setStorage] = useState<CloudStorageStatus | null>(null);
  const [security, setSecurity] = useState<Awaited<ReturnType<typeof authSecurity>> | null>(null);
  // 发码成功后的重发倒计时：按标签页分别记录，切换注册 / 找回密码互不影响
  const [cooldowns, setCooldowns] = useState<Partial<Record<Mode, number>>>({});
  const [, setTick] = useState(0);
  const hasActiveCooldown = Object.values(cooldowns).some(u => (u || 0) > Date.now());
  useEffect(() => {
    if (!open || !hasActiveCooldown) return;
    const id = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(id);
  }, [open, hasActiveCooldown]);

  useEffect(() => {
    if (!open) return;
    // 每次打开都按入口指定的标签页重置，避免上次停留的「忘记密码」影响这次注册
    setMode(initialMode || 'login');
    setError(''); setMsg(''); setEmailCode(''); setMailFailed(false);
    setCaptcha(EMPTY_CAPTCHA); setCodeCaptcha(EMPTY_CAPTCHA);
    setShowCodeCaptcha(false);
    setCapReset(n => n + 1); setCodeCapReset(n => n + 1);
    void cloudStorage().then(s => setStorage(s));
    void authSecurity().then(s => setSecurity(s)).catch(() => {});
  }, [open, initialMode]);

  if (!open) return null;

  // 倒计时只约束当前标签页；切换标签页时各自独立计时
  const remain = Math.max(0, Math.ceil(((cooldowns[mode] || 0) - Date.now()) / 1000));
  const remainLabel = `${Math.floor(remain / 60)}:${String(remain % 60).padStart(2, '0')}`;
  const mainScene = `cloud:${mode}`;
  const codeScene = `code:${mode === 'register' ? 'register' : 'reset'}`;
  // 邮件确实没发出去时，注册临时退回图形验证码兜底；找回密码绝不降级。
  const needEmailCode = !!security?.emailCodeRequired && !(mode === 'register' && mailFailed);
  const demoMode = security?.emailCodeMode === 'demo';

  const switchMode = (m: Mode) => {
    setMode(m); setError(''); setMsg(''); setEmailCode(''); setMailFailed(false);
    setCaptcha(EMPTY_CAPTCHA); setCodeCaptcha(EMPTY_CAPTCHA);
    setShowCodeCaptcha(false);
    setCapReset(n => n + 1); setCodeCapReset(n => n + 1);
  };

  const sendCode = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('请先填写正确的邮箱地址'); return; }
    if (!codeCaptcha.captchaId || codeCaptcha.captchaAnswer.length !== 4) {
      setError('请先填写右侧图形验证码'); return;
    }
    setSending(true); setError('');
    try {
      const r = await sendEmailCode({
        email: email.trim(), purpose: mode === 'register' ? 'register' : 'reset',
        captchaId: codeCaptcha.captchaId, captchaAnswer: codeCaptcha.captchaAnswer,
      });
      setShowCodeCaptcha(false);
      setMailFailed(!!r.deliveryError);
      // 邮件确实发出（或演示模式下已签发）才启动 3 分钟倒计时；投递失败允许立即重试
      if (!r.deliveryError) {
        setCooldowns(prev => ({ ...prev, [mode]: Date.now() + 180_000 }));
      }
      setMsg(r.mode === 'smtp'
        ? '验证码已发出，3 分钟内请勿重复获取，且只以最新一封为准。若没看到，请检查垃圾箱 / 广告邮件，并把发件人加入白名单。'
        : r.deliveryError
          ? `邮件暂时未能送达：${r.deliveryError}。注册可直接用下方图形验证码完成；找回密码请稍后重试。`
          : '演示模式：邮件服务已关闭，验证码未真实发送；本站可直接用下方图形验证码完成注册');
    } catch (err) {
      const m = (err as Error)?.message || '验证码发送失败';
      // 冷却提示容易被误读成「发送失败」：上一封其实已经发出，只是 3 分钟内不能重发
      setError(/发送太频繁|3 分钟|60 秒/.test(m)
        ? '上一封验证码已经发出，请先查收收件箱和垃圾箱；3 分钟后可再次发送。'
        : m);
    }
    finally {
      setSending(false);
      setCodeCaptcha(EMPTY_CAPTCHA); setCodeCapReset(n => n + 1);
    }
  };

  const submit = async () => {
    const e = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { setError('请输入正确的邮箱地址'); return; }
    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      setError('密码须为 8–64 位，且同时包含字母和数字'); return;
    }
    if (!captcha.captchaId || captcha.captchaAnswer.length !== 4) {
      setError('请填写图形验证码'); return;
    }
    if (mode !== 'login' && needEmailCode && !/^\d{6}$/.test(emailCode)) {
      setError('请填写 6 位邮箱验证码'); return;
    }
    setBusy(true); setError(''); setMsg('');
    try {
      if (mode === 'reset') {
        const note = await cloudResetPassword({
          email: e, password, emailCode,
          captchaId: captcha.captchaId, captchaAnswer: captcha.captchaAnswer,
        });
        setPassword(''); setEmailCode('');
        switchMode('login');
        setMsg(note);
      } else {
        await cloudAuth({
          action: mode, email: e, password,
          name: mode === 'register' ? name.trim() : undefined,
          emailCode: mode === 'register' && emailCode ? emailCode : undefined,
          captchaId: captcha.captchaId, captchaAnswer: captcha.captchaAnswer,
        });
        await afterLogin();
        setMsg(mode === 'register'
          ? '账号已创建，本机档案正在与数据库合并'
          : '已登录，本机档案正在与云端合并');
        setPassword(''); setEmailCode('');
      }
    } catch (err) { setError((err as Error)?.message || '登录失败'); }
    finally {
      setBusy(false);
      setCaptcha(EMPTY_CAPTCHA); setCapReset(n => n + 1);
    }
  };

  const logout = async () => {
    setBusy(true);
    try {
      await cloudSignOut();
      afterLogout();
      setMsg('已退出云同步账号，本机数据仍保留');
      setError('');
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };

  const stateLabel = syncState === 'syncing' ? '同步中…'
    : syncState === 'error' ? (pending ? '有变更待同步' : '同步异常')
      : syncState === 'ok' ? (pending ? '有变更待同步' : '已同步')
        : '未启用云同步';

  const stateColor = syncState === 'ok' ? '#3d9a6c'
    : syncState === 'error' ? '#c25b4e'
      : syncState === 'syncing' ? 'var(--ac)' : 'var(--tx-3)';

  return (
    <div
      className="fixed inset-0 z-[115] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,.62)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="cloud-modal-card"
        role="dialog" aria-modal="true" aria-label="云同步与跨设备登录"
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%', maxWidth: 470, maxHeight: '88vh', overflowY: 'auto',
          borderRadius: 16, padding: 24, background: 'var(--bg-card)',
          border: '1px solid var(--bdr-heavy)', boxShadow: '0 24px 60px rgba(0,0,0,.35)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <h2 style={{ fontSize: 18, fontWeight: 700, color: 'var(--tx-0)' }}>☁ 云同步 · 跨设备</h2>
          <button type="button" onClick={onClose} style={{ ...btn, padding: '4px 10px' }}>✕</button>
        </div>
        <p style={{ fontSize: 12.5, color: 'var(--tx-3)', lineHeight: 1.8, marginBottom: 16 }}>
          用同一个账号在手机、平板、另一台电脑打开本站，命盘档案、AI 对话、流年简报、签到记录和分享链接都会自动合并。
          未登录时数据也会保存在数据库中，刷新或重启容器都不会丢。
        </p>

        <div style={{
          fontSize: 11.5, lineHeight: 1.75, color: 'var(--tx-2)', marginBottom: 16,
          padding: '10px 12px', borderRadius: 9,
          background: 'var(--bg-1)', border: '1px solid var(--bdr)',
        }}>
          {storage ? (storage.ok ? (
            <>数据库 <strong>zhiwei</strong> · <span style={{ color: '#3d9a6c' }}>已连接</span></>
          ) : (
            <>数据库 <strong>zhiwei</strong> · <span style={{ color: '#c25b4e' }}>未连接</span>：{storage.error}</>
          )) : '正在读取数据库状态…'}
          <br />账号与云同步数据都存在这台机器的 MySQL 里，不经过第三方云服务，任何访问地址都能登录。
        </div>

        <div style={{
          display: 'flex', flexWrap: 'wrap', gap: 10, padding: '12px 14px', borderRadius: 10,
          background: 'var(--bg-1)', border: '1px solid var(--bdr)', marginBottom: 20,
        }}>
          <span style={{ fontSize: 12.5, color: stateColor, fontWeight: 600 }}>● {stateLabel}</span>
          <span style={{ fontSize: 12, color: 'var(--tx-3)' }}>
            本机 {Object.keys(vault.charts).length} 张盘 · {vault.events.length} 条足迹 · {vault.points} 积分
          </span>
          {lastSyncAt && (
            <span style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>
              最近同步 {formatWhen(lastSyncAt, 'time')}
            </span>
          )}
        </div>

        {cloudUser ? (
          <>
            <div style={{ fontSize: 14, color: 'var(--tx-0)', marginBottom: 12 }}>
              已登录：<strong>{cloudUser.email}</strong>
              {cloudUser.name && <span style={{ color: 'var(--tx-3)', fontSize: 12 }}>（{cloudUser.name}）</span>}
            </div>
            {syncError && <div style={{ fontSize: 12, color: '#c25b4e', marginBottom: 10 }}>{syncError}</div>}
            {pending && (
              <div style={{
                fontSize: 12, color: 'var(--tx-2)', lineHeight: 1.7, marginBottom: 10,
                padding: '9px 12px', borderRadius: 9,
                background: 'var(--bg-1)', border: '1px solid var(--bdr)',
              }}>
                本机有变更还没推到云端。数据已安全保存在本机，恢复网络后点「重试同步」即可补推；期间不登录云账号也能正常使用。
              </div>
            )}
            {msg && <div style={{ fontSize: 12, color: '#3d9a6c', marginBottom: 10 }}>{msg}</div>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" style={btn} disabled={busy} onClick={() => { void syncNow(); }}>
                ⟳ 立即双向同步
              </button>
              {(syncState === 'error' || pending) && (
                <button type="button" style={{ ...btn, borderColor: 'var(--ac)', color: 'var(--ac)' }}
                  disabled={busy} onClick={() => { void retrySync(); }}>
                  重试同步
                </button>
              )}
              <button type="button" style={btn} disabled={busy} onClick={() => { void logout(); }}>
                退出云同步账号
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
              {([['login', '登录已有账号'], ['register', '注册新账号'], ['reset', '忘记密码']] as [Mode, string][]).map(([m, label]) => (
                <button
                  key={m} type="button"
                  onClick={() => switchMode(m)}
                  style={{
                    ...btn, padding: '6px 12px', fontSize: 12.5,
                    borderColor: mode === m ? 'var(--ac)' : 'var(--bdr-med)',
                    color: mode === m ? 'var(--ac)' : 'var(--tx-2)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <label htmlFor="zw-cloud-email" style={{ fontSize: 12, color: 'var(--tx-2)', display: 'block', marginBottom: 6 }}>邮箱</label>
            <input
              id="zw-cloud-email"
              type="email" value={email} onChange={e => { setEmail(e.target.value); setError(''); }}
              placeholder="you@example.com" style={input} autoComplete="email"
            />

            {mode === 'register' && (
              <>
                <label htmlFor="zw-cloud-name" style={{ fontSize: 12, color: 'var(--tx-2)', display: 'block', margin: '14px 0 6px' }}>
                  昵称（选填）
                </label>
                <input id="zw-cloud-name" value={name} onChange={e => setName(e.target.value)}
                  placeholder="展示在分享卡上" style={input} />
              </>
            )}

            {mode !== 'login' && (
              <>
                <label htmlFor="zw-cloud-emailcode" style={{ fontSize: 12, color: 'var(--tx-2)', display: 'block', margin: '14px 0 6px' }}>
                  邮箱验证码{needEmailCode ? '（必填）' : '（选填 · 邮件未送达或演示模式时可跳过）'}
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    id="zw-cloud-emailcode"
                    value={emailCode}
                    onChange={e => { setEmailCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
                    placeholder="6 位数字" inputMode="numeric" maxLength={6}
                    style={{ ...input, flex: 1, minWidth: 0, letterSpacing: 2, width: 'auto' }}
                  />
                  <button type="button" disabled={sending || remain > 0}
                    onClick={() => { setError(''); setShowCodeCaptcha(v => !v); setCodeCapReset(n => n + 1); }}
                    style={{ ...btn, padding: '8px 12px', whiteSpace: 'nowrap', fontSize: 12, opacity: remain > 0 ? 0.65 : 1 }}>
                    {sending ? '发送中…' : remain > 0 ? `已发送 · ${remainLabel}` : '获取验证码'}
                  </button>
                </div>
                {remain > 0 && (
                  <div style={{ ...tiny, marginTop: 6 }}>
                    验证码已发出，{remainLabel} 后可重新获取。此期间请勿重复发送，且只以最新一封邮件的验证码为准。
                  </div>
                )}
                {showCodeCaptcha && (
                  <div style={{ padding: '10px 12px', marginTop: 10, borderRadius: 9, background: 'var(--bg-1)', border: '1px solid var(--bdr)' }}>
                    <div style={{ fontSize: 11.5, color: 'var(--tx-2)', marginBottom: 4, lineHeight: 1.7 }}>
                      为防邮件轰炸，请先完成一次人机验证，再点下方「确认发送邮箱验证码」——只点「获取验证码」不会发出邮件。
                    </div>
                    <CaptchaField
                      scene={codeScene} value={codeCaptcha} onChange={setCodeCaptcha}
                      resetSignal={codeCapReset} label="发送前验证"
                    />
                    <button type="button" disabled={sending || remain > 0} onClick={() => { void sendCode(); }}
                      style={{ ...btn, marginTop: 10, borderColor: 'var(--ac)', color: 'var(--ac)', fontSize: 12, padding: '7px 14px' }}>
                      {remain > 0 ? `请等待 ${remainLabel}` : '确认发送邮箱验证码'}
                    </button>
                  </div>
                )}
              </>
            )}

            <label htmlFor="zw-cloud-password" style={{ fontSize: 12, color: 'var(--tx-2)', display: 'block', margin: '14px 0 6px' }}>
              {mode === 'reset' ? '新密码' : '密码'}（8–64 位，含字母和数字）
            </label>
            <input
              id="zw-cloud-password"
              type="password" value={password} onChange={e => { setPassword(e.target.value); setError(''); }}
              placeholder="请输入密码" style={input}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            />

            <CaptchaField scene={mainScene} value={captcha} onChange={setCaptcha} resetSignal={capReset} />

            {error && <div style={{ fontSize: 12, color: '#c25b4e', marginTop: 10 }}>{error}</div>}
            {msg && <div style={{ fontSize: 12, color: '#3d9a6c', marginTop: 10 }}>{msg}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
              <button type="button" style={{ ...btn, borderColor: 'var(--ac)', color: 'var(--ac)' }}
                disabled={busy || (mode === 'reset' && demoMode)} onClick={() => { void submit(); }}>
                {busy ? '处理中…' : mode === 'login' ? '登录并同步' : mode === 'register' ? '注册并同步' : '重置密码'}
              </button>
            </div>
            {mode === 'reset' && demoMode && (
              <div style={{ ...tiny, marginTop: 10, padding: '9px 11px', borderRadius: 8, background: 'var(--bg-1)', border: '1px solid var(--bdr)', color: '#c25b4e' }}>
                找回密码需要真实的邮箱验证码。当前邮件服务已关闭（MAIL_TRANSPORT=off），请联系站长开启自托管发信或配置 SMTP_* 后重新部署；开启后此功能与注册邮箱验证会自动启用。
              </div>
            )}
            <p style={{ ...tiny, marginTop: 16 }}>
              图形验证码由服务端签发、用完即作废（2 分钟过期）；密码用 scrypt 加盐只存数据库；
              会话是 httpOnly cookie，登录会轮换令牌。连续输错会临时锁定账号与来源 IP，所有尝试都会记入审计日志。
              {security?.emailCodeMode === 'demo' && ' 当前为演示模式：邮件服务已关闭，邮箱验证码不强制。'}
            </p>
            {onSwitchToLocal && (
              <div style={{ ...tiny, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--bdr)' }}>
                只想在这台设备用、不想收邮件？
                <button
                  type="button"
                  onClick={onSwitchToLocal}
                  style={{ ...btn, padding: '5px 10px', fontSize: 11.5, marginLeft: 8 }}
                >
                  改用本机账号（用户名 + 密码）
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
