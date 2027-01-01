import { Link } from "wouter";
import { useT } from "@/lib/i18n";

/** Mailto link when a monitored mailbox exists, else the contact form. */
export function ContactEmail({ email, className }: { email: string; className?: string }) {
  const t = useT();
  if (email) {
    return <a href={`mailto:${email}`} className={className ?? "text-primary hover:underline"}>{email}</a>;
  }
  return <Link href="/contact" className={className ?? "text-primary hover:underline"}>{t("ui.ourContactForm", "our contact form")}</Link>;
}
