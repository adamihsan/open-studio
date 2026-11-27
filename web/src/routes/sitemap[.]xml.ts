// Owner: foundation. /sitemap.xml: the public static pages and every character page.
import { createFileRoute } from "@tanstack/react-router"
import { asc } from "drizzle-orm"
import { db, schema } from "@/db/client"
import { siteOrigin } from "@/server/site"

const STATIC_PATHS = ["/", "/launch", "/studio", "/missions"]

const xmlEscape = (s: string) =>
  s.replace(
    /[<>&'"]/g,
    (c) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        "'": "&apos;",
        '"': "&quot;",
      })[c]!
  )

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: async () => {
        const origin = siteOrigin()
        const c = schema.characters
        const rows = await db
          .select({ launcher: c.launcher, updatedAt: c.updatedAt })
          .from(c)
          .orderBy(asc(c.createdAt))
        const urls = [
          ...STATIC_PATHS.map(
            (p) => `  <url><loc>${xmlEscape(origin + p)}</loc></url>`
          ),
          ...rows.map((r) => {
            const loc = xmlEscape(`${origin}/c/${r.launcher.toLowerCase()}`)
            const lastmod = r.updatedAt
              ? `<lastmod>${r.updatedAt.toISOString()}</lastmod>`
              : ""
            return `  <url><loc>${loc}</loc>${lastmod}</url>`
          }),
        ]
        const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`
        return new Response(body, {
          headers: {
            "Content-Type": "application/xml; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        })
      },
    },
  },
})
