// Task title -> skill. A small multilingual sentence-embedding model
// (paraphrase-multilingual-MiniLM-L12-v2, quantised) turns the title into a
// 384-number vector, and a logistic-regression head trained on our labelled
// titles (research/ml) turns that into a skill with a confidence.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SKILLS, guessSkill, type Skill } from "../shared/skills.js";

const MODEL = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
type Extractor = (
  input: string[],
  opts: { pooling: "mean"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

let extractor: Promise<Extractor> | null = null;
function load() {
  extractor ??= (async () => {
    const { pipeline, env } = await import("@huggingface/transformers");
    // Next to the database, the one place the systemd unit lets us write.
    env.cacheDir =
      process.env.MODEL_DIR ||
      join(dirname(process.env.DATA_DIR || ".data/postgres"), "models");
    return (await pipeline("feature-extraction", MODEL, {
      dtype: "q8",
    })) as unknown as Extractor;
  })();
  return extractor;
}

/** One title at a time: batching pads short titles, which shifts the
 * quantised model's output, and the server always sees single titles. */
export async function embed(titles: string[]) {
  const run = await load();
  const out: number[][] = [];
  for (const t of titles)
    out.push(
      (await run([t], { pooling: "mean", normalize: true })).tolist()[0],
    );
  return out;
}

interface Head {
  classes: string[];
  intercept: number[];
  coef: number[][];
}
let head: Head | null = null;
function loadHead(): Head {
  head ??= JSON.parse(
    readFileSync(new URL("./skill-head.json", import.meta.url), "utf8"),
  ) as Head;
  return head;
}

/** Class probabilities for one embedding, the same maths as sklearn's predict_proba. */
export function headProbs(v: number[]) {
  const h = loadHead();
  const z = h.coef.map(
    (w, k) => h.intercept[k] + w.reduce((s, wi, i) => s + wi * v[i], 0),
  );
  const max = Math.max(...z);
  const e = z.map((x) => Math.exp(x - max));
  const sum = e.reduce((a, b) => a + b, 0);
  return Object.fromEntries(h.classes.map((c, k) => [c, e[k] / sum])) as Record<
    Skill,
    number
  >;
}

export const CONFIDENT = 0.5;
export interface SkillGuess {
  skill: Skill;
  confidence: number;
  source: "model" | "rules" | "none";
}

/** Model first; when it is unsure, fall back to the keyword rules; else "Any skill". */
export function decide(title: string, probs: Record<Skill, number> | null) {
  if (probs) {
    const [skill, p] = (Object.entries(probs) as [Skill, number][]).sort(
      (a, b) => b[1] - a[1],
    )[0];
    if (p >= CONFIDENT)
      return { skill, confidence: p, source: "model" } as SkillGuess;
  }
  const rule = guessSkill(title);
  return rule !== "Any skill"
    ? ({ skill: rule, confidence: 0, source: "rules" } as SkillGuess)
    : ({ skill: "Any skill", confidence: 0, source: "none" } as SkillGuess);
}

// Off until warmUp() runs at server start, so tests and scripts that build an
// app never download the model; they get the keyword rules.
let enabled = false;
let broken = false;
/** Never throws and never waits long: if the model is missing or slow, rules answer. */
export async function predictSkill(
  title: string,
  waitMs = 3000,
): Promise<SkillGuess> {
  const text = title.trim().slice(0, 200);
  if (!text || broken || !enabled) return decide(text, null);
  try {
    const v = await Promise.race([
      embed([text]).then((r) => r[0]),
      new Promise<null>((ok) => setTimeout(() => ok(null), waitMs)),
    ]);
    return decide(text, v ? headProbs(v) : null);
  } catch (error) {
    broken = true;
    console.error(
      "Skill model unavailable, using keyword rules:",
      String(error),
    );
    return decide(text, null);
  }
}

/** Start loading in the background so the first real request is fast. */
export function warmUp() {
  if (process.env.SKILL_MODEL === "off") return;
  enabled = true;
  void predictSkill("warm up", 300_000);
}

export { SKILLS };
