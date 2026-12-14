# Changelog

Each release covers one milestone (spec 5.5 and 9). Versions follow semantic versioning.

## 1.3.0 – 2026-12-14 – M8 Animations

- The Vermazer dissolves when it dies, its 8 × 8 squares shrinking and fading away one by one, and builds up again the same way when it comes back.
- A ghost that bursts is drawn bursting: it swells, then pops into a ring and ten green drops.
- Deadly walls (M–Z) spark: short electric sparks flicker on the walls in view, also while the game is paused.
- A Mazerat's shot is propelled by small puffs of air: every 40 ms it leaves a puff behind its tail that grows and fades away where it was left.
- The maze guide (A–E) now shows only its doorway line, brighter than before, and no longer makes the side walls glow.
- Open the page with `?preview=effects` to watch the dissolve, the build-up, a burst, the sparks and a Mazerat's shot with its puffs.

## 1.2.0 – 2026-12-13 – M7 Explosions, maze guide and campaign

- A destroyed nest now explodes: a ring, eight shards that cycle back through the nest's colours and a flash, for 600 ms, also under the won and game-over panels. A new explosion sound plays for every nest destroyed, wherever it is, in place of the nest-destroyed beep. `?preview=sounds` plays it on key 4.
- A maze guide at letters A to E: a soft glow on the walls of the next room where the way branches shows which way to turn for the nearest nest.
- A campaign of 78 levels, A1, A5, A9, B1 … Z9, started with Space on the title. Each level is a new game with its digit's lives that adds to the campaign score, and the HUD shows the level, such as "A5 2/78". After each cleared level a level screen shows its statistics and the total; a game over ends the campaign. The best campaign score is kept in the browser apart from the best scores per skill level.
- Clearing Z9 completes the campaign with a celebration screen: fireworks of nest explosions, the VERMAZE logo, the campaign's totals and "New best!" for a new best campaign score.
- Q while paused quits to the start screen.

## 1.1.0 – 2026-12-07 – M6 New name, start screen, shots and sound

- The game is now called Vermaze 82: you play the Vermazer and shoot the Mazerats and the nests that spawn them. The page title, the title screen and the HUD use the new names. The best scores, skill level and mute stored by 1.0 are not carried over.
- The page opens on an animated start screen: the VERMAZE logo, made of Mazerat heads and arrows, fades in cell by cell, with the Vermazer glancing at two Mazerats under it and the version shown. Space or Enter goes on to the title, and Esc on the won and game-over screens comes back to it.
- New shots: the Vermazer's shots alternate between a light blue snowflake and a yellow circle, and a Mazerat's shot is its arrow, pointing the way it flies. `?preview=sprites` shows them too.
- New sounds, made in the browser with no audio files: a zap for the Vermazer's shot, a buzz for each Mazerat's shot and a crunch for each Mazerat or ghost killed, each with a slightly random pitch. Mazerats' shots and kills are heard only when they are in view, and at most 4 and 6 of them at once. The beeps for a death, a nest destroyed and a nest hit stay. Open the page with `?preview=sounds` and press 1, 2 or 3 to hear the new sounds.
- Released under the MIT License, with a "License & credits" section in the README.

## 1.0.0 – 2026-12-02 – M5 Options and polish

- The skill letter now switches the original's four features on or off: A to C have none, Z has all of them.
- Ghosts (D–F, I–L, O, P, S–Z): a snipe hit on its spear half leaves a ghost on its face half. Ghosts are fast, chase the player closely and do not shoot, but one may burst next to the player and kill it. One shot kills a ghost for 10 points. The HUD now shows the enemies left, snipes and ghosts together.
- Bouncing shots (G–L, Q–Z): the player's diagonal shots bounce off walls 1 to 8 times before they stop. A bounced shot can kill the player.
- Deadly walls (M–Z): walking into a wall, or diagonally through a corner gap, kills the player instead of sliding along it.
- Hives resist snipe shots (W–Z): a snipe's shot stops at a hive without damaging it.
- A shot that covers several enemies hits only the first of them.
- Diagonal shots, the player's and the snipes', now step as in the original: each step is a sideways and an up-or-down step tested in turn, so a shot stops at a wall end that blocks the step it tests first, and a bounce reverses only the blocked direction.
- Shots now fly at the original's speed, 36 cells a second instead of 60: 3 steps every 5 ticks, drawn sliding smoothly between steps. A bounce keeps the same rhythm.
- Snipes now aim as in the original: besides firing along their way, a snipe also fires straight sideways, up or down at a player nearly in line when it heads that way.
- A snipe or ghost boxed in on all sides now ends facing the direction it started trying from, and a snipe waits longer only after a diagonal step that kept its course.
- New sprites modelled on the original's characters, in flat colours: the player is redrawn as two square eyes above ◄►, whose pupils follow its last shot, that blink now and then and show angry eyebrows at random and on every shot; a snipe is a green face in a box with an arrow pointing its way, that blinks and opens its mouth when it fires; a ghost is the snipe's face without the arrow. Open the page with `?preview=sprites` to see them all, still.

