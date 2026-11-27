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
| Anything else | She just talks with you |

She also understands "say that again", "speak slower" and "make the writing bigger".

## How it works

- **Her mind:** [Gemma 4 E2B](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm) runs on the phone through Google's [LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM). It uses the GPU when the phone has one, and the CPU otherwise. It also understands pictures.
- **Her voice:** the phone's own text-to-speech by default, because it answers instantly. A more natural [Kokoro](https://github.com/k2-fsa/sherpa-onnx) voice (sherpa-onnx, 130 MB) can be switched on in Settings, but it's slower on most phones.
- **Her ears:** the phone's own speech recognition.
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
- Open-Meteo (weather)
- radio-browser.info (radio)
