import { CHARACTER_STYLES, COMMENT_LEVELS, type CharacterSettings, type CharacterStyle, type UpdateCharacterInput } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, Skeleton, Switch, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ListSkeleton, QueryView } from "../components/States.tsx";
import { CharacterHeader, ChoiceRow, DisclosureNote, SettingRow } from "../components/Studio.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { completeUpload, probe, upload } from "../lib/upload.ts";
import { PageHeader } from "../layout/AppShell.tsx";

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

function SaveError({ error }: { error: unknown }) {
  const t = useT();
  return error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null;
}

function SettingsSkeleton() {
  return (
    <div className="page-section stack" aria-hidden>
      <Skeleton circle height={52} />
      <Skeleton width="40%" />
      <ListSkeleton rows={5} lines={1} avatar={18} />
    </div>
  );
}

/** /studio/:id: the settings menu (board CharSettings). Editors only see the queue. */
export function CharacterSettingsIndex() {
  const t = useT();
  const navigate = useNavigate();
  const { id, query } = useCharacter();
  const save = useSave(id);
  const [storyLocked, setStoryLocked] = useState(false);
  return (
    <>
      <PageHeader back title={query.data?.account.displayName ?? t("studio.title")} />
      <QueryView query={query} skeleton={<SettingsSkeleton />}>
        {(s) => (
          <>
            <CharacterHeader settings={s} />
            <div className="page-section"><DisclosureNote account={s.account} /></div>
            {s.canConfigure ? <SettingRow icon="profile" label={t("character.settings.profile")} onClick={() => navigate(`/studio/${id}/profile`)} /> : null}
            <SettingRow icon="calendar" label={t("studio.queue")} value={t("studio.pendingCount", { n: s.pending })} onClick={() => navigate(`/studio/queue?c=${id}`)} />
            {s.canConfigure ? (
              <>
                <SettingRow icon="people" label={t("character.publishing")} value={t(`studio.mode.${s.publishMode}`)} onClick={() => navigate(`/studio/${id}/publishing`)} />
                <SettingRow
                  icon="edit"
                  label={t("character.autopost")}
                  value={s.autopost.postsPerDay ? t("character.autopost.value", { n: Math.min(s.autopost.postsPerDay, s.limits.autoPostsPerDay) }) : t("character.autopost.off")}
                  onClick={() => navigate(`/studio/${id}/autopost`)}
                />
                <div className="list-row">
                  <Icon name="play" size={18} />
                  <span className="grow" style={{ display: "flex", flexDirection: "column" }}>
                    {t("character.autoStory")}
                    <span className="muted" style={{ fontSize: 13 }}>{t("character.autoStory.hint")}</span>
                  </span>
                  <Switch
                    label={t("character.autoStory")}
                    checked={s.autopost.story && s.limits.autoStory}
                    disabled={save.isPending}
                    onChange={(on) => (on && !s.limits.autoStory ? setStoryLocked(true) : save.mutate({ autopost: { ...s.autopost, story: on } }))}
                  />
                </div>
                <SettingRow icon="comment" label={t("character.comments")} value={t(`character.comments.${s.comments}`)} onClick={() => navigate(`/studio/${id}/comments`)} />
                <SettingRow icon="message" label={t("studio.chats.title")} onClick={() => navigate(`/studio/${id}/chats`)} />
              </>
            ) : (
              <p className="page-section muted" style={{ margin: 0, fontSize: 13 }}>{t("character.editorNote")}</p>
            )}
            <div className="page-section"><SaveError error={save.error} /></div>
            {storyLocked ? (
              <Dialog title={t("character.autoStory.lockedTitle")} text={t("character.autoStory.lockedText")} onClose={() => setStoryLocked(false)}>
                <Button onClick={() => navigate("/membership")}>{t("character.upgrade")}</Button>
                <Button variant="secondary" onClick={() => setStoryLocked(false)}>{t("character.later")}</Button>
              </Dialog>
            ) : null}
          </>
        )}
      </QueryView>
    </>
  );
}

function ImagePicker({ label, onPicked }: { label: string; onPicked: (key: string, url: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const pick = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const media = await upload(file, await probe(file));
      await completeUpload(media);
      onPicked(media.key, URL.createObjectURL(file));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{label}</Button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
      <SaveError error={error} />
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
              <ChoiceRow key={m} label={t(`character.mode.${m}`)} hint={t(`character.mode.${m}.hint`)} selected={s.publishMode === m} onSelect={() => save.mutate({ publishMode: m })} />
            ))}
            {s.publishMode === "self" ? (
              <>
                <div className="section-head"><h2>{t("character.review")}</h2></div>
                <p className="page-section muted" style={{ margin: 0, fontSize: 13 }}>{t("character.review.hint")}</p>
                <ChoiceRow label={t("character.review.on")} selected={s.review} onSelect={() => save.mutate({ review: true })} />
                <ChoiceRow label={t("character.review.off")} selected={!s.review} onSelect={() => save.mutate({ review: false })} />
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
            <div className="section-head"><h2>{t("character.comments.title")}</h2></div>
            {COMMENT_LEVELS.map((l) => (
              <ChoiceRow
                key={l}
                label={t(`character.comments.${l}`)}
                hint={t(`character.comments.${l}.hint`)}
                badge={l === "proactive" ? t("character.blueOnly") : undefined}
                selected={s.comments === l}
                disabled={l === "proactive" && !s.limits.proactiveComments && s.comments !== "proactive"}
                onSelect={() => save.mutate({ comments: l })}
              />
            ))}
            <div className="page-section"><SaveError error={save.error} /></div>
          </>
        )}
      </QueryView>
    </>
  );
}
