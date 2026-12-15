import type { PostDetailView, ProfileView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button } from "@app/ui";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { PostCard, PostSkeleton } from "../components/Post.tsx";
import { PostList } from "../components/PostList.tsx";
import { Empty, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { ComposeBox } from "../components/ComposeBox.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/** Board Post: the post, the reply bar, then the replies; the post's "more" menu sits in the header. */
export default function PostDetail() {
  const t = useT();
  const { me } = useSession();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const q = useApi<PostDetailView>(["post", id], `/posts/${id}`);
  // The menu offers Unpin only when it knows the post is the one pinned on the author's own profile
  const own = !!me?.username && q.data?.author.id === me.id;
  const profile = useApi<ProfileView>(["profile", me?.username], `/accounts/u/${me?.username}`, own);
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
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
            <PostCard key={p.id} post={p} tippable={p.tippable} variant="detail" menuSlot={slot} pinned={own && profile.data?.pinned?.id === p.id} />
            {me ? <ComposeBox replyTo={p.id} compact /> : null}
            <PostList queryKey={["replies", id]} path={`/posts/${id}/replies`} emptyTitle="post.noReplies" emptyText="post.noRepliesText" variant="reply" />
            <div style={{ height: 16 }} />
          </>
        )}
      </QueryView>
    </>
  );
}
