import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const hub = read("src/components/settings/CreatorToolsHub.tsx");
const webhooks = read("src/components/settings/WebhooksSection.tsx");
const settings = read("src/pages/settings/Settings.tsx");
const app = read("src/App.tsx");

describe("creator tools hub", () => {
  it("links only existing tool pages, each verified against App routes", () => {
    const hrefs = [...hub.matchAll(/href: '([^']+)'/g)].map((m) => m[1]);
    expect(hrefs).toEqual([
      "/dashboard", "/trust", "/drafts", "/archive", "/library",
      "/sparks/archive", "/promotions", "/workspace", "/cv", "/series",
      "/profile-viewers",
    ]);
    for (const href of hrefs) {
      expect(app, href).toContain(`path="${href}"`);
    }
    // /analytics only redirects to /promotions, so a second card for it
    // would duplicate the Promotions card.
    expect(app).toContain('<Route path="/analytics">\n        <Redirect replace to="/promotions" />');
    expect(hub).not.toContain("href: '/analytics'");
  });

  it("gates flag-controlled tools and routes invites through Settings", () => {
    expect(hub).toContain("useFeature('quick_posts_enabled')");
    expect(hub).toContain("useFeature('boost_enabled')");
    expect(hub).toContain("useFeature('series_enabled')");
    expect(hub).toContain("useFeature('profile_cv_enabled')");
    expect(settings).toContain("<CreatorToolsHub onInviteFriends={() => openSection('invites')} />");
    // Hub sits at the top of the section, above hire-me and webhooks.
    const section = settings.slice(settings.indexOf("activeSection === 'creatorTools'"));
    expect(section.indexOf("CreatorToolsHub")).toBeLessThan(section.indexOf("hireMeButton"));
    expect(section.indexOf("hireMeButton")).toBeLessThan(section.indexOf("<WebhooksSection />"));
  });

  it("section description and search keywords cover tools and webhooks", () => {
    expect(settings).toContain("settings.creatorToolsDesc");
    expect(settings).toContain("Open to work, your creator tools and webhooks");
    for (const word of ["dashboard", "trust", "drafts", "promotions", "boost", "ads", "workspace", "cv", "series", "invite", "webhooks", "zapier"]) {
      expect(settings).toContain(word);
    }
  });
});

describe("webhooks plain explanation and actions", () => {
  it("explains what a webhook is, who does not need it, and safety", () => {
    expect(webhooks).toContain("What is a webhook?");
    expect(webhooks).toContain("automation for developers and tools like Zapier or Make");
    expect(webhooks).toContain("share every new post to another site automatically");
    expect(webhooks).toContain("Most creators do not need this");
    expect(webhooks).toContain("Only events from your own account are sent");
    expect(webhooks).toContain("public https address");
    expect(webhooks).toContain("check the signature before trusting it");
    expect(webhooks).toContain("pauses itself after 10 failures");
  });

  it("labels every subscribable event in plain words with its code", () => {
    for (const [code, label] of [
      ["post.published", "New post published"],
      ["post.updated", "Post updated"],
      ["user.followed", "Someone follows you"],
      ["comment.created", "New comment on your post"],
      ["mention.created", "Someone mentions you"],
    ]) {
      expect(webhooks).toContain(`'${code}'`);
      expect(webhooks).toContain(label);
    }
  });

  it("wires send test, rotate secret and recent deliveries per hook", () => {
    expect(webhooks).toContain("/api/me/webhooks/${hook.id}/test");
    expect(webhooks).toContain("/api/me/webhooks/${hook.id}/rotate-secret");
    expect(webhooks).toContain("/api/me/webhooks/${hook.id}/deliveries");
    expect(webhooks).toContain("Send test");
    expect(webhooks).toContain("Rotate secret");
    expect(webhooks).toContain("Recent deliveries");
    // Rotated secret reuses the one-time revealed-secret box.
    expect(webhooks).toContain("setRevealedSecret(inner.secret)");
    // Busy state disables the hook's actions while one is running.
    expect(webhooks).toContain("busyKey");
    expect(webhooks).toContain("disabled={busy}");
  });
});
