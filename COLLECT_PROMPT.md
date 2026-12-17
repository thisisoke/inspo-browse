# Collect my saves into Inspo

Paste the block below into Claude Code running **on my Mac, inside a clone of this repo**, with Claude in Chrome (or the built-in browser) connected and me already signed in to each site.

```text
Collect my saved posts from the sites below and load them into my Inspo board. Read-only.

Rules
- Use my own signed-in browser. If you hit a login wall, stop and tell me; I will sign in myself. Never ask for or type a password, cookie or token.
- Never post, like, unlike, save, unsave, follow, DM or change anything. Do not open DMs or settings.
- Go slowly: scroll with pauses, no parallel tabs, stop if a site shows a rate-limit or challenge page.
- Tell me which of these you want to do first: X, Threads, Instagram, Pinterest. Do one at a time.

Where to look
- X: https://x.com/i/bookmarks, then my Likes tab.
- Threads: https://www.threads.com/saved (saved posts).
- Instagram: my profile > Saved (https://www.instagram.com/<me>/saved/). Include collections.
- Pinterest: my profile > Saved. Do each board; record the board name as a tag.

Output: one JSON file per source in data/, shape { "generated_at": ISO, "items": [ ... ] }
- data/bookmarks.json (source "x"), data/likes.json (source "like"), data/threads.json (source "threads"),
  data/instagram.json (source "instagram"), data/pinterest.json (source "pinterest").
- Each item: { "id": stable id from the platform (post id / shortcode / pin id),
  "url", "author": {"name","handle"}, "created_at", "added_at": now, "text", "source",
  "links": [], "media": [ {"type":"photo"|"video"|"gif","url"|"src","width","height","alt"} ] }
- Instagram and Pinterest image URLs expire or block hotlinking. Download each image or video into
  media/<source>/<id>.<ext> and set media[].src to that relative path ("media/instagram/abc.jpg").
  X photo URLs can stay as remote https URLs.
- Do not invent posts. If something can't be read, skip it and list it for me.

Load
1. Show me counts per source and 3 sample items, then wait for my OK.
2. I will run the import myself so my key stays in my terminal:
   INSPO_KEY=<my owner key> node scripts/import.mjs data/bookmarks.json data/likes.json data/threads.json data/instagram.json data/pinterest.json
   (Re-running is safe: items are de-duplicated by source + id.)
3. Do not commit anything under data/ or media/ to git.
```
