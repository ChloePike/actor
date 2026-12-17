import type { AccountSummary, ChatPlace, ChatSearchMessage, PlaceRef, PointsBalance, Presence, PreviouslyView, ProfileView, SoundView } from "@app/contracts";
import { ErrorCode, MediaKind } from "@app/contracts/realtime";
import { useT } from "@app/i18n/react";
import { AiTag, Avatar, Button, Chip, CreatorLine, Icon, IconButton, Menu, MenuRow, NameLine, SearchField, Skeleton } from "@app/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ChatComposer } from "../components/ChatComposer.tsx";
import { PaidBar, PaidGate } from "../components/ChatPaid.tsx";
import { ForwardSheet } from "../components/ChatForward.tsx";
import { fromFrame, MessageList, mergeMessages, needsHistory, previewText, withReactions, type ChatMedia, type ChatMsg } from "../components/ChatThread.tsx";
import { PreviouslyCard } from "../components/Previously.tsx";
import { ErrorView } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { goBack } from "../layout/AppShell.tsx";
import { clockTime, compactNumber, relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { inboxRead } from "../lib/inbox.ts";
import { chatHistoryQuery, chatInfoQuery } from "../lib/queries.ts";
import { realtime } from "../lib/realtime.ts";
import { useSession } from "../lib/session.tsx";
import { probe, transcoded, upload, type UploadedMedia } from "../lib/upload.ts";

const TYPING_EVERY_MS = 3000;
/** A typing indicator lasts this long after its last frame */
const TYPING_SHOWN_MS = 6000;
/** A Character sends one frame before its reply is written; the text ends it, and this bounds a reply that never comes */
const CHARACTER_TYPING_SHOWN_MS = 25_000;
const PRESENCE_POLL_MS = 60_000;
const MEDIA_KIND = { image: MediaKind.IMAGE, video: MediaKind.VIDEO, audio: MediaKind.AUDIO } as const;

type Outgoing = {
  text: string;
  media: Array<UploadedMedia & { durationMs?: number }>;
  local: ChatMedia[];
  contact?: AccountSummary;
  place?: ChatPlace;
  sound?: SoundView;
  replyTo?: ChatMsg;
};

/** /messages/:id: one chat, a DM or a group, as the signed-in account. */
export default function Chat() {
  const t = useT();
  const { id = "" } = useParams();
  const { me } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const info = useQuery(chatInfoQuery(id));
  const history = useQuery(chatHistoryQuery(id));
  const c = info.data;
  const group = c?.kind === "group";
  const priced = !!c?.price;
  const balance = useApi<PointsBalance>(["points"], "/me/points", priced);
  const peerId = c?.peer?.kind === "human" ? c.peer.id : null;
  const presence = useQuery({
    queryKey: ["chat", id, "presence"],
    queryFn: ({ signal }) => api<Presence | null>(`/chat/conversations/${id}/presence`, { signal }),
    enabled: !!peerId,
    initialData: c?.presence ?? undefined,
    refetchInterval: PRESENCE_POLL_MS,
  });
  // Only a DM with a Character has a "previously on" card.
  const previously = useApi<PreviouslyView>(["chat", id, "previously"], `/chat/conversations/${id}/previously`, c?.kind === "dm" && c.peer?.kind === "character");
  const [closed, setClosed] = useState(false);
  const [live, setLive] = useState<ChatMsg[]>([]);
  const [unsent, setUnsent] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  /** Reactions changed since the history was read: message id to (account id to emoji, "" taken back) */
  const [reacted, setReacted] = useState<Map<string, Map<string, string>>>(new Map());
  const [forwarding, setForwarding] = useState<string | null>(null);
  const [peerRead, setPeerRead] = useState(0);
  const [typing, setTyping] = useState<Map<string, number>>(new Map());
  const [error, setError] = useState<{ key: string; n?: number } | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [replying, setReplying] = useState<ChatMsg | null>(null);
  const lastTyping = useRef(0);
  const { refetch: refetchHistory } = history;
  const { refetch: refetchInfo } = info;

  const members = useMemo(() => new Map<string, AccountSummary>((c?.members ?? []).map((m) => [m.account.id, m.account])), [c]);

  useEffect(() => {
    if (!history.data || !me) return;
    const others = Object.entries(history.data.readUpTo).filter(([k]) => k !== me.id).map(([, v]) => v);
    setPeerRead((r) => Math.max(r, ...others));
  }, [history.data, me]);

  useEffect(
    () =>
      realtime.on((f) => {
        const b = f.body;
        if (b.case === "chatMessage" && b.value.conversationId === id) {
          const m = b.value;
          if (needsHistory(m)) void refetchHistory();
          if (m.content?.system) void refetchInfo();
          setLive((list) => {
            // The optimistic copy is keyed by clientId; a frame can arrive twice (ack and fan-out), so drop both keys.
            const own = list.find((x) => x.key === m.clientId || x.key === m.messageId);
            return [...list.filter((x) => x !== own), fromFrame(m, own)];
          });
          setTyping((tp) => (tp.has(m.senderId) ? new Map([...tp].filter(([k]) => k !== m.senderId)) : tp));
          realtime.send({ case: "markRead", value: { conversationId: id, upToSeq: m.seq } });
          inboxRead(id);
        }
        if (b.case === "readReceipt" && b.value.conversationId === id && b.value.readerId !== me?.id) setPeerRead((r) => Math.max(r, Number(b.value.upToSeq)));
        if (b.case === "typing" && b.value.conversationId === id) {
          const who = b.value.accountId;
          setTyping((tp) => new Map(tp).set(who, Date.now() + (members.get(who)?.kind === "character" ? CHARACTER_TYPING_SHOWN_MS : TYPING_SHOWN_MS)));
        }
        if (b.case === "reaction" && b.value.conversationId === id) {
          const r = b.value;
          setReacted((all) => new Map(all).set(r.messageId, new Map(all.get(r.messageId)).set(r.accountId, r.emoji)));
        }
        if (b.case === "messageUnsent" && b.value.conversationId === id) {
          const mid = b.value.messageId;
          setUnsent((s) => new Set(s).add(mid));
        }
        if (b.case === "conversationChanged" && b.value.conversationId === id) {
          void refetchInfo();
          void refetchHistory();
        }
        if (b.case === "hello") void refetchHistory();
      }),
    [id, me?.id, members, refetchHistory, refetchInfo],
  );

  // Typing indicators fade on their own.
  useEffect(() => {
    if (!typing.size) return;
    const timer = setTimeout(() => setTyping((tp) => new Map([...tp].filter(([, until]) => until > Date.now()))), 1000);
    return () => clearTimeout(timer);
  }, [typing]);

  // Opening the chat reads it.
  const messages = useMemo(
    () =>
      mergeMessages(history.data, live)
        .filter((m) => !hidden.has(m.key))
        .map((m) => (m.id && unsent.has(m.id) ? { ...m, unsent: true, media: [], post: null, text: "" } : m.id && reacted.has(m.id) ? { ...m, reactions: withReactions(m.reactions, reacted.get(m.id)) } : m)),
    [history.data, live, hidden, unsent, reacted],
  );
  const lastSeq = messages.reduce((n, m) => Math.max(n, m.seq), 0);
  useEffect(() => {
    if (!lastSeq || !history.data) return;
    realtime.send({ case: "markRead", value: { conversationId: id, upToSeq: BigInt(lastSeq) } });
    inboxRead(id);
  }, [lastSeq, id, history.data]);

  const typingNow = [...typing.keys()].filter((k) => k !== me?.id);

  const sendTyping = () => {
    const now = Date.now();
    if (now - lastTyping.current < TYPING_EVERY_MS) return;
    lastTyping.current = now;
    realtime.send({ case: "typing", value: { conversationId: id } });
  };

  /** @username of a member in the text mentions it; in a group whose Characters only answer when mentioned, that is how to address one. */
  const mentionsIn = (text: string) =>
    group ? (c?.members ?? []).filter((m) => m.account.username && new RegExp(`@${m.account.username}\\b`, "i").test(text)).map((m) => m.account.id) : [];

  /** What a message still on its way was, so a failed one can be sent again */
  const outgoing = useRef(new Map<string, Outgoing>());

  /** Sends with the reply being composed, if any (a resend keeps the one it had) */
  const compose = (out: Outgoing) => {
    const r = replying;
    setReplying(null);
    return send(r ? { ...out, replyTo: r } : out);
  };

  const send = async (out: Outgoing, clientId: string = crypto.randomUUID()) => {
    setError(null);
    outgoing.current.set(clientId, out);
    const r = out.replyTo;
    setLive((l) => [
      ...l.filter((m) => m.key !== clientId),
      {
        key: clientId,
        seq: 0,
        senderId: me?.id ?? "",
        text: out.text,
        media: out.local,
        contact: out.contact ? { id: out.contact.id, account: out.contact } : null,
        place: out.place ?? null,
        sound: out.sound ? { id: out.sound.id, view: out.sound } : null,
        replyTo: r?.id ? { id: r.id, senderId: r.senderId, text: replyText(r) } : null,
        createdAt: Date.now(),
        status: "sending",
      },
    ]);
    try {
      const f = await realtime.request({
        case: "sendMessage",
        value: {
          conversationId: id,
          clientId,
          content: {
            text: out.text,
            media: out.media.map((m) => ({ key: m.key, kind: MEDIA_KIND[m.kind], width: m.width, height: m.height, durationMs: m.durationMs ?? 0 })),
            maxPricePoints: c?.price?.price ?? 0,
            mentionIds: mentionsIn(out.text),
            replyToId: out.replyTo?.id ?? "",
            account: out.contact ? { accountId: out.contact.id } : undefined,
            place: out.place ? { label: out.place.label, placeId: out.place.placeId ?? "", lat: out.place.lat ?? 0, lng: out.place.lng ?? 0 } : undefined,
            sound: out.sound ? { soundId: out.sound.id } : undefined,
          },
        },
      });
      outgoing.current.delete(clientId);
      if (f.body.case === "messageAccepted") {
        const a = f.body.value;
        // The fan-out frame may have replaced the optimistic copy already; the charge only comes with the ack.
        setLive((l) => l.map((m) => (m.key === clientId || m.key === a.messageId ? { ...m, key: a.messageId, id: a.messageId, seq: Number(a.seq), status: undefined, charged: a.chargedPoints } : m)));
        if (a.chargedPoints) {
          void refetchInfo();
          void qc.invalidateQueries({ queryKey: ["points"] });
        }
        if (out.media.length || out.contact || out.sound) void refetchHistory();
        return;
      }
      setLive((l) => l.filter((m) => m.key !== clientId));
      if (f.body.case === "error" && f.body.value.code === ErrorCode.PAYMENT_REQUIRED) {
        // A price change since the quote, or too few points: show the new price and the balance.
        void refetchInfo();
        void qc.invalidateQueries({ queryKey: ["points"] });
        setError({ key: "error.payment_required" });
      } else if (f.body.case === "error" && f.body.value.code === ErrorCode.CHAT_LIMIT) {
        setError({ key: "chat.limitText", n: Number(f.body.value.message.split(":")[1] ?? 0) });
      } else setError({ key: "chat.sendFailed" });
    } catch {
      setLive((l) => l.map((m) => (m.key === clientId ? { ...m, status: "failed" } : m)));
    }
  };

  const sendFiles = async (files: File[]) => {
    setError(null);
    const images = files.filter((f) => f.type.startsWith("image/"));
    const videos = files.filter((f) => f.type.startsWith("video/"));
    try {
      if (images.length) {
        const ups = await Promise.all(images.map(async (file) => ({ file, meta: await probe(file) })));
        const media = await Promise.all(ups.map(({ file, meta }) => upload(file, meta)));
        await send({ text: "", media, local: ups.map(({ file, meta }) => ({ url: URL.createObjectURL(file), kind: "image", ...meta })) });
      }
      for (const file of videos) await sendVideo(file);
    } catch (e) {
      setError({ key: e instanceof ApiError ? e.messageKey : "error.upload_failed" });
    }
  };

  /** A video is sent once transcoded; until then it shows as processing. */
  const sendVideo = async (file: File) => {
    const clientId = crypto.randomUUID();
    const meta = await probe(file);
    const local: ChatMedia = { url: URL.createObjectURL(file), kind: "video", width: meta.width, height: meta.height };
    setLive((l) => [...l, { key: clientId, seq: 0, senderId: me?.id ?? "", text: "", media: [local], createdAt: Date.now(), status: "sending", processing: true }]);
    try {
      const media = await upload(file, meta);
      await transcoded(media);
      await send({ text: "", media: [media], local: [local] }, clientId);
    } catch (e) {
      setLive((l) => l.map((m) => (m.key === clientId ? { ...m, status: "failed", processing: false } : m)));
      throw e;
    }
  };

  const sendVoice = async (file: File, durationMs: number) => {
    setError(null);
    try {
      const media = await upload(file, { width: 0, height: 0, durationMs });
      await send({ text: "", media: [{ ...media, durationMs }], local: [{ url: URL.createObjectURL(file), kind: "audio", width: 0, height: 0, durationMs }] });
    } catch (e) {
      setError({ key: e instanceof ApiError ? e.messageKey : "error.upload_failed" });
    }
  };

  const actions = {
    unsendWindowMs: c?.unsendWindowMs ?? 0,
    onUnsend: (m: ChatMsg) =>
      void api(`/chat/conversations/${id}/messages/${m.id}?for=all`, { method: "DELETE" }).then(
        () => setUnsent((s) => new Set(s).add(m.id!)),
        (e) => setError({ key: e instanceof ApiError ? e.messageKey : "chat.sendFailed" }),
      ),
    onHide: (m: ChatMsg) => void api(`/chat/conversations/${id}/messages/${m.id}`, { method: "DELETE" }).then(() => setHidden((s) => new Set(s).add(m.key))),
    // Shown at once; the server's frame confirms it (or an error frame leaves the history's state on the next read).
    onReact: (m: ChatMsg, emoji: string) => {
      if (!m.id || !me) return;
      setReacted((all) => new Map(all).set(m.id!, new Map(all.get(m.id!)).set(me.id, emoji)));
      realtime.send({ case: "react", value: { conversationId: id, messageId: m.id, emoji } });
    },
    onForward: (m: ChatMsg) => m.id && setForwarding(m.id),
    onReply: (m: ChatMsg) => m.id && setReplying(m),
    onRetry: (m: ChatMsg) => {
      const out = outgoing.current.get(m.key);
      if (out) void send(out, m.key);
    },
  };

  const answerRequest = async (accept: boolean) => {
    if (accept) {
      await api(`/chat/conversations/${id}/accept`, { method: "POST" });
      void refetchInfo();
    } else {
      await api(`/chat/conversations/${id}`, { method: "DELETE" });
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      navigate("/messages", { replace: true });
    }
  };

  const characters = (c?.members ?? []).map((m) => m.account).filter((a) => a.kind === "character" && a.id !== me?.id);
  const paidMine = messages.some((m) => m.senderId === me?.id);
  const showGate = priced && !c!.price!.started && !paidMine && !gateOpen;

  const typingLine = typingNow.length
    ? group
      ? t("chat.typingNamed", { name: typingNow.map((k) => members.get(k)?.displayName ?? t("chat.someone")).join(", ") })
      : t("chat.typingNamed", { name: c?.peer?.displayName ?? t("chat.someone") })
    : null;
  const status = group
    ? t("chat.group.count", { n: c?.members.length ?? 0, characters: c?.members.filter((m) => m.account.kind === "character").length ?? 0 })
    : presence.data?.online
      ? t("chat.online")
      : presence.data?.lastSeenAt
        ? Date.now() - presence.data.lastSeenAt < 60_000
          ? t("chat.lastSeenNow")
          : t("chat.lastSeen", { time: relativeTime(presence.data.lastSeenAt) })
        : null;
  const peer = c?.peer;
  const notice =
    peer?.kind === "character" ? (
      <div className="chat__notice">
        <AiTag size={16} />
        {peer.creator ? (
          <CreatorLine handle={peer.creator.username} href={`/u/${peer.creator.username}`} template={t("chat.aiNotice", { name: peer.displayName })} />
        ) : (
          t("chat.aiNoticeBare", { name: peer.displayName })
        )}
      </div>
    ) : null;
  const empty = !group && !!peer && !!history.data && !messages.length && !live.length;
  const quota = error?.key === "chat.limitText";

  return (
    <div className="chat">
      <header className="chat__head">
        <span className="chat__head-back"><IconButton variant="plain" icon="back" label={t("common.back")} onClick={() => goBack(navigate, "/messages")} /></span>
        <span className="chat__head-gap" />
        <Link to={group ? `/messages/${id}/settings` : peer ? `/u/${peer.username}` : "#"} className="chat__head-who">
          {group && !c?.avatar ? <GroupAvatar members={c?.members.map((m) => m.account) ?? []} /> : <Avatar src={group ? c?.avatar : peer?.avatar} size={36} alt={group ? c?.name : peer?.displayName} />}
          <span className="chat__head-text">
            {group ? <b className="chat__group-name">{c?.name}</b> : peer ? <NameLine name={peer.displayName} verified={peer.verified} ai={peer.kind === "character"} /> : info.isPending ? (
              <span className="stack" style={{ gap: 8 }} aria-hidden><Skeleton width={120} height={12} /><Skeleton width={60} height={10} /></span>
            ) : null}
            {status ? <span className="chat__status">{status}</span> : null}
          </span>
        </Link>
        <IconButton variant="plain" icon="more" label={t("common.more")} aria-haspopup="menu" onClick={() => setMenuOpen(true)} />
      </header>
      {searching ? <InChatSearch conversationId={id} members={members} selfId={me?.id ?? ""} /> : null}
      {group && c?.announcement ? (
        <div className="chat__announcement" role="note">
          <b>{t("chat.group.announcement")}</b> <span dir="auto">{c.announcement}</span>
        </div>
      ) : null}
      {c?.removed ? (
        <div className="page-section" role="status">
          <span className="muted">{t("chat.removed")}</span>
        </div>
      ) : history.error || info.error ? (
        <ErrorView error={history.error ?? info.error} onRetry={() => void Promise.all([history.refetch(), info.refetch()])} />
      ) : showGate ? (
        <PaidGate peer={c!.peer} quote={c!.price!} balance={balance.data?.balance ?? 0} onStart={() => setGateOpen(true)} onBack={() => goBack(navigate, "/messages")} />
      ) : empty ? (
        <ChatIntro peer={peer} onStarter={(text) => void send({ text, media: [], local: [] })} />
      ) : (
        <div className="chat__scroll">
          {previously.data?.show && !closed ? <PreviouslyCard view={previously.data} peer={c?.peer} onClose={() => setClosed(true)} /> : null}
          <MessageList
            conversationId={id}
            messages={messages}
            selfId={me?.id ?? ""}
            peerRead={peerRead}
            loading={history.isPending || info.isPending}
            reportable
            group={group}
            members={members}
            actions={actions}
            intro={notice}
            typing={typingLine}
            links={history.data?.links}
          />
        </div>
      )}
      {c?.request ? (
        <div className="chat__request" role="region" aria-label={t("chat.request.title")}>
          <span>{t("chat.request.text", { name: group ? c.name : (c.peer?.displayName ?? "") })}</span>
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" onClick={() => void answerRequest(true)}>{t("chat.request.accept")}</Button>
            <Button size="sm" variant="secondary" onClick={() => void answerRequest(false)}>{t("chat.request.delete")}</Button>
          </div>
        </div>
      ) : null}
      {error && !quota ? (
        <div className="chat__alert" role="alert">
          <span style={{ color: "var(--unread)" }}>{t(error.key as "chat.sendFailed", { n: error.n ?? 0 })}</span>
        </div>
      ) : null}
      {forwarding ? <ForwardSheet conversationId={id} messageId={forwarding} onClose={() => setForwarding(null)} /> : null}
      {menuOpen ? (
        <Menu label={t("common.more")} onClose={() => setMenuOpen(false)}>
          <MenuRow onClick={() => { setSearching((x) => !x); setMenuOpen(false); }}>
            <span className="row"><Icon name="search" size={20} />{t("chat.search")}</span>
          </MenuRow>
          {group ? (
            <MenuRow onClick={() => navigate(`/messages/${id}/settings`)}>
              <span className="row"><Icon name="settings" size={20} />{t("chat.group.settings")}</span>
            </MenuRow>
          ) : peer ? (
            <MenuRow onClick={() => navigate(`/u/${peer.username}`)}>
              <span className="row"><Icon name="profile" size={20} />{t("chat.viewProfile")}</span>
            </MenuRow>
          ) : null}
        </Menu>
      ) : null}
      {quota ? (
        <div className="chat-quota" role="alert">
          <div>
            <div className="chat-quota__title">{t("chat.quota.title")}</div>
            <div className="chat-quota__text">{t("chat.quota.text", { n: error.n ?? 0 })}</div>
          </div>
          <Button onClick={() => navigate("/membership")}>{t("chat.quota.upgrade")}</Button>
        </div>
      ) : showGate || c?.removed || (!c && !info.isPending) ? null : (
        <div className="chat__compose">
          {c?.price ? <PaidBar quote={c.price} balance={balance.data?.balance ?? 0} /> : null}
          <div className="chat__foot">
            <ChatComposer
              disabled={!c}
              onText={(text) => void compose({ text, media: [], local: [] })}
              onFiles={(files) => void sendFiles(files)}
              onVoice={(file, ms) => void sendVoice(file, ms)}
              onContact={(a) => void compose({ text: "", media: [], local: [], contact: a })}
              onPlace={(label, p: PlaceRef | null) => void compose({ text: "", media: [], local: [], place: { label, placeId: p?.id ?? null, lat: p?.lat ?? null, lng: p?.lng ?? null } })}
              onSound={(sound) => void compose({ text: "", media: [], local: [], sound })}
              replying={replying ? { name: replying.senderId === me?.id ? t("chat.you") : (members.get(replying.senderId)?.displayName ?? t("chat.someone")), text: previewText(t, replyText(replying)) } : null}
              onCancelReply={() => setReplying(null)}
              onType={sendTyping}
              ask={characters.length ? { conversationId: id, characters } : undefined}
              tipTo={!group && peer ? peer : undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** A group without its own picture: two members' avatars, one over the other (board GroupChat) */
function GroupAvatar({ members }: { members: AccountSummary[] }) {
  return (
    <span className="chat__group-avatar" aria-hidden>
      <Avatar src={members[0]?.avatar} size={24} />
      <span><Avatar src={members[1]?.avatar} size={20} /></span>
    </span>
  );
}

/** An empty chat with someone: who they are, and with a Character openers from its topics (board ChatNew) */
function ChatIntro({ peer, onStarter }: { peer: AccountSummary; onStarter: (text: string) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const profile = useApi<ProfileView>(["profile", peer.username], `/accounts/u/${peer.username}`);
  const p = profile.data;
  const starters = (p?.character?.topics ?? []).slice(0, 3).map((topic) => t("chat.intro.starter", { topic }));
  return (
    <>
      <div className="chat-intro">
        <Avatar src={peer.avatar} size={92} alt={peer.displayName} />
        <div style={{ marginTop: 8 }}><NameLine name={peer.displayName} verified={peer.verified} ai={peer.kind === "character"} size="lg" /></div>
        <div className="chat-intro__handle">
          @{peer.username}{p ? ` · ${t("chat.intro.followers", { n: compactNumber(p.counts.followers) })}` : ""}
        </div>
        {p?.bio ? <p className="chat-intro__bio" dir="auto" style={{ margin: "4px 0 0" }}>{p.bio}</p> : null}
        {peer.creator ? <div className="chat-intro__creator"><CreatorLine handle={peer.creator.username} href={`/u/${peer.creator.username}`} /></div> : null}
        <div style={{ marginTop: 8 }}>
          <Button variant="secondary" size="sm" onClick={() => navigate(`/u/${peer.username}`)}>{t("chat.viewProfile")}</Button>
        </div>
      </div>
      {starters.length ? (
        <div className="chat-starters" role="group" aria-label={t("chat.intro.starters")}>
          {starters.map((s) => <Chip key={s} onClick={() => onStarter(s)}>{s}</Chip>)}
        </div>
      ) : null}
    </>
  );
}

/** What the composer and a sent reply quote of a message: its text, or what it holds */
function replyText(m: ChatMsg): string {
  if (m.text) return m.text.slice(0, 140);
  const kind = m.media?.[0]?.kind;
  return kind === "image" ? "[image]" : kind === "video" ? "[video]" : kind === "audio" ? "[voice]" : m.post ? "[post]" : m.contact ? "[contact]" : m.place ? "[location]" : m.sound ? "[music]" : "";
}

/** Search within this chat; a hit already on screen is scrolled to. */
function InChatSearch({ conversationId, members, selfId }: { conversationId: string; members: Map<string, AccountSummary>; selfId: string }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const hits = useApi<{ items: ChatSearchMessage[] }>(["chat", conversationId, "search", term], `/chat/conversations/${conversationId}/search?q=${encodeURIComponent(term)}`, !!term);
  return (
    <div className="stack" style={{ gap: 4, padding: "8px 16px", flex: "none" }}>
      <SearchField label={t("chat.search")} placeholder={t("chat.search")} value={q} onChange={setQ} />
      {term && hits.data ? (
        hits.data.items.length ? (
          <ul className="chat-search">
            {hits.data.items.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => document.getElementById(`msg-${h.id}`)?.scrollIntoView({ block: "center" })}>
                  <span className="muted">{h.senderId === selfId ? t("chat.you") : (members.get(h.senderId)?.displayName ?? t("chat.someone"))} · {clockTime(h.createdAt)}</span>
                  <span dir="auto">{h.text}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <span className="muted">{t("chat.searchEmpty")}</span>
        )
      ) : null}
    </div>
  );
}
