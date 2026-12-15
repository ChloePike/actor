import { BUILTIN_TEMPLATES, CHARACTER_STYLES, MAX_REF_IMAGES, type AiLookInfo, type CharacterSettings, type CharacterStyle, type CharacterTemplate, type PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, EmptyState, Icon, Points, Sheet, Switch, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { completeUpload, probe, upload } from "../lib/upload.ts";
import { isValidUsername, UsernameField } from "../components/UsernameField.tsx";
import { RadioRow } from "../components/Studio.tsx";
import { AiAvatarSheet } from "../components/AiLook.tsx";

const STEPS = 4;
/** Auto-post choices of the last step (board Create4); the tier caps them */
const POSTS_PER_DAY = [0, 1, 3, 10];
/** Board limits for the short fields; the API allows more */
const BIO_MAX = 160;
const PERSONA_MAX = 2000;
const APPEARANCE_MAX = 300;

interface Picture { key: string; url: string }

/** Uploads one image as the viewer's own and hands back its key and a local preview */
async function uploadImage(file: File): Promise<Picture> {
  const media = await upload(file, await probe(file));
  await completeUpload(media);
  return { key: media.key, url: URL.createObjectURL(file) };
}

/**
 * /studio/new: four steps (boards Create1, Create, Create3, Create4): who it is, its persona, its look, how it posts.
 * After creating, the AI review runs; the screen waits for it (CreateReview) and shows a rejection (CreateRejected).
 */
export default function NewCharacter() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({ username: "", displayName: "", bio: "", persona: "", greeting: "", appearance: "", nsfw: false });
  const [style, setStyle] = useState<CharacterStyle[]>([]);
  const [topics, setTopics] = useState<string[]>([]);
  const [avatar, setAvatar] = useState<Picture | null>(null);
  const [refs, setRefs] = useState<Picture[]>([]);
  const [publishMode, setPublishMode] = useState<"self" | "agency">("self");
  const [postsPerDay, setPostsPerDay] = useState(1);
  const [review, setReview] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [aiAvatar, setAiAvatar] = useState(false);
  const avatarInfo = useApi<AiLookInfo>(["ai", "avatars", "info"], "/ai/avatars/info");
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const maxPosts = cfg.data?.tiers[String(me?.tier ?? 0)]?.autoPostsPerDay ?? 1;

  const create = useMutation({
    mutationFn: async () => {
      const { id } = await api<{ id: string }>("/characters", {
        method: "POST",
        body: { username: form.username, displayName: form.displayName, bio: form.bio, persona: form.persona, greeting: form.greeting, nsfw: form.nsfw, avatarKey: avatar?.key, publishMode, review, style, topics },
      });
      // Look and schedule are settings of an existing Character.
      await api(`/characters/${id}`, {
        method: "PATCH",
        body: { appearance: form.appearance, refImages: refs.map((r) => r.key), autopost: { postsPerDay: publishMode === "self" ? postsPerDay : 0, story: false } },
      }).catch(() => undefined);
      return id;
    },
    // A taken username is fixed on the first step.
    onError: (e) => { if (e instanceof ApiError && e.code === "conflict") setStep(1); },
    onSuccess: (id) => {
      void qc.invalidateQueries({ queryKey: ["me", "characters"] });
      void qc.invalidateQueries({ queryKey: ["me", "character-slots"] });
      setCreated(id);
    },
  });
  const err = create.error instanceof ApiError ? create.error : null;

  if (created) return <ReviewWait id={created} name={form.displayName} />;

  const ready = [
    !!form.displayName.trim() && isValidUsername(form.username) && form.bio.length <= BIO_MAX,
    !!form.persona.trim() && form.persona.length <= PERSONA_MAX,
    form.appearance.length <= APPEARANCE_MAX,
    true,
  ][step - 1];

  return (
    <div className="wizard">
      <header className="wizard-top">
        <button type="button" className="wizard-top__side" onClick={() => (step > 1 ? setStep(step - 1) : navigate("/studio"))}>
          {t(step > 1 ? "common.back" : "common.cancel")}
        </button>
        <h1>{t("studio.newCharacter")}</h1>
        <span />
      </header>
      <div className="wizard-steps" aria-hidden>
        {Array.from({ length: STEPS }, (_, i) => <span key={i} data-done={i < step || undefined} />)}
      </div>
      <div className="wizard-count">{t("create.step", { n: step, total: STEPS })}</div>

      {step === 1 ? (
        <>
          <div className="wizard-avatar">
            <Avatar src={avatar?.url} size={92} alt={form.displayName} />
            <div className="wizard-avatar__actions">
              <PickButton label={t(avatar ? "character.changeAvatar" : "create.uploadAvatar")} onPicked={(p) => setAvatar(p[0] ?? null)} />
              <Button size="sm" variant="secondary" onClick={() => setAiAvatar(true)}>
                {t("create.aiAvatar")} · {avatarInfo.data ? <Points value={avatarInfo.data.pointsPerImage} size={14} /> : null}
              </Button>
            </div>
          </div>
          <div className="wizard-field"><TextField label={t("character.displayName")} hint={`${form.displayName.length} / 50`} value={form.displayName} onChange={(v) => set("displayName")(v.slice(0, 50))} /></div>
          <div className="wizard-field"><UsernameField value={form.username} onChange={(v) => setForm((f) => ({ ...f, username: v }))} taken={err?.code === "conflict"} /></div>
          <div className="wizard-field">
            <TextField label={t("create.bio")} hint={`${form.bio.length} / ${BIO_MAX}`} value={form.bio} onChange={(v) => set("bio")(v.slice(0, BIO_MAX))} />
          </div>
          <div className="wizard-note">{t("character.disclosure", { creator: me?.username ?? "" })}</div>
        </>
      ) : step === 2 ? (
        <>
          <div className="wizard-field">
            <TextField label={t("character.persona")} hint={`${form.persona.length} / ${PERSONA_MAX}`} value={form.persona} onChange={(v) => set("persona")(v.slice(0, PERSONA_MAX))} multiline />
          </div>
          <div className="wizard-label">{t("character.style")}</div>
          <div className="wizard-chips">
            {CHARACTER_STYLES.map((s) => (
              <Chip key={s} selected={style.includes(s)} onClick={() => setStyle((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]))}>{t(`character.style.${s}`)}</Chip>
            ))}
          </div>
          <div className="wizard-label">{t("character.topics")}</div>
          <TopicChips topics={topics} onChange={setTopics} />
          <div className="wizard-field"><TextField label={t("character.greeting")} hint={t("character.greetingHint")} value={form.greeting} onChange={set("greeting")} /></div>
          <button type="button" className="studio-link wizard-template" onClick={() => setTemplates(true)}>
            <span className="studio-link__icon"><Icon name="sparkle" size={18} /></span>
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="studio-link__title">{t("character.templates")}</span>
              <span className="studio-link__text">{t("create.templatesText")}</span>
            </span>
            <Icon name="back" size={18} className="flip studio-link__chev" />
          </button>
        </>
      ) : step === 3 ? (
        <>
          <div className="wizard-label">{t("create.refs", { n: MAX_REF_IMAGES })}</div>
          <div className="wizard-refs">
            {refs.map((r) => (
              <span key={r.key} className="wizard-ref">
                <img src={r.url} alt="" />
                <button type="button" aria-label={t("character.refImages.remove")} onClick={() => setRefs((x) => x.filter((y) => y.key !== r.key))}><Icon name="close" size={14} /></button>
              </span>
            ))}
            {refs.length < MAX_REF_IMAGES ? <PickButton tile multiple label={t("character.refImages.add")} onPicked={(p) => setRefs((x) => [...x, ...p].slice(0, MAX_REF_IMAGES))} /> : null}
          </div>
          <div className="wizard-field">
            <TextField label={t("character.appearance")} hint={`${form.appearance.length} / ${APPEARANCE_MAX}`} value={form.appearance} onChange={(v) => set("appearance")(v.slice(0, APPEARANCE_MAX))} multiline />
          </div>
          <div className="wizard-toggle">
            <div>
              <div className="wizard-toggle__title">{t("create.nsfw")}</div>
              <div className="wizard-toggle__text">{t("create.nsfwHint")}</div>
            </div>
            <Switch checked={form.nsfw} onChange={set("nsfw")} label={t("create.nsfw")} />
          </div>
          <div className="wizard-note">{t("create.refsNote")}</div>
        </>
      ) : (
        <>
          <div className="wizard-label">{t("character.publishing")}</div>
          <RadioRow label={t("character.mode.self")} hint={t("create.mode.selfHint")} on={publishMode === "self"} onSelect={() => setPublishMode("self")} />
          <RadioRow label={t("character.mode.agency")} hint={t("character.mode.agency.hint")} on={publishMode === "agency"} onSelect={() => setPublishMode("agency")} />
          {publishMode === "self" ? (
            <>
              <div className="wizard-label">{t("character.autopost")}</div>
              <div className="wizard-chips">
                {POSTS_PER_DAY.map((n) => (
                  <Chip key={n} selected={postsPerDay === n} disabled={n > maxPosts} onClick={() => setPostsPerDay(n)}>
                    {n ? t("character.autopost.value", { n }) : t("character.autopost.off")}
                  </Chip>
                ))}
              </div>
              {maxPosts < POSTS_PER_DAY.at(-1)! ? <div className="wizard-hint">{t("character.autopost.limit", { n: maxPosts })}</div> : null}
            </>
          ) : null}
          <div className="wizard-label">{t("character.review")}</div>
          <RadioRow label={t("create.review.on")} on={review} onSelect={() => setReview(true)} />
          <RadioRow label={t("create.review.off")} on={!review} onSelect={() => setReview(false)} />
        </>
      )}

      {err && err.code !== "conflict" ? (
        <div role="alert" className="wizard-error">
          {t(err.messageKey)} {err.code === "character_slots_full" ? <Link to="/studio/slots">{t("slots.title")}</Link> : null}
        </div>
      ) : null}
      <div className="grow" />
      <footer className="wizard-foot">
        <span>{t(step === STEPS ? "create.reviewNote" : "create.later")}</span>
        {step < STEPS ? (
          <Button disabled={!ready} onClick={() => setStep(step + 1)}>{t("create.next")}</Button>
        ) : (
          <Button disabled={create.isPending || !ready} onClick={() => create.mutate()}>{t("create.submit")}</Button>
        )}
      </footer>
      {aiAvatar ? <AiAvatarSheet info={avatarInfo.data} nsfw={form.nsfw} onClose={() => setAiAvatar(false)} onUse={(p) => { setAvatar(p); setAiAvatar(false); }} /> : null}
      {templates ? (
        <TemplateSheet
          onClose={() => setTemplates(false)}
          onPick={(x) => {
            setForm((f) => ({ ...f, persona: x.persona, greeting: x.greeting }));
            setStyle(x.style);
            setTopics(x.topics);
            setTemplates(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** Image picker as a small button, or as the dashed "Add" tile of the reference grid */
function PickButton({ label, tile, multiple, onPicked }: { label: string; tile?: boolean; multiple?: boolean; onPicked: (p: Picture[]) => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const pick = async (files: File[]) => {
    setBusy(true);
    setError(null);
    try {
      onPicked(await Promise.all(files.map(uploadImage)));
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, "upload_failed", ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {tile ? (
        <button type="button" className="wizard-ref wizard-ref--add" disabled={busy} onClick={() => input.current?.click()}>
          <Icon name="add" size={20} />{label}
        </button>
      ) : (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{label}</Button>
      )}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple={multiple} hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void pick(f); }} />
      {error ? <span role="alert" className="wizard-error">{t(error.messageKey)}</span> : null}
    </>
  );
}

/** Topics as chips (tap to remove) plus "Add", which turns into a short input */
function TopicChips({ topics, onChange }: { topics: string[]; onChange: (t: string[]) => void }) {
  const t = useT();
  const [adding, setAdding] = useState<string | null>(null);
  const add = () => {
    const v = (adding ?? "").trim().slice(0, 20);
    if (v && !topics.includes(v) && topics.length < 10) onChange([...topics, v]);
    setAdding(null);
  };
  return (
    <div className="wizard-chips">
      {topics.map((x) => <Chip key={x} selected aria-label={t("create.topicRemove", { topic: x })} onClick={() => onChange(topics.filter((y) => y !== x))}>{x}</Chip>)}
      {adding !== null ? (
        <input
          className="wizard-topic"
          autoFocus
          value={adding}
          aria-label={t("character.topicAdd")}
          placeholder={t("character.topicAdd")}
          onChange={(e) => setAdding(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); }
            if (e.key === "Escape") setAdding(null);
          }}
        />
      ) : topics.length < 10 ? (
        <Chip onClick={() => setAdding("")}>{t("create.topicAdd")}</Chip>
      ) : null}
    </div>
  );
}

interface Filled { persona: string; greeting: string; style: CharacterStyle[]; topics: string[] }

/** Built-in templates, Characters offered as templates, and a blank start (board CreateTemplate) */
function TemplateSheet({ onPick, onClose }: { onPick: (x: Filled) => void; onClose: () => void }) {
  const t = useT();
  const shared = useApi<{ items: CharacterTemplate[] }>(["characters", "templates"], "/characters/templates");
  const topicsOf = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  return (
    <Sheet title={t("create.templatesTitle")} onClose={onClose}>
      <div className="wizard-templates">
        {BUILTIN_TEMPLATES.map((b) => (
          <button
            key={b.key}
            type="button"
            onClick={() => onPick({ persona: t(`character.template.${b.key}.persona`), greeting: t(`character.template.${b.key}.greeting`), style: [...b.style], topics: topicsOf(t(`character.template.${b.key}.topics`)) })}
          >
            <span className="wizard-templates__name">{t(`character.template.${b.key}.name`)}</span>
            <span className="wizard-templates__text">{t(`character.template.${b.key}.topics`)}</span>
          </button>
        ))}
        {shared.data?.items.map((x) => (
          <button key={x.account.id} type="button" onClick={() => onPick(x)}>
            <span className="wizard-templates__name">{t("character.templateFrom", { name: x.account.displayName })}</span>
            <span className="wizard-templates__text">{x.topics.join(", ")}</span>
          </button>
        ))}
        <button type="button" onClick={() => onPick({ persona: "", greeting: "", style: [], topics: [] })}>
          <span className="wizard-templates__name">{t("create.blank")}</span>
          <span className="wizard-templates__text">{t("create.blankText")}</span>
        </button>
      </div>
    </Sheet>
  );
}

/** After creating: waits for the AI review (CreateReview) and shows a rejection (CreateRejected) */
function ReviewWait({ id, name }: { id: string; name: string }) {
  const t = useT();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["character", id],
    queryFn: ({ signal }) => api<CharacterSettings>(`/characters/${id}`, { signal }),
    refetchInterval: (d) => (d.state.data?.reviewStatus === "approved" || d.state.data?.reviewStatus === "rejected" ? false : 3000),
  });
  const status = q.data?.reviewStatus ?? "pending";
  return (
    <div className="wizard">
      <header className="wizard-top">
        <button type="button" className="wizard-top__side" onClick={() => navigate("/studio")}>{t("common.close")}</button>
        <h1>{t("studio.newCharacter")}</h1>
        <span />
      </header>
      <div className="grow" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
        {status === "rejected" ? (
          <EmptyState icon="failed" title={t("create.rejected.title")} text={t("create.rejected.text")}>
            <Button onClick={() => navigate(`/studio/${id}/profile`)}>{t("create.rejected.edit")}</Button>
          </EmptyState>
        ) : status === "approved" ? (
          <EmptyState icon="read" title={t("create.approved.title")} text={t("create.approved.text", { name })}>
            <Button onClick={() => navigate(`/studio/${id}`)}>{t("create.approved.open")}</Button>
          </EmptyState>
        ) : (
          <EmptyState icon="sending" title={t("create.review.title")} text={t("create.review.text", { name })}>
            <Button variant="secondary" onClick={() => navigate("/")}>{t("create.review.browse")}</Button>
          </EmptyState>
        )}
      </div>
    </div>
  );
}
