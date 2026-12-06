import { notFound } from "next/navigation";
import Image from "next/image";
import { Link } from "@/i18n/navigation";
import { MDXRemote } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";
import { getSiteContentBySlug, getSiteContentSlugs, getSiteTranslationSlug } from "@/lib/site-content";
import { projectsPath } from "@/lib/routes";
import { getProjectMetadataPaths } from "@/lib/project-metadata";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { AIChatWidget } from "@/components/widgets/AIChatWidget";
import { isChatEligibleArticle } from "@/lib/chat/public-boundaries";
import { ProseLayout } from "@/components/ui/ProseLayout";
import { Callout } from "@/components/ui/Callout";
import { WordPressContent } from "@/components/ui/WordPressContent";
import { ArrowLeft, ArrowUpRight, LogoGithub } from "@carbon/icons-react";
import { Tag } from "@/components/ui/Tag";
import { hasLocale } from "next-intl";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { getProjectSchema } from "@/lib/schema";
import type { Metadata } from "next";
import type { Locale } from "@/types";

interface Props {
  params: Promise<{ locale: string; slug: string }>;
}

export async function generateStaticParams() {
  const params: { locale: string; slug: string }[] = [];
  for (const locale of routing.locales) {
    const slugs = await getSiteContentSlugs("projects", locale);
    for (const slug of slugs) {
      params.push({ locale, slug });
    }
  }
  return params;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, slug } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const content = await getSiteContentBySlug("projects", slug, locale as Locale);
  if (!content) return {};
  const targetLocale = (locale === "en" ? "tr" : "en") as Locale;
  const translatedSlug = await getSiteTranslationSlug(
    "projects",
    content,
    locale as Locale,
    targetLocale,
  );
  const metadataPaths = getProjectMetadataPaths(locale as Locale, slug, translatedSlug);

  return {
    title: `${content.frontmatter.title} — John Serra`,
    description: content.frontmatter.description,
    alternates: {
      canonical: metadataPaths.canonical,
      languages: metadataPaths.languages,
    },
  };
}

export default async function ProjectCaseStudy({ params }: Props) {
  const { locale, slug } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const t = await getTranslations("Portfolio");
  const content = await getSiteContentBySlug("projects", slug, locale as Locale);
  if (!content) return notFound();

  const jsonLd = getProjectSchema(slug, content.frontmatter, locale);
  const targetLocale = (locale === "en" ? "tr" : "en") as Locale;
  const translatedSlug = await getSiteTranslationSlug(
    "projects",
    content,
    locale as Locale,
    targetLocale,
  );
  const alternatePath = projectsPath(targetLocale, translatedSlug ?? undefined);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <Header alternateLocalePath={alternatePath} breadcrumbTitle={content.frontmatter.title} />
      <main className="min-h-screen bg-ground py-16 text-ink">
        <div className="max-w-3xl mx-auto px-4 md:px-6 lg:px-8">
          {/* Back link */}
          <Link
            href={projectsPath(locale)}
            className="mb-10 inline-flex items-center gap-2 font-mono text-xs uppercase tracking-[0.1em] text-accent transition-colors hover:text-accent-dim focus-visible:text-accent-dim"
          >
            <ArrowLeft size={16} />
            {t("backToPortfolio")}
          </Link>

          {/* Tags */}
          {content.frontmatter.tags && (
            <div className="flex flex-wrap gap-2 mb-6">
              {content.frontmatter.tags.map((tag) => (
                <Tag key={tag} type="blue">
                  {tag}
                </Tag>
              ))}
            </div>
          )}

          {/* Title */}
          <h1 className="mb-4 font-serif text-4xl sm:text-5xl tracking-tight text-ink leading-tight">
            {content.frontmatter.title}
          </h1>
          {content.frontmatter.description && (
            <p className="mb-6 text-lg sm:text-xl leading-relaxed text-muted">
              {content.frontmatter.description}
            </p>
          )}
          {content.frontmatter.coverImage && (
            <div className="relative mb-10 aspect-[16/9] w-full overflow-hidden rounded-xl border border-hair shadow-sm">
              <Image
                src={content.frontmatter.coverImage}
                alt={content.frontmatter.coverImageAlt ?? content.frontmatter.title}
                fill
                className="object-cover"
              />
            </div>
          )}
          {content.frontmatter.githubUrl && (
            <a
              href={content.frontmatter.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mb-12 inline-flex cursor-pointer items-center justify-center gap-2 rounded-card border border-accent-dim bg-accent/10 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.1em] text-accent transition-colors hover:border-accent"
            >
              <LogoGithub size={18} />
              {t("viewOnGithub")}
            </a>
          )}
          {content.frontmatter.liveUrl && (
            <a
              href={content.frontmatter.liveUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mb-12 ml-3 inline-flex cursor-pointer items-center justify-center gap-2 rounded-card border border-accent-dim bg-accent/10 px-5 py-2.5 font-mono text-xs uppercase tracking-[0.1em] text-accent transition-colors hover:border-accent"
            >
              <ArrowUpRight size={18} />
              Live project
            </a>
          )}

          <hr className="mb-12 border-hair" />
          {/* Content */}
          <ProseLayout>
            {content.format === "html" ? (
              <WordPressContent html={content.content} />
            ) : (
              <MDXRemote
                source={content.content}
                components={{ Callout }}
                options={{
                  mdxOptions: {
                    remarkPlugins: [remarkGfm],
                    rehypePlugins: [rehypeSlug],
                  },
                }}
              />
            )}
          </ProseLayout>
        </div>
      </main>
      <Footer />
      {isChatEligibleArticle({
        categories: content.frontmatter.categories,
        tags: content.frontmatter.tags,
        slug,
        title: content.frontmatter.title,
        restricted: content.frontmatter.chatRestricted === true,
      }) ? <AIChatWidget /> : null}
    </>
  );
}
