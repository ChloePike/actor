import { useEffect, useState } from "react";
import { realtime } from "../lib/realtime.ts";

/** Live unread counters pushed by the server (Hello and UnreadSummary frames). */
export function useUnread(): { messages: number; notifications: number } {
  const [state, setState] = useState({ messages: 0, notifications: 0 });
  useEffect(
    () =>
      realtime.on((f) => {
        if (f.body.case === "unread") setState({ messages: f.body.value.messages, notifications: f.body.value.notifications });
        if (f.body.case === "hello" && f.body.value.unread) setState({ messages: f.body.value.unread.messages, notifications: f.body.value.unread.notifications });
      }),
    [],
  );
  return state;
}
