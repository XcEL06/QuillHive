import { useEffect, useMemo, useState } from 'react';
import { useI18n, useT } from '@/lib/i18n';
import { useLocation } from 'wouter';
import { useAuthStore } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, ChevronRight, Feather, Sparkles, BookOpen, Palette, Briefcase, UserPlus, Users, GraduationCap, Code, Heart, Globe, TrendingUp, Eye, Trophy, Zap, Target, Star, Layers, DollarSign, Compass, PenTool, Camera, Mic, Video, BarChart2, Building2 } from 'lucide-react';
import { getStoredToken, apiFetch } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { AiBadge, resolveIsAi } from '@/components/trust/AiBadge';
import { filterSuggestedCreators } from '@/lib/suggestedCreators';

const INTERESTS = [
  'Writing', 'Poetry', 'Fiction', 'Non-Fiction', 'Art', 'Photography', 'Music', 'Film', 'Design',
  'Technology', 'Science', 'Business', 'Finance', 'Education', 'Career', 'Marketing', 'Productivity',
  'Travel', 'Food', 'Wellness', 'Fitness', 'Parenting', 'Relationships', 'Mental Health',
  'Culture', 'History', 'Philosophy', 'Politics', 'News', 'Books', 'Gaming', 'Sports',
  'DIY', 'Gardening', 'Pets', 'Fashion', 'Beauty', 'Cars', 'Outdoors',
];

const IDENTITY_TYPES = [
  { id: 'everyone', get label() { return useI18n.getState().t("ui.justHere", "Just here"); }, icon: Globe, get desc() { return useI18n.getState().t("ui.iWantToReadLearnAnd", "I want to read, learn, and connect"); } },
  { id: 'creator', get label() { return useI18n.getState().t("profile.creator", "Creator"); }, icon: Sparkles, get desc() { return useI18n.getState().t("ui.iCreateAndShareThingsI", "I create and share things I love"); } },
  { id: 'reader', get label() { return useI18n.getState().t("profile.reader", "Reader"); }, icon: BookOpen, get desc() { return useI18n.getState().t("ui.iDiscoverStoriesAndIdeasI", "I discover stories and ideas I love"); } },
  { id: 'writer', get label() { return useI18n.getState().t("profile.writer", "Writer"); }, icon: Feather, get desc() { return useI18n.getState().t("ui.iShareWordsEssaysOrStories", "I share words, essays, or stories"); } },
  { id: 'artist', get label() { return useI18n.getState().t("profile.artist", "Artist"); }, icon: Palette, get desc() { return useI18n.getState().t("ui.iShareVisualArtOrPhotography", "I share visual art or photography"); } },
  { id: 'professional', get label() { return useI18n.getState().t("profile.professional", "Professional"); }, icon: Briefcase, get desc() { return useI18n.getState().t("ui.iShareWorkExpertiseOrInsight", "I share work, expertise, or insight"); } },
  { id: 'student', get label() { return useI18n.getState().t("ui.studentLearner", "Student / Learner"); }, icon: GraduationCap, get desc() { return useI18n.getState().t("ui.iAmHereToLearnAnd", "I am here to learn and grow"); } },
  { id: 'builder', get label() { return useI18n.getState().t("ui.builderMaker", "Builder / Maker"); }, icon: Code, get desc() { return useI18n.getState().t("ui.iBuildThingsAndShareWhat", "I build things and share what I make"); } },
  { id: 'hobbyist', get label() { return useI18n.getState().t("profile.hobbyist", "Hobbyist"); }, icon: Heart, get desc() { return useI18n.getState().t("ui.iShareAHobbyOrPassion", "I share a hobby or passion project"); } },
  { id: 'community', get label() { return useI18n.getState().t("ui.communityMember", "Community member"); }, icon: Users, get desc() { return useI18n.getState().t("ui.iWantToBePartOf", "I want to be part of a kind community"); } },
  { id: 'other', get label() { return useI18n.getState().t("profile.otherIdentity", "Other"); }, icon: Globe, get desc() { return useI18n.getState().t("ui.somethingElseBringsMeHere", "Something else brings me here"); } },
];

