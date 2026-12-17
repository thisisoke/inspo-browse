// Prints SQL that seeds inspo_themes from data/themes.json
import { readFileSync } from "node:fs"
const file = JSON.parse(readFileSync(new URL("../data/themes.json", import.meta.url), "utf8"))
const q = (s) => `'${String(s).replace(/'/g, "''")}'`
const rows = file.themes.map((t, i) => {
  const pos = file.order.indexOf(t.id)
  return `(${q(t.id)}, ${q(t.label)}, array[${t.keywords.map(q).join(",")}]::text[], ${pos === -1 ? i : pos})`
})
console.log(`insert into public.inspo_themes (id,label,keywords,position) values\n${rows.join(",\n")}\non conflict (id) do nothing;`)
