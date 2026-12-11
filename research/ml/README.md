# Skill classifier: task title → required skill

When someone adds a task with only a title, FairShare guesses which skill it
needs (Architecture, Backend, Frontend, Testing, Documentation, Databases or
Any skill). The allocation algorithm then uses that skill to pick who should do
the task. Before this model, the guess came from a keyword list in
`shared/skills.ts`, which missed paraphrases and almost all non-English titles.

## Model

| Part | What it is |
| --- | --- |
| Encoder | `paraphrase-multilingual-MiniLM-L12-v2`, quantised to 8 bits (about 120 MB), run in Node with transformers.js. Pretrained, not fine-tuned. Mean-pooled, normalised 384-dimensional sentence vector. |
| Head | Multinomial logistic regression (scikit-learn), trained on our labelled titles. Exported as plain numbers to `server/skill-head.json` (26 KB) and evaluated in TypeScript (`server/skill-model.ts`). |
| Decision | If the top probability is at least 0.5, the model's answer is used. Otherwise the keyword rules answer, and if they find nothing, "Any skill". |
| Cost | About 8 ms per title on a laptop CPU, no GPU and no external API. The encoder is downloaded once on first server start into the data folder. If it cannot be loaded, the server keeps working with the keyword rules. |

## Data

| File | Rows | What |
| --- | --- | --- |
| `skill_titles_train.csv` | 266 | Typical student-project task titles in English, Russian and Korean, one skill each. |
| `skill_titles_test.csv` | 84 | Held out. Deliberately written differently from training: short, informal, slang ("бэк", "лендинг"), no obvious keywords. |
| `skill_titles_real.csv` | 17 | The task titles from FairShare's own milestone templates and demo data, with the skills our team gave them. |

The titles were drafted with Claude Code and reviewed by the team. They are
not collected from real users, so the numbers below show how well the model
handles paraphrases, not how it will do in production. To fix this, the app
now records every time someone changes the suggested skill (`skill_feedback`
table). Those rows are real labelled examples for the next training round.

## Results

Hyperparameter C was chosen by 5-fold cross-validation on the training set
only (MiniLM head: C = 100, CV accuracy 78.2%; hashed n-gram baseline: 44.0%).

| Set | Method | Accuracy | Macro-F1 |
|---|---|---|---|
| test (84) | Keyword rules (before) | 40.5% | 0.430 |
| test (84) | MiniLM model alone | 71.4% | 0.714 |
| test (84) | **Model + rules fallback (shipped)** | **72.6%** | **0.730** |
| real (17) | Keyword rules (before) | 58.8% | 0.634 |
| real (17) | MiniLM model alone | 76.5% | 0.679 |
| real (17) | Model + rules fallback (shipped) | 70.6% | 0.652 |

On the 17 real titles, one task changes between the second and third rows,
so that gap is noise. On both sets the model is clearly better than the
keyword rules.

Confusion matrix of the shipped method on the test set (rows: true skill):

|true \ predicted|Any skill|Architecture|Backend|Frontend|Testing|Documentation|Databases|
|---|---|---|---|---|---|---|---|
|Any skill|9|0|0|0|1|2|0|
|Architecture|1|8|1|1|0|1|0|
|Backend|2|1|8|1|0|0|0|
|Frontend|1|1|0|8|0|2|0|
|Testing|1|1|0|0|9|1|0|
|Documentation|1|0|0|0|0|11|0|
|Databases|1|0|3|0|0|0|8|

Typical mistakes, listed in `evaluation.json`:
- Databases vs Backend ("store chat messages in the db" → Backend). Both are server work; the line between them is fuzzy even for people.
- Very short slang with no context ("лендинг", "бэк для бронирования") falls under the confidence threshold and becomes "Any skill". This is the intended, safe behaviour: the allocator then treats the task as open to anyone.
- Planning tasks such as "Define the scope of the first MVP": our team labelled it Architecture, the model says Any skill.

## Reproduce

From the repository root:

```bash
npx tsx research/ml/embed_titles.ts
```

```bash
python3 research/ml/train_skill_model.py
```

```bash
npx tsx research/ml/evaluate.ts
```

`embed_titles.ts` embeds every title with the same code the server runs.
`train_skill_model.py` chooses C, trains the head, writes
`server/skill-head.json`, `metrics.json` and `parity.json`.
`evaluate.ts` scores the rules, the model and the shipped combination
through the server code path. It also checks that the TypeScript head agrees
with scikit-learn: the largest difference is 2.5e-6. `npm test` repeats that
check from the stored vectors, so it needs no model download.

Set `SKILL_MODEL=off` to run the server with the keyword rules only.
