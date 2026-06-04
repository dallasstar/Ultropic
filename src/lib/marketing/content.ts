import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import matter from "gray-matter";

// Editable marketing copy lives as .mdx files in /content/marketing.
// Add a file there (with frontmatter) and it shows up as a page + nav link.
const DIR = join(process.cwd(), "content", "marketing");

export type MarketingMeta = {
  slug: string;
  title: string;
  nav: string;
  description: string;
  order: number;
};

export function listMarketingPages(): MarketingMeta[] {
  let files: string[] = [];
  try {
    files = readdirSync(DIR).filter((f) => f.endsWith(".mdx"));
  } catch {
    return [];
  }
  return files
    .filter((file) => file !== "home.mdx") // home is the / route, not a nav page
    .map((file) => {
      const slug = file.replace(/\.mdx$/, "");
      const { data } = matter(readFileSync(join(DIR, file), "utf8"));
      return {
        slug,
        title: (data.title as string) ?? slug,
        nav: (data.nav as string) ?? (data.title as string) ?? slug,
        description: (data.description as string) ?? "",
        order: typeof data.order === "number" ? data.order : 99,
      };
    })
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

export type MarketingImage = {
  src?: string;
  alt?: string;
  width?: string;
  frame?: boolean;
  frameAspect?: string;
  callouts?: string[];
};

export type HomeContent = {
  hero: {
    eyebrow: string;
    headline: string;
    emphasis?: string;
    sub: string;
    bullets: string[];
    primaryCta: string;
    secondaryCta: string;
    image?: MarketingImage;
  };
  trust: { integrations: string; note: string };
  howItWorks: { heading: string; steps: { title: string; body: string }[] };
  showcase: {
    heading: string;
    sub: string;
    side?: "left" | "right";
    image?: MarketingImage;
  };
  builtHere: {
    eyebrow?: string;
    heading: string;
    body: string;
    attribution?: string;
  };
  comparison: {
    heading: string;
    themLabel: string;
    usLabel: string;
    rows: { label: string; them: string; us: string }[];
  };
  founder: {
    quote: string;
    name: string;
    linkLabel: string;
    linkHref: string;
  };
  pricing: {
    heading: string;
    price: string;
    period: string;
    note: string;
    bullets: string[];
  };
  finalCta: { heading: string; sub: string; cta: string };
};

export function getHomeContent(): HomeContent {
  const { data } = matter(readFileSync(join(DIR, "home.mdx"), "utf8"));
  return data as HomeContent;
}

export function getMarketingSource(slug: string): string | null {
  // Guard against path traversal — only simple slugs.
  if (!/^[a-z0-9-]+$/i.test(slug)) {
    return null;
  }
  try {
    return readFileSync(join(DIR, `${slug}.mdx`), "utf8");
  } catch {
    return null;
  }
}
