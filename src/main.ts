// Entry point: open the store, start sync, wire navigation (src/router.ts), show a screen.
// Screens live in src/screens/, shared shell state in src/app.ts.
import "@fontsource/balsamiq-sans/400.css";
import "@fontsource/balsamiq-sans/700.css";
import "./style.css";
import { app, go, reloadWhenSafe, requestPersistence, setBack, setHold, type Screens } from "./app";
import { router } from "./router";
import { add } from "./screens/add";
import { home } from "./screens/home";
import { settings } from "./screens/settings";
import { study } from "./screens/study";
import { addLanguage, edit, words } from "./screens/words";
import { yourAi } from "./screens/yourai";
import { askLinked, takeLink } from "./screens/sync";
import { Filler } from "./fill";
import { Pictures } from "./pictures";
import { Speech, webAudio } from "./speech";
import { Store } from "./store";
import { Summaries } from "./summaries";
import { launchAway, launchProgress, startLaunch } from "./ui/launch";
import { setupPaper } from "./ui/paper";
import { Sync } from "./sync";
import { clear, h } from "./ui/h";
import { setupInstallPrompt } from "./ui/install";
import { setupUpdates } from "./ui/update";
import { t } from "./i18n/i18n";
import { loadUiLang } from "./i18n/load";
import { loadOnline, setOnline } from "./online";
import { newSyncCode } from "./domain/sync";

const screens: Screens = { home, study, words, add, edit, addLanguage, yourAi, settings };

// No pinch zoom on iPhone: WebKit ignores user-scalable=no and lets a pinch through
// touch-action too, but not a cancelled gesture event.
for (const g of ["gesturestart", "gesturechange"]) document.addEventListener(g, (e) => e.preventDefault(), { passive: false });

// Back from the background, Chrome on Android drew the study card see-through until it was
// touched: its layers (3D faces, will-change) lost while away and not drawn again. Every layer
// is dropped for two frames and made again, which draws them.
function relayer(): void {
  const html = document.documentElement;
  html.classList.add("relayer");
  requestAnimationFrame(() => requestAnimationFrame(() => html.classList.remove("relayer")));
}
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && relayer());
window.addEventListener("pageshow", (e) => e.persisted && relayer());

async function boot() {
  const { root } = app;
  try {
    if (import.meta.env.DEV && (await (await import("./dev/hooks")).devHooks())) return launchAway();
    // While this runs the launch screen (src/ui/launch.ts) covers the app; the first screen shown sends it away.
    await loadUiLang();
    const { store, info } = await Store.open({ onProgress: launchProgress });
    app.store = store;
    console.info("rcfc startup", info);
    if (import.meta.env.DEV) (window as unknown as { rcfc: typeof app }).rcfc = app;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void store.engine.flush();
    });
    if (store.col.reviews.length || store.col.notes.size) void requestPersistence();
    await loadOnline(store); // before anything asks the server
    app.sync = await Sync.open(store);
    app.pictures = await Pictures.open(store, () => app.sync.code);
    app.filler = new Filler(() => app.sync.code);
    app.speech = await Speech.open(store, () => app.sync.code, webAudio());
    app.summaries = await Summaries.open(store, () => app.sync.code);
    takeLink();
    app.sync.onPulled = () => {
      void app.pictures.prefetch();
      if (app.current === "home") void home();
    };
    app.sync.onReplay = reloadWhenSafe;
    app.sync.onSynced = repairKnown;
    app.sync.onClosed = () => void closedElsewhere();
    // Navigation through browser history; shows home, or the screen a reload left.
    const nav = router(screens);
    Object.assign(go, nav.go);
    setHold(nav.hold);
    setBack(nav.back);
    askLinked();
    // A pairing link opened while the app is open (pasted into its tab): boot asks about it.
    window.addEventListener("hashchange", () => location.hash.includes("k=") && location.reload());
    app.sync.start();
    app.pictures.start();
  } catch (e) {
    console.error(e);
    launchAway();
    clear(root);
    root.appendChild(h("div", { class: "card-box" }, h("h2", {}, t("Something went wrong")), h("pre", { class: "small" }, String(e instanceof Error ? (e.stack ?? e.message) : e)), h("button", { class: "primary", onclick: () => location.reload() }, t("Reload"))));
  }
}

/**
 * Once, after a sync went through (so another device's repair is here first):
 * the other face of words marked known on one face (Store.repairKnown). Not
 * while studying (a face on screen could be one of them), nor before a replay.
 */
let repairing = false;
function repairKnown(): void {
  const { store } = app;
  if (repairing || store.stale || app.current === "study") return;
  repairing = true;
  void store
    .repairKnown()
    .then((n) => {
      if (!n) return;
      console.info("rcfc: answered the other face of words marked known", n);
      if (app.current === "home") void home();
    })
    .catch((e) => console.warn("rcfc: repair of known words failed", e))
    .finally(() => (repairing = false));
}

/**
 * The server copy was deleted on another phone (410): this phone keeps its
 * words, stops syncing (Pictures & voices) and gets a fresh code, so turning
 * Sync & backup on again copies everything to a new account. Settings says why.
 */
async function closedElsewhere(): Promise<void> {
  const { store, sync } = app;
  await setOnline(store, "helpers");
  await store.setMeta("server_deleted_at", Date.now());
  await sync.join(newSyncCode());
  if (app.current === "settings") go.settings();
}

setupPaper();
startLaunch();
setupUpdates();
setupInstallPrompt();
void boot();
