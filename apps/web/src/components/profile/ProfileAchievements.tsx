import { useEffect, useState } from "react";
import { Award } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useT } from "@/lib/i18n";

interface Achievement {
  id: number;
  key?: string;
  name: string;
  description?: string | null;
  unlockedAt?: string | null;
}

/**
 * Earned achievements on a profile. Data already exists
 * (GET /api/achievements/user/:username, profile-visibility gated
 * server-side); render nothing when there are none or the request
 * fails, rather than an empty trophy shelf.
 */
export function ProfileAchievements({ username }: { username: string }) {
  const t = useT();
  const [achievements, setAchievements] = useState<Achievement[]>([]);

  useEffect(() => {
    let active = true;
    apiFetch(`/api/achievements/user/${encodeURIComponent(username)}`)
      .then(async (res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (active) setAchievements(Array.isArray(data) ? data.filter((a) => a?.name) : []);
      })
      .catch(() => { if (active) setAchievements([]); });
    return () => { active = false; };
  }, [username]);

  if (achievements.length === 0) return null;

  return (
    <section aria-label={t("profile.achievements", "Achievements")} className="mb-6 rounded-2xl border border-border/60 bg-card p-4">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Award className="h-4 w-4 text-amber-500" aria-hidden="true" />
        {t("profile.achievements", "Achievements")}
        <span className="text-xs font-normal text-muted-foreground">({achievements.length})</span>
      </h2>
      <ul className="flex flex-wrap gap-2">
        {achievements.map((achievement) => (
          <li
            key={achievement.id ?? achievement.key ?? achievement.name}
            title={achievement.description ?? undefined}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-300"
          >
            <Award className="h-3 w-3" aria-hidden="true" />
            {achievement.name}
          </li>
        ))}
      </ul>
    </section>
  );
}
