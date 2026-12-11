export const title = "FileGlance — tabular data tooling for developers"

export const description =
  "View, filter, and transform tabular data files using JavaScript directly in the browser."

// Longer variant used for SEO metadata / about page / PWA manifest (the
// landing page intentionally keeps the short `description` above)
export const longDescription =
  "Simple, but powerful, privacy-friendly tool for working with tabular data using JavaScript. Supports CSV, TSV, XLSX, JSON"

export const siteUrl = "https://www.fileglance.info"

// The async Clipboard API only exists in secure contexts (HTTPS or localhost).
// On e.g. http://<lan-ip> `navigator.clipboard` is undefined and any
// copy-to-clipboard button must be disabled instead of throwing.
export const clipboardAvailable =
  typeof navigator !== "undefined" && !!navigator.clipboard
export const clipboardUnavailableHint =
  "Copying needs a secure context - open this page via HTTPS or localhost"
