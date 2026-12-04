// Settings: your data, in one place: sync (the server copy is the cloud
// backup), pairing another device, and a backup file kept yourself. (The
// Claude connector's address is in Words → Your AI.) Study has
// no settings: the target recall and day start are fixed, and new words per
// day is a default that "Learn more" extends in place.
import { app, errorText, page, sheet } from "../app";
import { h, toast } from "../ui/h";
import { haptic } from "../ui/paper";
import { downloadBackup } from "../backup";
import { ONLINE_LEVELS, online, setOnline, type Online } from "../online";
import { syncParts } from "./sync";
import { detectUiLang, setUiSetting, t, tn, UI_LANGS, uiLang, uiSetting, type UiLang } from "../i18n/i18n";
import { selfName } from "../domain/langs";

declare const __BUILD__: string;

export function settings(): void {
  const { store } = app;
  const level = online();
  const synced = level === "sync";
  const sync = syncParts();

  const download = async () => {
    await downloadBackup(store);
    if (!synced) settings(); // the line under the slider says when
  };
  const restore = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data?.app !== "rcfc" || !Array.isArray(data.events)) throw new Error("not an rcfc backup");
      const n = await store.importBackup(data.events);
      toast(n ? tn(n, "Restored {n} events, reloading…") : t("Nothing new in that backup"));
      if (n) setTimeout(() => location.reload(), 800);
    } catch (err) {
      toast(t("Restore failed: {error}", { error: errorText(err) }));
    }
  };

  // The app's own words: the phone's language, or one picked here. Strings are read as screens render: it reloads.
  const own = (l: string) => {
    const n = selfName(l);
    return n.charAt(0).toLocaleUpperCase(l) + n.slice(1);
  };
  const appLang = h(
    "select",
    { name: "app-language", onchange: (e: Event) => (setUiSetting((e.target as HTMLSelectElement).value as UiLang | "auto"), location.reload()) },
    h("option", { value: "auto" }, t("Automatic ({lang})", { lang: own(detectUiLang()) })),
    ...UI_LANGS.map((l) => h("option", { value: l }, own(l))),
  );
  appLang.value = uiSetting();

  // Drawn at once (a sheet opened over Settings at boot must stay), these two come in when read.
  const backupLine = h("p", { class: "pencil-line" }, t("no backup file yet"));
  const deleted = h("p", { class: "muted small", hidden: true }, t("The copy on the server was deleted on another phone. This phone keeps its words."));
  if (!synced) {
    void store.getMeta<number>("backup_at").then((at) => {
      if (at) backupLine.textContent = t("last file: {when}", { when: new Date(at).toLocaleDateString(uiLang(), { dateStyle: "medium" }) });
    });
    void store.getMeta<number>("server_deleted_at").then((at) => (deleted.hidden = !at));
  }
  const backupButtons = h("div", { class: "row2" }, h("button", { class: "secondary", onclick: download }, t("Download")), h("label", { class: "secondary file-btn" }, t("Restore"), h("input", { type: "file", accept: ".json,application/json", onchange: restore })));
  const backup = synced
    ? h("details", { class: "stack" }, h("summary", {}, t("Backup file")), h("p", { class: "muted small" }, t("A copy you keep yourself, apart from sync.")), backupButtons)
    : h(
        "div",
        { class: "stack" },
        h("h3", {}, t("Backup file")),
        backupLine,
        backupButtons,
      );

  page(
    "settings",
    t("Settings"),
    h("div", { class: "card-box" }, h("label", {}, t("App language"), appLang)),
    h(
      "div",
      { class: "card-box" },
      h("h2", {}, t("Your data")),
      onlinePart(level),
      deleted,
      ...(synced
        ? [sync.status, h("p", { class: "muted small" }, t("Your words are kept on this device and copied to the server. To use them on another device, scan this with its camera or open the link there.")), ...sync.pairing, sync.code]
        : []),
      backup,
    ),
    h(
      "p",
      { class: "muted small center about" },
      `rcfc · ${__BUILD__}`,
      h("br"),
      h("a", { href: "https://github.com/zodo/rcfc", target: "_blank", rel: "noopener" }, "GitHub"),
      " · ",
      h("a", { href: "https://t.me/zzodoo", target: "_blank", rel: "noopener" }, t("Feedback in Telegram")),
    ),
  );
}

// ------------------------------------------------------------ Online

