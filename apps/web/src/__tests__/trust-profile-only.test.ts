import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// Emmanuel: trust score/level belongs on the profile (visibility-gated),
// not on posts or other non-profile surfaces.
describe("trust score is profile-only", () => {
  it("PostCard shows AI label, never trust score/level", () => {
    const card = read("src/components/post/PostCard.tsx");
    expect(card).not.toContain("TrustScoreBadge");
    expect(card).not.toContain("authorTrustBadge");
    expect(card).toContain("<AiBadge isAi={resolveIsAi(post, post.author)} />");
  });

  it("group members, join requests, comments, curators, workspace show no trust", () => {
    expect(read("src/components/groups/GroupMembersList.tsx")).not.toContain("<TrustBadge");
    expect(read("src/pages/groups/Groups.tsx")).not.toContain("Trust score {request.trustScore}");
    const detail = read("src/pages/post/PostDetail.tsx");
    expect(detail).not.toContain("LEVEL_LABELS[c.creatorLevel]");
    expect(detail).not.toContain("trustTier === 'trusted'");
    expect(read("src/pages/workspace/JobsPanel.tsx")).not.toContain("Trust: {j.author.trustTier}");
    expect(read("src/pages/workspace/OpportunityDetail.tsx")).not.toContain("Trust: {job.author.trustTier}");
  });

  it("profile, own dropdown and /trust keep trust", () => {
    expect(read("src/pages/profile/Profile.tsx")).toContain("<TrustBadge badge={user.trustBadge}");
    expect(read("src/components/layout/AppLayout.tsx")).toContain('href="/trust"');
    expect(read("src/pages/trust/TrustScore.tsx")).toContain('href="/settings#privacy"');
  });
});
