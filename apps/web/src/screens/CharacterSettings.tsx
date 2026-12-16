import { CHARACTER_STYLES, COMMENT_LEVELS, MAX_REF_IMAGES, type CharacterSettings, type CharacterStatus, type CharacterStyle, type StudioCharacter, type MessagePricing, type PayoutList, type UpdateCharacterInput } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Skeleton, Switch, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { AiLook } from "../components/AiLook.tsx";
import { ListSkeleton, QueryView } from "../components/States.tsx";
import { CharacterHeader, DisclosureNote, ImagePicker, MenuLink, RadioRow, RefThumb, SaveError, ToggleRow } from "../components/Studio.tsx";
import { TimeZonePicker } from "../components/TimeZonePicker.tsx";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** "09:00" for an hour of the day */
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** Choices offered for posts per day; those above the owner's tier are shown disabled. */
const POSTS_PER_DAY = [0, 1, 3, 10];

function useCharacter() {
  const id = useParams().id!;
  return { id, query: useApi<CharacterSettings>(["character", id], `/characters/${id}`) };
}

function useSave(id: string, onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateCharacterInput) => api(`/characters/${id}`, { method: "PATCH", body: patch }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["character", id] });
      void qc.invalidateQueries({ queryKey: ["me", "characters"] });
      onDone?.();
    },
  });
}

/** Board SkCharSettings: the Character head, then two groups of label/value rows */
function SettingsSkeleton() {
  const row = (w: number, i: number) => (
    <div key={i} className="charset-skel__row"><Skeleton width={w} height={12} /><span className="grow" /><Skeleton width={48} height={10} /></div>
  );
  return (
    <div aria-hidden>
      <div className="row" style={{ padding: "12px 16px" }}>
        <Skeleton circle height={52} />
        <div className="grow stack" style={{ gap: 10 }}><Skeleton width="35%" height={12} /><Skeleton width="45%" height={10} /></div>
        <span className="rail-skel__btn" style={{ width: 88 }} />
      </div>
      <div className="set-sep" />
      {[90, 110, 60, 80, 70].map(row)}
      <div className="set-sep" />
      {[100, 80, 120, 80, 140, 80].map(row)}
    </div>
  );
}

