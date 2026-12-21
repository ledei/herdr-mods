# Dev log

A personal, local-only log per Herdr mod, to find out why a mod froze or Herdr needed a restart.
Off by default. Nothing is written inside this repo.

## Switch on

```sh
mkdir -p ~/.config/herdr-app/data/devlog && touch ~/.config/herdr-app/data/devlog/on
```

Mods read the flag once when they load, so reload the mod (or restart Herdr) after switching.
Switch off: `rm ~/.config/herdr-app/data/devlog/on`, then reload. With the flag off a mod makes one
`readTextFile` and nothing else.

## Where the logs are

`~/.config/herdr-app/data/devlog/<mod>.log` (`swarm`, `prs`, `sessions-sidebar`, `ios-sim`, `browser`,
`handoff`, `panel-<id>`...). At about 900 KB a log moves to `<mod>.log.1`. `watcher.log` is the outside
watcher's (`devlog/watcher.mjs`): Herdr slow, hung or restarted, and mod errors.

## Read them

```sh
tail -f ~/.config/herdr-app/data/devlog/*.log
grep -h ' stall \| error:' ~/.config/herdr-app/data/devlog/*.log | sort
```

A line is `ISO-time mod event {json}`. Events:

- `init`: the mod loaded, with `{loaded: <time the module was loaded>}`. A new `loaded` value without a Herdr restart means a reload.
- `stall`: ticks of a 2 s timer arrived more than 3x late, so Herdr or the mod was frozen for `gapMs`.
  Compare the time with `watcher.log`.
- `error:<where>`: a caught error with its message and first stack lines.
- `dropped`: lines lost because more than 200 lines (or 64 KB) piled up between flushes, or a write failed.

Lines are buffered and written at most every 10 s, so the last seconds before a hard hang can be missing.

## For mod authors

```js
import { devlog } from "./devlog.js";
const log = devlog("my-mod");            // module scope is fine: no host call until the first log()
log("init", { build: BUILD });
log.error("refresh", err);               // in catch blocks
log.watchGaps(cx);                       // once, in init(): one cx.timer.every(2000)
async close() { await log.flush(true); }  // optional; plain flush() is rate limited to once per 10 s
```

Never throws. `devlog/devlog.js` is the source of truth; every mod folder keeps a copy
(`devlog/targets.json` lists them). After editing it run `node devlog/sync.mjs`;
`node --test devlog/devlog.test.mjs` fails when a copy differs.
