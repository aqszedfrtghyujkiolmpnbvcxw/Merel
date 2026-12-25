import { plainText } from "./markdown.js";

const MALE = /xander|male|man\b|david|thomas|ruben|luc\b/i;
const FEMALE = /ellen|claire|female|vrouw|woman|samantha|karen|moira|fiona|melanie|laura/i;

export function speechSupported() {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function recognitionSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function listVoices() {
  if (!speechSupported()) return [];
  return window.speechSynthesis.getVoices() || [];
}

function scoreVoice(voice) {
  const lang = (voice.lang || "").toLowerCase().replace("_", "-");
  const name = voice.name || "";
  let score = 0;
  if (lang === "nl-be" || lang.startsWith("nl-be")) score += 80;
  else if (lang === "nl-nl" || lang.startsWith("nl-nl")) score += 60;
  else if (lang.startsWith("nl")) score += 40;
  else return -1;
  if (FEMALE.test(name)) score += 25;
  if (MALE.test(name)) score -= 20;
  if (voice.localService) score += 4;
  return score;
}

export function pickDefaultVoice(voices = listVoices()) {
  const ranked = voices
    .map((voice) => ({ voice, score: scoreVoice(voice) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score);
  return ranked[0]?.voice || null;
}

export function resolveVoice(voiceURI) {
  const voices = listVoices();
  if (voiceURI) {
    const chosen = voices.find((voice) => voice.voiceURI === voiceURI);
    if (chosen) return chosen;
  }
  return pickDefaultVoice(voices);
}

export function stopSpeaking() {
  if (speechSupported()) window.speechSynthesis.cancel();
}

export function speak(text, { voiceURI, onend } = {}) {
  if (!speechSupported()) return false;
  const spoken = plainText(text);
  if (!spoken) return false;
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(spoken);
  const voice = resolveVoice(voiceURI);
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || "nl-BE";
  } else {
    utterance.lang = "nl-BE";
  }
  utterance.rate = 0.9;
  utterance.pitch = 0.88;
  utterance.volume = 1;
  if (onend) utterance.onend = onend;
  window.speechSynthesis.speak(utterance);
  return true;
}

export function createRecognizer({ onText, onEnd, onError }) {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.lang = "nl-BE";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.onresult = (event) => {
    let text = "";
    for (let i = 0; i < event.results.length; i += 1) {
      text += event.results[i][0].transcript;
    }
    onText?.(text, event.results[event.results.length - 1].isFinal);
  };
  recognition.onerror = (event) => onError?.(event.error || "fout");
  recognition.onend = () => onEnd?.();
  return recognition;
}

export function warmVoices(callback) {
  if (!speechSupported()) {
    callback([]);
    return;
  }
  const emit = () => callback(listVoices());
  emit();
  window.speechSynthesis.addEventListener("voiceschanged", emit);
}
