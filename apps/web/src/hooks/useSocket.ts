import { useEffect, useRef, useState } from "react";
import { getSocket, connectSocket, disconnectSocket } from "@/lib/socket";
import { useAuthStore } from "@/store/auth";
import type { Socket } from "socket.io-client";

export function useSocketConnection() {
  const { user, isAuthenticated } = useAuthStore();

  useEffect(() => {
    if (isAuthenticated && user?.id) {
      connectSocket(user.id);
    } else if (!isAuthenticated) {
      disconnectSocket();
    }
  }, [isAuthenticated, user?.id]);
}

export function useSocketEvent<T = any>(event: string, handler: (data: T) => void) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const socket: Socket = getSocket();
    const listener = (data: T) => handlerRef.current(data);
    socket.on(event, listener);
    return () => {
      socket.off(event, listener);
    };
  }, [event]);
}

export function useJoinConversation(conversationId: number | null, onReconnect?: () => void) {
  const reconnectRef = useRef(onReconnect);
  reconnectRef.current = onReconnect;
  useEffect(() => {
    if (!conversationId) return;
    const socket = getSocket();
    const join = () => socket.emit("join:conversation", conversationId);
    join();
    // Rooms do not survive a disconnect: re-join on every reconnect and
    // let the caller catch up on messages missed while offline.
    const onConnect = () => {
      join();
      reconnectRef.current?.();
    };
    socket.on("connect", onConnect);
    return () => {
      socket.off("connect", onConnect);
      socket.emit("leave:conversation", conversationId);
    };
  }, [conversationId]);
}

/** Live socket connection state for offline UI. */
export function useSocketConnected(): boolean {
  const [connected, setConnected] = useState(() => getSocket().connected);
  useEffect(() => {
    const socket = getSocket();
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    setConnected(socket.connected);
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
    };
  }, []);
  return connected;
}
