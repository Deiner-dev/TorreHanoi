# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

TorreHanoi is a 2D Tower of Hanoi browser game written in plain HTML/CSS/JavaScript. It has no dependencies, build step, linter or test suite. All text the player sees is in Spanish.

- Run locally: `netlify dev` (Netlify CLI). It serves the site and the function, using the site's Netlify env vars or a gitignored `.env` (copy `.env.example`). Opening `index.html` directly works for the game, but the ranking needs the function.
- Deploy: Netlify, with no build step (`netlify.toml`: publish `.`, functions in `netlify/functions`). The site needs the `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` environment variables.
- Syntax check: `node --check script/script.js && node --check netlify/functions/puntajes.mjs`

The repo path contains spaces (`C:\Git\Torre de Hanoi\TorreHanoi`), so quote paths in shell commands.

## Architecture

- `index.html` holds the static markup: controls (disk count 3–8, reset), stats (moves, minimum, timer), three `.tower` elements (`data-index` 0–2) and the win modal.
- `script/script.js` holds all game logic. The single `state` object is the source of truth: `state.towers` is three arrays of disk sizes from bottom to top, where `n` is the largest disk. `render()` rebuilds every disk's DOM from `state` after each change, so never edit disk elements directly.
- Every move goes through `tryMove(from, to)`. It enforces the rule that a larger disk can't go on a smaller one, counts the move, starts the timer on the first move and checks for a win (all disks on `GOAL_TOWER = 2`, the right-hand tower).
- Input: pointer events on the board. A drag of 6px or more moves the top disk to the tower nearest the pointer's x position. A shorter press counts as a tap: select a tower, then tap the destination. Keys 1/2/3 and Enter/Space do the same, through `activateTower`.
- The win message shows different text when `moves === 2^n − 1` (perfect) and when it isn't (congratulates the player and encourages them to reach the minimum).
- Scores and ranking live in Turso, in the `puntajes` table (`nombre_usuario`, `discos`, `minutos` REAL, `movimientos`, `fecha_registro`). All score access goes through the `Scores` module in `script.js` (`Scores.ranking(discos)`, `Scores.save({...})`), which only calls `/api/puntajes`, the Netlify Function `netlify/functions/puntajes.mjs`. The function validates input (including `movimientos >= 2^n − 1`) and queries Turso's HTTP pipeline API (`/v2/pipeline`) with `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` from the environment, so neither ever appears in client code. It returns `{ranking: [{id, nombre, movimientos, ms, fecha}]}` and `{id, posicion}`. Time is exchanged in ms and stored as minutes (`ms / 60000`).
- Ranking order: `movimientos ASC, minutos ASC, id ASC`. The ranking shows the current disk count and reloads when it changes. After a win, `lastResult` is saved automatically if the player entered a name; otherwise the modal asks for one.
- Disk colors come from the `COLORS` array (indexed by size − 1). Disk height is calculated from the tower's height on each render, and the page re-renders on resize.
