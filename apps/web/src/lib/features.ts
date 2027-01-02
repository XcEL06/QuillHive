import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";

export type FeatureFlags = Record<string, boolean>;

/**
 * Client defaults, mirroring the API's DEFAULT_FEATURE_FLAGS exactly.
 * Used before /api/features resolves and if it fails, so a flag that is
 * off on the server (creator earnings, motion, gallery, ...) never
 * flashes on in the UI, and core creation never flashes off.
 */
export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  registration_open: true,
  maintenance_mode: false,
  post_creation_enabled: true,
  quick_posts_enabled: true,
  ai_tools_enabled: false,
  polls_enabled: true,
  motion_enabled: false,
  chains_enabled: false,
  series_enabled: false,
  highlights_enabled: false,
  gallery_enabled: false,
  embed_enabled: false,
  creator_income_enabled: false,
  magic_link_enabled: false,
  google_oauth_enabled: false,
  github_oauth_enabled: false,
  passkey_enabled: false,
  referral_rewards_enabled: false,
  referral_program_enabled: false,
  quillhive_coins_enabled: false,
  identity_verification_enabled: false,
  phone_verification_enabled: false,
  ads_enabled: false,
  boost_enabled: true,
  profile_cv_enabled: false,
  profile_cv_premium_only: false,
};

export function resolveFeatureFlag(flags: FeatureFlags, flag: string): boolean {
  return flags[flag] ?? DEFAULT_FEATURE_FLAGS[flag] ?? true;
}

export function useFeatureFlags(): FeatureFlags {
  const { data } = useQuery<FeatureFlags>({
    queryKey: ["feature-flags"],
    queryFn: async () => {
      const res = await apiFetch("/api/features");
      if (!res.ok) return { ...DEFAULT_FEATURE_FLAGS };
      return res.json();
    },
    // Short stale window so an admin toggle reflects promptly on reload /
    // navigation; the endpoint itself is served no-store.
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
  return data ?? {};
}

export function useFeature(flag: string): boolean {
  return resolveFeatureFlag(useFeatureFlags(), flag);
}

/**
 * Flag value plus whether /api/features has settled. Route guards must
 * wait for `loaded`: flags that default off (gallery, motion, chains)
 * otherwise flash their "unavailable" page, then load once the real
 * flags arrive.
 */
export function useFeatureFlagState(flag: string): { enabled: boolean; loaded: boolean } {
  const { data, isPending } = useQuery<FeatureFlags>({
    queryKey: ["feature-flags"],
    queryFn: async () => {
      const res = await apiFetch("/api/features");
      if (!res.ok) return { ...DEFAULT_FEATURE_FLAGS };
      return res.json();
    },
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
  return { enabled: resolveFeatureFlag(data ?? {}, flag), loaded: !isPending };
}
