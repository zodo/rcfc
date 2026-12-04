// Sync UI: the code, pairing QR/link, joining another device's account.
import { apiFetch } from "../api";
import { agentKey } from "./yourai";
import { renderSVG } from "uqr";
import { app, sheet } from "../app";
import { formatSyncCode, pairingLink, parseSyncCode } from "../domain/sync";
import { cantReach, type SyncStatus } from "../sync";
import { setOnline, syncOn } from "../online";
import { codeState, shareCode } from "../savecode";
import { h, toast } from "../ui/h";
import { t, tn, uiLang } from "../i18n/i18n";

/** How many words the account with this code has (the connector's sign-in check); undefined offline. */
async function wordsIn(code: string): Promise<number | undefined> {
  try {
    const res = await apiFetch("/oauth/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(15000) });
    const r = (await res.json()) as { ok: boolean; words?: number; reason?: string };
    return r.ok ? r.words : r.reason === "empty" ? 0 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Asks before this device joins the account with `code` (a pairing link, or a
 * code typed in Settings): what comes here, what goes there, and that the code
 * opens everything. Joining reloads the app.
 */
export function askToJoin(code: string): void {
  const { store, sync, root } = app;
  const mine = store.col.liveNotes().length;
  const theirs = h("p", { class: "muted" }, t("Looking up its words…"));
  void wordsIn(code).then((n) => {
    if (n === undefined) theirs.remove();
    else theirs.textContent = n ? tn(n, "The account with this sync code has {n} words.") : t("The account with this sync code has no words yet.");
  });
  const close = sheet(
    t("Join an account"),
    t("Join this account?"),
    theirs,
    h("p", {}, mine ? tn(mine, "Your {n} words on this device are added to it for good, and this device stays in step with it from now on.") : t("Its words come to this device, and this device stays in step with it from now on.")),
    syncOn() ? null : h("p", {}, t("This turns on Sync & backup (Settings → Online).")),
    h("p", { class: "muted small" }, t("Only join an account that's yours. Whoever has its sync code sees and changes all its words.")),
    h(
      "button",
      {
        type: "button",
        class: "primary",
        onclick: async () => {
          close();
          root.replaceChildren(h("p", { class: "muted center" }, t("Getting the words…")));
          await store.setMeta("server_deleted_at", undefined);
          await setOnline(store, "sync");
          await sync.join(code);
          location.reload();
        },
      },
      t("Join"),
    ),
    h("button", { type: "button", class: "secondary", onclick: () => close() }, mine ? t("Keep my own words") : t("Not now")),
  );
}

/** A time today as a time, else as a date and time. */
function when(ms: number): string {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(uiLang(), { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(uiLang(), { dateStyle: "medium", timeStyle: "short" });
}

function syncStatusText(st: SyncStatus): string {
  if (st.state === "syncing") return t("Syncing…");
  if (st.state === "offline") return t("Offline. Changes sync when you're back online.");
  if (st.state === "error") return t("Sync failed: {error}", { error: st.error ?? "" });
  if (!st.lastOk) return t("Not synced yet.");
  return t("Synced {when}.", { when: when(st.lastOk) });
}

/** The status in Settings: while the server can't be reached (the tab bar's dot), since when, that nothing is lost, and what can help. */
function paintStatus(el: HTMLElement, st: SyncStatus): void {
  if (!cantReach(st)) {
    el.className = "muted small";
    el.replaceChildren(syncStatusText(st));
    return;
  }
  const since = when(st.failingSince ?? Date.now());
  const noInternet = navigator.onLine === false;
  el.className = "small sync-down";
  el.replaceChildren(
    h("b", {}, noInternet ? t("No internet since {when}.", { when: since }) : t("Can't reach the server since {when}.", { when: since })),
    " ",
    h("span", { class: "muted" }, noInternet ? t("Your words are saved on this phone and sync when it's back.") : t("Your words are saved on this phone and sync when it's back. If you have internet, your network may be blocking it: mobile data or a VPN can help.")),
  );
}

/** Whether the code is kept anywhere but here (src/savecode.ts): shared, another phone, or only this one with a way to share it. */
function savedLine(): HTMLElement {
  const line = h("p", { class: "pencil-line" });
  const paint = () =>
    void codeState(app.store).then(({ saved, phones }) => {
      if (saved) line.replaceChildren(t("shared {when} ✓", { when: new Date(saved).toLocaleDateString(uiLang(), { dateStyle: "medium" }) }));
      else if (phones > 1) line.replaceChildren(tn(phones, "on {n} devices ✓"));
      else
        line.replaceChildren(
          t("only on this device so far"),
          " · ",
          h("button", { type: "button", class: "link", onclick: () => void shareCode(app.store, app.sync.code).then((how) => how && (how === "copied" && toast(t("Copied. Paste it somewhere other than this device")), paint())) }, t("Share it to yourself")),
        );
    });
  paint();
  return line;
}

let joinAsked = false;
/** The next Settings opens on the code field, to join another device's account (empty Words asks). */
export function joinNext(): void {
  joinAsked = true;
}

/** Sync status, pairing (QR, link) and joining: the top of "Your data" in Settings. */
export function syncParts(): { status: HTMLElement; pairing: Node[]; code: HTMLElement } {
  const { sync } = app;
  const link = pairingLink(location.origin, sync.code);
  const status = h("p", { class: "muted small" });
  paintStatus(status, sync.status);
  sync.onStatus = (st) => {
    if (status.isConnected) paintStatus(status, st);
  };
  const qr = h("div", { class: "qr", role: "img", "aria-label": t("QR code of the pairing link") });
  qr.innerHTML = renderSVG(link, { pixelSize: 4 });

  const input = h("input", { name: "code", autocomplete: "off", autocapitalize: "characters", spellcheck: false, placeholder: "ABCD-EFGH-IJKL-MNOP" });
  const hint = h("p", { class: "muted small" });
  const join = h(
    "form",
    {
      class: "stack",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const code = parseSyncCode(input.value);
        if (!code) return void (hint.textContent = t("That isn't a valid code. It has 16 letters and digits."));
        if (code === sync.code) return void (hint.textContent = t("This device already uses that code."));
        hint.textContent = "";
        askToJoin(code);
      },
    },
    h("label", {}, t("Code from the other device"), input),
    hint,
    h("button", { class: "secondary", type: "submit" }, t("Join")),
  );

  const code = h(
    "details",
    { class: "stack" },
    h("summary", {}, t("Sync code")),
    h("code", { class: "sync-code" }, formatSyncCode(sync.code)),
    savedLine(),
    h("p", { class: "muted small" }, t("Whoever has this code can read and change your words, so keep it private.")),
    agentPart(),
    join,
  );
  if (joinAsked) {
    joinAsked = false;
    code.open = true;
    hint.textContent = t("It's in Settings on the other device, under Sync code.");
    requestAnimationFrame(() => {
      input.scrollIntoView({ block: "center" });
      input.focus();
    });
  }

  return {
    status,
    pairing: [
      qr,
      h(
        "div",
        { class: "row2" },
        h(
          "button",
          {
            class: "secondary",
            type: "button",
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(link);
                toast(t("Link copied"));
              } catch {
                prompt(t("Copy this link"), link);
              }
            },
          },
          t("Copy link"),
        ),
        h("button", { class: "secondary", type: "button", onclick: () => void sync.now() }, t("Sync now")),
      ),
    ],
    code,
  };
}

/** The key Your AI copies to ChatGPT's dot and other agents: what it is, and a new one (asked first) to shut out the old. */
function agentPart(): HTMLElement {
  const ask = () => {
    const close = sheet(
      t("New key for AI agents"),
      t("Make a new key for AI agents?"),
      h("p", {}, t("AI agents using the current key can't reach your words any more. To let one back in, copy it again from Words → Your AI.")),
      h(
        "button",
        {
          type: "button",
          class: "danger",
          onclick: async () => {
            close();
            toast((await agentKey(true)) ? t("New key made. AI agents with the old one can't reach your words any more.") : t("Can't reach the server now. Try again online."));
          },
        },
        t("Make a new key"),
      ),
      h("button", { type: "button", class: "secondary", onclick: () => close() }, t("Not now")),
    );
  };
  return h(
    "div",
    { class: "stack agent-key" },
    h("p", { class: "muted small" }, t("AI agents (your dot in ChatGPT) reach your words with a key of their own, copied from Words → Your AI. If one shouldn't any more, make a new key.")),
    h("button", { class: "secondary", type: "button", onclick: ask }, t("New key for AI agents")),
  );
}

let linked: string | null = null;

/**
 * A pairing link (#k=CODE) opened on this device, taken off the address at
 * boot, before the router reads history: it opens on Settings (where sync
 * lives; Study under it for back), and `askLinked` asks there.
 */
export function takeLink(): void {
  const code = parseSyncCode(location.hash);
  if (!code) return;
  const url = location.pathname + location.search;
  if (code === app.sync.code) {
    history.replaceState(history.state, "", url);
    return toast(t("This device already uses that sync code"));
  }
  history.replaceState({ name: "home", args: [] }, "", url);
  history.pushState({ name: "settings", args: [] }, "");
  linked = code;
}

/** Once Settings is up: ask about the linked account. */
export function askLinked(): void {
  if (linked) askToJoin(linked);
  linked = null;
}
