import { useQueryClient } from '@tanstack/react-query';
import { useSocketEvent } from '@/hooks/useSocket';

interface RealtimeNotification {
  id: number;
  type: string;
  title?: string | null;
  message?: string;
  url?: string | null;
  postId?: number | null;
  isRead: boolean;
  createdAt: string;
}

interface UnreadCountEvent {
  count: number;
}

export function useRealtimeNotifications() {
  const queryClient = useQueryClient();

  useSocketEvent<RealtimeNotification>('notification:new', (data) => {
    if (data.type === 'message') return;
    // Refresh both the list and the unread badge; invalidating only the
    // list left the badge stale until its 60s poll.
    void queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
    void queryClient.invalidateQueries({ queryKey: ['/api/notifications/count'] });
  });

  useSocketEvent<UnreadCountEvent>('unread_count', (data) => {
    queryClient.setQueryData(['/api/notifications/count'], { unread: data.count });
  });
}