const SAYS: Record<Online, () => string> = {
  off: () => t("Nothing leaves this phone. You type both sides yourself, no pictures or explanations are made, and the phone's own voice reads."),
  helpers: () => t("Pictures, translations, explanations and voices are made online, from the word they're for. Your list of words stays only on this phone."),
  sync: () => t("Pictures & voices, and your words are copied to the server: a backup, your other phones, and Claude."),
};

/** The slider: three stops on a paper strip, tapped or dragged (it snaps, with a tick at each stop). */
function onlinePart(level: Online): HTMLElement {
  const at = ONLINE_LEVELS.indexOf(level);
  const names = [t("Off"), t("Pictures & voices"), t("Sync & backup")];
  const knob = h("span", { class: "ol-knob", "aria-hidden": "true" });
  const rail = h("div", { class: "ol-rail", "aria-hidden": "true" }, h("span", { class: "ol-strip" }), h("i", { class: "ol-notch" }), h("i", { class: "ol-notch" }), h("i", { class: "ol-notch" }), knob);
  const stops = ONLINE_LEVELS.map((l, i) => h("button", { type: "button", role: "radio", "aria-checked": String(i === at), class: `ol-stop${i === at ? " on" : ""}`, onclick: () => pick(l) }, names[i]));
  const el = h("div", { class: "ol", role: "radiogroup", "aria-label": t("Online") }, rail, h("div", { class: "ol-stops" }, ...stops));
  const show = (i: number) => el.style.setProperty("--at", String(i));
  show(at);
  let shown = at;
  const nearest = (x: number) => {
    const r = rail.getBoundingClientRect();
    return Math.max(0, Math.min(2, Math.round(((x - r.left) / r.width) * 2)));
  };
  const move = (e: PointerEvent) => {
    const i = nearest(e.clientX);
    if (i === shown) return;
    shown = i;
    show(i);
    haptic("tick");
  };
  rail.addEventListener("pointerdown", (e) => {
    rail.setPointerCapture(e.pointerId);
    el.classList.add("held");
    move(e);
  });
  rail.addEventListener("pointermove", (e) => rail.hasPointerCapture(e.pointerId) && move(e));
  const up = () => {
    el.classList.remove("held");
    pick(ONLINE_LEVELS[shown]);
  };
  rail.addEventListener("pointerup", up);
  rail.addEventListener("pointercancel", () => (el.classList.remove("held"), (shown = at), show(at)));

  const pick = (to: Online) => {
    if (to === level) return ((shown = at), show(at));
    if (level === "sync") {
      // Asked first; the knob waits where it was.
      shown = at;
      show(at);
      return leaveSync(to);
    }
    void changeTo(to);
  };
  return h("div", { class: "online" }, h("h3", {}, t("Online")), el, h("p", { class: "small" }, SAYS[level]()));
}

async function changeTo(to: Online): Promise<void> {
  const { store, sync } = app;
  const n = store.col.liveNotes().length;
  await setOnline(store, to);
  if (to === "sync") {
    await store.setMeta("server_deleted_at", undefined);
    await sync.now();
    if (sync.status.state === "idle" && sync.status.lastOk && n) toast(tn(n, "Your {n} words are copied to the server"));
  }
  if (app.current === "settings") settings();
}

/** Down from Sync & backup: what happens to the copy on the server. */
function leaveSync(to: Online): void {
  const { store, sync } = app;
  const close = sheet(
    t("Your words on the server"),
    t("Your words on the server"),
    h("p", {}, t("This phone stops copying its words to the server. What happens to the copy there?")),
    h("button", { type: "button", class: "primary", onclick: () => (close(), void changeTo(to)) }, t("Keep it there")),
    h("p", { class: "muted small" }, t("It stops being updated. Your other phones keep syncing with each other.")),
    h(
      "button",
      {
        type: "button",
        class: "danger",
        onclick: async () => {
          close();
          await setOnline(store, to); // first, so nothing is copied up to the fresh code
          try {
            await sync.deleteServerCopy();
            toast(t("Deleted from the server"));
          } catch {
            await setOnline(store, "sync");
            toast(t("Can't reach the server; nothing was deleted"));
          }
          if (app.current === "settings") settings();
        },
      },
      t("Delete it"),
    ),
    h("p", { class: "muted small" }, t("Deleted for every phone with this sync code. Those phones keep the words they have and stop syncing.")),
  );
}
