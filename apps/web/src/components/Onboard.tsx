import { useT } from "@app/i18n/react";
import { Button, IconButton, Sheet } from "@app/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSession } from "../lib/session.tsx";
import "./onboard.css";

export const ONBOARD_STEPS = 4;

/** Full-height sign-in / sign-up step (boards Signup, Birthday, PickUsername, PickInterests, PickFollows). */
export function StepScreen({ step, onBack, title, text, children, footer }: { step?: number; onBack?: () => void; title: ReactNode; text?: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  const t = useT();
  return (
    <div className="onb">
      <main className="onb__col">
        <div className="onb__bar">{onBack ? <IconButton variant="plain" icon="back" label={t("common.back")} onClick={onBack} /> : null}</div>
        {step ? (
          <div className="onb__progress" role="progressbar" aria-valuemin={1} aria-valuemax={ONBOARD_STEPS} aria-valuenow={step}>
            {Array.from({ length: ONBOARD_STEPS }, (_, i) => <span key={i} className={i < step ? "on" : undefined} />)}
          </div>
        ) : null}
        <div className="onb__head">
          <h1 className="onb__title">{title}</h1>
          {text ? <div className="onb__text">{text}</div> : null}
        </div>
        <div className="onb__body">{children}</div>
        {footer ? <div className="onb__foot">{footer}</div> : null}
      </main>
    </div>
  );
}

/** Six code boxes over one real input, so paste, autofill and the numeric keyboard work. */
export function CodeBoxes({ value, onChange, label, disabled }: { value: string; onChange: (v: string) => void; label: string; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const active = Math.min(value.length, 5);
  return (
    <div className="onb-code" role="group" aria-label={label} onClick={() => ref.current?.focus()}>
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className={i === active ? "onb-code__box onb-code__box--on" : "onb-code__box"} aria-hidden="true">{value[i] ?? ""}</span>
      ))}
      <input
        ref={ref}
        className="onb-code__input"
        aria-label={label}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      />
    </div>
  );
}

const ROW = 44;

/** One scroll-snapped column of the birthday wheel; the row in the middle band is the value. */
function WheelColumn({ items, index, onIndex, align, label }: { items: string[]; index: number; onIndex: (i: number) => void; align: "start" | "center" | "end"; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const settle = useRef<number | undefined>(undefined);
  useEffect(() => {
    const el = ref.current;
    if (el && Math.round(el.scrollTop / ROW) !== index) el.scrollTop = index * ROW;
  }, [index]);
  const onScroll = () => {
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      const i = Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / ROW)));
      if (i !== index) onIndex(i);
    }, 80);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    onIndex(Math.max(0, Math.min(items.length - 1, index + d)));
  };
  return (
    <div
      ref={ref}
      className="onb-wheel__col"
      style={{ textAlign: align }}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuetext={items[index]}
      aria-valuenow={index}
      onScroll={onScroll}
      onKeyDown={onKey}
    >
      {items.map((s, i) => {
        const d = Math.abs(i - index);
        return (
          <span key={s} className={d === 0 ? "on" : d === 1 ? "near" : undefined} onClick={() => onIndex(i)}>{s}</span>
        );
      })}
    </div>
  );
}

/** Birthday wheel (board Birthday): year, month and day columns. Value is YYYY-MM-DD. */
export function DateWheel({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 101 }, (_, i) => thisYear - 100 + i);
  const days = new Date(y, m, 0).getDate();
  const set = (ny: number, nm: number, nd: number) => {
    const max = new Date(ny, nm, 0).getDate();
    onChange(`${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(nd, max)).padStart(2, "0")}`);
  };
  return (
    <div className="onb-wheel" role="group" aria-label={t("signup.birthday")}>
      <span className="onb-wheel__band" aria-hidden="true" />
      <div className="onb-wheel__cols">
        <WheelColumn label={t("signup.wheel.yearLabel")} align="start" items={years.map((n) => t("signup.wheel.year", { n }))} index={years.indexOf(y)} onIndex={(i) => set(years[i]!, m, d)} />
        <WheelColumn label={t("signup.wheel.monthLabel")} align="center" items={Array.from({ length: 12 }, (_, i) => t("signup.wheel.month", { n: i + 1 }))} index={m - 1} onIndex={(i) => set(y, i + 1, d)} />
        <WheelColumn label={t("signup.wheel.dayLabel")} align="end" items={Array.from({ length: days }, (_, i) => t("signup.wheel.day", { n: i + 1 }))} index={d - 1} onIndex={(i) => set(y, m, i + 1)} />
      </div>
    </div>
  );
}

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
}

const INSTALL_DISMISSED = "install_dismissed";
const INSTALL_SNOOZE_MS = 90 * 24 * 3600_000;

/**
 * Board InstallPwa: offers "add to Home Screen" where the browser allows it (Chromium's beforeinstallprompt), to
 * signed-in people on a phone, and not again for 90 days after "Not now".
 */
export function InstallPrompt() {
  const t = useT();
  const { signedIn } = useSession();
  const [event, setEvent] = useState<InstallEvent | null>(null);
  useEffect(() => {
    if (!signedIn || !window.matchMedia("(max-width: 699px)").matches) return;
    if (Date.now() - Number(localStorage.getItem(INSTALL_DISMISSED)) < INSTALL_SNOOZE_MS) return;
    const on = (e: Event) => {
      e.preventDefault();
      setEvent(e as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", on);
    return () => window.removeEventListener("beforeinstallprompt", on);
  }, [signedIn]);
  if (!event) return null;
  const later = () => {
    localStorage.setItem(INSTALL_DISMISSED, String(Date.now()));
    setEvent(null);
  };
  return (
    <Sheet title={t("install.title")} onClose={later}>
      <div className="onb-install">
        <p>{t("install.text")}</p>
        <Button block onClick={() => void event.prompt().finally(() => setEvent(null))}>{t("install.add")}</Button>
        <Button block variant="secondary" onClick={later}>{t("install.later")}</Button>
      </div>
    </Sheet>
  );
}
