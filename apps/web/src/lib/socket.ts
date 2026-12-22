import { io, Socket } from "socket.io-client";
import { API_BASE_URL, getStoredToken, refreshAccessToken } from "./api";

const SOCKET_URL = API_BASE_URL || undefined;

let socket: Socket | null = null;
let currentUserId: number | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io(SOCKET_URL, {
      path: "/api/socket.io",
      autoConnect: false,
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: 20,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 60000,
      randomizationFactor: 0.5,
      // Evaluated on every connection attempt, so reconnects always
      // present the freshest access token instead of the (15-minute)
      // token captured when connectSocket was first called.
      auth: (callback) => {
        callback({ token: getStoredToken() });
      },
    });

    // Re-join the personal room after every (re)connect, not just the
    // first one: rooms do not survive a disconnect, so a single
    // once("connect") join silently killed realtime notifications
    // after any network blip until the page was reloaded.
    socket.on("connect", () => {
      if (currentUserId !== null) socket?.emit("join:user", currentUserId);
    });
    let refreshAttemptedForEpisode = false;
    socket.on("connect", () => { refreshAttemptedForEpisode = false; });
    socket.on("connect_error", (error) => {
      // An expired access token is the common cause; refresh once per
      // disconnect episode (not on every retry, which hammered
      // /api/auth/refresh while the API was down).
      if (error.message === "Unauthorized" && !refreshAttemptedForEpisode) {
        refreshAttemptedForEpisode = true;
        void refreshAccessToken();
      }
    });
    socket.on("reconnect", (attempt: number) => {
      console.info(`[socket] Reconnected after ${attempt} attempt(s)`);
    });
    socket.on("reconnect_attempt", (attempt: number) => {
      if (attempt > 3) console.warn(`[socket] Reconnect attempt #${attempt}`);
    });
    socket.on("disconnect", (reason: string) => {
      console.warn("[socket] Disconnected:", reason);
    });
  }
  return socket;
}

export function connectSocket(userId: number) {
  const s = getSocket();
  const userChanged = currentUserId !== null && currentUserId !== userId;
  currentUserId = userId;
  if (userChanged && s.connected) {
    // A different account signed in on the same tab: drop the old
    // session's socket so events for the previous user stop arriving.
    s.disconnect();
  }
  if (!s.connected) {
    s.connect();
  } else {
    s.emit("join:user", userId);
  }
}

export function disconnectSocket() {
  currentUserId = null;
  if (socket?.connected) {
    socket.disconnect();
  }
}

export { socket };
