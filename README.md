# Snipes Web

Vermaze 82 is a single-player browser maze shooter inspired by Snipes, the 1982 text-mode maze shooter by SuperSet Software. Original code and graphics; only the gameplay is recreated, under its own name: you play the Vermazer and shoot the Mazerats and the nests that spawn them. See [SPEC.md](SPEC.md) for the full specification.

> Status: M0 (skeleton), M1 (maze and movement), M2 (shooting), M3 (nests and Mazerats), M4 (game flow), M5 (options and polish), M6 (new name, start screen, shots and sound), M7 (explosions, maze guide and campaign) and M8 (animations) are done; version 1.3.0 is ready for release. The game shows a random 256 × 240 maze of 15 × 11 corridors at 16 px per cell that scrolls smoothly with the Vermazer, a 4 × 4 Vermazer, two square eyes above ◄► that blink and frown now and then, that slides from cell to cell with the arrow keys (Space = faster) and fires with W A S D in 8 directions, diagonally with two keys held, but not while Space is held; its shots, snowflakes and circles in turn, fly to the first wall and disappear, unless they bounce (below). Nests, 3 to 10 by the skill digit, sit at random spots, change colour as they take hits, break on the 20th with an explosion and spawn Mazerats every 2 seconds up to the digit's maximum. Mazerats, green faces with an arrow pointing their way, roam the corridors, chase the Vermazer with some randomness and fire their arrows along their way when it lines up with the Vermazer, more often the nearer it is; their shots stop at walls, damage nests and kill other Mazerats, and one shot from the Vermazer kills a Mazerat. A Mazerat's shot or touch kills the Vermazer and costs a life; after 2 seconds it comes back in the middle of the block farthest from where it died that has no nest in it and no Mazerat, ghost or Mazerat shot in or next to it. The page opens on a start screen with the VERMAZE logo fading in, the Vermazer and two Mazerats; Space or Enter goes on to the title screen, where you type the skill level (a letter A–Z and a digit 1–9) and press Enter to start. The digit sets the lives; nests give 100 points and Mazerats and ghosts 10, and clearing every nest, Mazerat and ghost wins the game with a bonus for lives left and time taken. Losing the last life ends the game 2 seconds later. P or Esc pauses, and Q while paused quits to the start screen; on the won and game-over screens Enter or R plays again and Esc goes back to the start screen. The HUD shows the score, lives, skill level, nests and enemies left, and the best score per skill level is kept in the browser. Sounds made in the browser play for the Vermazer's shots, for the Mazerats' shots and kills in view and for every nest destroyed, and short beeps for a nest hit and a death; M mutes and unmutes on every screen but the start screen and the title, and mute is kept in the browser. Letter keys work in either case. The skill letter switches the original's four features on or off: ghosts left by Mazerats hit on their spear half, which chase closely and may burst next to the Vermazer (D–F, I–L, O, P, S–Z); the Vermazer's diagonal shots bouncing 1 to 8 times, after which they can kill the Vermazer (G–L, Q–Z); deadly walls that kill instead of letting the Vermazer slide (M–Z); and nests that resist Mazerat shots (W–Z). A to C have none of them, Z has all. At A to E a soft glowing line across the doorway of the next room where the way branches shows which way to turn for the nearest nest. Space on the title starts a campaign of 78 levels, A1, A5, A9, B1 … Z9, each a new game with its digit's lives that adds to the campaign score; the HUD shows the level, such as "A5 2/78". After each cleared level a level screen shows its statistics and the total, and Space or Enter goes on to the next level; a game over ends the campaign. Clearing Z9 shows a celebration screen with fireworks, the logo, the campaign's totals and "New best!" for a new best campaign score, and Space, Enter or Esc goes back to the start screen. The best campaign score is kept in the browser apart from the best scores per skill level. The Vermazer dissolves when it dies and builds up again when it comes back, a ghost that bursts swells and pops, deadly walls spark, and a Mazerat's shot is propelled by puffs of air.

**Live:** https://snipes-web.martin-jo-strand.workers.dev

## Requirements

- Node 24 (see `.nvmrc`)

## Run, check, test, build

```sh
npm ci            # install exact versions from the lockfile
npm run dev       # dev server with hot reload
npm run check     # type check, lint (warnings are errors), format check
npm test          # unit and simulation tests with coverage
npm run build     # production build to dist/
npm run test:e2e  # build, then Playwright tests in Chromium, Firefox and WebKit
```

Install the Playwright browsers once with `npx playwright install`.

To replay a known maze, open the page with `?seed=N`, a whole number from 0 to 4294967295 (for example `http://localhost:5173/?seed=42`); every game on that page uses it. Without it, or with any other value, each game gets a random seed. For tests, `?won=1` starts every game, each campaign level included, with no nests and no Mazerats, so it is won on its first tick. To check the sprites, `?preview=sprites` shows the Vermazer, a Mazerat, a ghost and the shots still, in every direction, instead of the game. To listen to the sounds, `?preview=sounds` plays the Vermazer's shot, a Mazerat's shot, a Mazerat killed and a nest explosion on the keys 1, 2, 3 and 4. To watch the effects, `?preview=effects` shows the Vermazer's dissolve and build-up and a ghost's burst, each begun again every 1.5 seconds, a wall line sparking, and a Mazerat's shot sliding across with its puffs.

`npm test` fails if line coverage of `src/core/` is below 90 %. ESLint forbids `Math.random` and `Date.now` in `src/core/`, so the game stays deterministic.

## CI and deploy

The site is an assets-only Cloudflare Worker (`wrangler.jsonc`), deployed by GitHub Actions only. Cloudflare's own Git integration is off.

- **Pull request to `main`:** `checks` runs audit, check, tests, build, e2e and a Wrangler dry run. CodeQL scans the code. `preview` uploads a preview version and comments its URL on the PR. `checks` and CodeQL must pass before merging.
- **Merge to `main`:** verified PRs merge automatically once `checks` and CodeQL are green. On `main`, `checks` runs again and `preview` uploads a staging preview, whose URL is in the run summary. Nothing is deployed.
- **Release tag `v*`** (pushed by `/release`, once per milestone): `checks` runs, then `deploy` waits for approval, deploys the tested `dist/` and smoke-tests the production URL.

To approve a production deploy: **Actions** → the waiting run → **Review deployments** → tick **production** → **Approve and deploy**. There is no admin bypass.

Secrets (**Settings → Secrets and variables → Actions**): `CLOUDFLARE_API_TOKEN` (_Workers Scripts:Edit_ and _Account Settings:Read_ only) and `CLOUDFLARE_ACCOUNT_ID`.

To roll back: `npx wrangler rollback`, or Cloudflare dashboard → Worker → **Deployments**.

## Layout

| Path          | Purpose                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| `src/core/`   | Pure game logic (from WP 04)                                                                          |
| `src/input/`  | Maps the keys held to an `InputState` (WP 06)                                                         |
| `src/render/` | Draws the view, the HUD and the screens, and plays the sounds (WP 07, 07b, 13, 14, 22, 23, 24, 26–30) |
| `src/main.ts` | Entry point; wires the layers, runs the loop and the screens                                          |
| `tests/unit/` | Unit tests                                                                                            |
| `tests/e2e/`  | Playwright tests                                                                                      |
| `.github/`    | Workflows and Dependabot                                                                              |
| `SPEC.md`     | Specification                                                                                         |

## License & credits

- © 2026 Martin Strand
- Specification by Martin Strand
- Code by Claude
- Released under the MIT License, see [LICENSE](LICENSE)
- Vermaze 82 is a tribute to Snipes (1982, SuperSet Software)
