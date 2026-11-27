# A second, stricter pass over the scrubbed real chats: drops anything that names the owner, his town, Discord or
# the series, then asks NVIDIA a plain yes/no for each remaining exchange ("could this identify a real person?").
#   python recheck.py <real-scrubbed.jsonl> <real-clean.jsonl>
import json, re, sys
from concurrent.futures import ThreadPoolExecutor
from common import ask, first_json, private_words

SRC, OUT = sys.argv[1], sys.argv[2]
items = [it for l in open(SRC, encoding="utf8") for it in json.loads(l)["items"]]
bad = re.compile("|".join(private_words() + [r"discord", r"server", r"€", r"\$\d", r"euro", r"salary", r"bank", r"password",
                                            r"\bapi\b", r"nvidia", r"fish audio", r"\b\d{6,}\b"]), re.I)
items = [it for it in items if not bad.search(it["user"] + " " + it["lyra"])]
print("after the word filter:", len(items))

ASK = """For each numbered chat example, answer whether it still contains anything private: a real person's name, a specific
town or address, a workplace, money, accounts, usernames, or details that could identify one particular real person or their
family. Made-up ordinary first names alone are fine. Answer ONLY with a JSON list of true (private) or false (safe), one per item."""
batches = [items[i:i + 10] for i in range(0, len(items), 10)]


def check(b):
    try:
        r = first_json(ask([{"role": "system", "content": ASK}, {"role": "user", "content": json.dumps(b, ensure_ascii=False)}], 400, 0.0))
    except Exception as e:
        print("failed:", e); return []
    if not isinstance(r, list) or len(r) != len(b):
        return []  # unsure: keep none of this batch
    return [it for it, private in zip(b, r) if private is False]


with ThreadPoolExecutor(3) as pool:
    keep = [it for part in pool.map(check, batches) for it in part]
with open(OUT, "w", encoding="utf8") as f:
    for it in keep: f.write(json.dumps(it, ensure_ascii=False) + "\n")
print("safe:", len(keep))
