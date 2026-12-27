import { asset, route } from "../../_v2/base";
import { COPY } from "./content";
import { GITHUB_URL, MAC_URL, WINDOWS_URL } from "./site";

export function Nav({ sticky }: { sticky?: boolean }) {
  return (
    <header className={sticky ? "lx-nav" : "lx-nav is-static"}>
      <a className="lx-logo" href={route("/")} aria-label="Daylens home">
        <img src={asset("/icons/daylens.svg")} alt="" width={28} height={28} />
        <span>Daylens</span>
      </a>
      <a className="lx-nav-join" href={`${route("/")}#join`}>
        {COPY.join}
      </a>
    </header>
  );
}

/** Someone on a Mac sees Mac first: the layout marks the page before it is drawn, and launch.css reorders. */
export function Downloads() {
  return (
    <div className="lx-downloads">
      <a className="lx-download" href={WINDOWS_URL}>
        {COPY.windows}
      </a>
      <a className="lx-download is-mac" href={MAC_URL}>
        {COPY.mac}
      </a>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="lx-footer">
      <span>{COPY.copyright}</span>
      <nav aria-label="Footer">
        <a href={route("/privacy")}>Privacy</a>
        <a href={route("/devlog")}>Devlog</a>
        <a href={route("/press")}>Press</a>
        <a href={GITHUB_URL}>GitHub</a>
      </nav>
    </footer>
  );
}
