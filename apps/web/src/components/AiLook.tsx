import { AI_IMAGE_COUNTS, AI_PROMPT_MAX, type AiGenerationView, type AiLookInfo } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Icon, Points, Sheet, Skeleton, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { PagedList } from "./PagedList.tsx";
import { SaveError } from "./Studio.tsx";

const POLL_MS = 3000;

/**
 * Generate a look with AI (spec "Appearance"), for the Character's owner: a description becomes candidate pictures,
 * paid from the owner's points like any picture of the Character. Chosen candidates (at most `room`) are handed to
 * `onAdd` as reference pictures; they are the owner's own scanned uploads, so they save like uploaded ones.
 */
export function AiLook({ characterId, description, taken, room, onAdd }: { characterId: string; description: string; taken: string[]; room: number; onAdd: (refs: Array<{ key: string; url: string }>) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState(description);
  const [count, setCount] = useState<number>(4);
  const [genId, setGenId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Array<{ key: string; url: string }>>([]);
  const info = useApi<AiLookInfo>(["ai", "looks", characterId, "info"], `/ai/looks/${characterId}/info`);
  const start = useMutation({
    mutationFn: () => api<AiGenerationView>(`/ai/looks/${characterId}`, { method: "POST", body: { description: text, count } }),
    onSuccess: (g) => {
      setGenId(g.id);
      void info.refetch();
    },
  });
  const gen = useQuery({
    queryKey: ["ai", "generation", genId],
    queryFn: ({ signal }) => api<AiGenerationView>(`/ai/images/${genId}`, { signal }),
    enabled: !!genId,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "pending" || q.state.data.status === "running") ? POLL_MS : false),
  });
  const g = gen.data;
  const busy = !!g && (g.status === "pending" || g.status === "running");
  const done = g?.status === "done";
  // A finished generation joins the list of candidates below.
  useEffect(() => {
    if (done) void qc.invalidateQueries({ queryKey: ["ai", "looks", characterId, "list"] });
  }, [done, qc, characterId]);
  const cost = (info.data?.pointsPerImage ?? 0) * count;
  const short = !!info.data && cost > info.data.balance;
  const toggle = (item: { key: string; url: string }) =>
    setChosen((c) => (c.some((x) => x.key === item.key) ? c.filter((x) => x.key !== item.key) : c.length < room ? [...c, item] : c));

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div style={{ fontWeight: 700 }}>{t("character.look.title")}</div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.look.hint")}</p>
      <TextField label={t("character.look.description")} placeholder={t("character.look.placeholder")} hint={`${text.length} / ${AI_PROMPT_MAX}`} value={text} multiline onChange={(v) => setText(v.slice(0, AI_PROMPT_MAX))} />
      <div className="row" style={{ gap: 8 }}>
        {AI_IMAGE_COUNTS.map((n) => <Chip key={n} selected={count === n} onClick={() => setCount(n)}>{t("ai.countN", { n })}</Chip>)}
      </div>
      <div className="row" style={{ gap: 12 }}>
        <span className="grow muted" style={{ fontSize: 13 }}>
          {info.isPending ? <Skeleton width={140} height={10} /> : info.data ? (
            <>
              <Points value={cost} size={14} /> · {t("ai.balance", { n: info.data.balance })}
            </>
          ) : null}
        </span>
        {short ? <Button size="sm" variant="secondary" onClick={() => navigate("/points")}>{t("ai.topUp")}</Button> : null}
        <Button size="sm" disabled={!text.trim() || !info.data || short || start.isPending || busy} onClick={() => start.mutate()}>{t("ai.generate")}</Button>
      </div>
      <SaveError error={start.error} />
      {busy ? <div className="muted" role="status">{t("character.look.generating")}</div> : null}
      {g?.status === "failed" ? <div className="muted" role="status">{t("ai.failed")} {t("ai.refunded")}</div> : null}
      <div className="ai-library">
        <PagedList<AiGenerationView>
          queryKey={["ai", "looks", characterId, "list"]}
          path={`/ai/looks/${characterId}`}
          skeleton={[0, 1, 2].map((i) => <span key={`s${i}`} className="ai-library__item"><Skeleton height={120} /></span>)}
          empty={null}
        >
          {(look) => (
            <Fragment key={look.id}>
              {look.items.map((i) => {
                const added = taken.includes(i.key);
                const on = chosen.some((x) => x.key === i.key);
                return (
                  <button key={i.key} type="button" className="ai-library__item" aria-pressed={on} disabled={added} aria-label={look.prompt} onClick={() => toggle({ key: i.key, url: i.url })}>
                    <img src={i.url} alt="" loading="lazy" />
                    {added ? <span className="ai-grid__used">{t("character.look.added")}</span> : on ? <span className="ai-grid__used"><Icon name="sent" size={12} /></span> : null}
                  </button>
                );
              })}
            </Fragment>
          )}
        </PagedList>
      </div>
      <Button variant="secondary" disabled={!chosen.length} onClick={() => (onAdd(chosen), setChosen([]))}>{t("character.look.use", { n: chosen.length })}</Button>
      {room <= 0 ? <span className="muted" style={{ fontSize: 13 }}>{t("character.look.full")}</span> : null}
    </div>
  );
}

