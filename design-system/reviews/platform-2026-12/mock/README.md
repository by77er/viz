# The mock-ups of the design review

Sketches of layout, drawn with the design system's own stylesheet and tokens and with the numbers of the app's development
mock. The pictures in `../design.md` are made from them. They are not product code: take the measures, not the markup.

1. Start the app's mock: `cd app && node --import tsx mock/server.ts --port 19401`. For the monitor and the wall, start a second one on
   port 19407 whose clock stands at 2026-12-24 03:51 UTC, when two of its monitors fire.
2. `node build.mjs [m1,m2,…]` in this directory writes the pages to `html/`. `MOCK` and `NIGHT_MOCK` name other addresses.
3. `node render.cjs mock` takes the pictures into `out/`.

`kit.mjs` draws the charts and the icons, `pages.mjs` the pages: 1 dashboard, 2 Explore, 3 sign-in, 4 bar and search, 5 monitor, 6 wall,
7 a panel of twelve pods.
