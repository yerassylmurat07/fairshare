// Embed every title in the three CSV files with the multilingual MiniLM model,
// exactly as the server will at run time. Output feeds train_skill_model.py.
//   npx tsx research/ml/embed_titles.ts
import { readFileSync, writeFileSync } from "node:fs";
import { embed } from "../../server/skill-model.js";

const files = [
  "skill_titles_train.csv",
  "skill_titles_test.csv",
  "skill_titles_real.csv",
];
const out: Record<string, { title: string; skill: string; v: number[] }[]> = {};
for (const f of files) {
  const rows = readFileSync(new URL(f, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => {
      const parts = l.split(",");
      return { title: parts.slice(0, -2).join(","), skill: parts.at(-2)! };
    });
  const vectors = await embed(rows.map((r) => r.title));
  out[f] = rows.map((r, i) => ({
    ...r,
    v: vectors[i].map((x) => Number(x.toFixed(6))),
  }));
  console.log(f, rows.length);
}
writeFileSync(new URL("embeddings.json", import.meta.url), JSON.stringify(out));
