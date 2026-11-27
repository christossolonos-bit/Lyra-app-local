# Teaches pages-v3 (a friend's Pythia 410M) to talk like Lyra: a LoRA fine-tune on her scrubbed real chats and the
# generated companion chats, then merged back into a normal model folder (ready to turn into a GGUF for the phone).
#   python train.py <data folder> <pages-v3 folder> <out folder> [epochs]
# Conversation format (what the app sends at run time, too):
#   A conversation with Lyra, a warm and patient companion.\n\nPerson: ...\nLyra: ...\nPerson: ...\nLyra: ...
# The model only learns from Lyra's lines (the person's lines are context).
import json, math, os, random, sys, time
import torch
from transformers import AutoTokenizer, GPTNeoXForCausalLM
from peft import LoraConfig, get_peft_model

DATA, BASE, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
EPOCHS = float(sys.argv[4]) if len(sys.argv) > 4 else 2
HEADER = "A conversation with Lyra, a warm and patient companion.\n\n"
MAXLEN = 512
random.seed(1)

import re
convs = []
for name in ("generated.jsonl", "generated-focus.jsonl"):  # everyday chats, and the focus set (safety, honesty, grief)
    if not os.path.exists(os.path.join(DATA, name)): continue
    for line in open(os.path.join(DATA, name), encoding="utf8"):
        d = json.loads(line)
        turns = []
        for t in d["turns"]:
            if "user" in t: turns.append(("Person", str(t["user"]).strip()))
            elif "lyra" in t: turns.append(("Lyra", str(t["lyra"]).strip()))
        if turns and turns[0][0] == "Person" and any(r == "Lyra" for r, _ in turns): convs.append(turns)
real = 0
p = os.path.join(DATA, "real-clean.jsonl")  # her real chats, scrubbed and rechecked (scrub.py, then recheck.py)
FLIRTY = re.compile(r"flirt|sexy|kiss|babe|darling|gorgeous|hot\b|bed\b", re.I)


def unnamed(t):
    # the scrubber gave the owner one stand-in name ("Alex") everywhere, and version 1 learned to call everyone that:
    # her real lines lose names used to address someone ("Music's off, Alex." -> "Music's off.")
    t = re.sub(r",\s*[A-Z][a-z]+(?=[.!?])", "", t)
    t = re.sub(r"^(?:Hey|Hi|Hello|Morning|Oh|Okay|Ok|Yes|No)?,?\s*[A-Z][a-z]+,\s+(?=\w)", lambda m: "", t)
    return t[:1].upper() + t[1:] if t else t


if os.path.exists(p):
    for line in open(p, encoding="utf8"):
        it = json.loads(line)
        if FLIRTY.search(it["user"] + " " + it["lyra"]): continue  # the app is for older people: no flirting
        lyra = unnamed(it["lyra"].strip())
        if re.search(r"\bAlex\b", lyra): continue  # the stand-in name is still woven in: leave it out
        convs.append([("Person", it["user"].strip()), ("Lyra", lyra)]); real += 1
print(f"conversations: {len(convs)} ({real} from her real chats)")

tok = AutoTokenizer.from_pretrained(BASE)
EOS = tok.eos_token_id


def encode(turns):
    ids, labels = tok(HEADER).input_ids, None
    labels = [-100] * len(ids)
    for role, text in turns:
        head = tok(f"{role}:").input_ids
        body = tok(f" {text}\n").input_ids
        ids += head + body
        labels += [-100] * len(head) + (body if role == "Lyra" else [-100] * len(body))
    ids.append(EOS); labels.append(EOS)
    return ids[:MAXLEN], labels[:MAXLEN]


data = [encode(c) for c in convs]
random.shuffle(data)
held = data[:40]; data = data[40:]

model = GPTNeoXForCausalLM.from_pretrained(BASE, dtype=torch.bfloat16).cuda()
model.gradient_checkpointing_enable()
model.enable_input_require_grads()
model = get_peft_model(model, LoraConfig(r=64, lora_alpha=128, lora_dropout=0.05, task_type="CAUSAL_LM",
                                         target_modules=["query_key_value", "dense", "dense_h_to_4h", "dense_4h_to_h"]))
model.print_trainable_parameters()
opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=2e-4, weight_decay=0.0)
BATCH, ACCUM = 4, 4
steps = math.ceil(len(data) / BATCH * EPOCHS / ACCUM)
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, (s + 1) / 30) * max(0.05, 1 - s / steps))


def batch(rows):
    n = max(len(r[0]) for r in rows)
    ids = torch.full((len(rows), n), EOS); lab = torch.full((len(rows), n), -100); att = torch.zeros((len(rows), n), dtype=torch.long)
    for i, (a, b) in enumerate(rows):
        ids[i, :len(a)] = torch.tensor(a); lab[i, :len(b)] = torch.tensor(b); att[i, :len(a)] = 1
    return ids.cuda(), lab.cuda(), att.cuda()


def held_loss():
    model.eval(); tot = 0
    with torch.no_grad():
        for i in range(0, len(held), 8):
            ids, lab, att = batch(held[i:i + 8]); tot += model(input_ids=ids, attention_mask=att, labels=lab).loss.item()
    model.train(); return tot / math.ceil(len(held) / 8)


print("held-out loss before:", round(held_loss(), 3))
model.train(); step = 0; t0 = time.time()
order = []
while len(order) < steps * BATCH * ACCUM:
    idx = list(range(len(data))); random.shuffle(idx); order += idx
# similar lengths together: less padding, quicker
for k in range(0, len(order), BATCH * ACCUM):
    chunk = sorted(order[k:k + BATCH * ACCUM], key=lambda i: len(data[i][0]))
    for j in range(0, len(chunk), BATCH):
        ids, lab, att = batch([data[i] for i in chunk[j:j + BATCH]])
        (model(input_ids=ids, attention_mask=att, labels=lab).loss / ACCUM).backward()
    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
    opt.step(); sched.step(); opt.zero_grad(); step += 1
    if step % 25 == 0 or step == steps:
        print(f"step {step}/{steps}  held-out loss {held_loss():.3f}  ({time.time() - t0:.0f}s)", flush=True)
    if step >= steps: break

model = model.merge_and_unload()
model.save_pretrained(OUT, safe_serialization=True)
tok.save_pretrained(OUT)
print("saved", OUT)
