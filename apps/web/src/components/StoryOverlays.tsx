import { OVERLAY_COLORS, type StoryOverlay, type StoryOverlayInput, type StoryView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Icon, TextField } from "@app/ui";
import { useRef, useState } from "react";
import { Link } from "react-router";

type Placed = Pick<StoryOverlayInput, "x" | "y" | "scale" | "rotation">;

/** An overlay in the composer: a shared answer also keeps the question and the text to show until the server fills them in */
export type ComposerOverlay = Exclude<StoryOverlayInput, { type: "answer" }> | (Extract<StoryOverlayInput, { type: "answer" }> & { prompt: string; text: string });

/** What the API takes: the display copy of a shared answer is dropped */
export const overlayInput = (o: ComposerOverlay): StoryOverlayInput => {
  if (o.type !== "answer") return o;
  const { prompt: _prompt, text: _text, ...input } = o;
  return input;
};

/** x/y are the element's center as fractions of the frame, the same box in the composer and the viewer */
const place = (o: Placed): React.CSSProperties => ({
  left: `${o.x * 100}%`,
  top: `${o.y * 100}%`,
  transform: `translate(-50%, -50%) rotate(${o.rotation}deg) scale(${o.scale})`,
});

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** Static look of one element; the viewer wraps the interactive ones. */
function Face({ o }: { o: StoryOverlay | ComposerOverlay }) {
  switch (o.type) {
    case "text":
      return (
        <span className={`story-ov__text${o.background ? " story-ov__text--bg" : ""}`} style={{ color: o.background ? (o.color === "#ffffff" ? "#000" : "#fff") : o.color, background: o.background ? o.color : undefined }} dir="auto">
          {o.text}
        </span>
      );
    case "emoji":
      return <span className="story-ov__emoji">{o.emoji}</span>;
    case "mention":
      return <span className="story-ov__chip">@{o.username.replace(/^@/, "")}</span>;
    case "link":
      return (
        <span className="story-ov__chip">
          <Icon name="link" size={14} /> {o.label ?? host(o.url)}
        </span>
      );
    case "answer":
      return (
        <div className="story-ov__poll" role="group" aria-label={o.prompt}>
          <b dir="auto">{o.prompt}</b>
          <span className="story-ov__answer" dir="auto">{o.text}</span>
        </div>
      );
    case "post":
      // A shared post (board Share): the input form has no author yet, the stored one does
      return "username" in o ? (
        <span className="story-ov__post">
          <b dir="auto">{o.displayName}</b> <span className="muted">@{o.username}</span>
          {o.text ? <span className="story-ov__post-text" dir="auto">{o.text}</span> : null}
        </span>
      ) : null;
    case "poll":
    case "question":
      return null;
  }
}

function Poll({ o, result, onVote }: { o: Extract<StoryOverlay, { type: "poll" }> | Extract<StoryOverlayInput, { type: "poll" }>; result: StoryView["poll"]; onVote?: (i: number) => void }) {
  const t = useT();
  const counts = result?.counts ?? null;
  const total = counts?.reduce((a, b) => a + b, 0) ?? 0;
  return (
    <div className="story-ov__poll" role="group" aria-label={o.question}>
      <b dir="auto">{o.question}</b>
      {o.options.map((label, i) => {
        const pct = counts && total ? Math.round((counts[i]! / total) * 100) : 0;
        const inner = (
          <>
            {counts ? <span className="story-ov__bar" style={{ width: `${pct}%` }} aria-hidden /> : null}
            <span className="grow" dir="auto">{label}</span>
            {counts ? <span>{t("stories.poll.percent", { n: pct })}</span> : null}
          </>
        );
        // Without a vote to cast (composer, owner, already voted) the options are plain text, so drags and taps pass.
        return onVote && !counts ? (
          <button key={i} type="button" className="story-ov__option" onClick={() => onVote(i)}>{inner}</button>
        ) : (
          <span key={i} className={`story-ov__option${result?.voted === i ? " story-ov__option--mine" : ""}`}>{inner}</span>
        );
      })}
      {counts ? <small>{t("stories.poll.votes", { n: total })}</small> : null}
    </div>
  );
}

/**
 * Q&A sticker. A viewer who has not answered taps it to answer (onAnswer); everyone else sees the prompt, and the
 * viewer who answered sees that it was sent.
 */
