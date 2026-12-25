import "./styles.css";
import { GREETING, SYSTEM_PROMPT, ensureSchatje } from "./persona.js";
import { MODELS, detectBackend, resolveModel } from "./models.js";
import { loadSettings, saveSettings } from "./settings.js";
import {
  deleteConversation,
  getConversation,
  listConversations,
  newId,
  saveConversation,
} from "./db.js";
import { renderMarkdown } from "./markdown.js";
import { buildModelMessages, generateReply, loadEngine, stopGeneration, unloadEngine } from "./engine.js";
import {
  VISION_DOWNLOAD_LABEL,
  describeImage,
  downscaleImage,
  hasVisionConsent,
  isVisionModelCached,
  setVisionConsent,
  unloadVision,
} from "./vision.js";
import {
  cleanupOldCaches,
  clearDownloadedModels,
  estimateStorage,
  formatBytes,
  logStorage,
  requestPersistentStorage,
} from "./storage.js";
import {
  createRecognizer,
  recognitionSupported,
  speak,
  speechSupported,
  stopSpeaking,
  warmVoices,
} from "./voice.js";
import {
  loadLock,
  pinLooksValid,
  platformPasskeyAvailable,
  registerPasskey,
  savePin,
  unlockWithPasskey,
  unlockWithPin,
} from "./lock.js";

const $ = (id) => document.getElementById(id);

const state = {
  settings: loadSettings(),
  backend: null,
  conversations: [],
  current: null,
  busy: false,
  loading: false,
  voices: [],
  recognizer: null,
  listening: false,
  renameId: null,
  unlocked: false,
  lockSetup: false,
  hiddenAt: 0,
  appStarted: false,
  pendingPhoto: null,
};

const LOCK_AFTER_MS = 60_000;
let unlockWait = null;
let unlockPromise = null;

function setAppHeight() {
  const height = window.visualViewport?.height || window.innerHeight;
  document.documentElement.style.setProperty("--app-height", `${height}px`);
}

function show(el, on) {
  el.hidden = !on;
}

function setLockError(text) {
  $("lock-error").textContent = text || "";
  show($("lock-error"), Boolean(text));
}

function hideAppForLock() {
  show($("shell"), false);
  show($("gate"), false);
  show($("settings"), false);
  show($("rename-sheet"), false);
  show($("fatal"), false);
  stopSpeaking();
}

async function renderLockScreen() {
  const record = loadLock();
  const passkeyReady = await platformPasskeyAvailable();
  setLockError("");
  $("lock-pin").value = "";
  $("lock-pin-confirm").value = "";
  show($("lock"), true);
  show($("lock-use-pin"), false);

  if (!record) {
    state.lockSetup = true;
    $("lock-title").textContent = "Beveilig Merel";
    if (passkeyReady) {
      $("lock-lead").textContent = "Zet Face ID aan. Daarna zie je je gesprekken pas na ontgrendelen.";
      $("lock-face").textContent = "Zet Face ID aan";
      show($("lock-face"), true);
      show($("lock-pin-form"), false);
      show($("lock-use-pin"), true);
    } else {
      $("lock-lead").textContent = "Face ID is hier niet beschikbaar. Kies een pincode van 4 tot 8 cijfers.";
      show($("lock-face"), false);
      show($("lock-pin-form"), true);
      show($("lock-pin-confirm-wrap"), true);
      $("lock-pin-submit").textContent = "Pincode bewaren";
    }
    return;
  }

  state.lockSetup = false;
  $("lock-title").textContent = "Merel is vergrendeld";
  if (record.method === "passkey") {
    $("lock-lead").textContent = "Ontgrendel om je gesprekken te zien.";
    $("lock-face").textContent = "Ontgrendel met Face ID";
    show($("lock-face"), true);
    show($("lock-pin-form"), false);
  } else {
    $("lock-lead").textContent = "Voer je pincode in.";
    show($("lock-face"), false);
    show($("lock-pin-form"), true);
    show($("lock-pin-confirm-wrap"), false);
    $("lock-pin-submit").textContent = "Ontgrendel";
  }
}

