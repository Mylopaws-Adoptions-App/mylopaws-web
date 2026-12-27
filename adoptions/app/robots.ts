import type { MetadataRoute } from 'next';
import { LIVE, origin } from '@/lib/site';
/** Preview robots (WhatsApp, Facebook) must be able to open pet pages, so nothing public is blocked here; noindex tags keep Google out before launch. */
export default async function robots(): Promise<MetadataRoute.Robots> { return { rules: { userAgent: '*', disallow: ['/mine', '/new'] }, ...(LIVE ? { sitemap: `${await origin()}/sitemap.xml` } : {}) }; }
