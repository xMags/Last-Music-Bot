// The Server page ("Voice & Server"): which server this player controls, the
// bot's voice status, the voice channel, volume and Connect/Disconnect. It mirrors the
// player bar's own controls and forwards every change to them, so there is one
// source of truth for the selection and one connect flow.

export function createServerView({ elements, callbacks }) {
  const serverSelect = document.getElementById("serverPageServer");
  const voiceSelect = document.getElementById("serverPageVoice");
  const connect = document.getElementById("serverPageConnect");
  const status = document.getElementById("serverPageStatus");
  const statusDetail = document.getElementById("serverPageStatusDetail");
  const statusRow = document.getElementById("serverPageStatusRow");
  const volume = document.getElementById("serverPageVolume");
  const volumeValue = document.getElementById("serverPageVolumeValue");
  // While the listener is dragging this slider, state updates must not pull
  // it back; it counts as settled a moment after the last movement.
  const VOLUME_SETTLE_MS = 800;
  let volumeTouchedAt = -Infinity;

  const showVolume = (value) => {
    volume.value = String(value);
    volumeValue.textContent = `${value}%`;
  };

  const copyOptions = (from, to) => {
    to.replaceChildren(...[...from.options].map((option) => new Option(option.textContent, option.value)));
    to.value = from.value;
    to.disabled = from.disabled;
  };

  /** Copies one sidebar System Status row (dot, value, detail) onto this page. */
  function mirrorSystemStatus(key, pageKey) {
    const sourceDot = document.getElementById(`${key}Dot`);
    document.getElementById(`serverPage${pageKey}Dot`).className = sourceDot?.className || "status-dot";
    document.getElementById(`serverPage${pageKey}Status`).textContent = document.getElementById(`${key}Status`)?.textContent ?? "";
    document.getElementById(`serverPage${pageKey}Detail`).textContent = document.getElementById(`${key}Detail`)?.textContent ?? "";
  }

  function render(state) {
    copyOptions(elements.serverSelect, serverSelect);
    copyOptions(elements.voiceChannelSelect, voiceSelect);
    connect.textContent = elements.toggleConnectionButton.textContent;
    connect.className = elements.toggleConnectionButton.className;
    connect.disabled = elements.toggleConnectionButton.disabled;

    const connected = Boolean(state?.connected);
    const channel = [...elements.voiceChannelSelect.options].find((option) => option.value === state?.selectedVoiceChannelId);
    statusRow.classList.toggle("is-live", connected);
    status.textContent = connected ? (state?.current ? "Playing" : "Connected") : "Not in a voice channel";
    statusDetail.textContent = connected && channel ? `In ${channel.textContent}` : "Pick a channel below, then connect";

    mirrorSystemStatus("bot", "Bot");
    mirrorSystemStatus("lavalink", "Lavalink");

    volume.disabled = elements.volumeSlider.disabled;
    if (performance.now() - volumeTouchedAt > VOLUME_SETTLE_MS) {
      showVolume(Number(elements.volumeSlider.value) || 0);
    }
  }

  // The player bar's slider owns the send (debounced, one request per pause in
  // dragging), so this one only drives it.
  volume.addEventListener("input", () => {
    volumeTouchedAt = performance.now();
    showVolume(Number(volume.value));
    elements.volumeSlider.value = volume.value;
    elements.volumeSlider.dispatchEvent(new Event("input"));
  });

  serverSelect.addEventListener("change", () => {
    elements.serverSelect.value = serverSelect.value;
    elements.serverSelect.dispatchEvent(new Event("change"));
  });
  voiceSelect.addEventListener("change", () => {
    elements.voiceChannelSelect.value = voiceSelect.value;
    elements.voiceChannelSelect.dispatchEvent(new Event("change"));
    render(callbacks.getState());
  });
  connect.addEventListener("click", () => elements.toggleConnectionButton.click());
  document.getElementById("serverPageSettings").addEventListener("click", () => callbacks.openServerSettings());

  return { render };
}
