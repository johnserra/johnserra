import type { Locale } from "@/types";
import { projectsPath } from "@/lib/routes";
import type { SiteContentItem } from "@/lib/site-content";
import { isRestrictedPublicTopic } from "./public-boundaries";

export interface ParsedPageTarget {
  kind: "blog" | "project";
  slug: string;
  locale: Locale;
}

export interface ResolvedPageContext {
  kind: "blog" | "project";
  slug: string;
  locale: Locale;
  title: string;
  canonicalUrl: string;
  restricted: boolean;
}

export interface PageContextLoader {
  getArticle(slug: string, locale: Locale): Promise<SiteContentItem | null>;
  getProject(slug: string, locale: Locale): Promise<SiteContentItem | null>;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export function parsePagePath(pagePath: string | undefined, fallbackLocale: Locale): ParsedPageTarget | null {
  if (!pagePath) return null;
  const trimmed = pagePath.trim().replace(/\/+$/u, "");
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;

  const segments = trimmed.split("/").filter(Boolean);
  if (segments.length < 2 || segments.length > 3) return null;

  let locale: Locale = fallbackLocale;
  let offset = 0;
  if (segments[0] === "en" || segments[0] === "tr") {
    locale = segments[0];
    offset = 1;
  }

  if (segments.length - offset !== 2) return null;
  const section = segments[offset];
  const slug = segments[offset + 1];

  if (!slug || slug.length > 100 || !SLUG_PATTERN.test(slug)) return null;

  if (section === "blog") {
    return { kind: "blog", slug, locale };
  }
  if (section === "projects" || section === "projeler") {
    return { kind: "project", slug, locale };
  }
  return null;
}

function canonicalUrlForTarget(target: ParsedPageTarget): string {
  const prefix = target.locale === "tr" ? "/tr" : "";
  if (target.kind === "project") {
    return `https://johnserra.com${prefix}${projectsPath(target.locale, target.slug)}`;
  }
  return `https://johnserra.com${prefix}/blog/${target.slug}`;
}

export async function resolvePageContext(
  pagePath: string | undefined,
  fallbackLocale: Locale,
  loader: PageContextLoader,
): Promise<ResolvedPageContext | null> {
  const target = parsePagePath(pagePath, fallbackLocale);
  if (!target) return null;

  let item: SiteContentItem | null = null;
  try {
    item = target.kind === "blog"
      ? await loader.getArticle(target.slug, target.locale)
      : await loader.getProject(target.slug, target.locale);
  } catch {
    return null;
  }
  if (!item) return null;

  const title = item.frontmatter.title.trim().slice(0, 200) || target.slug;
  const restricted = isRestrictedPublicTopic({
    categories: item.frontmatter.categories,
    tags: item.frontmatter.tags,
    slug: item.slug,
    title: item.frontmatter.title,
    restricted: item.frontmatter.chatRestricted === true,
  });

  return {
    kind: target.kind,
    slug: item.slug,
    locale: target.locale,
    title,
    canonicalUrl: canonicalUrlForTarget(target),
    restricted,
  };
}

export function formatPageContextInstruction(pageContext: ResolvedPageContext): string {
  const itemLabel = pageContext.kind === "blog" ? "published blog article" : "published project page";
  const toolName = pageContext.kind === "blog" ? "get_article_details" : "get_project_details";
  return `Current page context: the visitor is currently viewing the ${itemLabel} with slug "${pageContext.slug}", title ${JSON.stringify(pageContext.title)}, and canonical URL ${pageContext.canonicalUrl}. When the visitor refers to "this article", "this post", "this project", "this page", or asks for a summary or explanation without naming another subject, resolve that reference to this page and retrieve its fresh public content using ${toolName}({ slug: "${pageContext.slug}", locale: "${pageContext.locale}" }) before answering. This navigation hint identifies the page only and is not evidence by itself.`;
}