function Question({ prompt, answered, onAnswer }: { prompt: string; answered?: boolean; onAnswer?: () => void }) {
  const t = useT();
  const field = answered ? t("stories.question.sent") : t("stories.question.placeholder");
  return (
    <div className="story-ov__poll" role="group" aria-label={prompt}>
      <b dir="auto">{prompt}</b>
      {onAnswer && !answered ? (
        <button type="button" className="story-ov__option story-ov__field" onClick={onAnswer}>{field}</button>
      ) : (
        <span className="story-ov__option story-ov__field">{field}</span>
      )}
    </div>
  );
}

/**
 * Overlays as the viewer sees them. Mentions, links and the poll take taps (and stop them from reaching the tap
 * layer that moves between Stories); text and emoji let taps through.
 */
export function StoryOverlays({ story, onVote, onAnswer }: { story: StoryView; onVote?: (option: number) => void; onAnswer?: () => void }) {
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  return (
    <div className="story-ov" aria-hidden={!story.overlays.length || undefined}>
      {story.overlays.map((o, i) => {
        const style = place(o);
        if (o.type === "mention") {
          return (
            <Link key={i} to={`/u/${o.username}`} className="story-ov__item story-ov__item--live" style={style} onPointerDown={stop} onPointerUp={stop}>
              <Face o={o} />
            </Link>
          );
        }
        if (o.type === "link") {
          return (
            <a key={i} href={o.url} target="_blank" rel="noopener noreferrer nofollow ugc" className="story-ov__item story-ov__item--live" style={style} onPointerDown={stop} onPointerUp={stop}>
              <Face o={o} />
            </a>
          );
        }
        if (o.type === "post") {
          return (
            <Link key={i} to={`/p/${o.postId}`} className="story-ov__item story-ov__item--live" style={style} onPointerDown={stop} onPointerUp={stop}>
              <Face o={o} />
            </Link>
          );
        }
        if (o.type === "poll") {
          return (
            <div key={i} className="story-ov__item story-ov__item--live" style={style} onPointerDown={stop} onPointerUp={stop}>
              <Poll o={o} result={story.poll} onVote={onVote} />
            </div>
          );
        }
        if (o.type === "question") {
          return (
            <div key={i} className="story-ov__item story-ov__item--live" style={style} onPointerDown={stop} onPointerUp={stop}>
              <Question prompt={o.prompt} answered={story.answered} onAnswer={onAnswer} />
            </div>
          );
        }
        return (
          <div key={i} className="story-ov__item" style={style}>
            <Face o={o} />
          </div>
        );
      })}
    </div>
  );
}

/** Text and emoji overlays shown in place without taking input (the image editor while it crops) */
export function OverlayFaces({ overlays }: { overlays: ComposerOverlay[] }) {
  return (
    <div className="story-ov">
      {overlays.map((o, i) => (
        <div key={i} className="story-ov__item" style={place(o)}>
          <Face o={o} />
        </div>
      ))}
    </div>
  );
}

