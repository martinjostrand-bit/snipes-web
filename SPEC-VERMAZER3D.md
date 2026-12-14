# Vermazer 3D – specification addendum

Dec 13, 2026 · @Martin

## Purpose

Vermazer 3D is a separate game, not a mode of Vermaze 82. It keeps the rules of Vermaze 82 (maze, Mazerats, nests, ricocheting shots, scoring) and shows them in first person through the eyes of the Vermazer.

- Own name, own splash screen, own URL and own release cycle.
- Same MIT license, copyright holder and credits as Vermaze 82: specification by Martin Strand, coding by Claude.
- Gameplay rules are inherited from the Vermaze 82 specification unless this addendum says otherwise.
- Two additions exist only in Vermazer 3D: the radar and X-ray walls.

## Splash screen

The game opens on its own splash screen, visually distinct from Vermaze 82 but clearly from the same family.

- Title: **Vermazer 3D**. Subtitle: _Mutant Sniper Maze Rats_.
- Background: a slow first-person drift through a dim maze corridor, rendered live by the game engine.
- Shown: start prompt ("Click to play" on desktop, "Tap to play" on mobile), a short controls summary, high score, credits line and a link to the source repository.
- Starting the game also requests pointer lock on desktop, since that needs a user click anyway.
- Pressing Esc during play pauses the game and returns to a pause overlay styled like the splash screen.

## Rendering and world

The game renders with Three.js (WebGL) on the same grid as Vermaze 82; each maze cell becomes a floor tile and each wall a solid block.

- Camera at eye height in the Vermazer's cell, with smooth movement between cells and free horizontal turning. No jumping and no vertical aim.
- Mazerats and nests are simple low-poly or billboard sprites with a retro look; shots are bright projectiles that ricochet as in Vermaze 82.
- The maze edges wrap as in Vermaze 82. The renderer draws neighbouring copies of the maze near the edge so the player can see across it without a visible seam.
- Audio is positional (Web Audio), so Mazerats approaching from behind or the side can be heard before they are seen.
- Target: 60 fps on a mid-range laptop and a recent phone.

## Controls

| Action                    | Desktop                 | Mobile                                              |
| ------------------------- | ----------------------- | --------------------------------------------------- |
| Move forward/back, strafe | W A S D or arrow keys   | Left virtual stick                                  |
| Turn                      | Mouse (pointer lock)    | Right virtual stick or drag on right half of screen |
| Fire                      | Left mouse button       | Fire button                                         |
| X-ray walls               | Hold right mouse button | X-ray button (hold)                                 |
| Pause                     | Esc                     | Pause button                                        |

Mouse sensitivity is adjustable in the pause overlay and remembered between sessions.

## Radar

A round radar in the top-right corner shows nests in red and groups of Mazerats in green, over an area about the size of one screen in Vermaze 82.

- **Range:** the radar covers the same number of maze cells as the visible playfield in Vermaze 82, centred on the Vermazer. It wraps across maze edges like the maze itself.
- **Orientation:** heading-up; the Vermazer is a fixed arrow in the centre pointing up, and the map turns around it.
- **Nests:** one red dot per nest.
- **Mazerat groups:** Mazerats within 2 cells of each other merge into one green dot whose size grows with the number of Mazerats in the group.
- **Close threats:** a lone Mazerat within 3 cells of the Vermazer gets its own small green dot, so it is never hidden in a group.
- **Walls:** not shown; the maze layout is found with X-ray walls.
- **Size:** about 20% of the screen height on desktop; on mobile it is placed so it does not overlap the touch controls.

## X-ray walls

Holding the right mouse button (the X-ray button on mobile) makes all walls semi-transparent for a limited time, so the player can see the maze layout and what lies behind the walls.

