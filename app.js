const widgetEl = document.querySelector("#ai-widget");
const launcherEl = document.querySelector("#widget-launcher");
const closeEl = document.querySelector("#close-widget");
const panelEl = document.querySelector("#widget-panel");
const formEl = document.querySelector("#chat-form");
const inputEl = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const voiceButton = document.querySelector("#voice-button");
const conversationEl = document.querySelector("#conversation");

const VOICE_PLAYBACK_RATE = 1.4;
const API_BASE_URL = String(window.MAISON_DENEM_API_URL || "").replace(/\/$/, "");
const history = [];
let mediaRecorder = null;
let activeStream = null;
let audioChunks = [];
let recordingTimeout = null;
let isRecording = false;

launcherEl.addEventListener("click", () => openWidget());
closeEl.addEventListener("click", () => closeWidget());

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && widgetEl.classList.contains("is-open")) {
    closeWidget();
  }
});

formEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitQuestion();
});

if (canRecordAudio()) {
  voiceButton.addEventListener("click", async () => {
    if (isRecording) {
      stopRecording();
      return;
    }
    await startRecording();
  });
} else {
  voiceButton.disabled = true;
  voiceButton.title = "Le micro n'est pas disponible dans ce navigateur.";
}

inputEl.addEventListener("keydown", async (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    await submitQuestion();
  }
});

inputEl.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 120)}px`;
});

function openWidget() {
  widgetEl.classList.add("is-open");
  launcherEl.setAttribute("aria-expanded", "true");
  panelEl.setAttribute("aria-hidden", "false");
  window.setTimeout(() => inputEl.focus(), 120);
}

function closeWidget() {
  widgetEl.classList.remove("is-open");
  launcherEl.setAttribute("aria-expanded", "false");
  panelEl.setAttribute("aria-hidden", "true");
  launcherEl.focus();
}

async function submitQuestion() {
  const message = inputEl.value.trim();
  if (!message || sendButton.disabled || isRecording) return;

  inputEl.value = "";
  inputEl.style.height = "auto";
  setLoading(true);

  const requestHistory = history.slice(-8);
  renderMessage("user", message);
  const loadingNode = renderMessage("assistant loading", "Je vérifie auprès de la maison...");
  pushHistory("user", message);

  try {
    const response = await fetch(getApiEndpoint("chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        history: requestHistory,
      }),
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Erreur API");

    loadingNode.remove();
    renderMessage("assistant", data.answer);
    pushHistory("assistant", data.answer);
  } catch (error) {
    loadingNode.remove();
    renderMessage("assistant", `Je n'arrive pas à répondre pour le moment. ${error.message}`);
  } finally {
    setLoading(false);
    inputEl.focus();
  }
}

async function startRecording() {
  if (sendButton.disabled) return;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    const mimeType = getSupportedAudioMimeType();
    const options = mimeType ? { mimeType } : undefined;
    mediaRecorder = new MediaRecorder(stream, options);
    activeStream = stream;
    audioChunks = [];

    mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data?.size) audioChunks.push(event.data);
    });

    mediaRecorder.addEventListener("stop", async () => {
      const recordedChunks = audioChunks;
      const recordedType = mediaRecorder?.mimeType || mimeType || "audio/webm";
      cleanupRecording();

      if (!recordedChunks.length) {
        renderMessage("assistant", "Je n'ai pas reçu de message vocal. Vous pouvez réessayer.");
        return;
      }

      const audioBlob = new Blob(recordedChunks, { type: recordedType });
      if (audioBlob.size < 300) {
        renderMessage("assistant", "Le message vocal est trop court. Pouvez-vous le répéter ?");
        return;
      }

      await submitVoice(audioBlob);
    });

    mediaRecorder.start();
    setRecording(true);
    inputEl.placeholder = "Parlez, je vous écoute...";
    recordingTimeout = window.setTimeout(() => stopRecording(), 30000);
  } catch (error) {
    cleanupRecording();
    renderMessage("assistant", `Je n'arrive pas à ouvrir le micro. ${error.message}`);
  }
}

function stopRecording() {
  if (!mediaRecorder || mediaRecorder.state === "inactive") {
    cleanupRecording();
    return;
  }
  mediaRecorder.stop();
}

