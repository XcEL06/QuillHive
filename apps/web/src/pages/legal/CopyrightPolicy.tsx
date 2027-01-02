import { brandName, legalEmail } from "@/lib/contact";
import { useT } from "@/lib/i18n";
import { Link } from "wouter";
import { ContactEmail } from "@/components/legal/ContactEmail";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { BackButton } from "@/components/ui/BackButton";

export function CopyrightPolicy() {
  const brand = brandName();
  const email = legalEmail();
  const t = useT();

  return (
    <PublicLayout>
      <div className="max-w-3xl mx-auto px-4 py-12">
        <BackButton />
        <div className="mb-10">
          <h1 className="text-4xl font-bold text-foreground mb-2">{t("legal.copyright.title", "Copyright Policy")}</h1>
          <p className="text-muted-foreground text-sm">{t("legal.lastUpdated28December2026Version", "Last updated 28 December 2026 · Version 1.1 · Platform:")} {brand}</p>
        </div>

        <div className="space-y-10 text-foreground/90">
          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text1CopyrightOwnership", "1. Copyright Ownership")}</h2>
            <p className="mb-3 leading-relaxed">
              
              {t("legal.creatorsOn", "Creators on")} {brand}  {t("legal.retainFullCopyrightOwnershipOfThe", "retain full copyright ownership of the original content they publish. Publishing on")} {brand}  {t("legal.doesNotTransferCopyrightToThe", "does not transfer copyright to the platform.")}
            </p>
            <p className="leading-relaxed">
              
              {t("legal.byPublishingOn", "By publishing on")} {brand}{t("legal.youGrantANonExclusiveRoyalty", ", you grant a non-exclusive, royalty-free licence for the platform to display, distribute, and promote your content within the service and in platform marketing materials.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text2PlatformIntellectualProperty", "2. Platform Intellectual Property")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.the", "The")} {brand}  {t("legal.nameLogoInterfaceDesignBrandIdentity", "name, logo, interface design, brand identity, and all platform-generated assets are the exclusive intellectual property of the platform owner. You may not reproduce, copy, modify, or claim ownership of any")} {brand}  {t("legal.brandAssetsWithoutExplicitWrittenPermission", "brand assets without explicit written permission.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text3CopyrightInfringement", "3. Copyright Infringement")}</h2>
            <p className="mb-3 leading-relaxed">
              
              {t("legal.youMustNotPublishContentThat", "You must not publish content that infringes the copyright of others. This includes:")}
            </p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.reproducingSubstantialPortionsOfAnotherPerson", "Reproducing substantial portions of another person's work without permission.")}</li>
              <li>{t("legal.publishingCopyrightedImagesVideosOrAudio", "Publishing copyrighted images, videos, or audio without a valid licence.")}</li>
              <li>{t("legal.presentingOthersWorkAsYourOwn", "Presenting others' work as your own (plagiarism).")}</li>
              <li>{t("legal.removingCopyrightNoticesOrAttributionFrom", "Removing copyright notices or attribution from content you republish.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text4DMCATakedownProcess", "4. DMCA Takedown Process")}</h2>
            <p className="mb-3 leading-relaxed">
              
              {t("legal.ifYouBelieveYourCopyrightedWork", "If you believe your copyrighted work has been published on")} {brand}  {t("legal.withoutAuthorisationYouMaySubmitA", "without authorisation, you may submit a DMCA takedown notice via:")}
            </p>
            <p className="mb-4 font-medium">
              <ContactEmail email={email} className="text-primary hover:underline" />
            </p>
            <p className="mb-3 leading-relaxed">{t("legal.yourNoticeMustInclude", "Your notice must include:")}</p>
            <ul className="list-disc ps-6 space-y-2 leading-relaxed">
              <li>{t("legal.identificationOfTheCopyrightedWorkYou", "Identification of the copyrighted work you claim has been infringed.")}</li>
              <li>{t("legal.theURLOfTheAllegedlyInfringing", "The URL of the allegedly infringing content on")} {brand}.</li>
              <li>{t("legal.yourContactInformationNameAddressEmail", "Your contact information (name, address, email).")}</li>
              <li>{t("legal.aStatementThatYouHaveA", "A statement that you have a good-faith belief that the use is not authorised by the copyright owner, its agent, or law.")}</li>
              <li>{t("legal.aStatementUnderPenaltyOfPerjury", "A statement, under penalty of perjury, that the information in your notice is accurate and that you are the copyright owner or authorised to act on their behalf.")}</li>
              <li>{t("legal.yourPhysicalOrElectronicSignature", "Your physical or electronic signature.")}</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text5CounterNotice", "5. Counter-Notice")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.ifYouBelieveYourContentWas2", "If you believe your content was removed in error, you may submit a counter-notice the same way. Counter-notices must include your name, address, a statement under penalty of perjury that you have a good-faith belief the content was removed in error, and your consent to the jurisdiction of a federal court in the applicable district.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text6RepeatInfringers", "6. Repeat Infringers")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.accountsThatRepeatedlyInfringeCopyrightWill", "Accounts that repeatedly infringe copyright will be permanently suspended in accordance with our Terms of Service and applicable law.")}
            </p>
          </section>

          <section>
            <h2 className="text-xl font-semibold mb-4 text-foreground">{t("legal.text7Contact", "7. Contact")}</h2>
            <p className="leading-relaxed">
              
              {t("legal.copyrightEnquiries", "Copyright enquiries:")} <ContactEmail email={email} className="text-primary hover:underline" />
            </p>
          </section>
        </div>

        <div className="mt-12 pt-8 border-t border-border flex flex-wrap gap-4 text-sm text-muted-foreground">
          <Link href="/terms" className="hover:text-foreground transition-colors">{t("footer.terms", "Terms of Service")}</Link>
          <Link href="/privacy" className="hover:text-foreground transition-colors">{t("footer.privacy", "Privacy Policy")}</Link>
          <Link href="/content-policy" className="hover:text-foreground transition-colors">{t("nav.contentPolicy", "Content Policy")}</Link>
          <Link href="/community-guidelines" className="hover:text-foreground transition-colors">{t("legal.guidelines.title", "Community Guidelines")}</Link>
        </div>
      </div>
    </PublicLayout>
  );
}
