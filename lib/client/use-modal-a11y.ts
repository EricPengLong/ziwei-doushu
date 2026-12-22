'use client';

import { useEffect, useRef } from 'react';

/**
 * 模态框通用无障碍行为：Esc 关闭 + 打开时锁定背景滚动。
 * 三个弹窗（分享 / 云同步 / 账户）统一调用，避免各写一份导致行为不一致。
 *
 * onClose 每次渲染通常是新函数，用 ref 读取最新值，
 * 让 effect 只在 open 变化时挂载/清理，而不是每次渲染都重绑。
 */
export function useModalA11y(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
}
