// Score keyword rules, the model, and the shipped combination on the held-out
// sets, using exactly the server code path.  npx tsx research/ml/evaluate.ts
import { readFileSync, writeFileSync } from "node:fs";
import { SKILLS, guessSkill } from "../../shared/skills.js";
import { embed, headProbs, decide } from "../../server/skill-model.js";

type Row = { title: string; skill: string };
const read = (f: string): Row[] =>
  readFileSync(new URL(f, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => {
      const p = l.split(",");
      return { title: p.slice(0, -2).join(","), skill: p.at(-2)! };
    });

function score(gold: string[], pred: string[]) {
  const acc = gold.filter((g, i) => g === pred[i]).length / gold.length;
  const f1s = SKILLS.map((c) => {
    const tp = gold.filter((g, i) => g === c && pred[i] === c).length;
    const fp = pred.filter((p, i) => p === c && gold[i] !== c).length;
    const fn = gold.filter((g, i) => g === c && pred[i] !== c).length;
    return tp ? (2 * tp) / (2 * tp + fp + fn) : 0;
  });
  return {
    accuracy: acc,
    macroF1: f1s.reduce((a, b) => a + b, 0) / f1s.length,
  };
}

const report: Record<string, unknown> = {};
let md = "| Set | Method | Accuracy | Macro-F1 |\n|---|---|---|---|\n";
for (const f of ["skill_titles_test.csv", "skill_titles_real.csv"]) {
  const rows = read(f);
  const vecs = await embed(rows.map((r) => r.title));
  const probs = vecs.map(headProbs);
  const gold = rows.map((r) => r.skill);
  const methods = {
    "Keyword rules (before)": rows.map((r) => guessSkill(r.title)),
    "MiniLM model alone": probs.map(
      (p) => Object.entries(p).sort((a, b) => b[1] - a[1])[0][0],
    ),
    "Model + rules fallback (shipped)": rows.map(
      (r, i) => decide(r.title, probs[i]).skill,
    ),
  };
  report[f] = {};
  for (const [name, pred] of Object.entries(methods)) {
    const s = score(gold, pred);
    (report[f] as Record<string, unknown>)[name] = s;
    md += `| ${f.replace("skill_titles_", "").replace(".csv", "")} (${rows.length}) | ${name} | ${(s.accuracy * 100).toFixed(1)}% | ${s.macroF1.toFixed(3)} |\n`;
  }
  const shipped = methods["Model + rules fallback (shipped)"];
  const confusion = SKILLS.map((g) =>
    SKILLS.map(
      (p) => gold.filter((x, i) => x === g && shipped[i] === p).length,
    ),
  );
  (report[f] as Record<string, unknown>).confusion = {
    labels: SKILLS,
    rows: confusion,
  };
  (report[f] as Record<string, unknown>).errors = rows
    .map((r, i) => ({ ...r, predicted: shipped[i] }))
    .filter((r) => r.predicted !== r.skill);
}

// The TypeScript head must agree with scikit-learn's predict_proba.
const parity = JSON.parse(
  readFileSync(new URL("parity.json", import.meta.url), "utf8"),
) as {
  title: string;
  probs: number[];
}[];
const pv = await embed(parity.map((p) => p.title));
let worst = 0;
pv.forEach((v, i) => {
  const ours = Object.values(headProbs(v));
  ours.forEach(
    (x, k) => (worst = Math.max(worst, Math.abs(x - parity[i].probs[k]))),
  );
});
report.parityMaxAbsDiff = worst;
console.log(md);
console.log(
  "max |TS - sklearn| probability difference:",
  worst.toExponential(2),
);
writeFileSync(
  new URL("evaluation.json", import.meta.url),
  JSON.stringify(report, null, 1),
);
writeFileSync(new URL("evaluation.md", import.meta.url), md);
