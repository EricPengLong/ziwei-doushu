'use client';

import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import type { ZiweiChart } from '@/lib/ziwei/types';
import ShareCardCanvas, { captureShareCard, downloadDataURL } from './ShareCardCanvas';
import { useVault } from './VaultProvider';
import { chartTags } from '@/lib/ziwei/play';
import { chartKeyOf, shortId, todayKey } from '@/lib/vault/types';
import { createCloudShare } from '@/lib/cloud/sync';
import { useModalA11y } from '@/lib/client/use-modal-a11y';

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  shareUrl: string;
  chart: ZiweiChart | null;
  birth: { year: string; month: string; day: string; hour: string; minute: string; gender: 'male' | 'female'; city?: string };
  highlight?: string;
}

export default function ShareModal({ open, onClose, shareUrl, chart, birth, highlight }: ShareModalProps) {
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [publicUrl, setPublicUrl] = useState('');
  const [sharing, setSharing] = useState(false);
  const [shareMsg, setShareMsg] = useState('');
  const [canShare, setCanShare] = useState(false);
  const { cloudUser, update } = useVault();
  useModalA11y(open, onClose);

  useEffect(() => {
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  /** 移动端调起系统分享面板，直接把命格卡链接发到微信 / 系统分享目标 */
  const nativeShare = async () => {
    try {
      await navigator.share({
        title: '我的紫微命格卡',
        text: '来看看我的命格标签',
        url: publicUrl || shareUrl,
      });
    } catch { /* 用户取消分享不算错误 */ }
  };

  const makePublicLink = async () => {
    if (!chart) return;
    setSharing(true); setShareMsg('');
    try {
      const tags = chartTags(chart).map(t => t.text);
      const snapshot = {
        kind: 'chart',
        tags,
        mainStar: tags.find(t => ['紫微', '天机', '太阳', '武曲', '天同', '廉贞', '天府', '太阴',
          '贪狼', '巨门', '天相', '天梁', '七杀', '破军'].includes(t)) || '',
        name: chart.birthInfo.name || '',
        label: `${chart.birthInfo.year}-${chart.birthInfo.month}-${chart.birthInfo.day}`,
        summary: `五行局 ${chart.wuxingJuName}。这张盘的性格标签：${tags.slice(0, 4).join(' · ')}。`,
        day: todayKey(),
        note: '内容为传统文化学习与娱乐参考，不构成任何现实决策依据。',
      };
      const title = `${snapshot.name || '我的'}命格卡 · ${snapshot.label}`;
      const chartKey = chartKeyOf(chart.birthInfo);
      const r = await fetch('/api/share', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, chartKey, kind: 'chart', snapshot }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '生成失败');
      if (cloudUser) {
        try {
          await createCloudShare({ token: j.token, title, chartKey, kind: 'chart', snapshot });
        } catch { /* 本地短链仍然可用 */ }
      }
      setPublicUrl(j.url);
      update(v => ({
        ...v, points: (v.points || 0) + 5,
        events: [{
          id: shortId(), kind: 'share' as const, chartKey,
          title: `分享命格卡 · ${snapshot.label}`, detail: j.url,
          at: new Date().toISOString(), payload: { token: j.token },
        }, ...v.events].slice(0, 300),
      }));
    } catch (e) { setShareMsg((e as Error).message); }
    finally { setSharing(false); }
  };

  const copyLink = async (text: string = shareUrl) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const downloadImage = async () => {
    setDownloading(true);
    setShareMsg('');
    try {
      const dataURL = await captureShareCard();
      if (!dataURL) {
        setShareMsg('图片生成失败，请截图保存或刷新重试。');
        return;
      }
      downloadDataURL(dataURL, `紫微命盘_${Date.now()}.png`);
    } catch {
      setShareMsg('图片生成失败，请截图保存或刷新重试。');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(4px)' }}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ duration: 0.25, ease: [0.25, 0.1, 0.25, 1] }}
            onClick={e => e.stopPropagation()}
            role="dialog" aria-modal="true" aria-label="分享命格卡"
            className="rounded-2xl overflow-hidden share-modal-card"
            style={{
              background: 'white',
              maxWidth: '680px',
              width: '100%',
              maxHeight: '92vh',
              overflowY: 'auto',
              boxShadow: '0 24px 60px rgba(0,0,0,0.3)',
            }}
          >
            {/* 顶部标题 */}
            <div style={{
              padding: '14px 18px',
              borderBottom: '1px solid rgba(184,146,42,0.15)',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <div style={{ fontSize: '14px', fontWeight: 600, color: '#3d2f10', letterSpacing: '0.12em' }}>
                ✦ 分享命盘
              </div>
              <button onClick={onClose}
                style={{
                  width: '28px', height: '28px', borderRadius: '50%', border: 'none',
                  background: 'rgba(0,0,0,0.05)', color: '#666', fontSize: '16px',
                  cursor: 'pointer', lineHeight: 1,
                }}
              >×</button>
            </div>

            {/* 卡片图预览（实际渲染） */}
            <div style={{ padding: '20px', background: '#fbf6e8', display: 'flex', justifyContent: 'center', overflowX: 'auto' }}>
              {chart && (
                <ShareCardCanvas chart={chart} birth={birth} highlight={highlight} />
              )}
            </div>

            <div style={{ padding: '0 20px 12px', textAlign: 'center', fontSize: '11px', color: '#a89b7c', letterSpacing: '0.05em' }}>
              ↑ 朋友圈 / 微信 / 抖音 / 小红书 都能用
            </div>

            {/* 操作区 */}
            <div style={{ padding: '0 20px 20px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <button onClick={downloadImage} disabled={downloading}
                style={{
                  padding: '14px', borderRadius: '10px', border: 'none',
                  background: 'linear-gradient(135deg, #d4a948 0%, #b8922a 100%)',
                  color: 'white', fontSize: '14px', fontWeight: 600, letterSpacing: '0.15em',
                  cursor: downloading ? 'not-allowed' : 'pointer',
                  boxShadow: '0 4px 12px rgba(184,146,42,0.3)',
                  opacity: downloading ? 0.7 : 1,
                }}
              >
                {downloading ? '生成中…' : '⬇ 下载分享图'}
              </button>

              <button onClick={() => { void copyLink(); }}
                style={{
                  padding: '14px', borderRadius: '10px',
                  border: '1px solid rgba(184,146,42,0.4)', background: 'white',
                  color: '#b8922a', fontSize: '14px', fontWeight: 500, letterSpacing: '0.12em',
                  cursor: 'pointer',
                }}
              >
                {copied ? '✓ 已复制链接' : '🔗 复制命盘链接'}
              </button>

              {canShare && (
                <button onClick={() => { void nativeShare(); }}
                  style={{
                    padding: '12px', borderRadius: '10px',
                    border: '1px solid rgba(184,146,42,0.4)', background: 'white',
                    color: '#8b6a14', fontSize: '13px', fontWeight: 500, cursor: 'pointer',
                  }}
                >
                  ↗ 用系统分享发送
                </button>
              )}

              <button onClick={() => void makePublicLink()} disabled={sharing || !chart}
                style={{
                  padding: '12px', borderRadius: '10px',
                  border: '1px solid rgba(184,146,42,0.4)', background: 'white',
                  color: '#8b6a14', fontSize: '13px', fontWeight: 600, letterSpacing: '0.08em',
                  cursor: sharing ? 'not-allowed' : 'pointer', opacity: sharing ? 0.6 : 1,
                }}
              >
                {sharing ? '生成中…' : '🌐 生成公开命格卡链接'}
              </button>
              {publicUrl && (
                <div style={{
                  display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
                  padding: '10px 12px', borderRadius: 8, background: 'rgba(184,146,42,0.08)',
                }}>
                  <a href={publicUrl} target="_blank" rel="noreferrer"
                    style={{ fontSize: 11.5, color: '#8b6a14', wordBreak: 'break-all', flex: 1 }}>
                    {publicUrl}
                  </a>
                  <button type="button" onClick={() => { void copyLink(publicUrl); }}
                    style={{ fontSize: 11, padding: '5px 10px', borderRadius: 7, border: '1px solid rgba(184,146,42,0.4)', background: 'var(--bg-card)', color: '#8b6a14', cursor: 'pointer' }}>
                    {copied ? '✓ 已复制' : '复制链接'}
                  </button>
                </div>
              )}
              {shareMsg && <div style={{ fontSize: 11, color: '#c25b4e' }}>{shareMsg}</div>}

              <div style={{
                fontSize: '11px', color: '#a89b7c', lineHeight: 1.7,
                padding: '10px 12px', background: 'rgba(184,146,42,0.05)',
                borderRadius: '8px', marginTop: '4px',
              }}>
                <div style={{ marginBottom: '4px', fontWeight: 600, color: '#8b6a14' }}>使用提示：</div>
                · 下载图片可发朋友圈 / 抖音 / 小红书<br />
                · 复制命盘链接给好友，对方点开排自己的盘<br />
                · 公开命格卡是别人能直接打开的网页；登录云同步后其他设备也能打开
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
