import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const groups = read("src/pages/groups/Groups.tsx");
const members = read("src/components/groups/GroupMembersList.tsx");
const postDetail = read("src/pages/post/PostDetail.tsx");

describe("group web UI (slice C)", () => {
  it("labels plain members as Member, never Moderator", () => {
    expect(groups).toContain("authorGroupRole: undefined");
    expect(groups).toContain("Member");
    expect(postDetail).toContain("member: 'Member'");
  });

  it("delete copy is honest about soft delete", () => {
    expect(groups).toContain("soft delete");
    expect(groups).not.toContain("Permanently delete this group?");
    expect(groups).not.toContain("Group permanently deleted");
  });

  it("privacy types are the original Open, Public and Private", () => {
    expect(groups).toContain('t("groups.open", "Open")');
    expect(groups).toContain("Anyone can find and join immediately.");
    expect(groups).toContain("Only people with a valid invite can join.");
    expect(groups).not.toContain("Private, members only, request to join");
    expect(groups.match(/GROUP_PRIVACY_COPY/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("canonical slug links with id redirects", () => {
    expect(groups).toContain("path === `/groups/${id}`");
    expect(groups).toContain("setLocation(`/g/${slug}");
    expect(postDetail).toContain("groupContext.slug || groupContext.id");
  });

  it("announcement/question/poll chips on group page and post detail", () => {
    for (const src of [groups, postDetail]) {
      expect(src).toContain("Announcement");
      expect(src).toContain("Question");
      expect(src).toContain('Poll');
    }
  });

  it("notification prefs, in-group search, suggested + activity sort, slug edit", () => {
    expect(groups).toContain("/notification-prefs");
    expect(groups).toContain("/search?q=");
    expect(groups).toContain("/api/groups/suggested");
    expect(groups).toContain("sort: 'activity'");
    expect(groups).toContain('id="group-slug"');
  });

  it("member search, pagination and warn UI", () => {
    expect(members).toContain('params.set("q"');
    expect(members).toContain("Member pages");
    expect(members).toContain("/warn`");
  });

  it("post detail join-to-comment instead of a 403 surprise", () => {
    expect(postDetail).toContain("needsJoinToComment");
    expect(postDetail).toContain("Join to comment");
    expect(postDetail).toContain("commentsEnabled={canComment}");
  });
});

describe("group preview before joining", () => {
  const profile = read("src/pages/profile/Profile.tsx");
  const layout = read("src/components/layout/AppLayout.tsx");

  it("group cards are clickable to the group before joining", () => {
    expect(groups).toContain("group.name");
    expect(groups).toContain("groupPath(group as GroupView)");
  });

  it("private preview shows about/rules/count and request, no feed", () => {
    expect(groups).toContain("groupView.isPreview");
    expect(groups).toContain("Posts are private to members. Only people with a valid invite can join.");
    expect(groups).toContain("Community rules");
  });

  it("profile shows no number of groups", () => {
    expect(profile).not.toMatch(/groupsCount|groupCount|Groups<\/span>|>Groups</);
  });

  it("dropdown has My Profile only; Edit Profile is on profile + three-dot", () => {
    expect(layout).toContain("View your profile as others see it");
    expect(layout).not.toContain("/settings#profile");
  });
});

describe("profile three-dot menu", () => {
  const profile = read("src/pages/profile/Profile.tsx");

  it("own profile menu has edit, share, code, visitor (no copy-link/trust duplicates)", () => {
    expect(profile).toContain("More profile actions");
    expect(profile).toContain('href="/settings#profile"');
    expect(profile).toContain("Share profile");
    expect(profile).toContain("Copy link");
    expect(profile).toContain("Profile code");
    expect(profile).toContain("QRCode.toDataURL(profileUrl()");
    expect(profile).toContain("View as visitor");
    expect(profile).toContain("Exit visitor view");
    // One owner link to /trust beside the badge; no breakdown panel.
    expect(profile.match(/href="\/trust"/g)).toHaveLength(1);
    expect(profile).not.toContain("TrustProfilePanel");
  });

  it("other-user safety actions never target own profile in visitor view", () => {
    expect(profile).toContain("const isOwnProfile");
    expect(profile).toContain("{!isOwnProfile && currentUser && (");
    expect(profile).toContain("ReportDialog");
    expect(profile).not.toContain("{!isMe && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setIsReportOpen(true)}");
  });
});
