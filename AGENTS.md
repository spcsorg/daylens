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

## Every brief

Write this before anything big, and in the brief of every agent you start.

1. **Goal:** what someone will do with it, clear enough to picture. Say what it does for them and what they can change.
2. **How the best one does it:** open the real thing and describe it screen by screen.
3. **Why it works,** and where Daylens can beat it.
4. **Done when:** what a real person can do, and how it should feel. A different model tries to break it.

## When a feature is done, show it

- Before and after, side by side, with how each picture was made.
- At least 3 real moments of it being used in the app, with invented people: an ordinary day, a tricky one, someone new.
- Every word on those screens, listed, so it can be changed.
- What's still rough, what wasn't checked, and where to look first.

## Ship

- Before anyone gets a release, including beta testers, show me what changed, the proposed What's New text and pictures of the changes. Wait for my explicit yes before distributing it.
- Make each update worth the download. Mobile data costs money. Group small fixes with changes people will notice and explain them in plain words. Only a serious bug fix goes out on its own.
- This repository is public. Never commit real activity, names, file paths, dates, screenshots or keys.
- Ship straight to `main`. No pull requests.
- One review by a different model before each push. Every check must pass.
- Look for new pushes before you start. One owner per piece.
- Push only to `spcsorg`. No AI attribution.
- A full release needs every item in the release checklist in `docs/build-plan.md`.
