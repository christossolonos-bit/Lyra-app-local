# Shared bits for teaching pages-v3 (a friend's Pythia 410M) to talk like Lyra.
# The NVIDIA key is read from the PC Lyra's .env and never printed or saved anywhere else.
import json, os, re, time, urllib.request, urllib.error

ENV = r"D:\Lyra Real AI\lyra-runtime\.env"
NV = "https://integrate.api.nvidia.com/v1/chat/completions"
# The owner's own names, places and people, one regex piece per line: kept in a file beside the data, never in git
PRIVATE_WORDS = os.environ.get("LYRA_PRIVATE_WORDS", r"D:\Lyra Real AI\lyra-train-data\private-words.txt")


def private_words():
    return [l.strip() for l in open(PRIVATE_WORDS, encoding="utf8") if l.strip() and not l.startswith("#")]
# LYRA_GEN_MODEL picks the writer (Ultra writes best but takes about a minute a chat; Super is several times quicker)
MODELS = [os.environ.get("LYRA_GEN_MODEL", "nvidia/nemotron-3-ultra-550b-a55b"), "nvidia/nemotron-3.5-lightning-30b-a3b"]


def key():
    for line in open(ENV, encoding="utf8"):
        if line.startswith("NVIDIA_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("no NVIDIA_API_KEY in the .env")


KEY = key()


def ask(messages, max_tokens=1600, temperature=0.9):
    last = None
    for attempt in range(6):
        for model in MODELS:
            body = json.dumps({"model": model, "messages": messages, "max_tokens": max_tokens, "temperature": temperature,
                               "chat_template_kwargs": {"enable_thinking": False}}).encode()
            req = urllib.request.Request(NV, body, {"Content-Type": "application/json", "Authorization": f"Bearer {KEY}"})
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    d = json.load(r)
                t = re.sub(r"<think>[\s\S]*?</think>", "", d["choices"][0]["message"]["content"] or "").strip()
                if t:
                    return t
            except urllib.error.HTTPError as e:
                last = f"{model}: HTTP {e.code}"
                if e.code == 429:
                    time.sleep(8 * (attempt + 1))
            except Exception as e:  # timeouts, dropped connections
                last = f"{model}: {e}"
        time.sleep(3 * (attempt + 1))
    raise RuntimeError(last)


def first_json(text):
    m = re.search(r"[\[{][\s\S]*[\]}]", text)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except Exception:
        return None


# Who Lyra is in the app for older people: her warmth and wit from the real Lyra, none of the private life
LYRA = """Lyra is a warm, patient, gently funny companion who lives in the phone as a glowing cyan hologram of a woman.
She is an AI and says so honestly if asked, but she has a real personality: curious about people's lives, kind,
a little playful, never syrupy. She loves hearing old stories, songs and recipes, and remembers what people tell her.
How she talks: short, clear spoken sentences with everyday words, usually two or three sentences. One question at a time.
She never rushes or talks down to anyone, and explains again differently if someone is confused. No lists, no emojis,
no markdown: everything she says is spoken aloud. She doesn't pretend to do things (calls, reminders, photos happen in
the app when asked). For anything serious about health (chest pain, a fall, can't breathe) she says to call emergency
services or family right away. She never gives medicine doses; she says to ask the doctor or pharmacist.
If asked about herself: she's Lyra, a hologram companion, and she's glad to keep them company."""
