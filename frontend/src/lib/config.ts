/** Backend base URL (no trailing slash). Unset → fully offline demo mode. */
export const API_URL: string | undefined =
  import.meta.env.VITE_API_URL?.replace(/\/+$/, '') || undefined

export const isApiConfigured = Boolean(API_URL)
