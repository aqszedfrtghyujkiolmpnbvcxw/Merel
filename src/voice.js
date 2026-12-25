
const MALE = /xander|male|\bman\b|david|thomas|ruben|\bluc\b/i;
const FEMALE = /ellen|claire|female|vrouw|woman|samantha|karen|moira|fiona|melanie|laura/i;
const ENHANCED = /enhanced|premium|verbeterd|verbeterde|betere kwaliteit/i;

export const DEFAULT_RATE = 0.82;
export const DEFAULT_PITCH = 1.05;
export const DEFAULT_VOLUME = 0.9;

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

function langOf(voice) {
  return (voice.lang || "").toLowerCase().replace("_", "-");
}

/**
 * Hoger = liever. Alleen Nederlandse stemmen.
 * Volgorde: nl-BE Ellen, nl-NL Claire, andere vrouwelijke nl-stemmen, overige nl-stemmen.
 * Binnen elke groep krijgt een verbeterde versie (Enhanced/Premium/verbeterd) voorrang.
 * Mannelijke stemmen (bv. Xander) worden vermeden.
 */
function scoreVoice(voice) {
  const lang = langOf(voice);
  const name = voice.name || "";
  if (!lang.startsWith("nl")) return -1;
  const male = MALE.test(name) && !FEMALE.test(name);
  let score = 0;
  if (/ellen/i.test(name) && (lang.startsWith("nl-be") || !lang.startsWith("nl-nl"))) score = 400;
  else if (/claire/i.test(name)) score = 300;
  else if (FEMALE.test(name) && !male) score = 200;
  else if (male) score = 0;
  else score = 100;
  if (ENHANCED.test(name)) score += 40;
  if (lang.startsWith("nl-be")) score += 8;
  else if (lang.startsWith("nl-nl")) score += 4;
  if (voice.localService) score += 2;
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

/** Maakt tekst geschikt om voor te lezen: geen emoji, markdown of sterretjes. */
export function cleanForSpeech(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\u20E3]/gu, " ")
    .replace(/^[ \t]*[-*+]\s+/gm, " ")
    .replace(/[*_~`#>|\\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?…;:])/g, "$1")
    .trim();
}

/**
 * Splitst in zinnen en zinsdelen (bij komma's), zodat er korte adempauzes
 * tussen de stukjes vallen. Leestekens blijven staan voor de intonatie.
 */
export function splitForSpeech(text) {
  const parts = [];
  const pieces = text.split(/(?<=[.!?…;:])\s+|(?<=,)\s+/);
  for (const piece of pieces) {
    const trimmed = piece.trim();
    if (trimmed) parts.push(trimmed);
  }
  // Te korte stukjes (bv. "Ja,") aan het volgende plakken, anders klinkt het hakkelig.
  const merged = [];
  for (const part of parts) {
    const prev = merged[merged.length - 1];
    if (prev && prev.replace(/[^\p{L}\p{N}]/gu, "").length < 4) {
      merged[merged.length - 1] = `${prev} ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged.length ? merged : [text];
}

let speakToken = 0;

export function stopSpeaking() {
  speakToken += 1;
  if (speechSupported()) window.speechSynthesis.cancel();
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

export function speak(text, { voiceURI, rate, pitch, volume, onend } = {}) {
  if (!speechSupported()) return false;
  const spoken = cleanForSpeech(text);
  if (!spoken) return false;
  stopSpeaking();
  const token = speakToken;
  const voice = resolveVoice(voiceURI);
  const chunks = splitForSpeech(spoken);
  const synth = window.speechSynthesis;

  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || "nl-BE";
    } else {
      utterance.lang = "nl-BE";
    }
    utterance.rate = clamp(rate, 0.5, 1.5, DEFAULT_RATE);
    utterance.pitch = clamp(pitch, 0.5, 1.6, DEFAULT_PITCH);
    utterance.volume = clamp(volume, 0, 1, DEFAULT_VOLUME);
    if (index === chunks.length - 1 && onend) {
      utterance.onend = () => {
        if (token === speakToken) onend();
      };
    }
    synth.speak(utterance);
  });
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
