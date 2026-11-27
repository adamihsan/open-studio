/**
 * Page metadata: title, description, canonical, robots, Open Graph, Twitter card, JSON-LD.
 *
 * The root route builds every one of these tags in one place (`buildSeoHead`), so a page
 * carries exactly one of each. Routes describe themselves instead of emitting tags:
 *   staticData: { seo: { title: "Launch a character", description: "..." } }   // static pages
 *   loader: () => ({ seo: { title, description, image } })                     // dynamic pages
 * The deepest match wins; a loader's `seo` wins over `staticData.seo`. A route that throws
 * notFound() (or errors) gets `noindex` and no canonical.
 *
 * Absolute URLs come from the site origin the server resolves (`siteOrigin()` in
 * `@/server/site`: PUBLIC_BASE_URL, never a local address in production), loaded once by the
 * root route and cached for the session.
 */
import { queryOptions } from "@tanstack/react-query"
import { createServerFn } from "@tanstack/react-start"
import type { AnyRouteMatch } from "@tanstack/react-router"
import { siteOrigin } from "@/server/site"

export const SITE_NAME = "Open Studio"
export const DEFAULT_TITLE = "Open Studio — launch character IP on BNB Chain"
export const DEFAULT_DESCRIPTION =
  "Launch a character as a token on BNB Chain, with its rights record on-chain. The raise and trading fund an AI studio and fan missions."

const DEFAULT_IMAGE = {
  path: "/og.png",
  width: 1200,
  height: 630,
  alt: "Open Studio: three creators holding up a sketch, a film strip and a token",
}

export interface PageSeo {
  /** Short page title; the document title becomes "<title> — Open Studio". */
  title?: string
  description?: string
  /** Share image: absolute URL or a path on this site (e.g. a /media/... cover). */
  image?: string | null
  imageAlt?: string
  noindex?: boolean
  /** JSON-LD for this page, built with the absolute site origin. */
  structuredData?: (origin: string) => Record<string, unknown>
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    seo?: PageSeo
  }
}

// ------------------------------------------------------------------ site origin

export const getSiteOriginFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ origin: string }> => ({ origin: siteOrigin() })
)

export const siteOriginQuery = queryOptions({
  queryKey: ["site-origin"],
  queryFn: () => getSiteOriginFn(),
  staleTime: Infinity,
  gcTime: Infinity,
})

// ------------------------------------------------------------------ helpers

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])

/** Absolute URL on `origin`. Our own /media URLs stored with a local origin are rebased. */
export function absoluteUrl(origin: string, url: string): string {
  if (url.startsWith("/")) return `${origin}${url}`
  try {
    const u = new URL(url)
    if (LOCAL_HOSTS.has(u.hostname) && u.pathname.startsWith("/media/")) {
      return `${origin}${u.pathname}${u.search}`
    }
    return u.toString()
  } catch {
    return `${origin}/${url}`
  }
}

/** One line, at most `max` characters, cut at a word boundary. */
export function clipText(text: string, max = 155): string {
  const flat = text.replace(/\s+/g, " ").trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`
}

function canonicalPath(pathname: string): string {
  const p = pathname.replace(/\/+$/, "")
  return p === "" ? "/" : p
}

// ------------------------------------------------------------------ head

type MetaTag = Record<string, unknown>

export function buildSeoHead(matches: Array<AnyRouteMatch>): {
  meta: Array<MetaTag>
  links: Array<{ rel: string; href: string }>
} {
  const rootData = matches[0]?.loaderData as { origin?: string } | undefined
  const origin =
    rootData?.origin ??
    (typeof window !== "undefined" ? window.location.origin : "")

  const failed = matches.some(
    (m) => m.status === "notFound" || m.status === "error" || m._notFound
  )

  let seo: PageSeo = {}
  for (const m of matches) {
    const fromLoader = (m.loaderData as { seo?: PageSeo } | undefined)?.seo
    seo = { ...seo, ...m.staticData.seo, ...fromLoader }
  }

  const title = failed
    ? `Not found — ${SITE_NAME}`
    : seo.title
      ? `${seo.title} — ${SITE_NAME}`
      : DEFAULT_TITLE
  const description = failed
    ? DEFAULT_DESCRIPTION
    : clipText(seo.description || DEFAULT_DESCRIPTION)
  const indexable = !failed && !seo.noindex
  const leaf = matches[matches.length - 1]
  const url = `${origin}${canonicalPath(leaf?.pathname ?? "/")}`

  const custom = !failed && seo.image ? absoluteUrl(origin, seo.image) : null
  const image = custom ?? `${origin}${DEFAULT_IMAGE.path}`
  const imageAlt = custom
    ? (seo.imageAlt ?? seo.title ?? SITE_NAME)
    : DEFAULT_IMAGE.alt

  const meta: Array<MetaTag> = [
    { title },
    { name: "description", content: description },
    ...(indexable ? [] : [{ name: "robots", content: "noindex" }]),
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:type", content: "website" },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    ...(indexable ? [{ property: "og:url", content: url }] : []),
    { property: "og:image", content: image },
    ...(custom
      ? []
      : [
          { property: "og:image:width", content: String(DEFAULT_IMAGE.width) },
          {
            property: "og:image:height",
            content: String(DEFAULT_IMAGE.height),
          },
        ]),
    { property: "og:image:alt", content: imageAlt },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
    { name: "twitter:image:alt", content: imageAlt },
  ]
  if (!failed && seo.structuredData) {
    meta.push({ "script:ld+json": seo.structuredData(origin) })
  }

  return {
    meta,
    links: indexable ? [{ rel: "canonical", href: url }] : [],
  }
}

/** JSON-LD for the home page: the site and the organisation behind it. */
export function homeStructuredData(origin: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        url: `${origin}/`,
        name: SITE_NAME,
        description: DEFAULT_DESCRIPTION,
        publisher: { "@id": `${origin}/#organization` },
      },
      {
        "@type": "Organization",
        "@id": `${origin}/#organization`,
        name: SITE_NAME,
        url: `${origin}/`,
        logo: {
          "@type": "ImageObject",
          url: `${origin}/icon-512.png`,
          width: 512,
          height: 512,
        },
      },
    ],
  }
}
