// Player keyboard shortcuts:
//   Space            play / pause
//   Left / Right     back / forward 10 seconds
//   Shift+Left/Right previous / next song
// They work by pressing the player's own buttons, so a disabled button stays
// disabled. They are ignored while typing, while a control has focus (Space
// must still press a focused button), and with Ctrl, Alt or Cmd held.

const SEEK_STEP_MS = 10_000;

function isTypingOrOnControl(target) {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, button, a[href], [contenteditable=''], [contenteditable='true'], [role='slider'], [role='menu'], dialog[open]")) {
    return true;
  }
  return false;
}

export function installKeyboardShortcuts({ buttons, seekBy }) {
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.repeat && event.key === " ") return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (isTypingOrOnControl(event.target)) return;

    const press = (button) => {
      if (!button || button.disabled) return;
      event.preventDefault();
      button.click();
    };

    switch (event.key) {
      case " ":
        press(buttons.playPause);
        break;
      case "ArrowRight":
        if (event.shiftKey) press(buttons.next);
        else { event.preventDefault(); seekBy(SEEK_STEP_MS); }
        break;
      case "ArrowLeft":
        if (event.shiftKey) press(buttons.previous);
        else { event.preventDefault(); seekBy(-SEEK_STEP_MS); }
        break;
      default:
        break;
    }
  });
}
