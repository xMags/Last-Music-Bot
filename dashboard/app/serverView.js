// The Server page ("Voice & Server"): which server this player controls, the
// bot's voice status, the voice channel and Connect/Disconnect. It mirrors the
// player bar's own controls and forwards every change to them, so there is one
// source of truth for the selection and one connect flow.

export function createServerView({ elements, callbacks }) {
  const serverSelect = document.getElementById("serverPageServer");
  const voiceSelect = document.getElementById("serverPageVoice");
  const connect = document.getElementById("serverPageConnect");
  const status = document.getElementById("serverPageStatus");
  const statusDetail = document.getElementById("serverPageStatusDetail");
  const statusRow = document.getElementById("serverPageStatusRow");

  const copyOptions = (from, to) => {
    to.replaceChildren(...[...from.options].map((option) => new Option(option.textContent, option.value)));
    to.value = from.value;
    to.disabled = from.disabled;
  };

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
  }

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
