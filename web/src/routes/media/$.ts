// Owner: foundation. Serves files written by the local-disk storage driver (MEDIA_DIR).
import { createFileRoute } from "@tanstack/react-router"
import { readLocalMedia } from "@/lib/storage"

/** One `bytes=a-b` / `bytes=a-` / `bytes=-n` range (Safari only plays <video> with ranges). */
function parseRange(header: string, size: number): [number, number] | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === "" && m[2] === "")) return null
  let start: number
  let end: number
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  return start <= end && start < size ? [start, end] : null
}

export const Route = createFileRoute("/media/$")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const file = await readLocalMedia(params._splat ?? "")
        if (!file) return new Response("Not found", { status: 404 })
        const headers = {
          "Content-Type": file.contentType,
          "Accept-Ranges": "bytes",
          "Cache-Control": "public, max-age=31536000, immutable",
        }
        const range = request.headers.get("range")
        if (range) {
          const r = parseRange(range, file.size)
          if (!r)
            return new Response(null, {
              status: 416,
              headers: { ...headers, "Content-Range": `bytes */${file.size}` },
            })
          const [start, end] = r
          return new Response(file.body.subarray(start, end + 1), {
            status: 206,
            headers: {
              ...headers,
              "Content-Range": `bytes ${start}-${end}/${file.size}`,
              "Content-Length": String(end - start + 1),
            },
          })
        }
        return new Response(file.body, {
          headers: { ...headers, "Content-Length": String(file.size) },
        })
      },
    },
  },
})
