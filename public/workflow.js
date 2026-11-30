// One view at a time, chosen by the address hash (#/jobs, #/profile, ...), so the back
// button and a reload keep the user where they were. Every view stays in the page;
// switching only hides the others, so form state and listeners survive. The daily page
// is "jobs"; profile, targets and sources are the setup steps.
export const VIEWS = Object.freeze(["jobs", "apply", "profile", "targets", "sources", "ai"]);
// Older addresses: panel anchors from the single page, and the separate search step.
const LEGACY = {
  "providers-panel": "ai",
  "profile-panel": "profile",
  "preferences-panel": "profile",
  "markets-panel": "targets",
  "sources-panel": "sources",
  "jobs-panel": "jobs",
  "search-panel": "jobs",
  search: "jobs",
};
const listeners = new Set();
let current = null;
let lastWorkView = "jobs";

function fromHash(hash = location.hash) {
  const name = hash.replace(/^#\/?/u, "");
  if (VIEWS.includes(name)) return name;
  return LEGACY[name] ?? null;
}

function show(name, { focus = true } = {}) {
  for (const view of document.querySelectorAll("[data-view]:not(body)"))
    view.hidden = view.dataset.view !== name;
  for (const link of document.querySelectorAll("[data-view-link]")) {
    const active = link.dataset.viewLink === name;
    link.classList.toggle("active", active);
    if (active) {
      link.setAttribute("aria-current", "page");
      // On a narrow window the steps are a horizontal strip; keep the active one in sight.
      const strip = link.closest(".stepper");
      if (strip && strip.scrollWidth > strip.clientWidth)
        strip.scrollLeft = Math.max(
          0,
          link.offsetLeft - strip.clientWidth / 2 + link.offsetWidth / 2,
        );
    } else link.removeAttribute("aria-current");
  }
  document.body.dataset.view = name;
  if (name !== "ai") lastWorkView = name;
  const changed = current !== name;
  current = name;
  if (changed) {
    document.querySelector(".main")?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
    // Keyboard and screen-reader users land on the new view's heading. The body carries
    // data-view too, so the search is limited to the view sections.
    if (focus) {
      const view = document.querySelector(`section.view[data-view="${name}"]`);
      const heading = [...(view?.querySelectorAll(".view-title, [data-view-heading]") ?? [])].find(
        (element) => element.getClientRects().length > 0,
      );
      heading?.focus({ preventScroll: true });
    }
  }
  for (const listener of listeners) listener(name);
}

export function go(name) {
  if (!VIEWS.includes(name)) return;
  if (fromHash() === name) show(name);
  else location.hash = `#/${name}`;
}

// Leaving the AI settings returns to the step the user came from.
export function goBack() {
  go(lastWorkView);
}

export const currentView = () => current;
export const previousWorkView = () => lastWorkView;

export function onViewChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

window.addEventListener("hashchange", () => show(fromHash() ?? "jobs"));
show(fromHash() ?? "jobs", { focus: false });
