import type { AccountCard, Page, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Icon, NameLine, Switch } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { FollowButton } from "../components/AccountRow.tsx";
import { StepScreen } from "../components/Onboard.tsx";
import { SaveError } from "../components/Studio.tsx";
import { Empty, ErrorView, ListSkeleton } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/** Topics offered to pick from: the trending ones */
const TOPIC_CHOICES = 30;
const MIN_PICKS = 3;
const SUGGESTIONS = 12;

function TopicPicker({ onSaved, submitLabel, tiles }: { onSaved: () => void; submitLabel: string; tiles?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { me } = useSession();
  const topics = useApi<Page<TopicView>>(["explore", "topics", "onboarding"], `/explore/topics?limit=${TOPIC_CHOICES}`);
  const mine = useApi<{ tags: string[] }>(["me", "interests"], "/me/interests");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [showNsfw, setShowNsfw] = useState(false);
  useEffect(() => {
    if (mine.data && picked === null) setPicked(mine.data.tags);
  }, [mine.data, picked]);
  useEffect(() => {
    if (me) setShowNsfw(me.nsfwDisplay !== "hide");
  }, [me]);
  const save = useMutation({
    mutationFn: async () => {
      await api("/me/interests", { method: "PUT", body: { tags: picked ?? [] } });
      if (me?.nsfwAllowed && showNsfw !== (me.nsfwDisplay !== "hide")) await api("/me/content-prefs", { method: "PUT", body: { nsfwDisplay: showNsfw ? "blur" : "hide" } });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      onSaved();
    },
  });
  if (topics.isPending || mine.isPending) return <ListSkeleton rows={3} lines={1} avatar={0} />;
  const failed = topics.error ?? mine.error;
  if (failed) return <ErrorView error={failed} onRetry={() => void (topics.error ? topics.refetch() : mine.refetch())} />;
  const choices = [...new Set([...(picked ?? []), ...(topics.data?.items ?? []).map((x) => x.tag)])];
  const chosen = picked ?? [];
  const toggle = (tag: string) => setPicked(chosen.includes(tag) ? chosen.filter((x) => x !== tag) : [...chosen, tag]);
  // With fewer topics on the platform than the minimum, all of them is enough.
  const need = Math.min(MIN_PICKS, choices.length);
  const nsfw = me?.nsfwAllowed ? (
    <div className="onb-nsfw">
      <span className="onb-nsfw__icon"><Icon name="eye-off" size={18} /></span>
      <span className="grow">
        <span style={{ display: "block", fontWeight: 600 }}>{t("onboarding.interests.nsfw")}</span>
        <span className="muted" style={{ display: "block", fontSize: 13, lineHeight: "18px" }}>{t("onboarding.interests.later")}</span>
      </span>
      <Switch checked={showNsfw} onChange={setShowNsfw} label={t("onboarding.interests.nsfw")} />
    </div>
  ) : null;
  const submit = <Button block disabled={save.isPending || chosen.length < need} onClick={() => save.mutate()}>{submitLabel}</Button>;
  if (tiles) {
    return (
      <>
        {choices.length ? (
          <div className="onb-topics">
            {choices.map((tag) => {
              const on = chosen.includes(tag);
              return (
                <button key={tag} type="button" aria-pressed={on} className="onb-topic" onClick={() => toggle(tag)}>
                  <span className="ellipsis" dir="auto">{tag}</span>
                  {on ? <span className="onb-topic__check"><Icon name="sent" size={16} strong /></span> : null}
                </button>
              );
            })}
          </div>
        ) : (
          <Empty icon="search" title="onboarding.interests.empty" />
        )}
        {nsfw}
        <SaveError error={save.error} />
        <div style={{ flex: 1 }} />
        <div className="onb__foot">{submit}</div>
      </>
    );
  }
  return (
    <div className="stack" style={{ gap: 16 }}>
      {choices.length ? (
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {choices.map((tag) => <Chip key={tag} selected={chosen.includes(tag)} onClick={() => toggle(tag)}>#{tag}</Chip>)}
        </div>
      ) : (
        <Empty icon="search" title="onboarding.interests.empty" />
      )}
      {nsfw}
      <SaveError error={save.error} />
      {submit}
    </div>
  );
}

/** Onboarding step 3 (board PickInterests), after birthday and username: topics that seed the For you feed. */
export function OnboardingInterests() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <StepScreen step={3} title={t("onboarding.interests.title")} text={t("onboarding.interests.text")}>
      <TopicPicker tiles submitLabel={t("onboarding.next")} onSaved={() => navigate("/welcome/follow", { replace: true })} />
    </StepScreen>
  );
}

/** The same picker from Settings, Content preferences. */
export function InterestSettings() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader back title={t("onboarding.interests.title")} />
      <div className="page-section">
        <TopicPicker submitLabel={t("common.save")} onSaved={() => navigate(-1)} />
      </div>
    </>
  );
}

/** Onboarding step 4 (board PickFollows): suggested people and Characters, seeded by the topics just picked. */
export function OnboardingFollows() {
  const t = useT();
  const navigate = useNavigate();
  const q = useApi<{ items: AccountCard[] }>(["explore", "suggested", "onboarding"], `/explore/suggested?limit=${SUGGESTIONS}`);
  return (
    <StepScreen
      step={4}
      onBack={() => navigate("/welcome/interests", { replace: true })}
      title={t("onboarding.follows.title")}
      text={t("onboarding.follows.text")}
      footer={<Button block onClick={() => navigate("/", { replace: true })}>{t("onboarding.done")}</Button>}
    >
      {q.isPending ? <ListSkeleton rows={5} /> : q.error ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : q.data?.items.length ? (
        <div style={{ paddingTop: 8 }}>
          {q.data.items.map((a) => (
            <div key={a.id} className="onb-follow">
              <Link to={`/u/${a.username}`}><Avatar src={a.avatar} size={52} alt={a.displayName} /></Link>
              <Link to={`/u/${a.username}`} className="grow">
                <NameLine name={a.displayName} verified={a.verified} ai={a.kind === "character"} />
                <div className="muted ellipsis" dir="auto" style={{ fontSize: 13, lineHeight: "18px" }}>{a.bio || `@${a.username}`}</div>
              </Link>
              {a.following !== null ? <FollowButton accountId={a.id} initial={a.following ? "following" : "none"} /> : null}
            </div>
          ))}
        </div>
      ) : (
        <Empty icon="people" title="onboarding.follows.empty" />
      )}
    </StepScreen>
  );
}