- **Sight only:** walls still block movement, Mazerats and shots, and ricochets work as normal.
- **Edges stay solid:** wall outlines are drawn as solid lines at all times, so the shape of the maze stays readable when the surfaces fade to about 25% opacity.
- **Enemies behind walls:** Mazerats and nests seen through walls glow faintly so they stand out.
- **Energy:** an X-ray meter next to the radar. Full meter = 5 seconds of X-ray. It drains only while X-ray is active and recharges in 15 seconds when not in use. X-ray cannot start below 10% energy.
- **Transition:** walls fade in and out over about 0.2 seconds, not instantly.
- **Mazerats are unaffected:** they cannot see through walls and do not react to X-ray.

## Code and repository

Vermazer 3D lives in the same repository as Vermaze 82 (the SnipesWeb project) as a separate game with its own page and URL, and reuses the Vermaze 82 game logic instead of rewriting it.

- Repository layout: `shared/` holds the rules (maze generation, Mazerat and nest behaviour, shots, scoring) with no rendering code; `vermaze82/` holds the 2D game; `vermazer3d/` holds the 3D game.
- Both games are published from the same repository and publishing setup, each at its own path (for example `/vermaze82/` and `/vermazer3d/`).
- First step: move the existing Vermaze 82 rules into `shared/` without changing how the 2D game behaves, and confirm it with the existing tests before any 3D work starts.
- Vermazer 3D adds only its own renderer, controls, radar, X-ray, splash screen and audio.
- Rule changes are made once in `shared/` and tested there; each game keeps its own tests for its own parts.
- Keep it simple: no engine framework beyond Three.js, and no build steps that Vermaze 82 does not already have.

## Open questions

- [ ] Radar orientation: keep heading-up, or use a fixed north-up radar?
- [ ] Radar walls: confirm that walls are left out of the radar.
- [ ] X-ray numbers: are 5 seconds of use and 15 seconds of recharge the right feel, or should they be tuned after playtesting?
- [ ] Should Mazerats be able to wound the Vermazer from behind without warning, or should a hit direction indicator flash on screen?
- [ ] Is mobile support required for the first release, or can it follow later?

Raised when the addendum was added to the repository (Dec 14), where it meets the Vermaze 82 specification:

- [ ] Movement and aim: Vermaze 82 moves the Vermazer in 8 directions, one cell per step, and its shots fly in the same 8 directions (Vermaze 82 spec 2.2, 2.5, 2.8). Free turning, strafing and firing along the heading do not fit those rules. Options: turning snaps to the 8 directions with a smooth camera turn; or the 3D game gets its own movement and aim rules, which would then no longer be shared.
- [ ] Units: does "cell" in this addendum (floor tiles, "within 2 cells", "within 3 cells") mean a character cell of Vermaze 82 spec 2.10, where walls are 1-cell lines between 15 × 11 rooms and a Mazerat is 4 × 2 cells, or a larger block? This sets the radar distances and how walls are modelled.
- [ ] The Vermazer's 4 × 4 cell footprint and the corridor sizes (Vermaze 82 spec 2.10): where is the camera inside the footprint, and how tall are walls and sprites?
- [ ] Mobile controls are a non-goal of Vermaze 82 version 1 (Vermaze 82 spec 8). Does that guardrail stay for Vermaze 82 while Vermazer 3D has them (see the question above)?
- [ ] Versions and releases: Vermaze 82 has one version in `package.json` and tags `vX.Y.Z` (Vermaze 82 spec 5.5). What are Vermazer 3D's version, tags and GitHub Release titles?
- [ ] Paths: today Vermaze 82 is served at the root of `https://snipes-web.martin-jo-strand.workers.dev`. If it moves to `/vermaze82/`, what does the root show, and do old links still work? Stored values stay, because the origin does not change.
- [ ] Which skill levels and options does Vermazer 3D offer: the full A1–Z9 letter and digit choice, the campaign, both?
- [ ] Repository name: Vermaze 82 spec 1.1 plans to rename the repository to `vermaze-82`. With two games in it, does that still fit?
