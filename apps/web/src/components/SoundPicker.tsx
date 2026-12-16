import type { SoundView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { IconButton, SearchField, Tabs } from "@app/ui";
import { useEffect, useRef, useState } from "react";
import { useDebounced } from "../lib/hooks.ts";
import { PagedList } from "./PagedList.tsx";
import { SoundCardBody } from "./SoundCard.tsx";
import { Empty, ListSkeleton } from "./States.tsx";

const TABS = ["official", "mine", "search"] as const;

/**
 * The music picker (chat attach sheet "Music", Story composer): official sounds first, then the account's own
 * uploads, then a title search. A row picks its sound; its play button previews it. `as`: a Character the viewer
 * acts as, whose uploads are "Mine".
 */
export function SoundPicker({ as, onPick }: { as?: string; onPick: (sound: SoundView) => void }) {
  const t = useT();
  const [tab, setTab] = useState(0);
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 300);
  const [playing, setPlaying] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => () => player.current?.pause(), []);

  const list = TABS[tab]!;
  const params = new URLSearchParams({ list, ...(list === "search" ? { q: query } : {}), ...(list === "mine" && as ? { as } : {}) });
  const preview = (s: SoundView) => {
    const a = player.current;
    if (!a) return;
    if (playing === s.id) return a.pause();
    a.src = s.url;
    setPlaying(s.id);
    void a.play().catch(() => setPlaying(null));
  };

  return (
    <div className="sound-picker">
      <Tabs items={[t("sounds.tab.official"), t("sounds.tab.mine"), t("sounds.tab.search")]} active={tab} onChange={(i) => (player.current?.pause(), setTab(i))} />
      {list === "search" ? (
        <div className="sound-picker__search">
          <SearchField placeholder={t("sounds.searchPlaceholder")} value={q} onChange={setQ} />
        </div>
      ) : null}
      <audio ref={player} preload="none" onPause={() => setPlaying(null)} onEnded={() => setPlaying(null)} />
      <div className="sound-picker__list">
        {list === "search" && !query ? (
          <Empty icon="search" title="sounds.searchEmpty" />
        ) : (
          <PagedList<SoundView>
            key={params.toString()}
            queryKey={["sounds", list, list === "search" ? query : (as ?? "")]}
            path={`/sounds?${params}`}
            skeleton={<ListSkeleton rows={4} avatar={40} />}
            empty={<Empty icon="music" title={list === "official" ? "sounds.officialEmpty" : list === "mine" ? "sounds.mineEmpty" : "sounds.searchNone"} />}
          >
            {(s) => (
              <div key={s.id} className="sound-picker__row">
                <button type="button" className="chat__card sound-picker__pick" onClick={() => (player.current?.pause(), onPick(s))}>
                  <SoundCardBody sound={s} />
                </button>
                <IconButton variant="plain" icon={playing === s.id ? "volume" : "play"} label={t(playing === s.id ? "sounds.pause" : "sounds.play")} onClick={() => preview(s)} />
              </div>
            )}
          </PagedList>
        )}
      </div>
    </div>
  );
}
