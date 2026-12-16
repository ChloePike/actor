import type { AccountSummary, MessageQuote } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, NameLine, Points } from "@app/ui";
import { Link, useNavigate } from "react-router";

/** Splits a message around one placeholder so a component (the points mark) can sit in its place */
function around(text: string, name: string): [string, string] {
  const [before = "", after = ""] = text.split(`{${name}}`);
  return [before, after];
}

/**
 * Before the first paid message (boards ChatPaidGate, ChatPaidNoPoints): both prices and the viewer's balance. With
 * too few points it shows the shortfall and leads to top-up instead.
 */
export function PaidGate({ peer, quote, balance, onStart, onBack }: { peer: AccountSummary | null; quote: MessageQuote; balance: number; onStart: () => void; onBack: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const short = quote.price - balance;
  const [payBefore, payAfter] = around(t("chat.paid.payStart"), "n");
  const [shortBefore, shortAfter] = around(t("chat.paid.short"), "n");
  return (
    <div className="paid-gate" role="region" aria-label={t("chat.paid.title", { name: peer?.displayName ?? "" })}>
      {peer ? (
        <>
          <Avatar src={peer.avatar} size={92} alt={peer.displayName} />
          <div className="paid-gate__name"><NameLine name={peer.displayName} verified={peer.verified} ai={peer.kind === "character"} size="lg" /></div>
          <div className="paid-gate__lead">{t("chat.paid.title", { name: peer.displayName })}</div>
        </>
      ) : null}
      <dl className="paid-gate__prices">
        <div><dt>{t("chat.paid.startPrice")}</dt><dd><Points value={quote.startPrice} /></dd></div>
        <div><dt>{t("chat.paid.perMessage")}</dt><dd><Points value={quote.perMessage} /></dd></div>
        <div><dt>{t("chat.paid.balance")}</dt><dd data-plain=""><Points value={balance} /></dd></div>
      </dl>
      {short > 0 ? (
        <>
          <div className="paid-gate__actions">
            <Button onClick={() => navigate("/points")}>{t("chat.paid.topUpPoints")}</Button>
            <Button variant="secondary" onClick={onBack}>{t("common.back")}</Button>
          </div>
          <div className="paid-gate__note" role="alert">{shortBefore}<Points value={short} size={12} />{shortAfter}</div>
        </>
      ) : (
        <>
          <div className="paid-gate__actions">
            <Button onClick={onStart}>{payBefore}<Points value={quote.price} />{payAfter}</Button>
          </div>
          <div className="paid-gate__note">{t("chat.paid.terms")}</div>
        </>
      )}
    </div>
  );
}

/** Above the input once the chat is paid (board ChatPaid): the price of each message and the balance, or the shortfall. */
export function PaidBar({ quote, balance }: { quote: MessageQuote; balance: number }) {
  const t = useT();
  const short = quote.price - balance;
  return (
    <div className="paid-bar" role="status">
      {/* Until the first message is paid, the next one costs the start price */}
      <span>{t(quote.started ? "chat.paid.eachMessage" : "chat.paid.startPrice")} <Points value={quote.price} size={12} /></span>
      {short > 0 ? (
        <span>
          <span style={{ color: "var(--unread)" }}>{around(t("chat.paid.short"), "n")[0]}<Points value={short} size={12} />{around(t("chat.paid.short"), "n")[1]}</span>{" "}
          <Link to="/points">{t("chat.paid.topUp")}</Link>
        </span>
      ) : (
        <span>{t("chat.paid.balanceShort")} <Points value={balance} size={12} /></span>
      )}
    </div>
  );
}
