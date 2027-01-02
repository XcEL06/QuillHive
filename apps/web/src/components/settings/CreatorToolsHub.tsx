import { Link } from 'wouter';
import {
  Archive, BarChart3, BookOpen, Briefcase, ChevronRight, Eye, FileText, Layers,
  Library, Megaphone, ShieldCheck, UserPlus, Zap,
} from 'lucide-react';
import { useT } from '@/lib/i18n';
import { useFeature } from '@/lib/features';

/**
 * Creator Tools hub (Settings, Creator tools). Entry points only: every
 * card links to the existing tool page, nothing is reimplemented here.
 * Flag-gated tools hide while their flag is off, matching their routes.
 * Analytics has no card of its own: /analytics redirects to /promotions,
 * so one Promotions card covers Boost, Ads and their numbers.
 */
export function CreatorToolsHub({ onInviteFriends }: { onInviteFriends: () => void }) {
  const t = useT();
  const sparksEnabled = useFeature('quick_posts_enabled');
  const promotionsEnabled = useFeature('boost_enabled');
  const seriesEnabled = useFeature('series_enabled');
  const cvEnabled = useFeature('profile_cv_enabled');

  const tools: Array<{
    id: string;
    icon: typeof BarChart3;
    name: string;
    description: string;
    href?: string;
    onClick?: () => void;
    show: boolean;
  }> = [
    { id: 'dashboard', icon: BarChart3, name: t('nav.growthDashboard', 'Growth Dashboard'), description: t('settings.creatorHubDashboardDesc', 'See how your posts and audience are growing.'), href: '/dashboard', show: true },
    { id: 'trust', icon: ShieldCheck, name: t('nav.trustScore', 'Trust Score'), description: t('settings.creatorHubTrustDesc', 'Your track record, and who can see it.'), href: '/trust', show: true },
    { id: 'drafts', icon: FileText, name: t('nav.drafts', 'Drafts'), description: t('settings.creatorHubDraftsDesc', 'Posts you started but have not published yet.'), href: '/drafts', show: true },
    { id: 'archive', icon: Archive, name: t('nav.archive', 'Archive'), description: t('settings.creatorHubArchiveDesc', 'Posts you took off your profile.'), href: '/archive', show: true },
    { id: 'library', icon: Library, name: t('nav.library', 'Library'), description: t('settings.creatorHubLibraryDesc', 'Collections you built from posts and links.'), href: '/library', show: true },
    { id: 'sparks', icon: Zap, name: t('nav.sparksArchive', 'Sparks archive'), description: t('settings.creatorHubSparksDesc', 'Your past Sparks, kept after they expire.'), href: '/sparks/archive', show: sparksEnabled },
    { id: 'promotions', icon: Megaphone, name: t('settings.creatorHubPromotions', 'Promotions: Boost and Ads'), description: t('settings.creatorHubPromotionsDesc', 'Pay to push a post further, or run an ad.'), href: '/promotions', show: promotionsEnabled },
    { id: 'workspace', icon: Briefcase, name: t('nav.workspace', 'Workspace'), description: t('settings.creatorHubWorkspaceDesc', 'Find work, hire people and collaborate.'), href: '/workspace', show: true },
    { id: 'cv', icon: BookOpen, name: t('nav.cvBuilder', 'CV Builder'), description: t('settings.creatorHubCvDesc', 'Build a CV from your profile and work.'), href: '/cv', show: cvEnabled },
    { id: 'series', icon: Layers, name: t('nav.series', 'Series'), description: t('settings.creatorHubSeriesDesc', 'Group related posts into one series.'), href: '/series', show: seriesEnabled },
    { id: 'profileViewers', icon: Eye, name: t('settings.creatorHubProfileViewers', 'Profile viewers'), description: t('settings.creatorHubProfileViewersDesc', 'See who has looked at your profile.'), href: '/profile-viewers', show: true },
    { id: 'invite', icon: UserPlus, name: t('settings.inviteFriends', 'Invite friends'), description: t('settings.inviteCreatorsAndTrackRewards', 'Invite creators and track rewards'), onClick: onInviteFriends, show: true },
  ];

  const cardClass = 'group flex items-start gap-3 rounded-xl border border-border/60 bg-card p-3.5 text-start transition-colors hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

  return (
    <div>
      <h3 className="font-medium">{t('settings.creatorHubTitle', 'Your creator tools')}</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {t('settings.creatorHubDesc', 'Everything for growing and managing your work, in one place. Each tool opens its own page.')}
      </p>
      <div className="mt-3 grid gap-2.5 sm:grid-cols-2" data-testid="creator-tools-hub">
        {tools.filter((tool) => tool.show).map((tool) => {
          const Icon = tool.icon;
          const body = (
            <>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden>
                <Icon className="h-[18px] w-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{tool.name}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{tool.description}</span>
              </span>
              <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 rtl:rotate-180" aria-hidden />
            </>
          );
          return tool.href ? (
            <Link key={tool.id} href={tool.href} className={cardClass} data-testid={`creator-tool-${tool.id}`}>
              {body}
            </Link>
          ) : (
            <button key={tool.id} type="button" onClick={tool.onClick} className={cardClass} data-testid={`creator-tool-${tool.id}`}>
              {body}
            </button>
          );
        })}
      </div>
    </div>
  );
}
