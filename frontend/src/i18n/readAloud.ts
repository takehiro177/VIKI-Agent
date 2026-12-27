/**
 * Read-aloud strings: the first-use notice, the OS steps and the Settings rows. The OS steps
 * (`readaloud.how.*`) are shared by hands-free and the Settings field.
 */

import { defineCatalog } from "./defineCatalog";

export const catalog = defineCatalog({
  en: {
    "readaloud.notice":
      "Read aloud uses only the voices this computer's speech engine reports as installed, and " +
      "costs nothing. The browser's online voices are not used: the text goes only to that engine.",
    "readaloud.unsupported": "This browser cannot read aloud.",
    "readaloud.no_voices": "No voice for reading aloud is installed on this computer.",
    "readaloud.how.windows":
      "To add one, open Windows Settings › Time & language › Speech › Manage voices › Add " +
      "voices, then reopen VIKI Agent.",
    "readaloud.how.mac":
      "To add one, open System Settings › Accessibility › Read & Speak (Spoken Content on " +
      "earlier macOS) › System voice, then reopen VIKI Agent.",
    "readaloud.how.linux":
      "Voices come from speech-dispatcher: install it and a voice for it, such as espeak-ng, " +
      "with your distribution's package manager, then reopen VIKI Agent.",
    "readaloud.settings.loading": "Looking for installed voices…",
    "readaloud.settings.automatic": "Automatic ({voice})",
    "readaloud.settings.not_installed": "{voice} (not installed)",
    "readaloud.settings.missing": "No installed voice: {languages}",

    "settings.key.voice_read_aloud_rate.label": "Read-aloud speed",
    "settings.key.voice_read_aloud_rate.desc":
      "How fast a system voice reads replies. Natural and Voicebox voices keep their own pace. A change applies from the next reply.",
    "settings.key.voice_read_aloud_voices.label": "Read-aloud voices",
    "settings.key.voice_read_aloud_voices.desc":
      "The voice for each language. Only voices this computer's speech engine reports as " +
      "installed are listed; the browser's online voices are not used.",

    "settings.value.voice_read_aloud_rate.0.75": "0.75×",
    "settings.value.voice_read_aloud_rate.1": "1×",
    "settings.value.voice_read_aloud_rate.1.25": "1.25×",
    "settings.value.voice_read_aloud_rate.1.5": "1.5×",
    "settings.value.voice_read_aloud_rate.2": "2×",
  },
});
