import type { SoundStoryView, SoundView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, IconButton, NameLine, Skeleton } from "@app/ui";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ShareToChatSheet } from "../components/ChatForward.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { ReportMenu } from "../components/Report.tsx";
import { soundCredit } from "../components/SoundCard.tsx";
import { Empty, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

/** /sounds/:id: a Story sound, its live Stories, "use this sound" (opens the Story composer with it) and sending it in chats */
export function SoundScreen() {
  const t = useT();
  const { id = "" } = useParams();
  const q = useApi<SoundView>(["sound", id], `/sounds/${encodeURIComponent(id)}`);
  return (
    <>
      <PageHeader back title={t("sounds.title")} />
      <QueryView query={q} skeleton={<SoundSkeleton />}>
        {(s) => (
          <>
            <SoundHead sound={s} />
            <div className="story-library">
              <PagedList<SoundStoryView>
                queryKey={["sound", id, "stories"]}
                path={`/sounds/${encodeURIComponent(id)}/stories`}
                skeleton={[0, 1, 2].map((i) => <span key={`s${i}`} className="story-library__skel"><Skeleton height={12} width="60%" /></span>)}
                empty={<div style={{ gridColumn: "1 / -1" }}><Empty icon="music" title="sounds.empty" /></div>}
              >
                {(story) => (
                  <Link key={story.id} to={`/stories/${story.author.username}?story=${story.id}`} className="story-library__item" aria-label={story.author.displayName}>
                    {story.thumb ? <img src={story.thumb} alt="" loading="lazy" /> : null}
                  </Link>
                )}
              </PagedList>
            </div>
          </>
        )}
      </QueryView>
    </>
  );
}

function SoundHead({ sound }: { sound: SoundView }) {
  const t = useT();
  const navigate = useNavigate();
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [sharing, setSharing] = useState(false);
  return (
    <div className="sound-head">
      <span className="sound-head__icon" style={sound.cover ? { background: `center / cover no-repeat url("${sound.cover}")` } : undefined}>
        <IconButton variant="plain" icon={playing ? "volume" : "play"} label={t(playing ? "sounds.pause" : "sounds.play")} onClick={() => (playing ? player.current?.pause() : void player.current?.play())} />
      </span>
      <audio ref={player} src={sound.url} preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
      <div className="grow stack" style={{ gap: 4, minWidth: 0 }}>
        <b dir="auto">{sound.title}</b>
        {sound.owner ? (
          <Link to={`/u/${sound.owner.username}`} className="row" style={{ gap: 6 }}>
            <Avatar src={sound.owner.avatar} size={20} alt="" />
            <NameLine name={sound.owner.displayName} verified={sound.owner.verified} ai={sound.owner.kind === "character"} />
          </Link>
        ) : (
          <span className="muted">{soundCredit(sound, t)}</span>
        )}
        <span className="muted">{t("sounds.uses", { n: sound.uses })}</span>
        <span className="row" style={{ gap: 8 }}>
          <Button size="sm" onClick={() => navigate("/compose/story", { state: { sound } })}>
            <Icon name="music" size={16} /> {t("sounds.use")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setSharing(true)}>
            <Icon name="send" size={16} /> {t("sounds.share")}
          </Button>
        </span>
        {sharing ? <ShareToChatSheet content={{ sound: { soundId: sound.id } }} onClose={() => setSharing(false)} /> : null}
      </div>
      <ReportMenu subject="sound" id={sound.id} />
    </div>
  );
}

function SoundSkeleton() {
  return (
    <div className="sound-head" aria-hidden>
      <span className="sound-head__icon" />
      <div className="grow stack" style={{ gap: 6 }}>
        <Skeleton width="50%" />
        <Skeleton width="30%" height={10} />
      </div>
    </div>
  );
}
