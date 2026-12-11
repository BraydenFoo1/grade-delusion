
import type { MetadataRoute } from "next";
import { PUBLISHED, articles, pages } from "@/lib/content";
import { legal } from "@/lib/site";

const BASE_URL = "https://www.gradedelusion.tech";

function absoluteUrl(path: string): string {
  return path === "/" ? `${BASE_URL}/` : `${BASE_URL}${path}`;
}

export default function sitemap(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [
    {
      url: absoluteUrl("/"),
      changeFrequency: "weekly",
      priority: 1,
    },

    ...Object.values(pages).map((page) => ({
      url: absoluteUrl(page.path),
      lastModified: PUBLISHED,
      changeFrequency: "monthly" as const,
      priority: 0.8,
    })),

    ...articles.map((article) => ({
      url: absoluteUrl(article.path),
      lastModified: PUBLISHED,
      changeFrequency: "yearly" as const,
      priority: 0.7,
    })),

    {
      url: absoluteUrl(legal.privacy),
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: absoluteUrl(legal.terms),
      changeFrequency: "yearly",
      priority: 0.3,
    },
  ];

  // Remove duplicate URLs.
  // /exam-delusions may exist in both pages and articles.
  const seen = new Set<string>();

  return entries.filter((entry) => {
    if (seen.has(entry.url)) return false;
    seen.add(entry.url);
    return true;
  });
}