const CREATOR_GOALS = [
  { id: 'grow_audience', get label() { return useI18n.getState().t("ui.growMyAudience", "Grow my audience"); }, icon: TrendingUp, get desc() { return useI18n.getState().t("ui.reachMoreReadersAndBuildA", "Reach more readers and build a following"); }, color: 'primary' },
  { id: 'get_discovered', get label() { return useI18n.getState().t("ui.getDiscovered", "Get discovered"); }, icon: Compass, get desc() { return useI18n.getState().t("ui.beFoundByTheRightPeople", "Be found by the right people for my work"); }, color: 'violet' },
  { id: 'earn_opportunities', get label() { return useI18n.getState().t("ui.earnOpportunities", "Earn opportunities"); }, icon: DollarSign, get desc() { return useI18n.getState().t("ui.landFreelanceWorkCollabsOrCommissions", "Land freelance work, collabs, or commissions"); }, color: 'amber' },
  { id: 'build_portfolio', get label() { return useI18n.getState().t("ui.buildMyPortfolio", "Build my portfolio"); }, icon: Layers, get desc() { return useI18n.getState().t("ui.showcaseMyBestWorkInOne", "Showcase my best work in one place"); }, color: 'blue' },
  { id: 'improve_craft', get label() { return useI18n.getState().t("ui.improveMyCraft", "Improve my craft"); }, icon: Star, get desc() { return useI18n.getState().t("ui.getFeedbackAndGrowAsA", "Get feedback and grow as a creator"); }, color: 'green' },
  { id: 'connect_creators', get label() { return useI18n.getState().t("ui.connectWithCreators", "Connect with creators"); }, icon: Users, get desc() { return useI18n.getState().t("ui.collaborateAndNetworkWithPeers", "Collaborate and network with peers"); }, color: 'pink' },
  { id: 'share_ideas', get label() { return useI18n.getState().t("ui.shareMyIdeas", "Share my ideas"); }, icon: Sparkles, get desc() { return useI18n.getState().t("ui.expressMyselfAndContributePerspectives", "Express myself and contribute perspectives"); }, color: 'indigo' },
  { id: 'build_brand', get label() { return useI18n.getState().t("ui.buildMyBrand", "Build my brand"); }, icon: Building2, get desc() { return useI18n.getState().t("ui.establishMyNameAndReputation", "Establish my name and reputation"); }, color: 'orange' },
];

const SKILL_CATEGORIES = [
  {
    get label() { return useI18n.getState().t("ui.writingContent", "Writing & Content"); },
    icon: PenTool,
    skills: ['Copywriting', 'Ghostwriting', 'Content Strategy', 'Blogging', 'Screenwriting', 'Technical Writing', 'UX Writing', 'Journalism', 'Editing', 'SEO Writing'],
  },
  {
    get label() { return useI18n.getState().t("ui.visualDesign", "Visual & Design"); },
    icon: Palette,
    skills: ['Illustration', 'Graphic Design', 'UI/UX Design', 'Brand Identity', 'Motion Graphics', 'Infographics', 'Typography', 'Concept Art'],
  },
  {
    get label() { return useI18n.getState().t("ui.photographyVideo", "Photography & Video"); },
    icon: Camera,
    skills: ['Photography', 'Photo Editing', 'Videography', 'Video Editing', 'Color Grading', 'Documentary', 'Product Photography'],
  },
  {
    get label() { return useI18n.getState().t("ui.audioMusic", "Audio & Music"); },
    icon: Mic,
    skills: ['Podcasting', 'Music Production', 'Voiceover', 'Sound Design', 'Mixing & Mastering', 'Songwriting'],
  },
  {
    get label() { return useI18n.getState().t("ui.marketingGrowth", "Marketing & Growth"); },
    icon: BarChart2,
    skills: ['Social Media', 'Email Marketing', 'Growth Hacking', 'Community Building', 'Influencer Strategy', 'Analytics', 'PR & Outreach'],
  },
];

const GOAL_COLORS: Record<string, string> = {
  primary: 'border-primary bg-primary/10 text-primary',
  violet: 'border-violet-500 bg-violet-500/10 text-violet-500',
  amber: 'border-amber-500 bg-amber-500/10 text-amber-500',
  blue: 'border-blue-500 bg-blue-500/10 text-blue-500',
  green: 'border-green-500 bg-green-500/10 text-green-500',
  pink: 'border-pink-500 bg-pink-500/10 text-pink-500',
  indigo: 'border-indigo-500 bg-indigo-500/10 text-indigo-500',
  orange: 'border-orange-500 bg-orange-500/10 text-orange-500',
};

