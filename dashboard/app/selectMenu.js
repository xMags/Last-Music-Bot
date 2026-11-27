// Dropdowns in the app's own style. The browser draws a <select>'s list itself
// and a page cannot restyle it, so each <select> is kept (hidden) as the source
// of truth and a button stands in for it, opening one shared glass menu.
//
// Nothing that uses the <select> changes: code still reads and sets .value,
// fills its options and listens for "change". Picking an item sets the value
// and dispatches "change" as a real pick would. The button follows the select
// when code changes its options, value or disabled state.

const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
const MENU_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 8;
const TYPEAHEAD_RESET_MS = 700;

let menu = null;
let openFor = null; // { select, trigger }
let activeIndex = -1;
let typeahead = "";
let typeaheadTimer = 0;
let idCounter = 0;

function ensureMenu() {
  if (menu) return menu;
  menu = document.createElement("div");
  menu.className = "select-menu hidden";
  menu.setAttribute("role", "listbox");
  menu.tabIndex = -1;
  document.body.append(menu);

  menu.addEventListener("click", (event) => {
    const item = event.target.closest(".select-menu-item");
    if (item && !item.hasAttribute("aria-disabled")) choose(Number(item.dataset.index));
  });
  menu.addEventListener("mousemove", (event) => {
    const item = event.target.closest(".select-menu-item");
    if (item) setActive(Number(item.dataset.index), { scroll: false });
  });
  menu.addEventListener("keydown", onMenuKeydown);

  document.addEventListener("pointerdown", (event) => {
    if (!openFor) return;
    if (menu.contains(event.target) || openFor.trigger.contains(event.target)) return;
    close({ restoreFocus: false });
  }, true);
  document.addEventListener("scroll", (event) => {
    if (openFor && !menu.contains(event.target)) close({ restoreFocus: false });
  }, { capture: true, passive: true });
  window.addEventListener("resize", () => close({ restoreFocus: false }), { passive: true });
  return menu;
}

function items() {
  return [...menu.querySelectorAll(".select-menu-item")];
}

function setActive(index, { scroll = true } = {}) {
  const all = items();
  if (!all.length) return;
  activeIndex = Math.max(0, Math.min(index, all.length - 1));
  all.forEach((item, i) => item.classList.toggle("is-active", i === activeIndex));
  menu.setAttribute("aria-activedescendant", all[activeIndex].id);
  if (scroll) all[activeIndex].scrollIntoView({ block: "nearest" });
}

/** The next enabled item from `from` in `step` direction, or `from` if none. */
function nextEnabled(from, step) {
  const all = items();
  for (let i = from + step; i >= 0 && i < all.length; i += step) {
    if (!all[i].hasAttribute("aria-disabled")) return i;
  }
  return from;
}

function position(trigger) {
  const rect = trigger.getBoundingClientRect();
  menu.style.minWidth = `${Math.round(rect.width)}px`;
  menu.style.maxWidth = `${Math.max(rect.width, Math.min(360, window.innerWidth - VIEWPORT_MARGIN_PX * 2))}px`;
  menu.style.visibility = "hidden";
  menu.classList.remove("hidden");
  const { width, height } = menu.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - MENU_GAP_PX - VIEWPORT_MARGIN_PX;
  const above = rect.top - MENU_GAP_PX - VIEWPORT_MARGIN_PX;
  const openUp = height > below && above > below;
  const top = openUp ? Math.max(VIEWPORT_MARGIN_PX, rect.top - MENU_GAP_PX - height) : rect.bottom + MENU_GAP_PX;
  const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(rect.left, window.innerWidth - width - VIEWPORT_MARGIN_PX));
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.maxHeight = `${Math.round(Math.max(160, openUp ? above : below))}px`;
  menu.classList.toggle("opens-up", openUp);
  menu.style.visibility = "";
}

