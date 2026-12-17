# Pinfield

![Pinfield](docs/logo.svg)

A white board for posts you saved. Drag the cards, pan and zoom the canvas, arrange them, sort them by media, or stack them by theme. Each visitor’s layout stays in their browser.

![Pinfield](docs/preview.png)

Light mode uses the Pinfield palette: Nuit `#09183D` for text, Outremer `#173BF2` for accents, and Azur `#75A6FA`, Ciel `#B9DBFF`, and Givre `#EEF6FF` for quiet fills. The wordmark, headings, and interface labels use [Space Grotesk](src/fonts/OFL.txt) (SIL Open Font License). Post text stays in the system font at 15px. Dark mode keeps the neutral black board, cards, and text. In that theme the logo is Givre `#EEF6FF`. Set `"mark": "text"` in `pinfield.config.json` to show the text label instead of the logo.

The published site only contains the posts that are on the board. Tokens and cookies stay out of the repository.

## Supabase backend (this fork)

This fork reads from Supabase instead of static JSON. See `supabase/`:

- `migrations/001_inspo_schema.sql`: `inspo_items`, `inspo_media`, `inspo_audio`, `inspo_themes`, `inspo_category_history`, plus a private `inspo` storage bucket. RLS is on with no policies, so the public key can read nothing.
- `functions/inspo-api`: the only door in. It needs the owner key in an `x-inspo-key` header (Edge Function secret `INSPO_KEY`). Optional secret `OPENAI_API_KEY` turns on audio transcription.
- Categories live on each item (`theme_id`, `tags`, `summary`, `categorized_by`). Every change is logged in `inspo_category_history`, and `inspo_set_category(...)` recategorizes an item while keeping the trail.
- **Ask Claude** (`netlify/functions/ask.mjs`, route `/api/ask`) organizes the library along a new dimension or finds items by meaning. It needs `ANTHROPIC_API_KEY` in Netlify (scope: Functions). Results live in `inspo_items.facets`.
- **History of views:** every organize/find run is saved in `inspo_views` (instruction, label counts, a snapshot of which item got which label, and `parent_id` when it refined an earlier view). Before a new organize run, Claude is shown past views and may reuse one ("same": only label new items), refine one ("refine": earlier labels are the starting point) or borrow its labels ("related"). Tick "Start fresh" to skip that.
- `INSPO_KEY=... node scripts/import.mjs [--sample]` pushes existing Pinfield JSON files into the database.
- Open the site once with `/#key=YOUR_KEY` to sign a new device in.

## Let your AI agent set it up

Paste the prompt in [AGENT_PROMPT.md](AGENT_PROMPT.md) into Cursor, Claude Code, Codex, Grok Bot, or a ChatGPT agent. It installs Pinfield, collects your X bookmarks and likes and your Threads saved posts, deploys the site, and refreshes it on its own. You do not create an X developer app or any token.

## Quick start

```bash
git clone <your-repo>
cd pinfield
npm install
```

Edit `pinfield.config.json` (title, label, how many posts, themes). With no collected posts yet, the sample posts are enough:

```bash
npm run dev
```

Open the URL it prints. `npm run build` writes the static site to `dist/`.

Collected posts live in `data/bookmarks.json`, `data/likes.json`, and `data/threads.json`. The build prefers `data/cache/` when that gitignored directory exists, then these files, then `data/sample/`. It keeps the newest bookmarks (default 30, X and Threads together) plus up to 20 likes. A post that is both bookmarked and liked is shown once, as a bookmark. Set `likeLimit` to `0` to skip likes. Set `threads` to `false` to skip Threads.

## Threads

Meta has no public API for saved posts. The agent prompt reads them from your own signed-in browser, with your consent. You can also save a file yourself as `data/threads.json`. Local images and video live under `media/threads/`.

```json
{
  "generated_at": "2026-06-08T10:00:00.000Z",
  "items": [
    {
      "id": "https://www.threads.com/@handle/post/example",
      "url": "https://www.threads.com/@handle/post/example",
      "author": { "name": "Name", "handle": "handle" },
      "created_at": "2026-06-08T09:00:00.000Z",
      "added_at": "2026-06-08T10:00:00.000Z",
      "text": "Post text",
      "source": "threads",
      "media": [
        { "type": "photo", "url": "media/threads/example.webp", "width": 800, "height": 800, "alt": "" }
      ]
    }
  ]
}
```

## Deploy

The site is static. Build with `npm run build` and publish the `dist/` folder. `Referrer-Policy: no-referrer` is set for Vercel, Netlify, and Cloudflare so embedded video can load. The default path needs no API tokens.

- **GitHub Pages.** `.github/workflows/update.yml` builds on every push to `main` and deploys `dist/`. It does not fetch and it reads no secrets. In the repo settings, set Pages to deploy from GitHub Actions.
- **Vercel.** Import the repo. Framework preset: Other. Build command: `npm run build`. Output: `dist`.
- **Netlify.** `netlify.toml` already sets the build command, the publish folder, and the referrer header.
- **Cloudflare Pages.** Build command `npm run build`, output directory `dist`. `src/_headers` is copied into the build.

If you publish somewhere other than GitHub Pages, delete the `deploy` job so Actions does not wait on a Pages environment.

## Schedule

The agent that set the site up collects new posts on its own schedule (the prompt uses every 3 hours) and pushes only when a displayed post changed. The host rebuilds from that push. The workflow does not call X, and it does not read `schedule` in `pinfield.config.json`. If the agent has no scheduler, paste the "Update my Pinfield" prompt in `AGENT_PROMPT.md`.

## Advanced: X API

`npm run fetch` is optional and is not the default setup. It calls the X API v2 with OAuth 2.0 user context and writes `data/cache/bookmarks.json` and `data/cache/likes.json`. Those files are gitignored and, when present, override the committed data on a local build. Bookmarks and likes need a user token, not an app-only bearer. Scopes: `bookmark.read` `like.read` `tweet.read` `users.read` `offline.access`. Put `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_ACCESS_TOKEN`, and `X_REFRESH_TOKEN` in `.env` only (see `.env.example`). When X rotates the refresh token, the new value is written to `data/cache/oauth.json`. Copy it into `X_REFRESH_TOKEN` before the next run.

## Customize

`pinfield.config.json` holds the visible name (`title`, `label`), the description, limits, the Threads switch, and every button label. Rebuild after editing it.

`data/themes.json` is the theme list. Each theme has an `id`, a `label`, and `keywords`. The first matching theme in the array wins a tie, except `other`, which is the fallback. `order` is the left-to-right pile order. A post is classified in the browser from its text, author, and links, so a new keyword applies on the next reload.

## The board

Cards can be dragged. Drag empty space to pan, and pinch or use the buttons to zoom. Media cards resize from any corner, in proportion. Text cards do not. Arrange packs a masonry. Sort groups videos, GIFs, images, galleries, and text. Stack piles cards by theme; click a pile to fan it out, click again to restack, and drag the top card to pull it out.

Videos use the browser's own controls and stay paused on the poster until you press play. Animated GIFs keep looping silently. The gear opens settings, saved for that visitor: appearance (light, dark, or the system setting), likes, X, Threads, and reduced animation. Reduced animation also follows the operating system unless you turn the switch on. Reset layout asks before it clears saved positions and sizes. The fullscreen button uses the Fullscreen API, including the WebKit-prefixed calls Safari on Mac still needs. The icon switches when you enter or leave, including when you press Escape. The button is hidden when the browser cannot do it, such as Safari on iPhone.

Sample posts and the drawings in `media/sample/` are fake. Replace them by collecting your own posts, or by editing the files under `data/sample/`.
