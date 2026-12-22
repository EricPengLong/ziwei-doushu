'use client';
import { createContext, useContext, useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';

const ThemeContext = createContext<{
  theme: Theme;
  toggle: () => void;
}>({ theme: 'dark', toggle: () => {} });

/**
 * 注意：首屏渲染必须让「服务端」和「客户端」得到同一个值（都用 dark），
 * 否则服务端渲染的是 dark、客户端水合算出 light，React 会报 hydration mismatch
 * 并且拒绝修补 style 属性 —— 表现为部分组件（如合盘页的表单）被锁死在暗色，
 * 切换主题看起来"没反应"。真实主题在 useEffect（仅在浏览器执行）里再同步。
 */
const INITIAL_THEME: Theme = 'dark';

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>(INITIAL_THEME);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    let next: Theme = INITIAL_THEME;
    try {
      const saved = localStorage.getItem('ziwei-theme');
      const attr = document.documentElement.getAttribute('data-theme');
      if (saved === 'light' || saved === 'dark') next = saved;
      else if (attr === 'light' || attr === 'dark') next = attr;
    } catch {
      /* localStorage 被禁用时保持默认 */
    }
    setTheme(next);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('ziwei-theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme, mounted]);

  const toggle = () => {
    const root = document.documentElement;
    root.classList.add('theme-transitioning');
    setTheme(t => (t === 'dark' ? 'light' : 'dark'));
    setTimeout(() => root.classList.remove('theme-transitioning'), 420);
  };

  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
