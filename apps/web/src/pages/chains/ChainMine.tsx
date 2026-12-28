import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { AppLayout } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ChainCard, type ChainSummary } from '@/components/chains/ChainCard';
import { apiFetch, apiRequest } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { Link2, Plus, Globe, Trash2, Loader2 } from 'lucide-react';

interface MineChainsResponse {
  created: ChainSummary[];
  participated: ChainSummary[];
  invited?: Array<ChainSummary & { inviteStatus?: string; isPublic?: boolean }>;
}

export default function ChainMine() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [deletingId, setDeletingId] = useState<number | null>(null);

  async function deleteChain(chain: ChainSummary) {
    if (!window.confirm(`Delete "${chain.title}"? The chain leaves discovery and can no longer be joined. Links already added stay on their authors' profiles.`)) return;
    setDeletingId(chain.id);
    try {
      const res = await apiFetch(`/api/chains/${chain.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `Could not delete this chain (${res.status}).`);
      }
      toast({ title: 'Chain deleted.' });
      await queryClient.invalidateQueries({ queryKey: ['/api/chains/mine'] });
      queryClient.invalidateQueries({ queryKey: ['/api/chains'] });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not delete this chain.', variant: 'destructive' });
    } finally {
      setDeletingId(null);
    }
  }

  const { data, isLoading } = useQuery({
    queryKey: ['/api/chains/mine'],
    queryFn: async () => (await apiRequest('GET', '/api/chains/mine')).json() as Promise<MineChainsResponse>,
  });

  const created = Array.isArray(data?.created) ? data.created : [];
  const participated = Array.isArray(data?.participated) ? data.participated : [];
  const invited = Array.isArray(data?.invited) ? data.invited : [];
  const hasAny = created.length > 0 || participated.length > 0 || invited.length > 0;

  return (
    <AppLayout>
      <div className="max-w-2xl mx-auto py-6 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <Link2 className="w-6 h-6 text-primary" /> My Chains
            </h1>
            <p className="text-sm text-muted-foreground mt-1">Chains you started or contributed to.</p>
          </div>
          <div className="flex gap-2">
            <Button asChild variant="outline" size="sm" className="rounded-xl gap-1.5 text-xs"><Link href="/chains">
                <Globe className="w-3 h-3" /> Discover
              </Link></Button>
            <Button asChild size="sm" className="rounded-xl gap-1.5 text-xs"><Link href="/chains/new">
                <Plus className="w-3 h-3" /> New
              </Link></Button>
          </div>
        </div>

        {isLoading ? (
          <div className="space-y-4">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-32 w-full rounded-2xl" />)}
          </div>
        ) : !hasAny ? (
          <div className="text-center py-16 bg-muted/20 rounded-3xl border border-dashed border-border">
            <Link2 className="w-10 h-10 text-muted-foreground mx-auto mb-3" />
            <h3 className="font-semibold text-foreground mb-1">No chains yet</h3>
            <p className="text-sm text-muted-foreground mb-5">
              Start a chain or add your link to an existing one.
            </p>
            <div className="flex gap-3 justify-center">
              <Button asChild variant="outline" className="rounded-xl"><Link href="/chains">Discover Chains</Link></Button>
              <Button asChild className="rounded-xl gap-2"><Link href="/chains/new">
                  <Plus className="w-4 h-4" /> New Chain
                </Link></Button>
            </div>
          </div>
        ) : (
          <>
            {created.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 bg-primary rounded-full" />
                  Started by me ({created.length})
                </h2>
                <div className="space-y-3">
                  {created.map((chain) => (
                    <div key={chain.id} className="space-y-1">
                      <ChainCard chain={chain} />
                      <div className="flex justify-end">
                        <Button
                          type="button" variant="ghost" size="sm"
                          className="min-h-11 gap-1.5 rounded-xl text-xs text-destructive hover:text-destructive"
                          disabled={deletingId === chain.id}
                          onClick={() => void deleteChain(chain)}
                          aria-label={`Delete chain: ${chain.title}`}
                        >
                          {deletingId === chain.id
                            ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            : <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />}
                          Delete chain
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {invited.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 bg-amber-500 rounded-full" />
                  Invited to ({invited.length})
                </h2>
                <p className="text-xs text-muted-foreground mb-3">
                  Private chains you were invited to. Open one to accept the invite and add your link.
                </p>
                <div className="space-y-3">
                  {invited.map((chain) => <ChainCard key={chain.id} chain={chain} />)}
                </div>
              </section>
            )}

            {participated.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold text-foreground mb-3 flex items-center gap-2">
                  <span className="w-2 h-2 bg-violet-500 rounded-full" />
                  Contributed to ({participated.length})
                </h2>
                <div className="space-y-3">
                  {participated.map((chain) => <ChainCard key={chain.id} chain={chain} />)}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </AppLayout>
  );
}
