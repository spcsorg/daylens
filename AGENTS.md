# Daylens

The app lives in `v2/`. Product decisions are in `docs/`.

## Build

- Fast and working come first. Stay inside the budgets in `docs/system-design.md`, and measure before and after any change a person can see.
- Build the smallest thing that works. Leave no dead code.
- A fix comes with a test that fails without it. Run `npm test`, `npm run typecheck` and `npm run app:typecheck` in `v2/`.
- Check screens in the running app with invented data from `v2/app/tools/seed.ts`.
- Build for macOS, Windows and Linux. Say what was tested on each.
- Where the docs are silent, do what established products do. Ask only when a step is irreversible or public.
- Never fail silently. If something a person clicks fails, tell them.
- Comment only what the code can't say, in one line.
- Daylens talks like a person: group by the work, never by clock hour, and lead with the answer. Examples are in `docs/experience.md`.
- Enterprise screens don't explain what the firm sees. Update Settings › Account, the privacy page and `/start` when what's sent changes.

## Ship

- Before anyone gets a release, including beta testers, show me what changed, the proposed What's New text and pictures of the changes. Wait for my explicit yes before distributing it.
- Make each update worth the download. Mobile data costs money. Group small fixes with changes people will notice and explain them in plain words. Only a serious bug fix goes out on its own.
- This repository is public. Never commit real activity, names, file paths, dates, screenshots or keys.
- Ship straight to `main`. No pull requests.
- One review by a different model before each push. Every check must pass.
- Look for new pushes before you start. One owner per piece.
- Push only to `spcsorg`. No AI attribution.
- A full release needs every item in the release checklist in `docs/build-plan.md`.