function finishUnlock() {
  state.unlocked = true;
  show($("lock"), false);
  if (unlockWait) {
    const resolve = unlockWait;
    unlockWait = null;
    unlockPromise = null;
    resolve();
  }
}

function requireUnlock() {
  if (state.unlocked) return Promise.resolve();
  if (!unlockWait) {
    hideAppForLock();
    renderLockScreen();
    unlockPromise = new Promise((resolve) => {
      unlockWait = resolve;
    });
  }
  return unlockPromise;
}

async function lockNow() {
  if (!state.unlocked && !loadLock()) return;
  state.unlocked = false;
  await requireUnlock();
  if (state.appStarted) await resumeAfterUnlock();
}

async function resumeAfterUnlock() {
  if (state.settings.onboarded) {
    show($("gate"), true);
    $("gate-start").hidden = true;
    const ok = await ensureModel();
    $("gate-start").hidden = false;
    if (ok) await enterApp();
  } else {
    updateGateCopy();
    show($("gate"), true);
  }
}

function setStatus(text) {
  $("brand-status").textContent = text;
}

function friendlyError(error) {
  const message = String(error?.message || error || "");
  if (/webgpu|gpu|adapter/i.test(message)) {
    return "Dit toestel kan het model niet op de grafische chip draaien. Probeer Safari of Chrome bij te werken, of open Merel op een recenter toestel.";
  }
  if (/memory|oom|allocate/i.test(message)) {
    return "Er is te weinig geheugen vrij. Sluit andere apps, kies het kleine model en probeer opnieuw.";
  }
  if (/network|fetch|failed to fetch|load/i.test(message)) {
    return "Het downloaden is mislukt. Controleer je internet en probeer opnieuw. Daarna kan Merel offline verder.";
  }
  return "Er ging iets mis bij het laden van Merel. Probeer het opnieuw. Als het blijft mislukken, is dit toestel of deze browser waarschijnlijk te beperkt.";
}

async function refreshList() {
  state.conversations = await listConversations();
  renderList();
}

