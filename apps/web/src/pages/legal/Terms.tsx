import { brandName, legalEmail } from "@/lib/contact";
import { useT } from "@/lib/i18n";
import { Link } from "wouter";
import { ContactEmail } from "@/components/legal/ContactEmail";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { BackButton } from "@/components/ui/BackButton";

export function Terms() {
  const brand = brandName();
  const email = legalEmail();
  const t = useT();

  return (
    <PublicLayout>
      <div className="max-w-3xl mx-auto px-4 py-12">
        <BackButton />
        <div className="mb-10">
          <h1 className="text-4xl font-bold text-foreground mb-2">{t("legal.terms.title", "Terms of Service")}</h1>
          <p className="text-muted-foreground text-sm">{t("legal.lastUpdated28December2026Version", "Last updated 28 December 2026 · Version 1.1 · Platform:")} {brand}</p>
        </div>

        <div className="space-y-10 text-foreground/90">
          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text1About", "1. About")} {brand}</h2>
            <p className="mb-3 leading-relaxed">
              {brand}  {t("legal.isACreatorGrowthAndOpportunity", "is a creator growth and opportunity platform. We help professional creators - writers, technical creators, educators, researchers, freelancers, and thinkers - build visible career identities, grow their audience, and convert that visibility into real-world opportunities.")}
            </p>
            <p className="leading-relaxed">
              {brand}  {t("legal.isNotASocialMediaEntertainment", "is not a social media entertainment platform. It is a professional growth infrastructure for creators who take their craft seriously. By using")} {brand}{t("legal.youAgreeToTheseTermsOf", ", you agree to these Terms of Service in full.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text2Eligibility", "2. Eligibility")}</h2>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.youMustBeAtLeast16", "You must be at least 16 years old to use")} {brand}.</li>
              <li>{t("legal.youMustProvideAccurateRegistrationInformation", "You must provide accurate registration information.")}</li>
              <li>{t("legal.youAreResponsibleForMaintainingThe", "You are responsible for maintaining the security of your account credentials.")}</li>
              <li>{t("legal.youMayNotCreateAccountsOn", "You may not create accounts on behalf of others without explicit authorisation.")}</li>
              <li>{t("legal.accountsFoundToViolateTheseTerms", "Accounts found to violate these terms may be suspended or permanently removed.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text3CreatorResponsibility", "3. Creator Responsibility")}</h2>
            <p className="mb-3 leading-relaxed">
              <strong>{t("legal.youAreSolelyResponsibleForAll", "You are solely responsible for all content you publish on")} {brand}.</strong>  {t("legal.byPostingContentYouConfirmThat", "By posting content, you confirm that:")}
            </p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.youOwnTheContentOrHave", "You own the content or have all necessary rights and licences to publish it.")}</li>
              <li>{t("legal.yourContentDoesNotInfringeThe", "Your content does not infringe the intellectual property, privacy, or legal rights of any third party.")}</li>
              <li>{t("legal.yourContentDoesNotContainIllegal", "Your content does not contain illegal material, including but not limited to content that promotes violence, exploitation, harassment, discrimination, or illegal activity.")}</li>
              <li>{t("legal.youWillNotPublishMisinformationSpam", "You will not publish misinformation, spam, fraudulent content, or artificially generated content designed to deceive.")}</li>
              <li>{t("legal.youAcceptFullLegalLiabilityFor", "You accept full legal liability for the content you publish.")}</li>
            </ul>
            <p className="mt-3 leading-relaxed">
              {brand}  {t("legal.operatesAsAPublishingPlatformWe", "operates as a publishing platform. We do not pre-screen content. We reserve the right to remove any content that violates these terms without prior notice.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text4IntellectualProperty", "4. Intellectual Property")}</h2>
            <p className="mb-3 leading-relaxed">
              
              {t("legal.youRetainFullOwnershipOfYour", "You retain full ownership of your original content. By publishing on")} {brand}{t("legal.youGrantUsANonExclusive", ", you grant us a non-exclusive, royalty-free, worldwide licence to display, distribute, and promote your content within the platform and in platform marketing, unless you explicitly remove your content.")}
            </p>
            <p className="leading-relaxed">
              
              {t("legal.the", "The")} {brand}  {t("legal.nameLogoDesignAndBrandIdentity", "name, logo, design, and brand identity are the exclusive intellectual property of the platform owner. You may not reproduce, imitate, or claim ownership of any")} {brand}  {t("legal.brandAssets", "brand assets.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text5MonetisationPolicy", "5. Monetisation Policy")}</h2>
            <p className="mb-3 leading-relaxed">
              {brand}  {t("legal.doesNotOperateAnAdRevenue", "does not operate an ad-revenue or view-based creator payout system. Creators do not earn directly from views, watch time, ad revenue, or platform revenue sharing.")}
            </p>
            <p className="leading-relaxed">
              
              {t("legal.creatorEarningsFeaturesPaidServicesCommissions", "Creator earnings features (paid services, commissions, balances and withdrawals) are available only when enabled by the platform; while they are disabled, creators do not earn through QuillHive, QuillHive does not hold Workspace earnings, and users arrange any payment for work directly with each other. Creators may still find opportunities, collaborations, professional visibility, freelance contracts, and recruiter discovery facilitated through the platform. All paid features (Boosts, Spotlight, Featured Placement) are promotional tools, not income guarantee services.")}
              {" "}{t("legal.boostAndAdPaymentsArePlatformRevenue", "Boost and Create Ad payments are platform revenue, kept separate from creator earnings: paying for promotion does not create a creator balance, and no user is owed a share of it. Records of any earlier earnings, balances, withdrawals or refunds are preserved so amounts already owed can still be settled.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text6PaidServicesPayments", "6. Paid Services & Payments")}</h2>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.boostSpotlightAndFeaturedPlacementPurchases", "Boost, Spotlight, and Featured Placement purchases are non-refundable once activated.")}</li>
              <li>{t("legal.paymentsAreProcessedSecurelyViaFlutterwave", "Payments are processed securely via Flutterwave or Stripe, depending on the provider you choose at checkout. We do not store full payment card details.")}</li>
              <li>{t("legal.boostActivationsAreContingentOnSuccessful", "Boost activations are contingent on successful payment verification. Failed payments will not activate any boost.")}</li>
              <li>{t("legal.duplicatePaymentsArePreventedYouMay", "Duplicate payments are prevented. You may not game boost systems through repeated purchases.")}</li>
              <li>{t("legal.promotionalResultsImpressionsReachRecruiterViews", "Promotional results (impressions, reach, recruiter views) are estimates and not guaranteed outcomes.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text7ProhibitedConduct", "7. Prohibited Conduct")}</h2>
            <p className="mb-3 leading-relaxed">{t("legal.youAgreeNotTo", "You agree not to:")}</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.postContentThatIsIllegalHarmful", "Post content that is illegal, harmful, defamatory, abusive, threatening, or fraudulent.")}</li>
              <li>{t("legal.scrapeHarvestOrExtractDataFrom", "Scrape, harvest, or extract data from the platform using automated means.")}</li>
              <li>{t("legal.attemptToGainUnauthorisedAccessTo", "Attempt to gain unauthorised access to other accounts, systems, or data.")}</li>
              <li>{t("legal.abuseTheReportingOrSupportSystem", "Abuse the reporting or support system through false or malicious submissions.")}</li>
              <li>{t("legal.impersonateOtherCreatorsBrandsOrPlatform", "Impersonate other creators, brands, or platform staff.")}</li>
              <li>{t("legal.artificiallyInflateYourEngagementMetricsFollower", "Artificially inflate your engagement metrics, follower counts, or post performance.")}</li>
              <li>{t("legal.distributeMalwarePhishingLinksOrMalicious", "Distribute malware, phishing links, or malicious files through the platform.")}</li>
              <li>{t("legal.violateApplicableLawsInYourJurisdiction", "Violate applicable laws in your jurisdiction or the jurisdiction in which")} {brand}  {t("legal.operates", "operates.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text8ModerationAccountEnforcement", "8. Moderation & Account Enforcement")}</h2>
            <p className="leading-relaxed">
              {brand}  {t("legal.reservesTheRightToWarnRestrict", "reserves the right to warn, restrict, suspend, or permanently terminate accounts that violate these terms. We may act without prior notice in cases of serious violations. Moderation decisions may be appealed through the support system.")} {brand}  {t("legal.decisionsOnFinalAccountStatusAre", "decisions on final account status are binding.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text9DisclaimerOfWarranties", "9. Disclaimer of Warranties")}</h2>
            <p className="leading-relaxed">
              {brand}  {t("legal.isProvidedAsIsWithoutWarranties", "is provided \"as is\" without warranties of any kind, express or implied. We do not guarantee uninterrupted availability, accuracy of platform features, or specific outcomes from using platform services. Use")} {brand}  {t("legal.atYourOwnRisk", "at your own risk.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text10LimitationOfLiability", "10. Limitation of Liability")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.toTheMaximumExtentPermittedBy", "To the maximum extent permitted by law,")} {brand}  {t("legal.andItsOwnerShallNotBe", "and its owner shall not be liable for any indirect, incidental, consequential, or punitive damages arising from your use of the platform, content posted by other users, or any platform decisions including account enforcement actions.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text11ChangesToTerms", "11. Changes to Terms")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.weMayUpdateTheseTermsAt", "We may update these Terms at any time. Continued use of")} {brand}  {t("legal.afterUpdatesConstitutesAcceptanceOfThe", "after updates constitutes acceptance of the revised terms. We will notify users of material changes through the platform or by email.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text12Contact", "12. Contact")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.forLegalEnquiriesOrTermsRelated", "For legal enquiries or terms-related questions, contact us at:")}{" "}
              <ContactEmail email={email} className="text-primary hover:underline" />
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t border-border flex flex-wrap gap-4 text-sm text-muted-foreground">
          <Link href="/privacy" className="hover:text-foreground transition-colors">{t("footer.privacy", "Privacy Policy")}</Link>
          <Link href="/content-policy" className="hover:text-foreground transition-colors">{t("nav.contentPolicy", "Content Policy")}</Link>
          <Link href="/community-guidelines" className="hover:text-foreground transition-colors">{t("legal.guidelines.title", "Community Guidelines")}</Link>
          <Link href="/copyright" className="hover:text-foreground transition-colors">{t("legal.copyright.title", "Copyright Policy")}</Link>
        </div>
      </div>
    </PublicLayout>
  );
}
