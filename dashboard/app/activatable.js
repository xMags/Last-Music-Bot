// Makes a whole card or row the tap target for its main action (play or
// queue), in place of a separate play button. Clicks that land on a control
// inside it (like, the More menu, a selection checkbox, a link) keep doing
// their own thing. Keyboard users reach it with Tab and use Enter or Space;
// screen readers read its own text (title and artist), so no label is added.

const INNER_CONTROLS = "button, a, input, select, textarea, label";

/**
 * @param {HTMLElement} element The card or row.
 * @param {() => unknown} action Runs on a click/tap or Enter/Space.
 */
export function makeActivatable(element, action) {
  element.tabIndex = 0;
  element.classList.add("is-activatable");
  element.addEventListener("click", (event) => {
    const control = event.target instanceof Element ? event.target.closest(INNER_CONTROLS) : null;
    if (control && control !== element && element.contains(control)) return;
    void action();
  });
  element.addEventListener("keydown", (event) => {
    if (event.target !== element) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    void action();
  });
}
