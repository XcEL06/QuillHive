import { brandName, privacyEmail } from "@/lib/contact";
import { useT } from "@/lib/i18n";
import { Link } from "wouter";
import { ContactEmail } from "@/components/legal/ContactEmail";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { BackButton } from "@/components/ui/BackButton";
import { useEffect, useState } from "react";
import {
  COOKIE_CONSENT_CHANGE_EVENT,
  readCookieConsent,
  saveCookieConsent,
  type CookieConsentValue,
} from "@/lib/cookieConsent";
import { Button } from "@/components/ui/button";

export function Privacy() {
  const brand = brandName();
  const email = privacyEmail();
  const t = useT();
  const [cookieConsent, setCookieConsent] = useState<CookieConsentValue | null>(null);

  useEffect(() => {
    const syncConsent = () => setCookieConsent(readCookieConsent());
    syncConsent();
    window.addEventListener(COOKIE_CONSENT_CHANGE_EVENT, syncConsent);
    window.addEventListener("storage", syncConsent);
    return () => {
      window.removeEventListener(COOKIE_CONSENT_CHANGE_EVENT, syncConsent);
      window.removeEventListener("storage", syncConsent);
    };
  }, []);

  const updateCookieConsent = (value: CookieConsentValue) => {
    saveCookieConsent(value);
    setCookieConsent(readCookieConsent());
  };

  return (
    <PublicLayout>
      <div className="max-w-3xl mx-auto px-4 py-12">
        <BackButton />
        <div className="mb-10">
          <h1 className="text-4xl font-bold text-foreground mb-2">{t("legal.privacy.title", "Privacy Policy")}</h1>
          <p className="text-muted-foreground text-sm">{t("legal.lastUpdated28December2026Version", "Last updated 28 December 2026 · Version 1.1 · Platform:")} {brand}</p>
        </div>

        <div className="space-y-10 text-foreground/90">
          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text1WhatWeCollect", "1. What We Collect")}</h2>
            <p className="mb-3 leading-relaxed">{t("legal.whenYouUse", "When you use")} {brand}{t("legal.weCollect", ", we collect:")}</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li><strong>{t("legal.accountInformation", "Account information:")}</strong>  {t("legal.emailAddressUsernameDisplayNameAnd", "email address, username, display name, and profile details you provide.")}</li>
              <li><strong>{t("legal.content", "Content:")}</strong>  {t("legal.postsSparksStoriesCommentsMessagesAnd", "posts, sparks, stories, comments, messages, and other content you create.")}</li>
              <li><strong>{t("legal.usageData", "Usage data:")}</strong>  {t("legal.pageViewsClicksSessionDurationFeatures", "page views, clicks, session duration, features used, and interaction patterns.")}</li>
              <li><strong>{t("legal.deviceData", "Device data:")}</strong>  {t("legal.iPAddressBrowserTypeOperatingSystem", "IP address, browser type, operating system, device type.")}</li>
              <li><strong>{t("legal.paymentData", "Payment data:")}</strong>  {t("legal.transactionReferencesAmountsAndPaymentStatus", "transaction references, amounts, and payment status (we do not store full card details - payments are processed by Flutterwave or Stripe, depending on the provider you choose at checkout). Creator earnings and withdrawals are currently switched off; if they are enabled, payout details you provide will be collected then and this policy updated first.")}</li>
              <li><strong>{t("legal.communications", "Communications:")}</strong>  {t("legal.supportTicketsReportSubmissionsAndFeedback", "support tickets, report submissions, and feedback you send us.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text2HowWeUseYourData", "2. How We Use Your Data")}</h2>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.toOperateMaintainAndImproveThe", "To operate, maintain, and improve the")} {brand}  {t("legal.platform", "platform.")}</li>
              <li>{t("legal.toDisplayYourCreatorProfileAnd", "To display your creator profile and content to other users according to your privacy settings.")}</li>
              <li>{t("legal.toPersonaliseYourFeedRecommendationsAnd", "To personalise your feed, recommendations, and opportunity discovery.")}</li>
              <li>{t("legal.toSendServiceCommunicationsIncludingAccount", "To send service communications including account activity, security alerts, and support responses.")}</li>
              <li>{t("legal.toProcessPaymentsForBoostSpotlight", "To process payments for Boost, Spotlight, and Featured Placement services.")}</li>
              <li>{t("legal.toDetectPreventAndRespondTo", "To detect, prevent, and respond to fraud, abuse, spam, and platform policy violations.")}</li>
              <li>{t("legal.toGenerateAnonymisedAnalyticsAboutPlatform", "To generate anonymised analytics about platform usage and creator growth.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text3CreatorProfileVisibility", "3. Creator Profile Visibility")}</h2>
            <p className="mb-3 leading-relaxed">
              {brand}  {t("legal.isDesignedToMakeCreatorsDiscoverable", "is designed to make creators discoverable. By default, your profile, posts, and public activity are visible to other users and may be indexed by search engines.")}
            </p>
            <p className="leading-relaxed">
              
              {t("legal.youCanControlProfileVisibilityThrough", "You can control profile visibility through Settings → Privacy. You may set your profile to private, restrict recruiter visibility, hide activity history, or lock your profile from public view. Note: platform administrators and moderators retain access to all accounts for security and moderation purposes, regardless of privacy settings.")}
            </p>
            <p className="mt-3 leading-relaxed">
              <strong>{t("legal.publicLibrary", "Public Library:")}</strong>  {t("legal.libraryEntriesYouMarkPublicAnd", "Library entries you mark public and that pass moderation can be read by anyone without an account and may be indexed by search engines, so people searching a topic can find them. Entries you mark private, or that have not been approved, are never shown to the public or listed for search engines. You can delete a Library entry at any time; search engines may keep a cached copy for a while after removal.")}
            </p>
            <p className="mt-3 leading-relaxed">
              <strong>{t("legal.aIOperatedAccounts", "AI-operated accounts:")}</strong>  {t("legal.someAccountsOn", "some accounts on")} {brand}  {t("legal.areOperatedByAISystemsRather", "are operated by AI systems rather than people. They are labelled as AI in the interface. They are contributors like other accounts, and engagement from AI-operated accounts does not count toward Trust Score.")}
            </p>
            <p className="mt-3 leading-relaxed">
              <strong>{t("legal.privateMessagesAreNotEndTo", "Private messages are not end-to-end encrypted.")}</strong>  {t("legal.messagesAreStoredOnOurServers", "Messages are stored on our servers in readable form so we can deliver them, and so moderators can review them when a message is reported or for safety investigations. Do not send anything in a private message that you would not want the platform to be able to read in those circumstances.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text4DataSharing", "4. Data Sharing")}</h2>
            <p className="mb-3 leading-relaxed">{t("legal.weDoNotSellYourPersonal", "We do not sell your personal data. We may share data with:")}</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li><strong>{t("legal.serviceProviders", "Service providers:")}</strong>  {t("legal.flutterwaveAndStripePaymentsCloudinaryMedia", "Flutterwave and Stripe (payments), Cloudinary (media), Resend (email), Upstash (caching), and Google AdSense for consented native ads when advertising is enabled.")}</li>
              <li><strong>{t("legal.legalAuthorities", "Legal authorities:")}</strong>  {t("legal.whereRequiredByLawCourtOrder", "where required by law, court order, or to protect platform safety.")}</li>
              <li><strong>{t("legal.businessTransfers", "Business transfers:")}</strong>  {t("legal.inTheEventOfAMerger", "in the event of a merger, acquisition, or platform transfer.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text5CookiesTracking", "5. Cookies & Tracking")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.weUseCookiesAndSimilarTechnologies", "We use cookies and similar technologies for authentication, session management, and preference storage. Our product analytics are first-party: usage events are recorded on our own servers to run features like view counts and Trust Score, and we do not use third-party analytics trackers. If site advertising is enabled and you accept optional cookies, Google AdSense may process data If site advertising is enabled and you accept optional cookies, Google AdSense may process data and use cookies or similar technologies to serve native ads in the Explore feed. Choosing essential-only cookies disables AdSense requests. Essential cookies cannot be disabled as they are required for the platform to function.")}
            </p>
            <p className="mt-3 leading-relaxed">
              
              {t("legal.currentOptionalCookiePreference", "Current optional cookie preference:")} <strong>{cookieConsent === "accepted" ? "accepted" : cookieConsent === "essential" ? t("legal.essentialOnly", "essential only") : t("legal.notSet", "not set")}</strong>.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => updateCookieConsent("accepted")}>{t("legal.acceptOptionalCookiesAndAds", "Accept optional cookies and ads")}</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => updateCookieConsent("essential")}>{t("cookie.essentialOnly", "Essential only")}</Button>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text6DataRetention", "6. Data Retention")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.weRetainYourAccountDataFor", "We retain your account data for as long as your account is active. When you delete your account it is hidden immediately and permanently deleted after a 30-day grace period (signing in during that period cancels deletion). Permanent deletion removes your posts, comments, profile and credentials; an anonymised tombstone record remains so payment and moderation records that must be kept stay consistent, without your name, email or content. Payment records are retained for 7 years for compliance purposes.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text7YourRights", "7. Your Rights")}</h2>
            <p className="mb-3 leading-relaxed">{t("legal.dependingOnYourJurisdictionYouMay", "Depending on your jurisdiction, you may have the right to:")}</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.accessCorrectOrUpdateYourPersonal", "Access, correct, or update your personal data through Settings.")}</li>
              <li>{t("legal.requestDeletionOfYourAccountAnd", "Request deletion of your account and personal data.")}</li>
              <li>{t("legal.withdrawConsentWhereProcessingIsBased", "Withdraw consent where processing is based on consent.")}</li>
              <li>{t("legal.lodgeAComplaintWithAData", "Lodge a complaint with a data protection authority.")}</li>
            </ul>
            <p className="mt-3 leading-relaxed">
              
              {t("legal.toExerciseYourRightsContactUs", "To exercise your rights, contact us at")} <ContactEmail email={email} className="text-primary hover:underline" />.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text8Security", "8. Security")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.weImplementIndustryStandardSecurityMeasures", "We implement industry-standard security measures including encrypted connections (HTTPS), secure session management, rate limiting, and bot protection. Despite these measures, no internet service is completely secure. Please use a strong, unique password and enable account security features.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text9Children", "9. Children")}</h2>
            <p className="leading-relaxed">
              {brand}  {t("legal.isNotDirectedAtChildrenUnder", "is not directed at children under 16. We do not knowingly collect data from users under 16. If we become aware of such collection, we will delete the account promptly.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text10ChangesToThisPolicy", "10. Changes to This Policy")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.weMayUpdateThisPrivacyPolicy", "We may update this Privacy Policy from time to time. Material changes will be communicated via the platform or email. Continued use after changes constitutes acceptance.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text11Contact", "11. Contact")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.privacyEnquiries", "Privacy enquiries:")} <ContactEmail email={email} className="text-primary hover:underline" />
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t border-border flex flex-wrap gap-4 text-sm text-muted-foreground">
          <Link href="/terms" className="hover:text-foreground transition-colors">{t("footer.terms", "Terms of Service")}</Link>
          <Link href="/content-policy" className="hover:text-foreground transition-colors">{t("nav.contentPolicy", "Content Policy")}</Link>
          <Link href="/community-guidelines" className="hover:text-foreground transition-colors">{t("legal.guidelines.title", "Community Guidelines")}</Link>
          <Link href="/copyright" className="hover:text-foreground transition-colors">{t("legal.copyright.title", "Copyright Policy")}</Link>
        </div>
      </div>
    </PublicLayout>
  );
}
