import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SetupFrame } from "@/app/setup/SetupFrame";
import { FirmStep } from "@/app/setup/firm/FirmStep";
import type { Setup } from "@/lib/data/setup";

vi.mock("next/navigation", () => ({ usePathname: () => "/setup/firm", useRouter: () => ({}) }));
vi.mock("@/app/setup/actions", () => ({}));

const chrome = process.env.CHROME_BIN || (process.env.GITHUB_ACTIONS && process.platform === "linux" ? "google-chrome" : "");

it.runIf(Boolean(chrome))("keeps the painting beside the form or above it regardless of setup CSS order", () => {
  const data = { name: "Lake & Linden", firm: "Lake", teams: [], seen: [] } as unknown as Setup;
  const form = renderToStaticMarkup(createElement(SetupFrame, null, createElement(FirmStep, { data })));
  const onboarding = "../app/renderer/src/screens/onboarding";
  const read = (path: string) => readFileSync(path, "utf8");
  const tokens = read("../app/renderer/src/styles/tokens.css") + read("../app/renderer/src/styles/enterprise.css");
  const paper = read(onboarding + "/daylight/daylight.css") + read(onboarding + "/daylight/paper.css");
  const setup = read("app/setup/setup.css").replace(/@import [^;]+;/, read(onboarding + "/welcome.css"));
  const dir = mkdtempSync(join(tmpdir(), "firm-layout-"));
  try {
    const file = join(dir, "layout.html");
    const legacy = `
      <main class="welcome setup" data-step="access"><div class="setup-left"></div></main>
      <main class="welcome setup" data-step="share"><div class="setup-left"></div></main>
      <main class="welcome setup" data-step="share"><div class="setup-end"></div></main>`;
    const frames = [paper + setup, setup + paper].flatMap((css) =>
      [1440, 1000, 390].map((width) => {
        const page = `<!doctype html><html data-edition="enterprise"><style>${tokens}*{box-sizing:border-box}body{margin:0}${css}</style>${form}${width === 1440 ? legacy : ""}`;
        return `<iframe width="${width}" height="900" srcdoc="${page.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>`;
      }),
    );
    writeFileSync(file, `<!doctype html>${frames.join("")}<script>
      onload = () => {
        const results = Array.from(frames, frame => {
          const rect = selector => frame.document.querySelector(selector).getBoundingClientRect();
          const pane = rect(".paper-pane");
          const canvas = rect(".daylight");
          const button = frame.getComputedStyle(frame.document.querySelector(".wl-actions .btn"));
          const title = frame.getComputedStyle(frame.document.querySelector(".wl-heading h1"));
          const layout = [Math.round(pane.width), pane.top > canvas.top, button.borderRadius, button.fontSize, button.fontWeight,
            title.fontSize, title.fontWeight, title.lineHeight, title.fontFamily.split(",")[0]];
          if (frame.innerWidth === 1440) {
            const end = frame.document.querySelector(".setup-end").parentElement;
            layout.push(rect('[data-step="access"] .setup-left').width, rect('[data-step="share"] .setup-left').width,
              frame.getComputedStyle(end).padding);
          }
          return layout;
        });
        document.body.textContent = JSON.stringify(results);
      };
    </script>`);
    const html = execFileSync(chrome, [
      "--headless", "--disable-gpu", "--disable-background-networking", "--disable-extensions",
      "--no-first-run", "--no-default-browser-check", "--dump-dom", "--user-data-dir=" + dir,
      pathToFileURL(file).href,
    ], { encoding: "utf8", timeout: 60_000 });
    const styles = ["16px", "13px", "500", "28px", "600", "34px", "Geist"];
    const expected = [
      [619, false, ...styles, 456, 456, "0px"],
      [510, false, ...styles],
      [390, true, ...styles],
    ];
    expect(html).toContain(JSON.stringify([...expected, ...expected]));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
