import { useQueryClient } from '@tanstack/react-query';
import { useSocketEvent } from '@/hooks/useSocket';

interface RealtimeNotification {
  id: number;
  type: string;
  title: string;
  message?: string;
  url?: string;
  actorName?: string;
  actorAvatar?: string;
  postId?: number;
  read: boolean;
  createdAt: string;
}

interface UnreadCountEvent {
  count: number;
}

export function useRealtimeNotifications() {
  const queryClient = useQueryClient();

  useSocketEvent<RealtimeNotification>('notification:new', (data) => {
    if (data.type === 'message') return;
    queryClient.invalidateQueries({ queryKey: ['/api/notifications'] });
  });

  useSocketEvent<UnreadCountEvent>('unread_count', (data) => {
    queryClient.setQueryData(['notifications', 'unread_count'], data.count);
  });

}
