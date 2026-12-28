// Contact addresses are only shown when a real, monitored mailbox is
// configured (VITE_*_EMAIL) or the site runs on a custom domain that
// can actually receive mail. The previous fallback invented addresses
// like privacy@quillhive.pages.dev — pages.dev cannot receive email,
// so legal/DMCA mail sent there silently vanished. When no mailbox is
// configured these return "" and pages link to the /contact form
// (which creates a real support ticket) instead.
const host = (() => {
  if (typeof window === "undefined") return "";
  return (window.location.hostname || "").replace(/^www\./, "");
})();

const UNMAILABLE_HOST = /(^|\.)(pages\.dev|vercel\.app|netlify\.app|onrender\.com|railway\.app|localhost)$/i;

function envEmail(key: string, localPart: string): string {
  const fromEnv = (import.meta.env[key] as string | undefined)?.trim();
  if (fromEnv) return fromEnv;
  if (host && !UNMAILABLE_HOST.test(host) && host.includes(".")) {
    return `${localPart}@${host}`;
  }
  return "";
}

export const supportEmail = (): string => envEmail("VITE_SUPPORT_EMAIL", "support");
export const privacyEmail = (): string => envEmail("VITE_PRIVACY_EMAIL", "privacy");
export const legalEmail = (): string => envEmail("VITE_LEGAL_EMAIL", "legal");
export const contactEmail = (): string => envEmail("VITE_CONTACT_EMAIL", "hello");
export const dmcaEmail = (): string => envEmail("VITE_DMCA_EMAIL", "dmca");
export const appealsEmail = (): string => envEmail("VITE_APPEALS_EMAIL", "appeals");

export const brandName = (): string =>
  (import.meta.env.VITE_BRAND_NAME as string | undefined)?.trim() || "QuillHive";