interface OnboardingTopic {
  id?: number;
  name: string;
  slug: string;
  emoji?: string | null;
  postCount?: number;
}

const slugifyInterest = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export default function Onboarding() {
  const t = useT();
  const [, setLocation] = useLocation();
  const { user, refreshUser } = useAuthStore();
  const { toast } = useToast();
  const token = getStoredToken();

  const [step, setStep] = useState(0);
  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);
  const [identityType, setIdentityType] = useState('');
  const [selectedGoals, setSelectedGoals] = useState<string[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [bio, setBio] = useState('');
  const [headline, setHeadline] = useState('');
  const [suggestedCreators, setSuggestedCreators] = useState<Record<string, unknown>[]>([]);
  const [suggestedError, setSuggestedError] = useState(false);
  const [topics, setTopics] = useState<OnboardingTopic[]>([]);
  const [topicQuery, setTopicQuery] = useState('');
  const [followedIds, setFollowedIds] = useState<Set<number>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [activeSkillCategory, setActiveSkillCategory] = useState(0);

  const isCreatorType = ['creator', 'writer', 'artist', 'professional', 'builder', 'hobbyist'].includes(identityType);

  const toggleInterest = (interest: string) => {
    setSelectedInterests(prev =>
      prev.includes(interest) ? prev.filter(i => i !== interest) : [...prev, interest]
    );
  };

  const toggleGoal = (goalId: string) => {
    setSelectedGoals(prev =>
      prev.includes(goalId) ? prev.filter(g => g !== goalId) : prev.length < 3 ? [...prev, goalId] : prev
    );
  };

  const toggleSkill = (skill: string) => {
    setSelectedSkills(prev =>
      prev.includes(skill) ? prev.filter(s => s !== skill) : prev.length < 12 ? [...prev, skill] : prev
    );
  };

  useEffect(() => {
    let active = true;
    apiFetch('/api/topics', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(async (res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!active) return;
        const rows = Array.isArray(data)
          ? data.filter((topic: any) => topic?.name && topic?.slug)
          : [];
        setTopics(rows.length > 0
          ? rows
          : INTERESTS.map((name) => ({ name, slug: slugifyInterest(name) })));
      })
      .catch(() => {
        if (active) setTopics(INTERESTS.map((name) => ({ name, slug: slugifyInterest(name) })));
      });
    return () => { active = false; };
  }, [token]);

  const visibleTopics = useMemo(() => {
    const query = topicQuery.trim().toLowerCase();
    const pool: OnboardingTopic[] = topics.length > 0 ? topics : INTERESTS.map((name) => ({ name, slug: slugifyInterest(name) }));
    return query ? pool.filter((topic) => topic.name.toLowerCase().includes(query)) : pool;
  }, [topics, topicQuery]);

  const loadSuggestedCreators = async () => {
    try {
      const res = await apiFetch('/api/users/recommended?limit=12', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const filtered = filterSuggestedCreators(Array.isArray(data) ? data : [], user);
      // Surface people whose headline/bio mentions a picked topic first;
      // everyone else stays, in server order, after them.
      const interests = selectedInterests.map((interest) => interest.toLowerCase());
      const matchesInterest = (creator: Record<string, unknown>) => {
        const haystack = `${creator.headline ?? ''} ${creator.bio ?? ''}`.toLowerCase();
        return interests.some((interest) => haystack.includes(interest));
      };
      const ranked = [...filtered].sort(
        (a, b) => Number(matchesInterest(b as Record<string, unknown>)) - Number(matchesInterest(a as Record<string, unknown>)),
      );
      setSuggestedCreators(ranked.slice(0, 5) as Record<string, unknown>[]);
      setSuggestedError(false);
    } catch {
      setSuggestedCreators([]);
      setSuggestedError(true);
    }
  };

  // steps: 0=welcome, 1=interests, 2=type, 3=goals, 4=skills(creator only), 5=profile, 6=follow
  const steps = isCreatorType
    ? ['welcome', 'interests', 'type', 'goals', 'skills', 'profile', 'follow']
    : ['welcome', 'interests', 'type', 'goals', 'profile', 'follow'];
  const totalSteps = steps.length - 1;
  const progress = step > 0 ? (step / totalSteps) * 100 : 0;
  const currentStepName = steps[step] ?? 'welcome';

  const handleNext = async () => {
    if (currentStepName === 'interests' && selectedInterests.length < 3) {
      toast({ title: t("ui.pickAtLeast3Interests", "Pick at least 3 interests"), variant: 'destructive' });
      return;
    }
    if (currentStepName === 'type' && !identityType) {
      toast({ title: t("ui.pickWhatBringsYouHere", "Pick what brings you here"), variant: 'destructive' });
      return;
    }
    if (currentStepName === 'profile') {
      setIsLoading(true);
      try {
        const profileRes = await apiFetch('/api/users/me/profile', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({
            bio: bio || undefined,
            headline: headline || undefined,
            identityType,
          }),
        });
        if (!profileRes.ok) throw new Error('Could not save your profile.');

        for (const interest of selectedInterests) {
          const known = topics.find((topic) => topic.name === interest);
          let topicId = known?.id;
          if (!topicId) {
            const slug = known?.slug ?? slugifyInterest(interest);
            const topicRes = await apiFetch(`/api/topics/${encodeURIComponent(slug)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
            if (topicRes.ok) {
              const topicData = await topicRes.json();
              topicId = topicData?.id;
            }
          }
          if (topicId) {
            await apiFetch(`/api/topics/${topicId}/follow`, {
              method: 'POST',
              headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
          }
        }

        if (selectedSkills.length > 0) {
          const creatorRes = await apiFetch('/api/users/me/creator', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify({ skills: selectedSkills }),
          });
          if (!creatorRes.ok) {
            const error = await creatorRes.json().catch(() => null) as { error?: string } | null;
            throw new Error(error?.error || 'Could not save creator skills.');
          }
        }
      } catch (error) {
        toast({
          title: t("ui.couldNotSaveYourProfile", "Could not save your profile"),
          description: error instanceof Error ? error.message : 'Please try again.',
          variant: 'destructive',
        });
        return;
      } finally {
        setIsLoading(false);
      }
      await loadSuggestedCreators();
    }

    if (currentStepName === 'follow') {
      await completeOnboarding();
      return;
    }

    setStep(s => s + 1);
  };

  const handleFollow = async (creator: Record<string, unknown>) => {
    try {
      const res = await apiFetch(`/api/users/${encodeURIComponent(String(creator.username))}/follow`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setFollowedIds(s => new Set([...s, creator.id as number]));
    } catch {
      toast({ title: t('onboarding.followFailed', 'Could not follow that creator'), variant: 'destructive' });
    }
  };

  interface GoalCta {
    label: string;
    href: string;
    description: string;
  }

  const getGoalCta = (goals: string[]): GoalCta => {
    if (goals.includes('earn_opportunities') || goals.includes('build_portfolio')) {
      return {
        label: t("ui.openYourOpportunityWorkspace", "Open your opportunity workspace"),
        href: '/workspace',
        description: t("ui.turnYourSkillsAndGrowingBody", "Turn your skills and growing body of work into a profile people can hire"),
      };
    }
    if (goals.includes('grow_audience') || goals.includes('get_discovered') || goals.includes('build_brand')) {
      return {
        label: t("ui.writeYourFirstPost", "Write your first post"),
        href: '/write',
        description: t("ui.startBuildingYourAudienceWithYour", "Start building your audience with your first piece"),
      };
    }
    if (goals.includes('connect_creators') || goals.includes('share_ideas')) {
      return {
        label: t("ui.exploreTheCommunity", "Explore the community"),
        href: '/explore',
        description: t("ui.findCreatorsWhoShareYourInterests", "Find creators who share your interests"),
      };
    }
    return {
      label: t("ui.startExploring", "Start exploring"),
      href: '/',
      description: t("ui.discoverWhatOtherCreatorsAreSharing", "Discover what other creators are sharing"),
    };
  };

  const completeOnboarding = async () => {
    setIsLoading(true);
    try {
      const res = await apiFetch('/api/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ onboardingComplete: true, onboardingGoals: selectedGoals, interests: selectedInterests }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(error?.error || 'Could not complete onboarding.');
      }
      await refreshUser();
      const goalCta = getGoalCta(selectedGoals);
      setLocation(goalCta.href);
    } catch (error) {
      toast({
        title: t("ui.couldNotFinishOnboarding", "Could not finish onboarding"),
        description: error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center px-4">
      <div className="w-full max-w-lg">
        {step > 0 && (
          <div className="mb-8">
            <div className="flex items-center justify-between text-xs text-muted-foreground mb-2">
              <span>{t("ui.step", "Step")} {step} {t("ui.of", "of")} {totalSteps}</span>
              <span>{Math.round(progress)}%</span>
            </div>
            <div className="h-1.5 bg-muted rounded-full overflow-hidden">
              <div className="h-full bg-primary rounded-full transition-all duration-500" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}

        <AnimatePresence mode="wait">
          {/* Step 0: Welcome */}
          {currentStepName === 'welcome' && (
            <motion.div key="welcome" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="text-center space-y-6">
              <div className="w-20 h-20 rounded-3xl bg-gradient-to-br from-primary/20 to-violet-500/20 flex items-center justify-center mx-auto">
                <Sparkles className="w-10 h-10 text-primary" />
              </div>
              <div>
                <h1 className="mb-2 text-3xl font-bold leading-tight text-foreground sm:text-4xl">{t('onboarding.welcome', 'Welcome to QuillHive')}</h1>
                  <p className="text-foreground/80 text-lg font-medium leading-snug">
                  {t("ui.welcomeToQuillHiveYourTrustScore", "Welcome to QuillHive. Your Trust Score starts at zero — build it with real work, not followers.")}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-3 text-start">
                <div className="bg-primary/5 border border-primary/20 rounded-2xl p-4 flex flex-col items-center gap-2">
                  <div className="w-9 h-9 rounded-xl bg-primary/10 flex items-center justify-center"><TrendingUp className="w-5 h-5 text-primary" /></div>
                  <p className="text-xs font-semibold text-center text-foreground">{t("ui.growAnAudienceThatKnowsYour", "Grow an audience that knows your work")}</p>
                </div>
                <div className="bg-violet-500/5 border border-violet-500/20 rounded-2xl p-4 flex flex-col items-center gap-2">
                  <div className="w-9 h-9 rounded-xl bg-violet-500/10 flex items-center justify-center"><Eye className="w-5 h-5 text-violet-500" /></div>
                  <p className="text-xs font-semibold text-center text-foreground">{t("ui.getDiscoveredForYourSkills", "Get discovered for your skills")}</p>
                </div>
                <div className="bg-amber-500/5 border border-amber-500/20 rounded-2xl p-4 flex flex-col items-center gap-2">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/10 flex items-center justify-center"><Trophy className="w-5 h-5 text-amber-500" /></div>
                  <p className="text-xs font-semibold text-center text-foreground">{t("ui.turnProofIntoPaidWork", "Turn proof into paid work")}</p>
                </div>
              </div>
              <p className="text-sm text-muted-foreground">{t("ui.inUnder2MinutesYouLl", "In under 2 minutes, you'll start building your public proof of work.")}</p>
              <Button size="lg" className="rounded-2xl px-8 bg-gradient-to-r from-primary to-violet-500 border-0 text-white shadow-lg" onClick={() => setStep(1)}>
                {t("ui.startGrowing", "Start Growing")} <ChevronRight className="w-4 h-4 ms-1" />
              </Button>
            </motion.div>
          )}

          {/* Step 1: Interests */}
          {currentStepName === 'interests' && (
            <motion.div key="interests" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground mb-1">{t('onboarding.pickInterests', 'Pick your interests')}</h2>
                <p className="text-muted-foreground text-sm">{t("ui.chooseAtLeast3TopicsTo", "Choose at least 3 topics to personalize your feed.")}</p>
              </div>
              <Input
                value={topicQuery}
                onChange={(event) => setTopicQuery(event.target.value)}
                placeholder={t('onboarding.searchTopics', 'Search topics…')}
                aria-label={t('onboarding.searchTopics', 'Search topics…')}
                className="rounded-xl"
              />
              <div className="flex flex-wrap gap-2">
                {visibleTopics.map(topic => (
                  <button
                    key={topic.id ?? topic.slug}
                    type="button"
                    aria-pressed={selectedInterests.includes(topic.name)}
                    onClick={() => toggleInterest(topic.name)}
                    className={`px-4 py-2 rounded-xl text-sm font-medium border transition-all ${
                      selectedInterests.includes(topic.name)
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-card border-border text-foreground hover:border-primary hover:bg-primary/5'
                    }`}
                  >
                    {selectedInterests.includes(topic.name) && <Check className="w-3 h-3 inline me-1" />}
                    {topic.emoji ? `${topic.emoji} ` : ''}{topic.name}
                  </button>
                ))}
                {visibleTopics.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('onboarding.noTopicsMatch', 'No topics match that search.')}</p>
                )}
              </div>
              <div className="flex justify-between items-center">
                <span className="text-xs text-muted-foreground">{selectedInterests.length} {t("ui.selected", "selected")}</span>
                <Button onClick={handleNext} disabled={selectedInterests.length < 3} className="rounded-xl">
                  {t("ui.continue", "Continue")} <ChevronRight className="w-4 h-4 ms-1" />
                </Button>
              </div>
            </motion.div>
          )}

          {/* Step 2: Identity type */}
          {currentStepName === 'type' && (
            <motion.div key="type" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground mb-1">{t('onboarding.whatBringsYou', 'What brings you to QuillHive?')}</h2>
                <p className="text-muted-foreground text-sm">{t("ui.pickWhateverFitsBestYouCan", "Pick whatever fits best - you can change this later.")}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {IDENTITY_TYPES.map(type => {
                  const Icon = type.icon;
                  return (
                    <button
                      key={type.id}
                      onClick={() => setIdentityType(type.id)}
                      className={`p-4 rounded-2xl border text-start transition-all ${
                        identityType === type.id
                          ? 'bg-primary/10 border-primary'
                          : 'bg-card border-border hover:border-primary/50'
                      }`}
                    >
                      <Icon className={`w-6 h-6 mb-2 ${identityType === type.id ? 'text-primary' : 'text-muted-foreground'}`} />
                      <p className="font-semibold text-sm text-foreground">{type.label}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{type.desc}</p>
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-end">
                <Button onClick={handleNext} disabled={!identityType} className="rounded-xl">
                  {t("ui.continue", "Continue")} <ChevronRight className="w-4 h-4 ms-1" />
                </Button>
              </div>
            </motion.div>
          )}

          {/* Step 3: Creator Goals */}
          {currentStepName === 'goals' && (
            <motion.div key="goals" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground mb-1">{t('onboarding.achieve', 'What are you here to achieve?')}</h2>
                <p className="text-muted-foreground text-sm">{t("ui.pickUpTo3GoalsWe", "Pick up to 3 goals - we'll personalise your experience around them.")}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {CREATOR_GOALS.map(goal => {
                  const Icon = goal.icon;
                  const isSelected = selectedGoals.includes(goal.id);
                  const colorClass = isSelected ? GOAL_COLORS[goal.color] : 'bg-card border-border text-muted-foreground hover:border-primary/40';
                  return (
                    <button
                      key={goal.id}
                      onClick={() => toggleGoal(goal.id)}
                      className={`p-4 rounded-2xl border text-start transition-all relative ${colorClass} ${!isSelected && selectedGoals.length >= 3 ? 'opacity-40 cursor-not-allowed' : ''}`}
                      disabled={!isSelected && selectedGoals.length >= 3}
                    >
                      {isSelected && <div className="absolute top-2 end-2 w-4 h-4 rounded-full bg-current flex items-center justify-center"><Check className="w-2.5 h-2.5 text-white" /></div>}
                      <Icon className="w-5 h-5 mb-2" />
                      <p className="font-semibold text-sm text-foreground">{goal.label}</p>
                      <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{goal.desc}</p>
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-between items-center">
                <span className="text-xs text-muted-foreground">{selectedGoals.length}{t("ui.3Selected", "/3 selected")}</span>
                <div className="flex gap-2">
                  <Button variant="ghost" onClick={handleNext} className="rounded-xl text-muted-foreground text-sm">{t("ui.skip", "Skip")}</Button>
                  <Button onClick={handleNext} className="rounded-xl">
                    {t("ui.continue", "Continue")} <ChevronRight className="w-4 h-4 ms-1" />
                  </Button>
                </div>
              </div>
            </motion.div>
          )}

          {/* Step 4: Skills (creator types only) */}
          {currentStepName === 'skills' && (
            <motion.div key="skills" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-5">
              <div>
                <h2 className="text-2xl font-bold text-foreground mb-1">{t('onboarding.skills', 'What are your skills?')}</h2>
                <p className="text-muted-foreground text-sm">{t("ui.tagYourExpertiseSoClientsAnd", "Tag your expertise so clients and collaborators can find the right proof of work. Pick up to 12.")}</p>
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {SKILL_CATEGORIES.map((cat, idx) => {
                  const CatIcon = cat.icon;
                  return (
                    <button
                      key={cat.label}
                      onClick={() => setActiveSkillCategory(idx)}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap border transition-all flex-shrink-0 ${
                        activeSkillCategory === idx ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border text-muted-foreground hover:border-primary/50'
                      }`}
                    >
                      <CatIcon className="w-3 h-3" />
                      {cat.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-2">
                {SKILL_CATEGORIES[activeSkillCategory]?.skills.map(skill => (
                  <button
                    key={skill}
                    onClick={() => toggleSkill(skill)}
                    className={`px-3.5 py-1.5 rounded-xl text-sm font-medium border transition-all ${
                      selectedSkills.includes(skill)
                        ? 'bg-primary text-primary-foreground border-primary'
                        : selectedSkills.length >= 12
                          ? 'bg-card border-border text-muted-foreground opacity-40 cursor-not-allowed'
                          : 'bg-card border-border text-foreground hover:border-primary hover:bg-primary/5'
                    }`}
                    disabled={!selectedSkills.includes(skill) && selectedSkills.length >= 12}
                  >
                    {selectedSkills.includes(skill) && <Check className="w-3 h-3 inline me-1" />}
                    {skill}
                  </button>
                ))}
              </div>
              {selectedSkills.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedSkills.map(skill => (
                    <Badge key={skill} variant="secondary" className="text-xs cursor-pointer" onClick={() => toggleSkill(skill)}>
                      {skill} ×
                    </Badge>
                  ))}
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-xs text-muted-foreground">{selectedSkills.length}{t("ui.12Selected", "/12 selected")}</span>
                <div className="flex gap-2">
                  <Button variant="ghost" onClick={handleNext} className="rounded-xl text-muted-foreground text-sm">{t("ui.skip", "Skip")}</Button>
                  <Button onClick={handleNext} className="rounded-xl">
                    {t("ui.continue", "Continue")} <ChevronRight className="w-4 h-4 ms-1" />
                  </Button>
                </div>
              </div>
            </motion.div>
          )}

          {/* Step 5: Bio / Headline */}
          {currentStepName === 'profile' && (
            <motion.div key="profile" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground mb-1">{t('onboarding.tellStory', 'Tell your story')}</h2>
                <p className="text-muted-foreground text-sm">{t("ui.thisIsTheFirstLineOf", "This is the first line of the profile people will use to decide whether to reach out.")}</p>
              </div>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="headline">{t("settings.headline", "Headline")}</Label>
                  <Input
                    id="headline"
                    placeholder={t("ui.eGNovelistPoetWritingAbout", "e.g., Novelist & Poet | Writing about identity and belonging")}
                    value={headline}
                    onChange={e => setHeadline(e.target.value)}
                    className="rounded-xl"
                    maxLength={120}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="bio">{t("settings.bio", "Bio")}</Label>
                  <Textarea
                    id="bio"
                    placeholder={t("ui.shareALittleAboutWhoYou", "Share a little about who you are and what you're into...")}
                    value={bio}
                    onChange={e => setBio(e.target.value)}
                    className="rounded-xl min-h-[100px] resize-none"
                    maxLength={500}
                  />
                </div>
              </div>
              <div className="flex justify-between">
                <Button variant="ghost" onClick={handleNext} disabled={isLoading} className="rounded-xl text-muted-foreground">{t("ui.skipForNow", "Skip for now")}</Button>
                <Button onClick={handleNext} disabled={isLoading} className="rounded-xl">
                  {isLoading ? t("common.saving", "Saving...") : t("ui.continue", "Continue")} <ChevronRight className="w-4 h-4 ms-1" />
                </Button>
              </div>
            </motion.div>
          )}

          {/* Step 6: Follow people */}
          {currentStepName === 'follow' && (
            <motion.div key="follow" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }} className="space-y-6">
              <div>
                <h2 className="text-2xl font-bold text-foreground mb-1">{t('onboarding.buildNetwork', 'Build your opportunity network')}</h2>
                <p className="text-muted-foreground text-sm">{t("ui.followCreatorsClientsAndCollaboratorsWhose", "Follow creators, clients, and collaborators whose work matches your direction. Your consistent work becomes your resume here.")}</p>
              </div>
              <div className="space-y-3">
                {suggestedCreators.length === 0 && suggestedError && (
                  <div className="text-center py-6" role="alert">
                    <p className="text-sm text-muted-foreground">{t('onboarding.suggestedLoadError', "Couldn't load suggestions right now.")}</p>
                    <Button type="button" size="sm" variant="outline" className="mt-3 rounded-xl" onClick={() => void loadSuggestedCreators()}>
                      {t('common.retry', 'Retry')}
                    </Button>
                  </div>
                )}
                {suggestedCreators.length === 0 && !suggestedError && (
                  <p className="text-sm text-muted-foreground text-center py-6">{t("ui.noSuggestionsYetYouLlDiscover", "No suggestions yet - you'll discover great people in your feed.")}</p>
                )}
                {suggestedCreators.map((creator) => (
                  <div key={creator.id as number} className="flex items-center gap-3 p-3 rounded-2xl border border-border/60 bg-card">
                    <Avatar className="w-10 h-10 border border-border">
                      <AvatarImage src={(creator.avatarUrl as string) || ''} />
                      <AvatarFallback>{(creator.displayName as string)?.substring(0, 2)}</AvatarFallback>
                    </Avatar>
                    <div className="flex-1 min-w-0">
                      <p className="flex items-center gap-1.5 font-semibold text-sm">
                        <span className="truncate">{creator.displayName as string}</span>
                        <AiBadge isAi={resolveIsAi(creator)} />
                      </p>
                      <p className="text-xs text-muted-foreground truncate">{(creator.headline as string) || `@${creator.username as string}`}</p>
                    </div>
                    <Button
                      size="sm"
                      variant={followedIds.has(creator.id as number) ? 'secondary' : 'outline'}
                      onClick={() => handleFollow(creator)}
                      disabled={followedIds.has(creator.id as number)}
                      className="rounded-xl gap-1.5 flex-shrink-0"
                    >
                      {followedIds.has(creator.id as number) ? <><Check className="w-3.5 h-3.5" /> {t("common.following", "Following")}</> : <><UserPlus className="w-3.5 h-3.5" /> {t("common.follow", "Follow")}</>}
                    </Button>
                  </div>
                ))}
              </div>
              <div className="bg-primary/5 border border-primary/20 rounded-2xl p-3 flex items-center gap-3">
                <Zap className="w-4 h-4 text-primary flex-shrink-0" />
                <p className="text-xs text-foreground/80">{t("ui.yourFirstPostInTheNext", "Your first post in the next 24h gets an automatic visibility boost. Start your proof of work while your profile is fresh.")}</p>
              </div>
              {(() => {
                const goalCta = getGoalCta(selectedGoals);
                return (
                  <div className="space-y-3">
                    <Button
                      onClick={handleNext}
                      disabled={isLoading}
                      className="w-full rounded-xl gap-2 bg-gradient-to-r from-primary to-violet-500 border-0 text-white"
                      size="lg"
                    >
                      {isLoading ? t("ui.settingUp", "Setting up...") : goalCta.label} <ChevronRight className="w-4 h-4" />
                    </Button>
                    <p className="text-xs text-muted-foreground text-center">{goalCta.description}</p>
                  </div>
                );
              })()}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
