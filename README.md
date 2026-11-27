# Lyra-app-local

Fully local on the phone, no API keys.

Lyra is a face you talk to, and she does things for you. She's made for older people and people with disabilities who don't know much about phones. You open her, press the big green button, and talk.

There are no accounts, keys or settings to fill in. Everything she knows stays on the phone.

## What she does

| Say something like | What happens |
|---|---|
| "What time is it?" / "What day is it?" | She tells you, slowly and clearly |
| "What's the weather?" / "Do I need an umbrella?" | Weather for your town (she asks which town the first time) |
| "Call Maria" / "Call my daughter" | Opens the call with the number ready. If she doesn't have the number, she asks for it once and saves it |
| "Remind me to take my pills at nine every day" | A daily reminder. She says it out loud and asks until you answer "done" |
| "What are my reminders?" / "Cancel the pills reminder" | She reads them out or removes one |
| "Play the radio" / "Play some jazz" / "Next station" | Live radio, local stations first |
| "Show me a video of Frank Sinatra" | Finds it and opens YouTube |
| "Take a picture" / "Take a selfie" | Counts down and saves it to the phone's photos |
| "Look at this" / "What does this say?" | Looks through the camera and tells you what she sees, or reads it out |
| "Let me tell you about my life" | Asks gentle questions about your life and keeps every memory. "Write my story" turns them into a life story you can send to family |
| "What does serendipity mean?" / "Another word for happy" / "How do you spell necessary?" | Answers from a dictionary on the phone (WordNet), instantly and offline |
| Anything else | She just talks with you |

She also understands "say that again", "speak slower" and "make the writing bigger".

## How it works

- **Her mind:** [Gemma 4 E2B](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm) runs on the phone through Google's [LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM). It uses the GPU when the phone has one, and the CPU otherwise. It also understands pictures.
- **Her voice:** the phone's own text-to-speech by default, because it answers instantly. A more natural [Kokoro](https://github.com/k2-fsa/sherpa-onnx) voice (sherpa-onnx, 130 MB) can be switched on in Settings, but it's slower on most phones.
- **Her ears:** the phone's own speech recognition.
- **Her look:** all of her as a 3D hologram (Microsoft Rocketbox Female_Adult_01, built by `tools/rocketbox_face.py`), lip-synced to the words she speaks. Her Lyra Radio hologram face is the other choice in Settings. Her screen shows only her (tap her to talk); the buttons can be switched on in Settings.
- **Smarter thinking (optional):** with a free NVIDIA key in Settings, she uses NVIDIA's big models when online and the phone's own brain when offline. With a key, what you say is sent to NVIDIA; without one, nothing leaves the phone.
- **Her brain size:** Gemma 4 E2B on phones with 12 GB of memory or more, LFM 2.5 VL 1.6B on others, and LFM 2.5 VL 450M only if the 1.6B won't start.
- **The things she does are plain code.** It matches what you said. The AI only does the talking, so a small model can't get a call or a reminder wrong.
- **First open:** she downloads her mind (2.6 GB) once, ideally on Wi-Fi. After that she works offline. The weather, radio and YouTube need the internet.
- **Needs:** Android 7 or newer, about 3 GB free space, and ideally 6 GB of RAM or more.

The settings (⚙️) are for family or a helper: names and numbers, reminders, town, voice, text size, and what she remembers. Everything there can also be done by talking to her.

## Building

```
npm install
npx cap sync android
cd android && gradlew assembleDebug
```

Use JDK 21. The first build downloads the sherpa-onnx Android library (40 MB) into `android/app/libs`.

## Credits

- Gemma 4 E2B (Apache-2.0)
- LiteRT-LM (Apache-2.0)
- sherpa-onnx (Apache-2.0)
- Kokoro (Apache-2.0)
- Microsoft Rocketbox avatars (MIT)
- three.js (MIT)
- WordNet 3.0, Princeton University (WordNet licence)
- Open-Meteo (weather)
- radio-browser.info (radio)
