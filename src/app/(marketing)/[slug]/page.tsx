import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { compileMDX } from "next-mdx-remote/rsc";

import {
  getMarketingSource,
  listMarketingPages,
} from "@/lib/marketing/content";

type Frontmatter = { title: string; description?: string };

export function generateStaticParams() {
  return listMarketingPages().map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const source = getMarketingSource(slug);
  if (!source) {
    return {};
  }
  const { frontmatter } = await compileMDX<Frontmatter>({
    source,
    options: { parseFrontmatter: true },
  });
  return {
    title: `${frontmatter.title} · Ultropic`,
    description: frontmatter.description,
  };
}

export default async function MarketingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const source = getMarketingSource(slug);
  if (!source) {
    notFound();
  }
  const { content, frontmatter } = await compileMDX<Frontmatter>({
    source,
    options: { parseFrontmatter: true },
  });
  return (
    <article className="mkt-page">
      <h1 className="mkt-title">{frontmatter.title}</h1>
      <div className="mkt-prose">{content}</div>
    </article>
  );
}
