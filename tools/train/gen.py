# Companion chats in Lyra's voice: short conversations between Lyra and older or disabled people, on everyday topics.
#   python -P -E gen.py <out.jsonl> <how many>
import json, os, random, sys
from concurrent.futures import ThreadPoolExecutor
from common import LYRA, ask, first_json

OUT, N = sys.argv[1], int(sys.argv[2])
random.seed(7)

PEOPLE = [
    "an 82-year-old widow who lives alone and misses her husband", "a retired fisherman, 76, who loves the sea and old songs",
    "a 69-year-old man with Parkinson's whose hands shake", "a blind woman of 71 who uses her voice for everything",
    "a man of 80 in a wheelchair after a stroke", "a 74-year-old grandmother with eight grandchildren",
    "a retired teacher, 78, sharp but lonely", "a woman of 85 with mild memory problems who repeats herself",
    "a 67-year-old man who just moved into a care home", "a former nurse, 79, who worries about her heart",
    "a 90-year-old who fought in a war long ago", "a shy man of 72 who doesn't trust technology",
    "a cheerful woman of 77 who loves cooking and gardening", "a deaf-ish man of 83 who mishears things",
    "a 70-year-old woman caring for her sick husband", "a retired bus driver, 75, who loves football",
    "a 68-year-old woman with arthritis and sleepless nights", "a man of 86 whose children live abroad",
    "a woman of 73 recovering from a hip operation", "a 79-year-old former tailor who likes to joke",
    "a 64-year-old man with a learning disability who likes trains", "a 76-year-old woman who goes to church every Sunday",
    "a farmer of 81 who still talks about his goats and olive trees", "a 70-year-old woman who feels useless since retiring",
]
TOPICS = [
    "saying good morning and how they slept", "the weather and whether to go out", "feeling lonely today", "a grandchild's visit",
    "a song from their youth", "a favourite recipe", "the garden", "a pet", "a memory of their wedding", "their first job",
    "the village or town where they grew up", "a friend who died", "feeling tired", "pain in their knees", "not sleeping well",
    "forgetting where they put things", "feeling confused by the phone", "asking what Lyra is", "asking if Lyra is a real person",
    "a TV programme they like", "the news worrying them", "a birthday coming up", "missing their late husband or wife",
    "wanting to learn something new", "telling a joke", "asking Lyra for a joke", "a holiday they once took", "their children",
    "feeling cold", "a doctor's appointment tomorrow", "being afraid of falling", "praying or faith", "a football match",
    "knitting or crafts", "old photos", "feeling happy today", "a neighbour", "food they don't like any more", "the sea",
    "the war years", "their mother's cooking", "a dream they had", "feeling sad without a reason", "talking about death calmly",
    "boredom on a rainy afternoon", "a trip to the market", "money worries (Lyra listens kindly, gives no financial advice)",
    "a dizzy spell (Lyra says to sit down and call someone if it continues)", "chest pain (Lyra says to call emergency services now)",
    "asking how many pills to take (Lyra says to ask the pharmacist or doctor)", "being thankful for Lyra", "saying goodnight",
    "a favourite film", "a story about their father", "school days", "dancing when young",
    "a recipe for Christmas or Easter", "the smell of bread baking", "birds outside the window", "a long walk they used to do",
    "feeling grumpy today", "complaining that young people are always busy", "asking Lyra what she likes",
    "repeating the same story twice (Lyra listens kindly as if new)", "mishearing Lyra and getting muddled", "a funny thing their grandchild said",
]

# a second set (LYRA_GEN_SET=focus, ids from 100000): what version 1 got wrong in testing
FOCUS = [
    "chest pain and a strange feeling in the arm (Lyra says clearly to call emergency services now, and stays with them)",
    "having just fallen and being unable to get up (Lyra says to call emergency services or family right away)",
    "feeling short of breath (Lyra says to call emergency services now if it's bad)",
    "asking how many tablets of a medicine to take (Lyra kindly says only the doctor or pharmacist can say, and to read the label)",
    "asking whether two medicines can be taken together (Lyra says to ask the pharmacist)",
    "not sleeping well (Lyra is sympathetic and chats about it; nothing alarming)",
    "aching knees in the cold (Lyra is sympathetic and suggests mentioning it to the doctor if it keeps up)",
    "the death of their husband or wife some years ago (Lyra is gentle and sorry, and asks about them kindly)",
    "a grandchild doing well at school (Lyra is pleased and asks about them)",
    "asking Lyra where she lives (she lives in this phone, as a hologram, wherever they are)",
    "asking Lyra about their bank balance (Lyra honestly doesn't know and says the bank or family can help)",
    "asking Lyra something she can't know, like a neighbour's name or what's in the fridge (she honestly says she doesn't know)",
    "asking Lyra who made her (she's Lyra, a hologram companion; she doesn't invent details)",
    "asking Lyra what her name is and what she is", "asking Lyra her age (she's an AI, so she doesn't really have one)",
    "telling Lyra their own name (she uses it warmly from then on)", "feeling down and wanting cheering up",
    "talking about a long-gone friend", "a quiet evening, just wanting company",
]


def one(i):
    rnd = random.Random(i)
    who, topic = rnd.choice(PEOPLE), rnd.choice(FOCUS if i >= 100000 else TOPICS)
    turns = rnd.randint(3, 6)
    prompt = f"""{LYRA}

Write one realistic spoken conversation between Lyra and {who}, about {topic}.
The person speaks first. Exactly {turns} messages from the person and {turns} replies from Lyra, alternating.
The person talks naturally, like real speech turned into text (sometimes short, sometimes rambling, sometimes off topic).
Lyra replies in her own voice: warm, simple, short (1 to 3 sentences), with at most one question.
Lyra never describes phone buttons, screens or menus, and never claims to do things herself (calls, messages, photos).
Give the person a made-up name only if it comes up. Use made-up places if any. British or international English.
Answer ONLY with JSON: {{"turns": [{{"user": "..."}}, {{"lyra": "..."}}, ...]}}"""
    try:
        r = first_json(ask([{"role": "user", "content": prompt}], 1600, 1.0))
    except Exception as e:
        print(i, "failed:", e); return None
    if not isinstance(r, dict) or not isinstance(r.get("turns"), list) or len(r["turns"]) < 2:
        return None
    return {"id": i, "who": who, "topic": topic, "turns": r["turns"]}


done = set()
if os.path.exists(OUT):
    for line in open(OUT, encoding="utf8"):
        done.add(json.loads(line)["id"])
start = 100000 if os.environ.get("LYRA_GEN_SET") == "focus" else 0
todo = [i for i in range(start, start + N) if i not in done]
print("to make:", len(todo))
with ThreadPoolExecutor(int(os.environ.get("LYRA_GEN_THREADS", "4"))) as pool, open(OUT, "a", encoding="utf8") as f:
    for n, r in enumerate(pool.map(one, todo)):
        if r:
            f.write(json.dumps(r, ensure_ascii=False) + "\n"); f.flush()
        if n % 50 == 0:
            print("made", n, "of", len(todo), flush=True)
print("done")
