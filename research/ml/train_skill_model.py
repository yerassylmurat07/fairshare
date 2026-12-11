"""Train the task-title -> skill classifier.

Two models are compared on the same data:
  * a baseline on hashed word and character n-grams (no outside knowledge);
  * the shipped model: multilingual MiniLM sentence embeddings (computed by
    research/ml/embed_titles.ts with the same code the server runs) and a
    logistic-regression head. Only the head is trained here; it is exported to
    server/skill-head.json.

Run from the repository root:
    npx tsx research/ml/embed_titles.ts
    python3 research/ml/train_skill_model.py
"""

import csv
import json
import math
import re
import unicodedata
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict

ROOT = Path(__file__).resolve().parents[2]
HERE = ROOT / "research" / "ml"
DIM = 1 << 15
CLASSES = [
    "Any skill",
    "Architecture",
    "Backend",
    "Frontend",
    "Testing",
    "Documentation",
    "Databases",
]
TOKEN = re.compile(r"[^\W_]+", re.UNICODE)


def fnv1a(text: str) -> int:
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def tokens(title: str) -> list[str]:
    text = unicodedata.normalize("NFKC", title).lower().replace("ё", "е")
    return TOKEN.findall(text)


def featurize(title: str) -> dict[int, float]:
    toks = tokens(title)
    feats = set()
    for t in toks:
        feats.add("w:" + t)
        p = "<" + t + ">"
        for n in (2, 3, 4):
            for i in range(len(p) - n + 1):
                feats.add("c:" + p[i : i + n])
    for a, b in zip(toks, toks[1:]):
        feats.add("b:" + a + " " + b)
    cols = {fnv1a(f) % DIM for f in feats}
    if not cols:
        return {}
    v = 1.0 / math.sqrt(len(cols))
    return {c: v for c in cols}


def load(name: str):
    with open(HERE / name, encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    return [r["title"] for r in rows], [r["skill"] for r in rows]


def matrix(titles):
    data, ri, ci = [], [], []
    for r, t in enumerate(titles):
        for c, v in featurize(t).items():
            data.append(v)
            ri.append(r)
            ci.append(c)
    return csr_matrix((data, (ri, ci)), shape=(len(titles), DIM))


def model(c: float):
    return LogisticRegression(C=c, max_iter=5000)


def pick_c(X, y, label):
    folds = StratifiedKFold(n_splits=5, shuffle=True, random_state=7)
    cv = {}
    for c in (0.3, 1, 3, 10, 30, 100):
        pred = cross_val_predict(model(c), X, y, cv=folds)
        cv[c] = (accuracy_score(y, pred), f1_score(y, pred, average="macro"))
    best = max(cv, key=lambda c: cv[c][1])
    print(f"{label}: best C={best}, 5-fold accuracy {cv[best][0]:.3f}, macro-F1 {cv[best][1]:.3f}")
    return best, cv[best]


def main():
    emb = json.loads((HERE / "embeddings.json").read_text(encoding="utf-8"))

    def E(name):
        rows = emb[name]
        return (
            np.array([r["v"] for r in rows]),
            np.array([CLASSES.index(r["skill"]) for r in rows]),
            [r["title"] for r in rows],
        )

    report = {}
    # Baseline: hashed n-grams, no pretrained knowledge.
    tx, ty = load("skill_titles_train.csv")
    Xg, yg = matrix(tx), np.array([CLASSES.index(s) for s in ty])
    cg, cvg = pick_c(Xg, yg, "n-gram baseline")
    ngram = model(cg).fit(Xg, yg)
    report["ngram"] = {"cv": cvg}
    for name in ("skill_titles_test.csv", "skill_titles_real.csv"):
        a, b = load(name)
        q = ngram.predict(matrix(a))
        g = [CLASSES.index(s) for s in b]
        report["ngram"][name] = (accuracy_score(g, q), f1_score(g, q, average="macro"))

    # Shipped model: MiniLM sentence embeddings + logistic regression head.
    X, y, _ = E("skill_titles_train.csv")
    c, cvm = pick_c(X, y, "MiniLM + logistic regression")
    head = model(c).fit(X, y)
    report["minilm"] = {"cv": cvm}
    for name in ("skill_titles_test.csv", "skill_titles_real.csv"):
        a, b, _ = E(name)
        q = head.predict(a)
        report["minilm"][name] = (accuracy_score(b, q), f1_score(b, q, average="macro"))
    for k, v in report.items():
        print(k, {n: tuple(round(x, 3) for x in m) for n, m in v.items()})

    out = {
        "version": 2,
        "model": "Xenova/paraphrase-multilingual-MiniLM-L12-v2 (q8)",
        "classes": [CLASSES[i] for i in head.classes_],
        "intercept": [round(float(b), 6) for b in head.intercept_],
        "coef": [[round(float(w), 6) for w in row] for row in head.coef_],
        "trainedOn": int(len(y)),
        "C": c,
        "cvAccuracy": round(cvm[0], 4),
        "cvMacroF1": round(cvm[1], 4),
    }
    (ROOT / "server" / "skill-head.json").write_text(
        json.dumps(out, separators=(",", ":")), encoding="utf-8"
    )
    # Reference probabilities so the TypeScript head can be checked against sklearn.
    a, _, titles = E("skill_titles_test.csv")
    probs = head.predict_proba(a[:10])
    (HERE / "parity.json").write_text(
        json.dumps(
            [
                {"title": t, "v": [float(x) for x in v], "probs": [round(float(p), 6) for p in r]}
                for t, v, r in zip(titles, a[:10], probs)
            ],
            ensure_ascii=False,
            indent=1,
        ),
        encoding="utf-8",
    )
    (HERE / "metrics.json").write_text(json.dumps(report, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