function open(select, trigger) {
  ensureMenu();
  if (openFor?.select === select) {
    close();
    return;
  }
  close({ restoreFocus: false });
  if (select.disabled || !select.options.length) return;
  openFor = { select, trigger };
  menu.replaceChildren(...[...select.options].map((option, index) => {
    const item = document.createElement("div");
    item.className = "select-menu-item";
    item.id = `select-menu-item-${index}`;
    item.dataset.index = String(index);
    item.setAttribute("role", "option");
    const selected = index === select.selectedIndex;
    item.setAttribute("aria-selected", String(selected));
    if (option.disabled) item.setAttribute("aria-disabled", "true");
    const text = document.createElement("span");
    text.className = "select-menu-text";
    text.textContent = option.textContent;
    const check = document.createElement("span");
    check.className = "select-menu-check";
    if (selected) check.innerHTML = CHECK_ICON;
    item.append(text, check);
    return item;
  }));
  const label = trigger.getAttribute("aria-label") || trigger.textContent.trim();
  menu.setAttribute("aria-label", label);
  trigger.setAttribute("aria-expanded", "true");
  position(trigger);
  setActive(Math.max(0, select.selectedIndex));
  menu.focus({ preventScroll: true });
}

function close({ restoreFocus = true } = {}) {
  if (!openFor) return;
  const { trigger } = openFor;
  openFor = null;
  activeIndex = -1;
  menu.classList.add("hidden");
  menu.removeAttribute("aria-activedescendant");
  trigger.setAttribute("aria-expanded", "false");
  if (restoreFocus) trigger.focus({ preventScroll: true });
}

function choose(index) {
  if (!openFor) return;
  const { select } = openFor;
  close();
  const option = select.options[index];
  if (!option || option.disabled || index === select.selectedIndex) return;
  select.selectedIndex = index;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function onMenuKeydown(event) {
  if (!openFor) return;
  const all = items();
  switch (event.key) {
    case "ArrowDown": event.preventDefault(); setActive(nextEnabled(activeIndex, 1)); return;
    case "ArrowUp": event.preventDefault(); setActive(nextEnabled(activeIndex, -1)); return;
    case "Home": event.preventDefault(); setActive(nextEnabled(-1, 1)); return;
    case "End": event.preventDefault(); setActive(nextEnabled(all.length, -1)); return;
    case "Enter":
    case " ": event.preventDefault(); choose(activeIndex); return;
    case "Escape": event.preventDefault(); close(); return;
    case "Tab": close({ restoreFocus: false }); return;
    default: break;
  }
  // Type to jump to the next item starting with what was typed.
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    window.clearTimeout(typeaheadTimer);
    typeahead += event.key.toLowerCase();
    typeaheadTimer = window.setTimeout(() => { typeahead = ""; }, TYPEAHEAD_RESET_MS);
    const match = all.findIndex((item, i) => i !== activeIndex && !item.hasAttribute("aria-disabled")
      && item.textContent.trim().toLowerCase().startsWith(typeahead));
    if (match >= 0) setActive(match);
  }
}

/**
 * Replaces a <select>'s on-screen part with a button that opens the app's
 * menu. The select stays in the document (hidden) and keeps working as before.
 */
export function enhanceSelect(select) {
  if (select.dataset.enhanced) return;
  select.dataset.enhanced = "true";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = `${select.className} select-trigger`.trim();
  trigger.id = select.id ? `${select.id}Trigger` : `select-trigger-${++idCounter}`;
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const value = document.createElement("span");
  value.className = "select-trigger-value";
  trigger.append(value);

  // The trigger takes the select's place for labels: a <label for> points at
  // it, and inside a wrapping <label> it comes first, so the label opens it.
  const forLabel = select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`) : null;
  if (forLabel) forLabel.htmlFor = trigger.id;
  if (select.getAttribute("aria-label")) trigger.setAttribute("aria-label", select.getAttribute("aria-label"));
  select.before(trigger);
  select.classList.add("select-native");
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const sync = () => {
    const option = select.options[select.selectedIndex];
    value.textContent = option ? option.textContent : "";
    trigger.title = value.textContent;
    trigger.disabled = select.disabled || select.options.length === 0;
  };

  // Code sets .value and .selectedIndex directly, which fires no event, so the
  // instance's own accessors also refresh the button.
  for (const property of ["value", "selectedIndex"]) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, property);
    Object.defineProperty(select, property, {
      configurable: true,
      get() { return descriptor.get.call(this); },
      set(next) { descriptor.set.call(this, next); sync(); },
    });
  }
  new MutationObserver(sync).observe(select, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["disabled", "selected", "label"],
  });
  select.addEventListener("change", sync);

  trigger.addEventListener("click", () => open(select, trigger));
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || (event.altKey && event.key === "ArrowDown")) {
      event.preventDefault();
      open(select, trigger);
    }
  });
  sync();
}

/** Enhances every <select> inside `root`. */
export function enhanceSelects(root = document) {
  root.querySelectorAll("select").forEach(enhanceSelect);
}
