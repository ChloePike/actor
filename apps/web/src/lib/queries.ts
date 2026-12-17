import type { ChatHistory, ConversationFilter, ConversationInfo, ConversationList, Page } from "@app/contracts";
import { api } from "./api.ts";

/** Query definitions shared by the screens and the route loaders, so a loader warms exactly what the screen reads. */
export const apiQuery = <T>(queryKey: unknown[], path: string) => ({ queryKey, queryFn: ({ signal }: { signal: AbortSignal }) => api<T>(path, { signal }) });

export const pagedQuery = <T>(queryKey: unknown[], path: string) => ({
  queryKey,
  initialPageParam: null as string | null,
  queryFn: ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) => api<Page<T>>(pageParam ? `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(pageParam)}` : path, { signal }),
  getNextPageParam: (last: Page<T>) => last.next,
});

export const forYouFeed = () => pagedQuery(["feed", "for-you"], "/feed/for-you");
export const exploreTopics = () => apiQuery(["explore", "topics", "top3"], "/explore/topics?limit=3");
export const exploreCharacters = () => apiQuery(["explore", "characters", "cards"], "/explore/characters/rising?limit=8&rings=1");
export const profileQuery = (username: string) => apiQuery(["profile", username], `/accounts/u/${username}`);
export const postQuery = (id: string) => apiQuery(["post", id], `/posts/${id}`);
export const repliesQuery = (id: string) => pagedQuery(["replies", id], `/posts/${id}/replies?thread=1`);
export const DRAMA_FEED_PAGE = 6;
export const dramaFeed = () => pagedQuery(["drama", "feed"], `/drama/feed?limit=${DRAMA_FEED_PAGE}`);
export const SHORTS_PAGE = 6;
export const shortsFeed = (feed: "for-you" | "following") => pagedQuery(["shorts", feed], `/shorts?feed=${feed}&limit=${SHORTS_PAGE}`);
export const chatInfoQuery = (id: string) => apiQuery<ConversationInfo>(["chat", id, "info"], `/chat/conversations/${id}`);
export const chatHistoryQuery = (id: string) => apiQuery<ChatHistory>(["chat", id], `/chat/conversations/${id}/messages`);
export const notificationsQuery = () => apiQuery(["notifications"], "/me/notifications");
export const INBOX_PAGE = 30;
export const inboxQuery = (filter: ConversationFilter | null) => ({
  queryKey: ["conversations", filter],
  initialPageParam: null as number | null,
  queryFn: ({ pageParam, signal }: { pageParam: number | null; signal: AbortSignal }) =>
    api<ConversationList>(`/chat/conversations?limit=${INBOX_PAGE}${filter ? `&filter=${filter}` : ""}${pageParam ? `&before=${pageParam}` : ""}`, { signal }),
  getNextPageParam: (last: ConversationList) => {
    const rest = last.items.filter((i) => !i.pinned);
    return rest.length >= INBOX_PAGE ? rest.at(-1)!.updatedAt : undefined;
  },
});
