# Her real chats, made safe: takes the owner's exchanges with the PC Lyra (not the Discord voice rooms with other
# people), and has NVIDIA rewrite each one with every private detail swapped out, or drop it.
#   python -P -E scrub.py <copy of companion.db> <out.jsonl>
import json, os, re, sqlite3, sys
from concurrent.futures import ThreadPoolExecutor
from common import ask, first_json

DB, OUT = sys.argv[1], sys.argv[2]
db = sqlite3.connect(DB)
rows = db.execute("SELECT conversation, role, content FROM messages WHERE conversation NOT LIKE 'voice:%' AND conversation != 'youtube' ORDER BY id").fetchall()
clean = lambda t: re.sub(r"\[\[[\s\S]*?\]\]|<@!?\d+>|https?://\S+", "", t or "").strip()
pairs, last = [], {}
for conv, role, content in rows:
    if role == "user":
        last[conv] = clean(content)
    elif role == "assistant" and last.get(conv):
        reply = clean(content)
        if 8 < len(reply) < 700 and 2 < len(last[conv]) < 500:
            pairs.append({"user": last[conv], "lyra": reply})
        last[conv] = ""
print("real exchanges:", len(pairs))

RULES = """You make chat examples safe to publish. Each item is a message from a person and the reply from Lyra (an AI companion).
Rewrite each one so it contains NO private information: replace real people's names (except Lyra) with ordinary made-up names,
remove or change towns, addresses, workplaces, jobs, money amounts, bank or account details, phone numbers, dates of birth,
usernames, server or channel names, and anything about one particular real person's private life. Keep Lyra's voice, warmth
and wording as close as possible. Drop (null) any item that is about money, passwords, accounts, computers or code, Discord or
server management, video production, or that can't be made general. Also drop items where Lyra's reply only makes sense with
context we don't have. Answer ONLY with a JSON list, same length and order, each item {"user": "...", "lyra": "..."} or null."""

done = set()
if os.path.exists(OUT):
    for line in open(OUT, encoding="utf8"):
        done.add(json.loads(line).get("batch"))
batches = [pairs[i:i + 8] for i in range(0, len(pairs), 8)]


def work(i):
    if i in done:
        return 0
    b = batches[i]
    try:
        r = first_json(ask([{"role": "system", "content": RULES}, {"role": "user", "content": json.dumps(b, ensure_ascii=False)}], 3000, 0.2))
    except Exception as e:
        print("batch", i, "failed:", e); return 0
    if not isinstance(r, list):
        print("batch", i, "no list"); return 0
    keep = [x for x in r if isinstance(x, dict) and x.get("user") and x.get("lyra")]
    with open(OUT, "a", encoding="utf8") as f:
        f.write(json.dumps({"batch": i, "items": keep}, ensure_ascii=False) + "\n")
    return len(keep)


with ThreadPoolExecutor(3) as pool:
    kept = sum(pool.map(work, range(len(batches))))
print("kept after scrubbing:", kept, "of", len(pairs))
