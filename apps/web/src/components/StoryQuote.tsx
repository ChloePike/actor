import { useT } from "@app/i18n/react";
import { useState } from "react";

export interface StoryRef {
  storyId: string;
  authorId: string;
  previewUrl: string;
  nsfw: boolean;
}

/** Shown above a chat message that replies to a Story. The preview stops loading once the Story is gone. */
export function StoryQuote({ story, mine }: { story: StoryRef; mine: boolean }) {
  const t = useT();
  const [gone, setGone] = useState(!story.previewUrl);
  return (
    <span className="chat-story">
      <span className="muted">{t(mine ? "chat.storyReplySent" : "chat.storyReplyReceived")}</span>
      {gone ? (
        <span className="chat-story__gone muted">{t("chat.storyGone")}</span>
      ) : (
        <img className={`chat-story__img${story.nsfw ? " chat-story__img--nsfw" : ""}`} src={story.previewUrl} alt="" loading="lazy" onError={() => setGone(true)} />
      )}
    </span>
  );
}