function renderList() {
  const list = $("chat-list");
  list.innerHTML = "";
  if (!state.conversations.length) {
    const empty = document.createElement("p");
    empty.className = "help";
    empty.textContent = "Nog geen gesprekken.";
    list.append(empty);
    return;
  }
  for (const chat of state.conversations) {
    const item = document.createElement("article");
    item.className = "chat-item" + (state.current?.id === chat.id ? " active" : "");
    const open = document.createElement("button");
    open.className = "title";
    open.type = "button";
    open.textContent = chat.title || "Gesprek";
    open.addEventListener("click", () => openChat(chat.id));
    const meta = document.createElement("div");
    meta.className = "chat-meta";
    const date = document.createElement("span");
    date.textContent = new Date(chat.updatedAt).toLocaleString("nl-BE", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    const actions = document.createElement("span");
    const rename = document.createElement("button");
    rename.type = "button";
    rename.textContent = "Hernoem";
    rename.addEventListener("click", () => startRename(chat.id, chat.title));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Verwijder";
    remove.addEventListener("click", () => removeChat(chat.id));
    actions.append(rename, document.createTextNode(" · "), remove);
    meta.append(date, actions);
    item.append(open, meta);
    list.append(item);
  }
}

const photoUrls = new WeakMap();
function photoUrl(message) {
  if (typeof message.image === "string") return message.image;
  if (!photoUrls.has(message)) photoUrls.set(message, URL.createObjectURL(message.image));
  return photoUrls.get(message);
}

function renderMessages() {
  const root = $("messages");
  root.innerHTML = "";
  const messages = state.current?.messages || [];
  for (const message of messages) {
    root.append(messageBubble(message));
  }
  root.scrollTop = root.scrollHeight;
}

function messageBubble(message) {
  const bubble = document.createElement("article");
  bubble.className = `bubble ${message.role}`;
  bubble.dataset.id = message.id;
  if (message.role === "assistant") {
    bubble.innerHTML = renderMarkdown(message.content || "…");
    const speakBtn = document.createElement("button");
    speakBtn.type = "button";
    speakBtn.className = "speak-btn";
    speakBtn.textContent = "Lees voor";
    speakBtn.addEventListener("click", () => speak(message.content, voiceOptions()));
    bubble.append(speakBtn);
  } else {
    if (message.image) {
      const img = document.createElement("img");
      img.className = "bubble-photo";
      img.alt = "Foto";
      img.src = photoUrl(message);
      bubble.append(img);
    }
    if (message.content) {
      const text = document.createElement("span");
      text.textContent = message.content;
      bubble.append(text);
    }
  }
  return bubble;
}

function updateAssistantBubble(id, content) {
  const bubble = $("messages").querySelector(`[data-id="${id}"]`);
  if (!bubble) return;
  const speakBtn = bubble.querySelector(".speak-btn");
  bubble.innerHTML = renderMarkdown(content || "…");
  if (speakBtn) bubble.append(speakBtn);
  $("messages").scrollTop = $("messages").scrollHeight;
}

async function persistCurrent() {
  if (!state.current) return;
  state.current.updatedAt = Date.now();
  await saveConversation(state.current);
  await refreshList();
}

async function createChat({ speakGreeting = true } = {}) {
  const chat = {
    id: newId(),
    title: "Nieuw gesprek",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [
      {
        id: newId(),
        role: "assistant",
        content: GREETING,
        createdAt: Date.now(),
      },
    ],
  };
  await saveConversation(chat);
  state.current = chat;
  await refreshList();
  renderMessages();
  closeSidebar();
  if (speakGreeting && state.settings.autoRead) {
    speak(GREETING, voiceOptions());
  }
  return chat;
}

async function openChat(id) {
  const chat = await getConversation(id);
  if (!chat) return;
  state.current = chat;
  renderList();
  renderMessages();
  closeSidebar();
}

async function removeChat(id) {
  const ok = window.confirm("Dit gesprek verwijderen?");
  if (!ok) return;
  await deleteConversation(id);
  if (state.current?.id === id) state.current = null;
  await refreshList();
  if (!state.current) {
    if (state.conversations[0]) await openChat(state.conversations[0].id);
    else await createChat({ speakGreeting: false });
  } else {
    renderMessages();
  }
}

function startRename(id, title) {
  state.renameId = id;
  $("rename-input").value = title || "";
  show($("rename-sheet"), true);
  $("rename-input").focus();
}

function openSidebar() {
  $("sidebar").classList.add("open");
  show($("scrim"), true);
}

function closeSidebar() {
  $("sidebar").classList.remove("open");
  show($("scrim"), false);
}

function setBusy(busy) {
  state.busy = busy;
  show($("send-btn"), !busy);
  show($("stop-btn"), busy);
  $("input").disabled = busy;
  setStatus(busy ? "Merel schrijft…" : "Klaar voor jou");
}

function autoSize() {
  const input = $("input");
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

function setPhotoPreview(blob) {
  state.pendingPhoto = blob;
  const preview = $("photo-preview");
  const thumb = $("photo-thumb");
  if (thumb.dataset.url) URL.revokeObjectURL(thumb.dataset.url);
  if (blob) {
    const url = URL.createObjectURL(blob);
    thumb.src = url;
    thumb.dataset.url = url;
    preview.hidden = false;
  } else {
    thumb.removeAttribute("src");
    delete thumb.dataset.url;
    preview.hidden = true;
  }
}

function visionProgressText(report) {
  if (report && report.status === "progress" && report.total) {
    const pct = Math.round((report.loaded / report.total) * 100);
    return `Merel downloadt het fotomodel… ${pct}%`;
  }
  return null;
}

/** Bekijkt de foto met het fotomodel. Geeft een Engelse beschrijving of null als het niet lukt. */
async function lookAtPhoto(blob, assistant) {
  const cached = await isVisionModelCached();
  if (!cached && !hasVisionConsent()) {
    const ok = window.confirm(
      `Om foto's te bekijken moet Merel eenmalig ~${VISION_DOWNLOAD_LABEL} downloaden. Doorgaan?`,
    );
    if (!ok) return null;
    setVisionConsent(true);
  }
  const showStatus = (text) => {
    assistant.content = text;
    updateAssistantBubble(assistant.id, text);
    setStatus(text);
  };
  showStatus(cached ? "Merel bekijkt je foto…" : `Merel downloadt het fotomodel (~${VISION_DOWNLOAD_LABEL})…`);
  try {
    // Geef eerst het geheugen van het chatmodel vrij, zodat er op een iPhone ruimte is voor het fotomodel.
    await unloadEngine();
    const description = await describeImage(blob, {
      onProgress: (report) => {
        const text = visionProgressText(report);
        if (text) showStatus(text);
      },
      onStatus: () => showStatus("Merel bekijkt je foto…"),
    });
    return description || null;
  } catch (error) {
    console.info("[Merel] Foto bekijken mislukt:", error);
    return null;
  } finally {
    unloadVision();
  }
}

async function sendMessage(text) {
  const content = text.trim();
  const photo = state.pendingPhoto;
  if ((!content && !photo) || state.busy || !state.current) return;
  stopSpeaking();
  const userMessage = { id: newId(), role: "user", content, createdAt: Date.now() };
  if (photo) userMessage.image = photo;
  setPhotoPreview(null);
  state.current.messages.push(userMessage);
  if (state.current.title === "Nieuw gesprek") {
    state.current.title = content ? content.slice(0, 42) : "Foto";
  }
  const assistant = { id: newId(), role: "assistant", content: "", createdAt: Date.now() };
  state.current.messages.push(assistant);
  $("input").value = "";
  autoSize();
  renderMessages();
  await persistCurrent();
  setBusy(true);

  try {
    if (photo) {
      const description = await lookAtPhoto(photo, assistant);
      userMessage.photoDescription = description;
      await persistCurrent();
      assistant.content = "…";
      updateAssistantBubble(assistant.id, "…");
      await loadEngine({
        choiceKey: state.settings.modelKey,
        backend: state.backend,
        onProgress: ({ text }) => setStatus(text),
      });
    }
    const history = state.current.messages.filter((message) => message.id !== assistant.id);
    const reply = await generateReply({
      messages: buildModelMessages(SYSTEM_PROMPT, history),
      onToken: (partial) => {
        assistant.content = partial;
        updateAssistantBubble(assistant.id, partial);
      },
    });
    if (photo && !userMessage.photoDescription) {
      assistant.content = "Schatje, ik kan je foto nu niet goed zien, maar wat lief dat je hem met mij deelt.";
    } else {
      assistant.content = reply ? ensureSchatje(reply) : "Ik ben even stilgevallen, schatje. Probeer het nog eens?";
    }
    updateAssistantBubble(assistant.id, assistant.content);
    await persistCurrent();
    if (state.settings.autoRead) speak(assistant.content, voiceOptions());
  } catch (error) {
    assistant.content =
      photo && !userMessage.photoDescription
        ? "Schatje, ik kan je foto nu niet goed zien, maar wat lief dat je hem met mij deelt."
        : friendlyError(error);
    updateAssistantBubble(assistant.id, assistant.content);
    await persistCurrent();
  } finally {
    setBusy(false);
    renderMessages();
  }
}

function voiceOptions() {
  return {
    voiceURI: state.settings.voiceURI,
    rate: state.settings.voiceRate,
    pitch: state.settings.voicePitch,
  };
}

function formatSlider(value) {
  return Number(value).toFixed(2).replace(".", ",");
}

function syncVoiceSliders() {
  $("voice-rate").value = state.settings.voiceRate;
  $("voice-pitch").value = state.settings.voicePitch;
  $("voice-rate-value").textContent = formatSlider(state.settings.voiceRate);
  $("voice-pitch-value").textContent = formatSlider(state.settings.voicePitch);
}

function fillVoices(voices) {
  state.voices = voices;
  const select = $("voice-select");
  const current = state.settings.voiceURI;
  select.innerHTML = "";
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = "Automatisch";
  select.append(auto);
  const dutch = voices.filter((voice) => (voice.lang || "").toLowerCase().startsWith("nl"));
  const rest = voices.filter((voice) => !(voice.lang || "").toLowerCase().startsWith("nl"));
  for (const voice of [...dutch, ...rest]) {
    const option = document.createElement("option");
    option.value = voice.voiceURI;
    option.textContent = `${voice.name} (${voice.lang})`;
    select.append(option);
  }
  select.value = current;
  if (!speechSupported()) {
    select.disabled = true;
    $("auto-read").disabled = true;
  }
}

async function updateStorageInfo() {
  const el = $("storage-info");
  if (!el) return;
  const info = await estimateStorage();
  if (!info) {
    el.textContent = "Opslag: onbekend op dit toestel.";
    return;
  }
  let persisted = false;
  try {
    persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  } catch {
    persisted = false;
  }
  const visionStored = await isVisionModelCached();
  el.textContent = `Opslag: ${formatBytes(info.usage)} gebruikt van ${formatBytes(info.quota)}${persisted ? " (beschermd tegen wissen)" : ""}. Fotomodel: ${visionStored ? "gedownload" : `nog niet gedownload (~${VISION_DOWNLOAD_LABEL}, pas bij je eerste foto)`}`;
}

function syncSettingsForm() {
  for (const input of document.querySelectorAll('input[name="model"]')) {
    input.checked = input.value === state.settings.modelKey;
  }
  $("auto-read").checked = state.settings.autoRead;
  $("voice-select").value = state.settings.voiceURI;
  const resolved = state.backend ? resolveModel(state.settings.modelKey, state.backend) : null;
  $("model-help").textContent = resolved
    ? `${MODELS[state.settings.modelKey].detail} Download via ${resolved.engine === "webllm" ? "WebGPU" : "de tragere reservemodus"}: ${resolved.downloadLabel}.`
    : MODELS[state.settings.modelKey].detail;
}

function updateGateCopy() {
  const resolved = resolveModel(state.settings.modelKey, state.backend);
  $("gate-size").textContent = resolved.downloadLabel;
  $("gate-lead").textContent =
    state.backend.kind === "webgpu"
      ? "Ik draai helemaal op je eigen toestel. Even geduld bij de eerste download, daarna ben ik er voor jou."
      : "Je browser heeft geen WebGPU, dus ik gebruik een tragere reservemodus. Het blijft gratis en privé, maar antwoorden kunnen langer duren.";
}

async function ensureModel() {
  state.loading = true;
  show($("gate-progress"), true);
  show($("gate-error"), false);
  $("gate-start").disabled = true;
  try {
    await loadEngine({
      choiceKey: state.settings.modelKey,
      backend: state.backend,
      onProgress: ({ text, progress }) => {
        $("gate-status").textContent = text;
        if (typeof progress === "number") {
          $("gate-bar").style.width = `${Math.max(2, Math.round(progress * 100))}%`;
        }
        setStatus(text);
      },
    });
    state.settings.onboarded = true;
    saveSettings(state.settings);
    return true;
  } catch (error) {
    $("gate-error").textContent = friendlyError(error);
    show($("gate-error"), true);
    $("gate-start").disabled = false;
    $("gate-start").textContent = "Opnieuw proberen";
    return false;
  } finally {
    state.loading = false;
  }
}

async function enterApp() {
  show($("gate"), false);
  show($("shell"), true);
  await refreshList();
  if (state.conversations[0]) await openChat(state.conversations[0].id);
  else await createChat({ speakGreeting: true });
  setStatus("Klaar voor jou");
}

function setupMic() {
  if (!recognitionSupported()) {
    show($("mic-btn"), false);
    return;
  }
  show($("mic-btn"), true);
  state.recognizer = createRecognizer({
    onText: (text) => {
      $("input").value = text;
      autoSize();
    },
    onEnd: () => {
      state.listening = false;
      $("mic-btn").classList.remove("listening");
    },
    onError: () => {
      state.listening = false;
      $("mic-btn").classList.remove("listening");
    },
  });
}

function bind() {
  $("gate-start").addEventListener("click", async () => {
    await requestPersistentStorage();
    const ok = await ensureModel();
    if (ok) await enterApp();
  });

  $("open-sidebar").addEventListener("click", openSidebar);
  $("close-sidebar").addEventListener("click", closeSidebar);
  $("scrim").addEventListener("click", closeSidebar);
  $("new-chat").addEventListener("click", () => createChat({ speakGreeting: true }));

  $("photo-btn").addEventListener("click", () => $("photo-input").click());
  $("photo-input").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      setPhotoPreview(await downscaleImage(file, 768));
    } catch {
      window.alert("Deze foto kon niet gelezen worden. Probeer een andere foto.");
    }
  });
  $("photo-remove").addEventListener("click", () => setPhotoPreview(null));

  $("composer").addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage($("input").value);
  });
  $("input").addEventListener("input", autoSize);
  $("input").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage($("input").value);
    }
  });
  $("stop-btn").addEventListener("click", () => {
    stopGeneration();
    stopSpeaking();
  });

  $("mic-btn").addEventListener("click", () => {
    if (!state.recognizer || state.busy) return;
    if (state.listening) {
      state.recognizer.stop();
      return;
    }
    try {
      state.recognizer.start();
      state.listening = true;
      $("mic-btn").classList.add("listening");
    } catch {
      state.listening = false;
    }
  });

  $("open-settings").addEventListener("click", () => {
    fillVoices(state.voices.length ? state.voices : []);
    if (speechSupported()) fillVoices(window.speechSynthesis.getVoices() || []);
    syncSettingsForm();
    syncVoiceSliders();
    updateStorageInfo();
    show($("settings"), true);
  });
  $("close-settings").addEventListener("click", () => show($("settings"), false));
  $("settings").addEventListener("click", (event) => {
    if (event.target === $("settings")) show($("settings"), false);
  });
  $("auto-read").addEventListener("change", () => {
    state.settings.autoRead = $("auto-read").checked;
    saveSettings(state.settings);
  });
  $("voice-rate").addEventListener("input", () => {
    state.settings.voiceRate = Number($("voice-rate").value);
    $("voice-rate-value").textContent = formatSlider(state.settings.voiceRate);
    saveSettings(state.settings);
  });
  $("voice-pitch").addEventListener("input", () => {
    state.settings.voicePitch = Number($("voice-pitch").value);
    $("voice-pitch-value").textContent = formatSlider(state.settings.voicePitch);
    saveSettings(state.settings);
  });
  $("voice-test").addEventListener("click", () => {
    speak("Hey schatje, ik heb je gemist.", voiceOptions());
  });
  $("voice-select").addEventListener("change", () => {
    state.settings.voiceURI = $("voice-select").value;
    saveSettings(state.settings);
  });
  for (const input of document.querySelectorAll('input[name="model"]')) {
    input.addEventListener("change", () => {
      if (input.checked) {
        state.settings.modelKey = input.value;
        saveSettings(state.settings);
        syncSettingsForm();
        updateGateCopy();
      }
    });
  }
  $("apply-model").addEventListener("click", async () => {
    show($("settings"), false);
    show($("shell"), false);
    show($("gate"), true);
    $("gate-start").hidden = true;
    const ok = await ensureModel();
    $("gate-start").hidden = false;
    if (ok) await enterApp();
  });

  $("rename-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = $("rename-input").value.trim();
    if (state.renameId && title) {
      const chat = await getConversation(state.renameId);
      if (chat) {
        chat.title = title;
        chat.updatedAt = Date.now();
        await saveConversation(chat);
        if (state.current?.id === chat.id) state.current = chat;
        await refreshList();
      }
    }
    show($("rename-sheet"), false);
  });
  $("close-rename").addEventListener("click", () => show($("rename-sheet"), false));

  $("lock-face").addEventListener("click", async () => {
    setLockError("");
    try {
      if (state.lockSetup) await registerPasskey();
      else await unlockWithPasskey();
      finishUnlock();
    } catch {
      setLockError("Face ID is niet gelukt. Probeer opnieuw.");
      if (state.lockSetup) show($("lock-use-pin"), true);
    }
  });

  $("lock-use-pin").addEventListener("click", () => {
    setLockError("");
    show($("lock-face"), false);
    show($("lock-use-pin"), false);
    show($("lock-pin-form"), true);
    show($("lock-pin-confirm-wrap"), true);
    $("lock-lead").textContent = "Kies een pincode van 4 tot 8 cijfers.";
    $("lock-pin-submit").textContent = "Pincode bewaren";
    $("lock-pin").focus();
  });

  $("lock-pin-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const pin = $("lock-pin").value.trim();
    if (state.lockSetup) {
      const confirm = $("lock-pin-confirm").value.trim();
      if (!pinLooksValid(pin)) {
        setLockError("Gebruik 4 tot 8 cijfers.");
        return;
      }
      if (pin !== confirm) {
        setLockError("De pincodes zijn niet gelijk.");
        return;
      }
      await savePin(pin);
      finishUnlock();
      return;
    }
    const ok = await unlockWithPin(pin);
    if (!ok) {
      setLockError("Die pincode klopt niet.");
      return;
    }
    finishUnlock();
  });

  $("clear-models").addEventListener("click", async () => {
    const sure = window.confirm(
      "Alle gedownloade modellen wissen? Je gesprekken blijven bewaard. Merel wordt daarna opnieuw gedownload.",
    );
    if (!sure) return;
    $("clear-models").disabled = true;
    try {
      await clearDownloadedModels();
      setVisionConsent(false);
    } finally {
      window.location.reload();
    }
  });

  $("lock-now").addEventListener("click", () => {
    show($("settings"), false);
    lockNow();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      state.hiddenAt = Date.now();
      return;
    }
    if (state.unlocked && state.hiddenAt && Date.now() - state.hiddenAt >= LOCK_AFTER_MS) {
      lockNow();
    }
    state.hiddenAt = 0;
  });
}

