import { useT } from "@app/i18n/react";
import { Mascot, Wordmark } from "@app/ui";
import { Navigate } from "react-router";
import { SignInForm, safeNext } from "../components/SignIn.tsx";
import { LegalLinks } from "../components/Legal.tsx";
import { useSession } from "../lib/session.tsx";

/** Tile heights of the decorative wall behind the brand (board Login), per column. */
const WALL = [
  { offset: -30, tiles: [170, 230, 150, 220, 200] },
  { offset: -90, tiles: [220, 160, 240, 180, 200] },
  { offset: -10, tiles: [200, 180, 230, 160, 220] },
];

export default function Login() {
  const t = useT();
  const { ready, signedIn, me } = useSession();
  if (ready && signedIn) return <Navigate to={me?.status === "pending" ? "/signup" : safeNext()} replace />;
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
            <h1 className="lg__name" aria-label={t("login.brand")}><Mascot size={64} /><Wordmark /></h1>
            <div className="lg__tagline">{t("login.tagline")}</div>
          </div>
        </div>
        <div className="lg__form">
          <div className="lg__mark"><Mascot size={40} /></div>
          <SignInForm />
          <footer className="lg__legal"><LegalLinks /></footer>
        </div>
      </div>
    </div>
  );
}