/** /studio/:id: the settings menu (boards CharSettings, CharPaused, CharDelete, CharLocked). Editors only see the queue. */
export function CharacterSettingsIndex() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id, query } = useCharacter();
  const save = useSave(id);
  const pricing = useApi<MessagePricing>(["pricing", id], `/chat/pricing/${id}`, !!query.data?.canConfigure);
  const [dialog, setDialog] = useState<"story" | "delete" | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["character", id] });
    void qc.invalidateQueries({ queryKey: ["me", "characters"] });
  };
  const status = useMutation({ mutationFn: (x: CharacterStatus) => api(`/characters/${id}/status`, { method: "POST", body: { status: x } }), onSuccess: done });
  const remove = useMutation({
    mutationFn: () => api(`/characters/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      done();
      navigate("/studio", { replace: true });
    },
  });
  const price = pricing.data;
  return (
    <>
      <PageHeader back title={query.data?.account.displayName ?? t("studio.title")} />
      <QueryView query={query} skeleton={<SettingsSkeleton />}>
        {(s) => {
          const paused = s.status === "paused";
          const queue = <MenuLink icon="calendar" label={t("studio.queue")} value={s.pending ? t("studio.pendingCount", { n: s.pending }) : undefined} onClick={() => navigate(`/studio/queue?c=${id}`)} />;
          const pause = <ToggleRow icon="lock" label={t("character.pause")} hint={t("character.pause.hint")} checked={paused} disabled={status.isPending} onChange={(on) => status.mutate(on ? "paused" : "active")} />;
          return (
            <>
              {paused ? <div className="set-note" role="status" style={{ marginBottom: 4 }}>{t("character.paused.note", { name: s.account.displayName })}</div> : null}
              <CharacterHeader settings={s} />
              <div className="set-sep" />
              {s.slotPaused ? (
                <div className="page-section stack" role="status" style={{ gap: 8 }}>
                  <span>{t("character.slotPaused")}</span>
                  {s.canConfigure ? <Button size="sm" onClick={() => navigate("/studio/slots")}>{t("character.slotPaused.buy")}</Button> : null}
                </div>
              ) : null}
              {!s.canConfigure ? (
                <>
                  {queue}
                  <p className="page-section muted" style={{ margin: 0, fontSize: 13 }}>{t("character.editorNote")}</p>
                </>
              ) : paused ? (
                <>
                  {pause}
                  {queue}
                </>
              ) : (
                <>
                  <MenuLink icon="profile" label={t("character.settings.profile")} onClick={() => navigate(`/studio/${id}/profile`)} />
                  <MenuLink icon="images" label={t("character.appearanceLock")} value={s.refImages.length || s.styleLock ? t("character.appearanceLock.on") : undefined} onClick={() => navigate(`/studio/${id}/appearance`)} />
                  <MenuLink icon="bookmark" label={t("assets.title")} onClick={() => navigate(`/studio/${id}/assets`)} />
                  <MenuLink icon="video" label={t("shorts.make.title")} onClick={() => navigate(`/shorts/make?as=${id}`)} />
                  {queue}
                  <MenuLink icon="trend" label={t("character.analytics")} onClick={() => navigate(`/studio/${id}/analytics`)} />
                  {s.isOwner ? <CharacterEarnings id={id} /> : null}
                  <div className="set-sep" />
                  <MenuLink icon="people" label={t("character.publishing")} value={t(`character.mode.${s.publishMode}`)} onClick={() => navigate(`/studio/${id}/publishing`)} />
                  <MenuLink
                    icon="edit"
                    label={t("character.autopost")}
                    value={s.autopost.postsPerDay ? t("character.autopost.value", { n: Math.min(s.autopost.postsPerDay, s.limits.autoPostsPerDay) }) : t("character.autopost.off")}
                    onClick={() => navigate(`/studio/${id}/autopost`)}
                  />
                  <ToggleRow
                    icon="play"
                    label={t("character.autoStory")}
                    hint={t("character.autoStory.hint")}
                    checked={s.autopost.story && s.limits.autoStory}
                    disabled={save.isPending}
                    onChange={(on) => (on && !s.limits.autoStory ? setDialog("story") : save.mutate({ autopost: { ...s.autopost, story: on } }))}
                  />
                  <MenuLink icon="comment" label={t("character.comments")} value={t(`character.comments.${s.comments}`)} onClick={() => navigate(`/studio/${id}/comments`)} />
                  <ToggleRow icon="message" label={t("character.initiate")} hint={t("character.initiate.hint")} checked={s.initiate} disabled={save.isPending} onChange={(on) => save.mutate({ initiate: on })} />
                  <MenuLink
                    icon="points"
                    label={t("settings.messaging")}
                    value={price ? (price.startPrice || price.perMessage ? t("character.pricing.value", { start: price.startPrice, per: price.perMessage }) : t("character.autopost.off")) : undefined}
                    onClick={() => navigate(`/settings/messaging?account=${id}`)}
                  />
                  <MenuLink icon="calendar" label={t("character.schedule")} value={t("character.schedule.value", { from: hourLabel(s.activeFrom), to: hourLabel(s.activeTo) })} onClick={() => navigate(`/studio/${id}/schedule`)} />
                  <MenuLink icon="message" label={t("studio.chats.title")} onClick={() => navigate(`/studio/${id}/chats`)} />
                  <ToggleRow icon="sparkle" label={t("character.templateOffer")} hint={t("character.templateOffer.hint")} checked={s.template} disabled={save.isPending} onChange={(on) => save.mutate({ template: on })} />
                  <div className="set-sep" />
                  {pause}
                  <ToggleRow icon="eye-off" label={t("character.state.only_me")} hint={t("character.state.only_me.hint")} checked={s.status === "only_me"} disabled={status.isPending} onChange={(on) => status.mutate(on ? "only_me" : "active")} />
                  <MenuLink icon="delete" label={t("character.delete")} onClick={() => setDialog("delete")} />
                </>
              )}
              <div className="page-section"><SaveError error={save.error ?? status.error ?? remove.error} /></div>
              {dialog === "story" ? (
                <Dialog title={t("character.autoStory.lockedTitle")} text={t("character.autoStory.lockedText")} onClose={() => setDialog(null)}>
                  <Button onClick={() => navigate("/membership")}>{t("character.upgrade")}</Button>
                  <Button variant="secondary" onClick={() => setDialog(null)}>{t("character.later")}</Button>
                </Dialog>
              ) : dialog === "delete" ? (
                <Dialog title={t("character.delete.title", { name: s.account.displayName })} text={t("character.delete.confirm")} onClose={() => setDialog(null)}>
                  <Button disabled={remove.isPending} onClick={() => remove.mutate()}>{t("character.delete.ok")}</Button>
                  <Button variant="secondary" onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
                </Dialog>
              ) : null}
            </>
          );
        }}
      </QueryView>
    </>
  );
}

function ProfileForm({ s }: { s: CharacterSettings }) {
  const t = useT();
  const navigate = useNavigate();
  const [form, setForm] = useState({ displayName: s.account.displayName, bio: s.bio, persona: s.persona, greeting: s.greeting, appearance: s.appearance, nsfw: s.nsfw });
  const [style, setStyle] = useState<CharacterStyle[]>(s.style);
  const [topics, setTopics] = useState(s.topics);
  const [topic, setTopic] = useState("");
  const [avatar, setAvatar] = useState<{ key: string; url: string } | null>(null);
  const [banner, setBanner] = useState<{ key: string; url: string } | null>(null);
  const save = useSave(s.account.id, () => navigate(-1));
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const toggleStyle = (k: CharacterStyle) => setStyle((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]));
  const addTopic = () => {
    const v = topic.trim();
    if (v && !topics.includes(v) && topics.length < 10) setTopics([...topics, v]);
    setTopic("");
  };
  const submit = () =>
    save.mutate({
      ...form,
      // Only send changes for fields that re-trigger review.
      persona: form.persona === s.persona ? undefined : form.persona,
      style,
      topics,
      avatarKey: avatar?.key,
      bannerKey: banner?.key,
    });
  const bannerUrl = banner?.url ?? s.banner;
  return (
    <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="profile__banner" style={{ borderRadius: 12, backgroundImage: bannerUrl ? `url(${bannerUrl})` : undefined }} />
      <div className="row" style={{ flexWrap: "wrap" }}>
        <Avatar src={avatar?.url ?? s.account.avatar} size={74} alt={s.account.displayName} />
        <ImagePicker label={t("character.changeAvatar")} onPicked={(key, url) => setAvatar({ key, url })} />
        <ImagePicker label={t("character.changeBanner")} onPicked={(key, url) => setBanner({ key, url })} />
      </div>
      <TextField label={t("character.displayName")} hint={`${form.displayName.length} / 50`} value={form.displayName} onChange={set("displayName")} />
      <TextField label={t("character.bio")} hint={`${form.bio.length} / 300`} value={form.bio} onChange={set("bio")} multiline />
      <DisclosureNote account={s.account} />
      <TextField label={t("character.persona")} hint={t("character.personaHint")} value={form.persona} onChange={set("persona")} multiline />
      {form.persona !== s.persona ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.personaReview")}</p> : null}
      <div className="stack" style={{ gap: 8 }}>
        <span>{t("character.style")}</span>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {CHARACTER_STYLES.map((k) => <Chip key={k} selected={style.includes(k)} onClick={() => toggleStyle(k)}>{t(`character.style.${k}`)}</Chip>)}
        </div>
      </div>
      <div className="stack" style={{ gap: 8 }}>
        <span>{t("character.topics")}</span>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {topics.map((x) => <Chip key={x} selected onClick={() => setTopics(topics.filter((y) => y !== x))}>{x}</Chip>)}
        </div>
        <div className="row">
          <span className="grow"><TextField label={t("character.topicAdd")} value={topic} onChange={setTopic} /></span>
          <Button size="sm" variant="secondary" disabled={!topic.trim() || topics.length >= 10} onClick={addTopic}>{t("character.topicAddButton")}</Button>
        </div>
      </div>
      <TextField label={t("character.greeting")} hint={t("character.greetingHint")} value={form.greeting} onChange={set("greeting")} />
      <TextField label={t("character.appearance")} hint={`${form.appearance.length} / 300`} value={form.appearance} onChange={set("appearance")} multiline />
      <label className="row muted"><Switch checked={form.nsfw} onChange={set("nsfw")} label={t("character.nsfw")} />{t("character.nsfw")}</label>
      <SaveError error={save.error} />
      <Button type="submit" disabled={save.isPending || !form.displayName.trim() || !form.persona.trim()}>{t("common.save")}</Button>
    </form>
  );
}

/** /studio/:id/profile: name, avatar, banner, bio and persona (boards Create1-3). */
export function CharacterProfile() {
  const t = useT();
  const { query } = useCharacter();
  return (
    <>
      <PageHeader back title={t("character.settings.profile")} />
      <QueryView query={query} skeleton={<SettingsSkeleton />}>{(s) => <ProfileForm s={s} />}</QueryView>
    </>
  );
}

/** /studio/:id/publishing: who posts, and whether generated posts wait for approval (board Create4). */
export function CharacterPublishing() {
  const t = useT();
  const { id, query } = useCharacter();
  const save = useSave(id);
  return (
    <>
      <PageHeader back title={t("character.publishing")} />
      <QueryView query={query} skeleton={<ListSkeleton rows={4} lines={2} avatar={0} />}>
        {(s) => (
          <>
            {(["self", "agency"] as const).map((m) => (
              <RadioRow key={m} label={t(`character.mode.${m}`)} hint={t(`character.mode.${m}.hint`)} on={s.publishMode === m} onSelect={() => save.mutate({ publishMode: m })} />
            ))}
            {s.publishMode === "self" ? (
              <>
                <div className="wizard-label">{t("character.review")}</div>
                <p className="page-section muted" style={{ margin: 0, fontSize: 13 }}>{t("character.review.hint")}</p>
                <RadioRow label={t("character.review.on")} on={s.review} onSelect={() => save.mutate({ review: true })} />
                <RadioRow label={t("character.review.off")} on={!s.review} onSelect={() => save.mutate({ review: false })} />
              </>
            ) : null}
            <div className="page-section"><SaveError error={save.error} /></div>
          </>
        )}
      </QueryView>
    </>
  );
}

/** /studio/:id/autopost: posts per day within the owner's tier. */
export function CharacterAutopost() {
  const t = useT();
  const { id, query } = useCharacter();
  const save = useSave(id);
  return (
    <>
      <PageHeader back title={t("character.autopost")} />
      <QueryView query={query} skeleton={<ListSkeleton rows={2} lines={1} avatar={0} />}>
        {(s) => (
          <div className="page-section stack">
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              {POSTS_PER_DAY.map((n) => (
                <Chip key={n} selected={Math.min(s.autopost.postsPerDay, s.limits.autoPostsPerDay) === n} disabled={n > s.limits.autoPostsPerDay || save.isPending} onClick={() => save.mutate({ autopost: { ...s.autopost, postsPerDay: n } })}>
                  {n ? t("character.autopost.value", { n }) : t("character.autopost.off")}
                </Chip>
              ))}
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.autopost.limit", { n: s.limits.autoPostsPerDay })}</p>
            {s.publishMode === "agency" ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.autopost.agency")}</p> : null}
            <SaveError error={save.error} />
          </div>
        )}
      </QueryView>
    </>
  );
}

/** /studio/:id/comments: the three comment levels (board CharComment); proactive needs the Blue tier. */
export function CharacterComments() {
  const t = useT();
  const { id, query } = useCharacter();
  const save = useSave(id);
  return (
    <>
      <PageHeader back title={t("character.comments")} />
      <QueryView query={query} skeleton={<ListSkeleton rows={3} lines={2} avatar={0} />}>
        {(s) => (
          <>
            <div className="wizard-label">{t("character.comments.title")}</div>
            {COMMENT_LEVELS.map((l) => (
              <RadioRow
                key={l}
                label={t(`character.comments.${l}`)}
                hint={t(`character.comments.${l}.hint`)}
                badge={l === "proactive" ? t("character.blueOnly") : undefined}
                on={s.comments === l}
                disabled={l === "proactive" && !s.limits.proactiveComments && s.comments !== "proactive"}
                onSelect={() => save.mutate({ comments: l })}
              />
            ))}
            <div className="set-note">{t("character.comments.note")}</div>
            <div className="page-section"><SaveError error={save.error} /></div>
          </>
        )}
      </QueryView>
    </>
  );
}

/**
 * /studio/:id/appearance: reference pictures (uploaded, or generated from a description by the owner) and a locked art
 * style, kept in every picture generated of it.
 */
export function CharacterAppearance() {
  const t = useT();
  const { query } = useCharacter();
  return (
    <>
      <PageHeader back title={t("character.appearanceLock")} />
      <QueryView query={query} skeleton={<SettingsSkeleton />}>{(s) => <AppearanceForm s={s} />}</QueryView>
    </>
  );
}

function AppearanceForm({ s }: { s: CharacterSettings }) {
  const t = useT();
  const navigate = useNavigate();
  const [refs, setRefs] = useState(s.refImages);
  const [styleLock, setStyleLock] = useState(s.styleLock);
  const save = useSave(s.account.id, () => navigate(-1));
  // Generated looks are paid by the owner, so only the owner is offered them.
  const owner = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters").data?.items.some((c) => c.account.id === s.account.id && c.role === null);
  return (
    <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); save.mutate({ refImages: refs.map((r) => r.key), styleLock }); }}>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.refImages.hint", { n: MAX_REF_IMAGES })}</p>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {refs.map((r) => (
          <RefThumb key={r.key} url={r.url} label={t("character.refImages.remove")} onRemove={() => setRefs(refs.filter((x) => x.key !== r.key))} />
        ))}
      </div>
      {refs.length < MAX_REF_IMAGES ? <ImagePicker label={t("character.refImages.add")} onPicked={(key, url) => setRefs([...refs, { key, url }])} /> : null}
      {owner ? (
        <div style={{ borderTop: "1px solid var(--line)", paddingTop: 16 }}>
          <AiLook characterId={s.account.id} description={s.appearance} taken={refs.map((r) => r.key)} room={MAX_REF_IMAGES - refs.length} onAdd={(more) => setRefs([...refs, ...more].slice(0, MAX_REF_IMAGES))} />
        </div>
      ) : null}
      <TextField label={t("character.styleLock")} hint={`${styleLock.length} / 200`} value={styleLock} onChange={setStyleLock} multiline />
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.styleLock.hint")}</p>
      <SaveError error={save.error} />
      <Button type="submit" disabled={save.isPending || styleLock.length > 200}>{t("common.save")}</Button>
    </form>
  );
}

/** /studio/:id/schedule: its time zone and the hours it is active there. */
export function CharacterSchedule() {
  const t = useT();
  const { id, query } = useCharacter();
  const save = useSave(id);
  const hours = (v: string) => Number(v.slice(0, 2));
  return (
    <>
      <PageHeader back title={t("character.schedule")} />
      <QueryView query={query} skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />}>
        {(s) => (
          <>
            <div className="page-section stack">
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.schedule.hint")}</p>
              <div className="row" style={{ gap: 8 }}>
                <span className="grow"><TextField label={t("character.schedule.from")} type="time" value={hourLabel(s.activeFrom)} onChange={(v) => v && save.mutate({ activeFrom: hours(v) })} /></span>
                <span className="grow"><TextField label={t("character.schedule.to")} type="time" value={hourLabel(s.activeTo)} onChange={(v) => v && save.mutate({ activeTo: hours(v) })} /></span>
              </div>
              <SaveError error={save.error} />
            </div>
            <TimeZonePicker value={s.timeZone} hint={t("character.schedule.zoneHint")} onPick={(z) => save.mutate({ timeZone: z })} />
          </>
        )}
      </QueryView>
    </>
  );
}

/** Withdrawable and held earnings of a Character, for its owner; withdrawn from the wallet to the owner's address */
function CharacterEarnings({ id }: { id: string }) {
  const t = useT();
  const navigate = useNavigate();
  const q = useApi<PayoutList>(["payouts", id], `/me/payouts?account=${encodeURIComponent(id)}`);
  const value = q.data ? t("character.earnings.value", { available: q.data.earnings.available, pending: q.data.earnings.pending }) : undefined;
  return <MenuLink icon="wallet" label={t("character.earnings")} value={value} onClick={() => navigate(`/wallet?account=${id}`)} />;
}
