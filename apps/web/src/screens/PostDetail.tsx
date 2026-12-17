import type { Page, PostDetailView, PostView, ProfileView, ThreadParent } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon } from "@app/ui";
import { useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate, useNavigationType, useParams } from "react-router";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { Empty, ErrorView, QueryView } from "../components/States.tsx";
import { useApi, usePaged } from "../lib/hooks.ts";
import { apiQuery } from "../lib/queries.ts";
import { useSession } from "../lib/session.tsx";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { REPLY_POLICY_ICON } from "../components/ComposeExtras.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/**
 * Board Post: the post, the reply bar, then the replies, each with its first replies nested under it; the post's
 * "more" menu sits in the header. A reply has the posts it answers above it, reached by scrolling up (x.com). Replying to a reply opens a bar at the bottom naming it (board PostReplying).
 */
function listedPost(qc: QueryClient, id: string): PostDetailView | undefined {
  for (const [, data] of qc.getQueriesData<InfiniteData<Page<PostView>>>({ predicate: (x) => Array.isArray((x.state.data as InfiniteData<unknown> | undefined)?.pages) })) {
    const post = data?.pages.flatMap((p) => p.items ?? []).find((x) => x.id === id && x.author && x.counts);
    if (post) return { ...post, repostedBy: null, tippable: false, canReply: false };
  }
  return undefined;
}

export default function PostDetail() {
  const t = useT();
  const { me } = useSession();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const qc = useQueryClient();
  // Coming from a list, the post is on the device already; what only its page has (thread above, reply box) follows
  const q = useQuery({ ...apiQuery<PostDetailView>(["post", id], `/posts/${id}`), placeholderData: () => listedPost(qc, id) });
  // The menu offers Unpin only when it knows the post is the one pinned on the author's own profile
  const own = !!me?.username && q.data?.author.id === me.id;
  const profile = useApi<ProfileView>(["profile", me?.username], `/accounts/u/${me?.username}`, own);
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
  const [target, setTarget] = useState<PostView | null>(null);
  return (
    <>
      <PageHeader back title={t("post.title")} trailing={<span ref={setSlot} style={{ display: "contents" }} />} />
      <QueryView
        query={q}
        skeleton={<PostSkeleton variant="detail" />}
        notFound={<Empty title="post.gone.title" text="post.gone.text"><Button variant="secondary" onClick={() => void navigate("/")}>{t("common.home")}</Button></Empty>}
      >
        {(p) => (
          <>
            {p.parents?.length ? <Parents key={p.id} items={p.parents} /> : null}
            <div className="post-page">
              <PostCard key={p.id} post={p} tippable={p.tippable} variant="detail" menuSlot={slot} pinned={own && profile.data?.pinned?.id === p.id} />
              {p.replyPolicy !== "everyone" ? (
                <div className="post-page__reply-policy muted row" role="note">
                  <Icon name={REPLY_POLICY_ICON[p.replyPolicy]} size={16} />
                  {t(`post.replyPolicy.${p.replyPolicy}`, { username: p.author.username ?? "" })}
                </div>
              ) : null}
              {me && !target && p.canReply ? <ComposeBox replyTo={p.id} compact /> : null}
              <Replies postId={p.id} onReply={me && p.canReply ? setTarget : undefined} />
              <div style={{ height: 16 }} />
              {target ? (
                <div className="reply-dock">
                  <div className="reply-dock__to">{t("post.replyingTo", { username: target.author.username ?? "" })}</div>
                  <ComposeBox key={target.id} replyTo={target.id} compact autoFocus onDone={() => setTarget(null)} onCancel={() => setTarget(null)} />
                </div>
              ) : null}
            </div>
          </>
        )}
      </QueryView>
    </>
  );
}

/** The page opens on the post itself, with these just out of sight above it; going back keeps where the reader was */
function Parents({ items }: { items: ThreadParent[] }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const back = useNavigationType() === "POP";
  useLayoutEffect(() => {
    if (!back || !window.scrollY) box.current?.nextElementSibling?.scrollIntoView();
  }, []);
  return (
    <div ref={box} className="post-parents">
      {items.map((x) => ("unavailable" in x ? <div key={x.id} className="post-parents__gone quote quote--gone muted">{t("post.quoteUnavailable")}</div> : <PostCard key={x.id} post={x} variant="reply" />))}
    </div>
  );
}

function Replies({ postId, onReply }: { postId: string; onReply?: (p: PostView) => void }) {
  const t = useT();
  const q = usePaged<PostView>(["replies", postId], `/posts/${postId}/replies?thread=1`);
  if (q.isPending) return <>{Array.from({ length: 3 }, (_, i) => <PostSkeleton key={i} variant="reply" />)}</>;
  if (q.error && !q.items.length) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.items.length) return <Empty icon="comment" title="post.noReplies" text="post.noRepliesText" />;
  return (
    <>
      {q.items.map((r) => {
        const thread = r.thread ?? [];
        return (
          <div key={r.id}>
            <PostCard post={r} variant="reply" onReply={onReply} />
            {thread.map((n) => <PostCard key={n.id} post={n} variant="reply" replyingTo={r.author.username ?? ""} onReply={onReply} />)}
            {r.counts.replies > thread.length ? (
              <Link to={`/p/${r.id}`} className="post__thread-more">{t("post.moreReplies", { n: r.counts.replies - thread.length })}</Link>
            ) : null}
          </div>
        );
      })}
      <div ref={q.sentinel} />
      {q.isFetchingNextPage ? <PostSkeleton variant="reply" /> : null}
    </>
  );
}