/**
 * The creation wizard's "AI avatar" (board Create1): a description becomes one square picture before the Character
 * exists, paid like a look candidate (`info`, from GET /ai/avatars/info). The picture is the viewer's own scanned
 * upload, handed to `onUse` as the new Character's avatar.
 */
export function AiAvatarSheet({ info, nsfw, onUse, onClose }: { info: AiLookInfo | undefined; nsfw: boolean; onUse: (pic: { key: string; url: string }) => void; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [genId, setGenId] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => api<AiGenerationView>("/ai/avatars", { method: "POST", body: { description: text, nsfw } }),
    onSuccess: (g) => {
      setGenId(g.id);
      void qc.invalidateQueries({ queryKey: ["ai", "avatars", "info"] });
    },
  });
  const gen = useQuery({
    queryKey: ["ai", "generation", genId],
    queryFn: ({ signal }) => api<AiGenerationView>(`/ai/images/${genId}`, { signal }),
    enabled: !!genId,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "pending" || q.state.data.status === "running") ? POLL_MS : false),
  });
  const g = gen.data;
  const busy = start.isPending || (!!g && (g.status === "pending" || g.status === "running"));
  const pic = g?.status === "done" ? g.items[0] : undefined;
  const short = !!info && info.pointsPerImage > info.balance;
  return (
    <Sheet title={t("create.aiAvatar.title")} onClose={onClose}>
      <div className="stack" style={{ gap: 12, padding: "0 16px 16px" }}>
        <TextField label={t("character.look.description")} placeholder={t("character.look.placeholder")} hint={`${text.length} / ${AI_PROMPT_MAX}`} value={text} multiline onChange={(v) => setText(v.slice(0, AI_PROMPT_MAX))} />
        {pic ? <img className="wizard-ai-avatar" src={pic.url} alt="" /> : null}
        {busy && genId ? <div className="muted" role="status">{t("character.look.generating")}</div> : null}
        {g?.status === "failed" ? <div className="muted" role="status">{t("ai.failed")} {t("ai.refunded")}</div> : null}
        <SaveError error={start.error} />
        <div className="row" style={{ gap: 12 }}>
          <span className="grow muted" style={{ fontSize: 13 }}>
            {info ? <><Points value={info.pointsPerImage} size={14} /> · {t("ai.balance", { n: info.balance })}</> : <Skeleton width={140} height={10} />}
          </span>
          {short ? <Button size="sm" variant="secondary" onClick={() => navigate("/points")}>{t("ai.topUp")}</Button> : null}
          <Button size="sm" variant={pic ? "secondary" : "primary"} disabled={!text.trim() || !info || short || busy} onClick={() => start.mutate()}>{t(pic ? "create.aiAvatar.again" : "ai.generate")}</Button>
          {pic ? <Button size="sm" onClick={() => onUse({ key: pic.key, url: pic.url })}>{t("create.aiAvatar.use")}</Button> : null}
        </div>
      </div>
    </Sheet>
  );
}