async function submitVoice(audioBlob) {
  setLoading(true);
  const requestHistory = history.slice(-8);
  const loadingNode = renderMessage("assistant loading", "Je vous écoute...");

  try {
    const audioBase64 = await blobToBase64(audioBlob);
    const response = await fetch(getApiEndpoint("voice"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioBase64,
        mimeType: audioBlob.type,
        history: requestHistory,
      }),
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Erreur API vocale");

    loadingNode.remove();
    renderMessage("user", data.transcript);
    const assistantNode = renderMessage("assistant", data.answer);
    pushHistory("user", data.transcript);
    pushHistory("assistant", data.answer);
    await playAssistantAudio(data.audio, assistantNode);
  } catch (error) {
    loadingNode.remove();
    renderMessage("assistant", `Je n'arrive pas à répondre en vocal pour le moment. ${error.message}`);
  } finally {
    setLoading(false);
    inputEl.focus();
  }
}

function renderMessage(className, text) {
  const node = document.createElement("div");
  node.className = `message ${className}`;
  if (className === "assistant") {
    node.innerHTML = renderMarkdown(text);
  } else {
    node.textContent = text;
  }
  conversationEl.append(node);
  conversationEl.scrollTop = conversationEl.scrollHeight;
  return node;
}

function getApiEndpoint(action) {
  if (API_BASE_URL) return `${API_BASE_URL}/${action}`;
  return `/api/${action}`;
}

function renderMarkdown(markdown) {
  const lines = String(markdown || "").trim().split(/\r?\n/);
  const html = [];
  let inList = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      continue;
    }

    const bullet = line.match(/^[-•]\s+(.+)$/);
    if (bullet) {
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${renderInlineMarkdown(bullet[1])}</li>`);
      continue;
    }

    if (inList) {
      html.push("</ul>");
      inList = false;
    }
    html.push(`<p>${renderInlineMarkdown(line)}</p>`);
  }

  if (inList) html.push("</ul>");
  return html.join("");
}

function renderInlineMarkdown(value) {
  return escapeHtml(value)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>");
}

async function playAssistantAudio(audioPayload, messageNode) {
  if (!audioPayload?.base64 || !audioPayload?.mimeType) return;

  const audio = new Audio(`data:${audioPayload.mimeType};base64,${audioPayload.base64}`);
  audio.playbackRate = VOICE_PLAYBACK_RATE;
  try {
    await audio.play();
  } catch {
    const replayButton = document.createElement("button");
    replayButton.className = "audio-replay";
    replayButton.type = "button";
    replayButton.textContent = "Écouter la réponse";
    replayButton.addEventListener("click", () => {
      const replayAudio = new Audio(`data:${audioPayload.mimeType};base64,${audioPayload.base64}`);
      replayAudio.playbackRate = VOICE_PLAYBACK_RATE;
      replayAudio.play().catch(() => {});
    });
    messageNode.append(replayButton);
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pushHistory(role, content) {
  history.push({ role, content });
  while (history.length > 10) history.shift();
}

function setLoading(isLoading) {
  sendButton.disabled = isLoading;
  inputEl.disabled = isLoading;
  voiceButton.disabled = isLoading || !canRecordAudio();
  formEl.classList.toggle("is-loading", isLoading);
}

function setRecording(recording) {
  isRecording = recording;
  voiceButton.classList.toggle("is-recording", recording);
  voiceButton.setAttribute(
    "aria-label",
    recording ? "Arrêter l'enregistrement vocal" : "Parler à l'assistant",
  );
}

function cleanupRecording() {
  window.clearTimeout(recordingTimeout);
  recordingTimeout = null;
  setRecording(false);
  inputEl.placeholder = "Posez votre question...";

  if (activeStream) {
    for (const track of activeStream.getTracks()) track.stop();
  }
  activeStream = null;
  mediaRecorder = null;
  audioChunks = [];
}

function canRecordAudio() {
  return Boolean(
    voiceButton &&
    window.MediaRecorder &&
    navigator.mediaDevices &&
    navigator.mediaDevices.getUserMedia,
  );
}

function getSupportedAudioMimeType() {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
  ];

  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return "";
}

async function blobToBase64(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }

  return btoa(binary);
}
