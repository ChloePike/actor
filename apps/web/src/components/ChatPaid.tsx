import type { AccountSummary, MessageQuote } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Points } from "@app/ui";
import { Link, useNavigate } from "react-router";

/**
 * Before the first paid message (spec: Paid messages > UI): both prices and the viewer's balance. With too few
 * points it shows the shortfall and leads to top-up instead.
 */
export function PaidGate({ peer, quote, balance, onStart, onBack }: { peer: AccountSummary | null; quote: MessageQuote; balance: number; onStart: () => void; onBack: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const short = quote.price - balance;
  const title = t("chat.paid.title", { name: peer?.displayName ?? "" });
  return (
    <div className="paid-gate" role="region" aria-label={title}>
      {peer ? <Avatar src={peer.avatar} size={56} alt={peer.displayName} /> : null}
      <b>{title}</b>
      <dl className="paid-gate__prices">
        <dt>{t("chat.paid.startPrice")}</dt>
        <dd><Points value={quote.startPrice} /></dd>
        <dt>{t("chat.paid.perMessage")}</dt>
        <dd><Points value={quote.perMessage} /></dd>
        <dt>{t("chat.paid.balance")}</dt>
        <dd><Points value={balance} /></dd>
      </dl>
      {short > 0 ? (
        <>
          <span role="alert">{t("chat.paid.short", { n: short })}</span>
          <Button onClick={() => navigate("/points")}>{t("chat.paid.topUp")}</Button>
          <Button variant="secondary" onClick={onBack}>{t("common.back")}</Button>
        </>
      ) : (
        <>
          <Button onClick={onStart}>{t("chat.paid.payStart", { n: quote.price })}</Button>
          <span className="muted">{t("chat.paid.terms")}</span>
        </>
      )}
    </div>
  );
}

/** Above the input once the chat is paid: the price of each message and the balance, or the shortfall. */
export function PaidBar({ quote, balance }: { quote: MessageQuote; balance: number }) {
  const t = useT();
  const short = quote.price - balance;
  return (
    <div className="paid-bar" role="status">
      <span className="row" style={{ gap: 4 }}>{t("chat.paid.perMessage")} <Points value={quote.price} size={14} /></span>
      <span className="row" style={{ gap: 4 }}>{t("chat.paid.balance")} <Points value={balance} size={14} /></span>
      {short > 0 ? (
        <span className="row" style={{ gap: 8 }}>
          <span style={{ color: "var(--unread)" }}>{t("chat.paid.short", { n: short })}</span>
          <Link to="/points">{t("chat.paid.topUp")}</Link>
        </span>
      ) : null}
    </div>
  );
}
