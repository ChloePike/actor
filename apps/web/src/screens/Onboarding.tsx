import type { AccountCard, Page, TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Switch } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { AccountCardRow } from "../components/Explore.tsx";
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

function TopicPicker({ onSaved, submitLabel }: { onSaved: () => void; submitLabel: string }) {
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
  return (
    <div className="stack" style={{ gap: 16 }}>
      {choices.length ? (
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {choices.map((tag) => <Chip key={tag} selected={chosen.includes(tag)} onClick={() => toggle(tag)}>#{tag}</Chip>)}
        </div>
      ) : (
        <Empty icon="search" title="onboarding.interests.empty" />
      )}
      {me?.nsfwAllowed ? (
        <label className="row muted"><Switch checked={showNsfw} onChange={setShowNsfw} label={t("onboarding.interests.nsfw")} />{t("onboarding.interests.nsfw")}</label>
      ) : null}
      <span className="muted" style={{ fontSize: 13 }}>{t("onboarding.interests.later")}</span>
      <SaveError error={save.error} />
      <Button block disabled={save.isPending || chosen.length < need} onClick={() => save.mutate()}>{submitLabel}</Button>
    </div>
  );
}

/** Onboarding step 3 (board PickInterests), after birthday and username: topics that seed the For you feed. */
export function OnboardingInterests() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div className="center-page">
      <div className="stack" style={{ width: "100%", maxWidth: 480, gap: 16 }}>
        <h1 style={{ margin: 0, fontSize: 28 }}>{t("onboarding.interests.title")}</h1>
        <p className="muted" style={{ margin: 0 }}>{t("onboarding.interests.text")}</p>
        <TopicPicker submitLabel={t("onboarding.next")} onSaved={() => navigate("/welcome/follow", { replace: true })} />
      </div>
    </div>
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
    <div className="center-page">
      <div className="stack" style={{ width: "100%", maxWidth: 480, gap: 16 }}>
        <h1 style={{ margin: 0, fontSize: 28 }}>{t("onboarding.follows.title")}</h1>
        <p className="muted" style={{ margin: 0 }}>{t("onboarding.follows.text")}</p>
        {q.isPending ? <ListSkeleton rows={5} /> : q.error ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : q.data?.items.length ? (
          <div>{q.data.items.map((a) => <AccountCardRow key={a.id} account={a} />)}</div>
        ) : (
          <Empty icon="people" title="onboarding.follows.empty" />
        )}
        <Button block onClick={() => navigate("/", { replace: true })}>{t("onboarding.done")}</Button>
      </div>
    </div>
  );
}
