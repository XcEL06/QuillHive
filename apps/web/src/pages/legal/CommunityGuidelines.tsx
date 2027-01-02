import { brandName, legalEmail } from "@/lib/contact";
import { useT } from "@/lib/i18n";
import { Link } from "wouter";
import { ContactEmail } from "@/components/legal/ContactEmail";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { BackButton } from "@/components/ui/BackButton";

export function CommunityGuidelines() {
  const brand = brandName();
  const email = legalEmail();
  const t = useT();

  return (
    <PublicLayout>
      <div className="max-w-3xl mx-auto px-4 py-12">
        <BackButton />
        <div className="mb-10">
          <h1 className="text-4xl font-bold text-foreground mb-2">{t("legal.guidelines.title", "Community Guidelines")}</h1>
          <p className="text-muted-foreground text-sm">{t("legal.effectiveMay2026Platform", "Effective May 2026 · Platform:")} {brand}</p>
          <p className="mt-4 text-lg text-foreground/80 leading-relaxed">
            {brand}  {t("legal.isBuiltForEveryoneWhoWants", "is built for everyone who wants to grow, get discovered, and find real opportunities. These guidelines protect that mission and the community that makes it possible.")}
          </p>
        </div>

        <div className="space-y-10 text-foreground/90">
          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text1CreateWithPurpose", "1. Create With Purpose")}</h2>
            <p className="mb-3 leading-relaxed">
              {brand}  {t("legal.isAPlatformForCreatorsWho", "is a platform for creators who are building something real. We encourage:")}
            </p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.originalWritingTechnicalContentCreativeWork", "Original writing, technical content, creative work, research, and professional insights.")}</li>
              <li>{t("legal.thoughtfulSparksBehindTheScenesUpdates", "Thoughtful sparks, behind-the-scenes updates, and creator momentum posts.")}</li>
              <li>{t("legal.longFormStoriesEssaysAndImmersive", "Long-form stories, essays, and immersive creative work.")}</li>
              <li>{t("legal.collaborativeEngagementMeaningfulCommentsRespectfulDebate", "Collaborative engagement - meaningful comments, respectful debate, and constructive feedback.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text2ContentStandards", "2. Content Standards")}</h2>
            <p className="mb-3 leading-relaxed">{t("legal.allContentOn", "All content on")} {brand} must:</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.beOriginalOrProperlyAttributedWhere", "Be original or properly attributed where it builds on others' work.")}</li>
              <li>{t("legal.respectTheIntellectualPropertyRightsOf", "Respect the intellectual property rights of others.")}</li>
              <li>{t("legal.meetBasicQualityStandardsWeAre", "Meet basic quality standards - we are a professional platform, not a dump for AI-generated spam.")}</li>
              <li>{t("legal.beAccurateWhenPresentingFactualClaims", "Be accurate when presenting factual claims. Do not publish deliberate misinformation.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text3ProhibitedContent", "3. Prohibited Content")}</h2>
            <p className="mb-3 leading-relaxed">{t("legal.theFollowingContentIsStrictlyProhibited", "The following content is strictly prohibited:")}</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.hateSpeechDiscriminationOrContentTargeting", "Hate speech, discrimination, or content targeting individuals based on race, religion, gender, sexuality, disability, or national origin.")}</li>
              <li>{t("legal.harassmentThreatsDoxxingOrTargetedAbuse", "Harassment, threats, doxxing, or targeted abuse toward any individual or group.")}</li>
              <li>{t("legal.sexualContentInvolvingMinorsInAny", "Sexual content involving minors, in any form.")}</li>
              <li>{t("legal.violentGraphicOrDisturbingContentShared", "Violent, graphic, or disturbing content shared without clear creative or educational purpose.")}</li>
              <li>{t("legal.illegalContentIncludingContentPromotingDrug", "Illegal content including content promoting drug trafficking, fraud, or criminal activity.")}</li>
              <li>{t("legal.spamMassPostingLowQualityContent", "Spam - mass-posting low-quality content, cross-posting identical content, or using the platform for unsolicited promotions.")}</li>
              <li>{t("legal.phishingMalwareOrContentDesignedTo", "Phishing, malware, or content designed to deceive or defraud other users.")}</li>
              <li>{t("legal.impersonationOfOtherCreatorsBrandsOr", "Impersonation of other creators, brands, or")} {brand}  {t("legal.staff", "staff.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text4RespectfulInteraction", "4. Respectful Interaction")}</h2>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.engageWithOthersWorkConstructivelyCritique", "Engage with others' work constructively. Critique ideas, not people.")}</li>
              <li>{t("legal.disagreementIsWelcomePersonalAttacksAre", "Disagreement is welcome. Personal attacks are not.")}</li>
              <li>{t("legal.doNotWeaponiseTheReportSystem", "Do not weaponise the report system against creators you disagree with. False reports are a violation of these guidelines.")}</li>
              <li>{t("legal.respectThat", "Respect that")} {brand}  {t("legal.creatorsAreBuildingCareersTreatTheir", "creators are building careers. Treat their work accordingly.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text5Authenticity", "5. Authenticity")}</h2>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.beHonestAboutWhoYouAre", "Be honest about who you are. Fake profiles, fake credentials, and misleading identity claims are prohibited.")}</li>
              <li>{t("legal.doNotArtificiallyInflateYourEngagement", "Do not artificially inflate your engagement metrics, follower counts, or content reach.")}</li>
              <li>{t("legal.discloseClearlyWhenContentIsAI", "Disclose clearly when content is AI-assisted or AI-generated. Passing AI output as entirely original work is a violation of platform authenticity standards.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text6ProfessionalConduct", "6. Professional Conduct")}</h2>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.opportunitiesCollaborationRequestsAndProfessionalConnections", "Opportunities, collaboration requests, and professional connections should be approached with genuine intent.")}</li>
              <li>{t("legal.doNotUse", "Do not use")} {brand}  {t("legal.toSolicitPersonalPaymentsPitchPyramid", "to solicit personal payments, pitch pyramid schemes, or recruit for fraudulent opportunities.")}</li>
              <li>{t("legal.paidBoostAndSpotlightPlacementsMust", "Paid Boost and Spotlight placements must represent genuine creator work, not spam or low-quality content.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text7Enforcement", "7. Enforcement")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.violationsOfTheseGuidelinesMayResult", "Violations of these guidelines may result in content removal, account warnings, temporary restrictions, or permanent bans depending on severity and history. We investigate all credible reports. Decisions may be appealed through the support system.")} {brand}  {t("legal.reservesFinalAuthorityOnEnforcementDecisions", "reserves final authority on enforcement decisions.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text8ReportViolations", "8. Report Violations")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.useTheReportFeatureOnAny", "Use the report feature on any post, comment, or profile to flag potential violations. For urgent or serious concerns, contact us at")}{" "}
              <ContactEmail email={email} className="text-primary hover:underline" />.
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t border-border flex flex-wrap gap-4 text-sm text-muted-foreground">
          <Link href="/terms" className="hover:text-foreground transition-colors">{t("footer.terms", "Terms of Service")}</Link>
          <Link href="/privacy" className="hover:text-foreground transition-colors">{t("footer.privacy", "Privacy Policy")}</Link>
          <Link href="/content-policy" className="hover:text-foreground transition-colors">{t("nav.contentPolicy", "Content Policy")}</Link>
          <Link href="/copyright" className="hover:text-foreground transition-colors">{t("legal.copyright.title", "Copyright Policy")}</Link>
        </div>
      </div>
    </PublicLayout>
  );
}