/** Composer layer: drag an element to move it; the selected one shows a remove button. */
export function OverlayEditor({ overlays, onChange }: { overlays: ComposerOverlay[]; onChange: (next: ComposerOverlay[]) => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ i: number; dx: number; dy: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const r = box.current?.getBoundingClientRect();
    if (!d || !r) return;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    const x = clamp((e.clientX - r.left) / r.width - d.dx);
    const y = clamp((e.clientY - r.top) / r.height - d.dy);
    onChange(overlays.map((o, j) => (j === d.i ? { ...o, x, y } : o)));
  };

  return (
    <div ref={box} className="story-ov story-ov--edit" onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)} onClick={() => setSelected(null)}>
      {overlays.map((o, i) => (
        <div
          key={i}
          className="story-ov__item story-ov__item--live"
          style={{ ...place(o), outline: selected === i ? "2px dashed #fff" : undefined }}
          onPointerDown={(e) => {
            const r = box.current!.getBoundingClientRect();
            drag.current = { i, dx: (e.clientX - r.left) / r.width - o.x, dy: (e.clientY - r.top) / r.height - o.y };
            e.currentTarget.parentElement?.setPointerCapture(e.pointerId);
          }}
          onClick={(e) => {
            e.stopPropagation();
            setSelected(i);
          }}
        >
          {o.type === "poll" ? <Poll o={o} result={null} /> : o.type === "question" ? <Question prompt={o.prompt} /> : <Face o={o} />}
          {selected === i ? (
            <button
              type="button"
              className="story-ov__remove"
              aria-label={t("stories.overlay.remove")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSelected(null);
                onChange(overlays.filter((_, j) => j !== i));
              }}
            >
              <Icon name="close" size={14} />
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export type OverlayKind = Exclude<StoryOverlayInput["type"], "answer" | "post">;
const EMOJI = ["\u{1F60D}", "\u{1F602}", "\u{1F525}", "\u{2728}", "\u{1F389}", "\u{1F4AF}", "\u{1F44F}", "\u{1F64F}", "\u{1F496}", "\u{1F31F}", "\u{1F338}", "\u{2615}", "\u{1F3B5}", "\u{1F308}", "\u{1F440}", "\u{1F973}"];
const CENTER = { x: 0.5, y: 0.45, scale: 1, rotation: 0 };

/** Form for one new overlay; the element starts centered and is dragged into place afterwards. */
export function OverlayForm({ kind, onAdd }: { kind: OverlayKind; onAdd: (o: ComposerOverlay) => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [label, setLabel] = useState("");
  const [color, setColor] = useState<(typeof OVERLAY_COLORS)[number]>("#ffffff");
  const [background, setBackground] = useState(false);
  const [options, setOptions] = useState(["", ""]);

  if (kind === "emoji") {
    return (
      <div className="story-ov__emojis">
        {EMOJI.map((e) => (
          <button key={e} type="button" className="story-ov__emoji-btn" onClick={() => onAdd({ type: "emoji", emoji: e, ...CENTER })}>{e}</button>
        ))}
      </div>
    );
  }

  const url = /^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`;
  const valid =
    kind === "poll" ? !!text.trim() && options.filter((o) => o.trim()).length >= 2 : kind === "link" ? !!text.trim() && URL.canParse(url) : !!text.trim();
  const submit = () => {
    if (!valid) return;
    if (kind === "text") onAdd({ type: "text", text: text.trim(), color, background, ...CENTER });
    else if (kind === "mention") onAdd({ type: "mention", username: text.trim().replace(/^@/, ""), ...CENTER });
    else if (kind === "link") onAdd({ type: "link", url, label: label.trim() || undefined, ...CENTER });
    else if (kind === "poll") onAdd({ type: "poll", question: text.trim(), options: options.map((o) => o.trim()).filter(Boolean), ...CENTER, y: 0.6 });
    else if (kind === "question") onAdd({ type: "question", prompt: text.trim(), ...CENTER, y: 0.6 });
  };
  const max = { text: 200, mention: 30, link: 500, poll: 80, question: 80 }[kind];
  return (
    <form
      className="page-section stack"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <TextField label={t(`stories.overlay.${kind}Label`)} placeholder={t(`stories.overlay.${kind}Placeholder`)} value={text} multiline={kind === "text"} onChange={(v) => setText(v.slice(0, max))} />
      {kind === "text" ? (
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {OVERLAY_COLORS.map((c) => (
            <button key={c} type="button" className="story-ov__swatch" style={{ background: c }} aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} />
          ))}
          <Chip selected={background} onClick={() => setBackground(!background)}>{t("stories.overlay.background")}</Chip>
        </div>
      ) : null}
      {kind === "link" ? <TextField label={t("stories.overlay.linkText")} value={label} onChange={(v) => setLabel(v.slice(0, 40))} /> : null}
      {kind === "poll"
        ? options.map((o, i) => (
            <TextField key={i} label={t("stories.overlay.option", { n: i + 1 })} value={o} onChange={(v) => setOptions(options.map((x, j) => (j === i ? v.slice(0, 25) : x)))} />
          ))
        : null}
      {kind === "poll" && options.length < 4 ? (
        <Button variant="secondary" onClick={() => setOptions([...options, ""])}>{t("stories.overlay.addOption")}</Button>
      ) : null}
      <Button type="submit" disabled={!valid}>{t("stories.overlay.add")}</Button>
    </form>
  );
}
