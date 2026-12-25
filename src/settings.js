import { defaultModelKey } from "./models.js";

const KEY = "merel-settings-v1";

const defaults = () => ({
  modelKey: defaultModelKey(),
  autoRead: false,
  voiceURI: "",
  voiceRate: 0.82,
  voicePitch: 1.05,
  onboarded: false,
});

export function loadSettings() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaults();
    return { ...defaults(), ...JSON.parse(raw) };
  } catch {
    return defaults();
  }
}

export function saveSettings(settings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
