// Suggestions under the search box while typing. They come only from this
// browser's recent searches and the user's own library (liked songs and
// recent plays), so typing sends nothing anywhere until a search is run.

const RECENT_KEY = "lastMusic.recentSearches";
const MAX_RECENT = 8;
const MAX_SUGGESTIONS = 7;

function readRecent() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string" && item.trim()).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function writeRecent(list) {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    // Storage can be unavailable (private windows); suggestions just start empty.
  }
}

export function createSearchSuggest({ form, input, loadLibraryTerms }) {
  const wrapper = input.closest(".search-input-wrapper") ?? input.parentElement;
  const listbox = document.createElement("ul");
  listbox.className = "search-suggest hidden";
  listbox.id = "searchSuggestList";
  listbox.setAttribute("role", "listbox");
  listbox.setAttribute("aria-label", "Search suggestions");
  wrapper.append(listbox);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", listbox.id);
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");

  let libraryTerms = null;
  let libraryLoading = null;
  let options = [];
  let active = -1;

  function ensureLibraryTerms() {
    if (libraryTerms || libraryLoading) return;
    libraryLoading = Promise.resolve(loadLibraryTerms())
      .then((terms) => { libraryTerms = Array.isArray(terms) ? terms : []; })
      .catch(() => { libraryTerms = []; })
      .finally(() => { libraryLoading = null; render(); });
  }

  function close() {
    listbox.classList.add("hidden");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  }

  function compute() {
    const query = input.value.trim().toLowerCase();
    const recent = readRecent().map((text) => ({ text, kind: "recent" }));
    if (!query) return recent.slice(0, MAX_SUGGESTIONS);
    const seen = new Set();
    const matches = [];
    const add = (item) => {
      const key = item.text.toLowerCase();
      if (seen.has(key) || key === query || !key.includes(query)) return;
      seen.add(key);
      matches.push(item);
    };
    recent.forEach(add);
    // Names starting with the query first, then ones containing it.
    const library = (libraryTerms ?? []).map((text) => ({ text, kind: "library" }));
    library.filter((item) => item.text.toLowerCase().startsWith(query)).forEach(add);
    library.forEach(add);
    return matches.slice(0, MAX_SUGGESTIONS);
  }

  function render() {
    if (document.activeElement !== input) return;
    options = compute();
    active = -1;
    input.removeAttribute("aria-activedescendant");
    listbox.replaceChildren(...options.map((option, index) => {
      const item = document.createElement("li");
      item.id = `searchSuggest-${index}`;
      item.className = `search-suggest-item is-${option.kind}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      const label = document.createElement("span");
      label.textContent = option.text;
      const hint = document.createElement("span");
      hint.className = "search-suggest-hint";
      hint.textContent = option.kind === "recent" ? "Recent" : "In your library";
      item.append(label, hint);
      // mousedown, not click: it fires before the input loses focus.
      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
        choose(index);
      });
      return item;
    }));
    const open = options.length > 0;
    listbox.classList.toggle("hidden", !open);
    input.setAttribute("aria-expanded", String(open));
  }

  function highlight(index) {
    const items = listbox.children;
    if (!items.length) return;
    active = (index + items.length) % items.length;
    for (let i = 0; i < items.length; i += 1) {
      items[i].setAttribute("aria-selected", String(i === active));
      items[i].classList.toggle("is-active", i === active);
    }
    input.setAttribute("aria-activedescendant", items[active].id);
  }

  function choose(index) {
    const option = options[index];
    if (!option) return;
    input.value = option.text;
    close();
    form.requestSubmit();
  }

  input.addEventListener("focus", () => { ensureLibraryTerms(); render(); });
  input.addEventListener("input", render);
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (event) => {
    if (listbox.classList.contains("hidden")) return;
    if (event.key === "ArrowDown") { event.preventDefault(); highlight(active + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); highlight(active - 1); }
    else if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "Enter" && active >= 0) { event.preventDefault(); choose(active); }
  });

  return {
    /** Remembers a search that was run, newest first. */
    remember(query) {
      const text = String(query || "").trim();
      if (!text || /^https?:\/\//i.test(text)) return;
      writeRecent([text, ...readRecent().filter((item) => item.toLowerCase() !== text.toLowerCase())]);
      close();
    },
    close,
  };
}
