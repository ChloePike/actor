import { useT } from "@app/i18n/react";
import { Button } from "@app/ui";
import { CodeBoxes, StepScreen } from "../components/Onboard.tsx";
import { EmailInput, GoogleMark, useSignIn } from "../components/SignIn.tsx";
import { LegalLinks } from "../components/Legal.tsx";

/** Tile heights of the decorative wall behind the brand (board Login), per column. */
const WALL = [
  { offset: -30, tiles: [170, 230, 150, 220, 200] },
  { offset: -90, tiles: [220, 160, 240, 180, 200] },
  { offset: -10, tiles: [200, 180, 230, 160, 220] },
];

export default function Login() {
  const t = useT();
  const { stage, setStage, email, setEmail, emailOnly, setEmailOnly, code, wait, start, verify, google, canSend, send, onCode, err, captcha } = useSignIn();
  const errorLine = err ? <div role="alert" className="onb__error">{t(err.messageKey)}</div> : null;

  if (stage === "code") {
    return (
      <StepScreen onBack={() => setStage("start")} title={t("login.codeTitle")} text={t("login.codeSent", { email })}>
        <CodeBoxes label={t("login.codeLabel")} value={code} onChange={onCode} disabled={verify.isPending} />
        {errorLine}
        <div className="onb-resend">
          {wait > 0 ? t("login.resendIn", { n: wait }) : <button type="button" disabled={start.isPending} onClick={() => start.mutate()}>{t("login.resend")}</button>}
        </div>
        {captcha}
      </StepScreen>
    );
  }
  if (stage === "email") {
    return (
      <form onSubmit={send}>
        <StepScreen onBack={() => setStage("start")} title={t("login.emailTitle")} text={t("login.emailText")} footer={<Button type="submit" block disabled={!canSend}>{t("login.sendCode")}</Button>}>
          <div style={{ padding: "12px 16px 0" }}><EmailInput value={email} onChange={setEmail} autoFocus /></div>
          {errorLine}
          <div style={{ padding: "12px 16px" }}>{captcha}</div>
        </StepScreen>
      </form>
    );
  }
  return (
    <div className="lg">
      <div className="lg__row">
        <div className="lg__art">
          <div className="lg__tiles" aria-hidden="true">
            {WALL.map((c, i) => (
              <div key={i} className="lg__tilecol" style={{ marginTop: c.offset }}>
                {c.tiles.map((h, j) => <span key={j} className="lg__tile" style={{ height: h }} />)}
              </div>
            ))}
          </div>
          <div className="lg__brand">
            <span className="lg__logo" role="img" aria-label={t("login.logo")} />
            <h1 className="lg__name">{t("login.brand")}</h1>
            <div className="lg__tagline">{t("login.tagline")}</div>
          </div>
        </div>
        <div className="lg__form">
          <div className="lg__mobile">
            <button type="button" className="lg__btn lg__btn--primary" onClick={google}><GoogleMark />{t("login.google")}</button>
            <button type="button" className="lg__btn" onClick={() => setStage("email")}>{t("login.withEmail")}</button>
            <div className="lg__fine">{t("login.fine")}</div>
            <footer className="lg__legal"><LegalLinks /></footer>
          </div>
          <form className="lg__desktop" onSubmit={send}>
            <div className="lg__panel">
              <h2 className="lg__title">{t("login.heading")}</h2>
              <div className="lg__lead">{t("login.lead")}</div>
              {emailOnly ? null : (
                <>
                  <button type="button" className="lg__btn lg__btn--primary" onClick={google}><GoogleMark />{t("login.google")}</button>
                  <div className="lg__or">{t("login.or")}</div>
                </>
              )}
              <div>
                <EmailInput value={email} onChange={setEmail} onFocus={() => setEmailOnly(true)} />
                {captcha}
              </div>
              <button type="submit" className="lg__btn" disabled={!canSend}>{t("login.sendCode")}</button>
              {err ? <div role="alert" style={{ color: "var(--unread)", fontSize: 14, lineHeight: "20px" }}>{t(err.messageKey)}</div> : null}
              {emailOnly ? <button type="button" className="lg__btn" onClick={() => setEmailOnly(false)}>{t("login.allOptions")}</button> : null}
              <div className="lg__fine">{t("login.fine")}</div>
              <footer className="lg__legal"><LegalLinks /></footer>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
