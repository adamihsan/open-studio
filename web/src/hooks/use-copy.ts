import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"

/** Copy text to the clipboard; `copied` flips true for 1.5s. */
export function useCopy() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = useCallback(async (text: string, label = "Copied") => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      toast.success(label)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("Could not copy")
    }
  }, [])
  return { copy, copied }
}