async function boot() {
  setAppHeight();
  window.visualViewport?.addEventListener("resize", setAppHeight);
  window.visualViewport?.addEventListener("scroll", setAppHeight);
  window.addEventListener("resize", setAppHeight);

  requestPersistentStorage().then(() => logStorage("start"));

  if ("serviceWorker" in navigator) {
    const appBase = new URL("./", document.baseURI);
    navigator.serviceWorker.register(new URL("sw.js", appBase), { scope: appBase.pathname }).catch(() => {});
  }

  warmVoices(fillVoices);
  bind();
  setupMic();

  await requireUnlock();

  state.backend = await detectBackend();
  if (state.backend.kind === "none") {
    $("fatal-text").textContent =
      "Deze browser kan Merel niet draaien. Open de app in een recente Safari of Chrome, liefst op een toestel dat WebGPU of WebAssembly ondersteunt.";
    show($("fatal"), true);
    return;
  }

  // Ruim oude Cache API-kopieën van het model op. In de reservemodus (WASM) is
  // transformers-cache de enige kopie, dus die blijft dan staan.
  await cleanupOldCaches({ keepTransformersCache: state.backend.kind !== "webgpu" });
  await logStorage("na opruimen");

  state.appStarted = true;
  await resumeAfterUnlock();
}

boot();
