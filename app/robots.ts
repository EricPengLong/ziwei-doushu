import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site';

const BASE_URL = SITE_URL;

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        // /mine 是个人档案、/admin 是运营看板、/s/ 是用户生成的一次性分享卡，
        // 均不应进入搜索引擎索引。
        disallow: ['/api/', '/preview-versions/', '/mine', '/admin', '/s/'],
      },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
    host: BASE_URL,
  };
}
