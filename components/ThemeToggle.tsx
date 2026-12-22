'use client';
import { motion } from 'framer-motion';
import { useTheme } from './ThemeProvider';

/**
 * 主题切换按钮（可复用）
 * 使用设计 Token（--bdr / --ac / --bg-card），亮暗两套主题下都清晰可辨。
 */
export default function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, toggle } = useTheme();
  const isDark = theme === 'dark';

  return (
    <motion.button
      type="button"
      onClick={toggle}
      whileHover={{ scale: 1.04 }}
      whileTap={{ scale: 0.94 }}
      aria-label={isDark ? '切换亮色主题' : '切换暗色主题'}
      title={isDark ? '切换亮色主题' : '切换暗色主题'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: compact ? '5px 10px' : '6px 12px',
        borderRadius: 999,
        border: '1px solid var(--bdr-med)',
        background: 'var(--bg-card)',
        color: 'var(--tx-2)',
        fontSize: 12,
        cursor: 'pointer',
        transition: 'background 0.3s ease, border-color 0.3s ease, color 0.3s ease',
      }}
    >
      <span
        style={{
          position: 'relative',
          width: 34,
          height: 18,
          borderRadius: 999,
          background: isDark ? 'rgba(212,168,67,0.28)' : 'rgba(184,146,42,0.35)',
          transition: 'background 0.3s ease',
          flexShrink: 0,
        }}
      >
        <motion.span
          animate={{ x: isDark ? 17 : 2 }}
          transition={{ type: 'spring', stiffness: 400, damping: 28 }}
          style={{
            position: 'absolute',
            top: 2,
            left: 0,
            width: 14,
            height: 14,
            borderRadius: 999,
            background: 'var(--ac)',
            display: 'block',
          }}
        />
      </span>
      <span style={{ whiteSpace: 'nowrap' }}>{isDark ? '暗色' : '亮色'}</span>
    </motion.button>
  );
}
