# Voice

Speak to VIKI instead of typing, hear replies read aloud, or hold a full hands-free voice conversation.

## Dictation

Press the microphone to dictate. It puts your recognized words into the message box for you to review. It never sends them on its own.

Dictation needs a local speech model. If none is installed, **Settings** › **Chat** offers **Install dictation**, on Windows, macOS and Linux, with no GPU needed; the download shows its progress and can be paused and resumed.

Two models can be installed this way: a small one, about 265 MB, for English, Spanish, French, Portuguese, Russian, German and Italian, and a larger one, about 875 MB, for Japanese and 13 more languages. When the larger model finishes installing while **Settings** › **Chat** is open, **Dictation model** switches to it; if you left Settings during the download, choose it there. With only the larger model installed, Auto uses it. Without a GPU, the larger model shows no words while you speak — the text appears once you stop, and on the laptop used to measure it, a short sentence took about 10 seconds. With the NVIDIA (CUDA) dictation files, which install only from a source checkout, words show as you speak; on Apple silicon this is untested.

Check **Dictation language**, **Dictation model** and **Dictation runs on**, in **Settings** › **Chat**, to see or change what VIKI uses.

## Read aloud

Select **Read aloud** under a finished reply to hear it. Choose its voice through **Read replies aloud with**, in **Settings** › **Chat**:

| Read replies aloud with | What it does |
|---|---|
| **System voices** | Uses the voices already installed on this computer. |
| **Natural voices** | A voice pack VIKI installs for you, on Windows with an NVIDIA graphics card. Select **Install natural voices** to add it. |
| **My own Voicebox app (advanced)** | A separate program you install and run yourself. |

Once installed, pick a **Natural voice** for each language, and select **Preview** to hear it first.

While a reply is read aloud, an **AI voice** label shows beside its controls; a hands-free conversation shows it in its strip.

## Hands-free conversation

Select the round **Hands-free** button, shown in an empty message box, to start one. Its tip reads **Start voice conversation**. Press `Esc` anytime to end the conversation. It also works in VIKI's chat, in its panel, where `Alt`+`T` starts or ends it; one voice conversation runs at a time.

Hands-free starts once dictation is ready and a system voice for your dictation language is installed; with the dictation language set to Auto, any installed voice will do. Each reply is read by a system voice in that reply's own language, so a reply in a language with no installed voice is not read aloud.

Once you stop talking, the strip says **Transcribing** until your words are text, and nothing you say meanwhile is taken in. If it heard only noise, it listens again.

Open its **Voice options** chevron to switch voices. Turn on **Speak while VIKI writes** so VIKI starts speaking before it finishes a reply.

## Good to know

If a reply is not read aloud, a note beside that reply's own **Read aloud** button explains why. Below 800 pixels wide, the window hides the **Voice options** chevron to save space.

When no system voice fits, the hands-free strip explains how to add one for your operating system, with an **Open Windows voice settings** button on Windows. When dictation is not set up, the strip offers **Set up dictation…**, which opens **Settings** › **Chat**.

A natural voice starts the first time you use it, then stops again after 5 minutes unused.