## 0.5.0 – 2026-11-24 – M4 Game flow

- The page opens on a title screen with the name, the version, the skill level and the best score for it. Type a letter A–Z and a digit 1–9 to change the skill level, and press Enter to start. The skill level last started is remembered.
- The skill digit sets the lives. A hive destroyed gives 100 points and a snipe killed 10, when the player's shot hits it. Clearing every hive and snipe wins the game, with a bonus for the lives left and the time taken. Losing the last life ends the game 2 seconds later.
- P or Esc pauses and resumes. The won and game-over screens show the score, the best score for the skill level and "New best!" for a new one; Enter or R plays again and Esc goes back to the title. The best score per skill level is kept in the browser.
- The HUD shows the score, lives, skill level, and the hives and snipes left.
- Short beeps, made in the browser with no audio files, for a shot, a hit, a hive destroyed and a death. M mutes and unmutes while playing, paused and on the won and game-over screens; on the title M is a letter. Mute is remembered in the browser.
- Letter keys work in either case, and the screen, skill-level, pause and mute keys ignore a held key's auto-repeat.
- Sharper look at 16 px per cell (1280 × 720 at × 1): smooth sprites, a bird-head player whose eyes follow its last shot and blink, and the player, snipes and shots slide smoothly from cell to cell.

## 0.4.0 – 2026-11-21 – M3 Hives and snipes

- Hives, 3 to 10 by the skill digit, sit at random spots in the maze. Each spawns a snipe every 2 seconds while there are fewer enemies on the map than the digit allows, changes colour as it takes hits and breaks on the 20th.
- Snipes roam the corridors, chase the player with some randomness and fire along their way when it lines up with the player, more often the nearer it is and the more accurate the skill letter makes them. Walls and hives block them. Their shots stop at walls, damage hives and kill other snipes. One shot from the player kills a snipe.
- A snipe's shot or a snipe touching the player kills it and costs a life. After 2 seconds the player comes back in the middle of the block farthest from where it died that has no hive in it and no snipe or snipe shot in or next to it. Out of play it is not shown, cannot be hurt and does not fire.
- Every game starts at skill level A1 with 5 lives until the title screen and the lives table come in M4.

## 0.3.0 – 2026-11-16 – M2 Shooting

- W A S D fire in 8 directions, diagonally with two keys held, independent of movement; opposite keys cancel each other. Holding a fire key fires every 13 ticks (about 4.6 shots a second); tapping cannot fire faster, and nothing is fired while Space is held. The player's guns point in the last firing direction.
- A shot is 2 × 2 cells and appears just outside the player in the firing direction. It flies in a straight line at 60 cells a second, twice as fast as the player with Space, until the first wall, and wraps at the maze edges. A diagonal shot stops at a corner gap. Walls are unharmed.
- Game logic now runs at 60 ticks per second, in step with a 60 Hz screen. The player steps every 3 ticks (20 cells a second), or every 2 while Space is held (30 cells a second).

## 0.2.0 – 2026-11-16 – M1 Maze and movement

- A random maze for every game, made from a seed: 256 × 240 cells in 16 × 20 blocks, with 15 × 11 corridors and walls 1 cell thick, wrapping at all four edges. Every place the player fits can be reached.
- A 4 × 4 player that moves one cell at a time in 8 directions with the arrow keys, faster while Space is held. A diagonal into a wall slides along it, corner gaps block diagonal moves, and opposite keys cancel each other.
- A view of 80 × 44 cells that scrolls to keep the player centred, drawn at a whole-number scale, with double-line walls and a top line showing the title and version.
- Game logic at a fixed 30 ticks per second, separate from drawing.

## 0.1.0 – M0 Skeleton

Not released on its own; included in 0.2.0.

- Build, checks, tests, CI with CodeQL, pull request previews and a gated production deploy on Cloudflare Workers.
- A blank page with the title and version number.
