// Owner: foundation. /robots.txt, served here (not from public/) so the Sitemap line carries
// the site origin from siteOrigin() instead of a second hard-coded domain.
import { createFileRoute } from "@tanstack/react-router"
import { siteOrigin } from "@/server/site"

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: () => {
        const body = [
          "# https://www.robotstxt.org/robotstxt.html",
          "User-agent: *",
          "Disallow: /admin",
          "Disallow: /creator",
          "Disallow: /api/",
          "Allow: /media/",
          "",
          `Sitemap: ${siteOrigin()}/sitemap.xml`,
          "",
        ].join("\n")
        return new Response(body, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
          },
        })
      },
    },
  },
})
