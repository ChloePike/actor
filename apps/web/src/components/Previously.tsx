import type { AccountSummary, PreviouslyView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, IconButton } from "@app/ui";

/**
 * "Previously on": a card at the top of a chat with a Character when the viewer comes back after a while (the server
 * decides, `PreviouslyView.show`): the newest night's recap and the dream the Character had since. The close button
 * puts it away for this visit.
 */
export function PreviouslyCard({ view, peer, onClose }: { view: PreviouslyView; peer: AccountSummary | null | undefined; onClose: () => void }) {
  const t = useT();
  const days = Math.floor(view.awayHours / 24);
  return (
    <section className="previously" aria-label={t("previously.welcome")}>
      <div className="previously__hello">
        <Avatar src={peer?.avatar} size={36} alt={peer?.displayName} />
        <div className="grow">
          <b>{t("previously.welcome")}</b>
          <p className="muted">{days >= 1 ? t("previously.awayDays", { n: days }) : t("previously.awayHours", { n: view.awayHours })}</p>
        </div>
        <IconButton icon="close" label={t("common.close")} variant="plain" onClick={onClose} />
      </div>
      {view.recap.length ? (
        <div className="previously__part">
          <span className="previously__head"><Icon name="refresh" size={14} />{t("previously.title")}</span>
          <ul className="previously__bullets">
            {view.recap.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      ) : null}
      {view.dream ? (
        <div className="previously__part">
          <span className="previously__head"><Icon name="sparkle" size={14} />{t("previously.dream", { name: peer?.displayName ?? "" })}</span>
          <p className="previously__dream">{t("previously.quoted", { text: view.dream })}</p>
        </div>
      ) : null}
    </section>
  );
}
