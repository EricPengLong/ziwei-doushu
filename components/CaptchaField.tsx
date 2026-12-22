'use client';

/**
 * 通用图形验证码字段：服务端签发 SVG，答案只以哈希存 MySQL。
 *
 * 组件只把「挑战 id + 用户输入的答案」交给父表单，明文答案从不进入前端；
 * 每次提交失败后父组件递增 resetSignal 即可强制换一张（旧挑战服务端已作废）。
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';

export interface CaptchaPayload { captchaId: string; captchaAnswer: string }
export const EMPTY_CAPTCHA: CaptchaPayload = { captchaId: '', captchaAnswer: '' };

interface Props {
  scene: string;
  value: CaptchaPayload;
  onChange: (v: CaptchaPayload) => void;
  resetSignal?: number;
  label?: string;
}

export default function CaptchaField({ scene, value, onChange, resetSignal = 0, label = '图形验证码' }: Props) {
  const inputId = useId();
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const cb = useRef(onChange);
  cb.current = onChange;

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await fetch(`/api/auth/captcha?scene=${encodeURIComponent(scene)}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok || !j.id) { setError(j.error || '验证码获取失败'); setSvg(''); }
      else setSvg(String(j.svg || ''));
      cb.current({ captchaId: String(j.id || ''), captchaAnswer: '' });
    } catch {
      setError('验证码获取失败，请检查网络');
      cb.current({ captchaId: '', captchaAnswer: '' });
    } finally { setLoading(false); }
  }, [scene]);

  useEffect(() => { void load(); }, [load, resetSignal]);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '14px 0 6px' }}>
        <label htmlFor={inputId} style={{ fontSize: 12, color: 'var(--tx-2)' }}>{label}</label>
        <button
          type="button" onClick={() => { void load(); }}
          style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 11.5, color: 'var(--ac)', padding: 0 }}
        >
          ⟳ 换一张
        </button>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
        <input
          id={inputId}
          value={value.captchaAnswer}
          onChange={e => cb.current({ ...value, captchaAnswer: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })}
          placeholder="输入图中 4 位字符" maxLength={4} autoComplete="off"
          style={{
            flex: 1, minWidth: 0, padding: '10px 12px', borderRadius: 9, fontSize: 13,
            letterSpacing: 2, border: '1px solid var(--bdr-med)', background: 'var(--bg-1)',
            color: 'var(--tx-0)', outline: 'none',
          }}
        />
        <button
          type="button" onClick={() => { void load(); }} title="点击换一张"
          style={{
            width: 152, height: 42, padding: 0, borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--bdr-med)', background: '#f5f1e8', overflow: 'hidden',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          {svg
            ? <span style={{ display: 'block', width: 148, height: 46 }} dangerouslySetInnerHTML={{ __html: svg }} />
            : <span style={{ fontSize: 11, color: '#8a7c68' }}>{loading ? '加载中…' : error || '点击刷新'}</span>}
        </button>
      </div>
      {error && <div style={{ fontSize: 11, color: '#c25b4e', marginTop: 5 }}>{error}</div>}
    </div>
  );
}
