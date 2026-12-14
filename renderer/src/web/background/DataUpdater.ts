import { shallowRef } from "vue";
import { createGlobalState } from "@vueuse/core";
import { AppConfig } from "@/web/Config";
import * as Data from "@/assets/data";

const DATA_PATH = "renderer/public/data"; // location within the repo
const LEGACY_APPLIED_VERSION_KEY = "ee2:appliedDataVersion";

interface VersionManifest {
  version: string;
  builtAt?: string;
}

/** One language's downloaded data, persisted so it survives restarts. */
interface StoredOverride {
  lang: string;
  version: string;
  builtAt: string | null;
  /** Bundled version when this was applied: a new app build drops stale overrides. */
  bundledVersion: string | null;
  items: string;
  stats: string;
}

// ── IndexedDB (localStorage is far too small for several MB of ndjson) ─────
const DB_NAME = "poe2price-data";
const STORE = "overrides";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: "lang" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbAll(): Promise<StoredOverride[]> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result as StoredOverride[]);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Atomically replace stored records: `put` these, delete everything else if `replaceAll`. */
async function dbWrite(rows: StoredOverride[], replaceAll: boolean) {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      if (replaceAll) store.clear();
      for (const row of rows) store.put(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// ── network ──────────────────────────────────────────────────────────────
function rawBase(): string {
  const { repo, branch } = AppConfig().dataUpdate;
  return `https://raw.githubusercontent.com/${repo}/${branch}/${DATA_PATH}`;
}

const NETWORK_TIMEOUT_MS = 60_000;
const STARTUP_TIMEOUT_MS = 5_000;

/** Remote (GitHub) fetch: cache-busted, and never allowed to hang forever. */
async function fetchText(url: string): Promise<string> {
  const res = await fetch(
    `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`,
    { cache: "no-store", signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) },
  );
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.text();
}

async function fetchJson<T>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url)) as T;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms),
    ),
  ]);
}

function time(builtAt: string | null | undefined): number {
  const t = builtAt ? Date.parse(builtAt) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

/** Languages whose data we keep in sync — the active one plus English fallback. */
function targetLangs(): string[] {
  return Array.from(new Set([AppConfig().language, "en"]));
}

export const useDataUpdate = createGlobalState(() => {
  const busy = shallowRef(false);
  const message = shallowRef<string>("");
  const error = shallowRef<string | null>(null);
  const remote = shallowRef<VersionManifest | null>(null);
  const bundled = shallowRef<VersionManifest | null>(null);
  /** Manifest of the downloaded data actually loaded in memory (null = bundled). */
  const applied = shallowRef<{ version: string; builtAt: string | null } | null>(
    null,
  );

  // Old builds kept only the version string here, which made the app believe
  // it was up to date after a restart while running bundled data.
  localStorage.removeItem(LEGACY_APPLIED_VERSION_KEY);

  function currentVersion(): string | null {
    return applied.value?.version ?? bundled.value?.version ?? null;
  }
  function currentBuiltAt(): number {
    return time(applied.value?.builtAt ?? bundled.value?.builtAt);
  }

  async function loadBundled(): Promise<void> {
    if (bundled.value) return;
    try {
      // Bundled file from the app's own server: no cache-buster needed.
      const res = await fetch(
        `${import.meta.env.BASE_URL}data/data-version.json`,
        { signal: AbortSignal.timeout(STARTUP_TIMEOUT_MS) },
      );
      if (!res.ok) throw new Error(`${res.status}`);
      bundled.value = (await res.json()) as VersionManifest;
    } catch {
      bundled.value = null;
    }
  }

  /**
   * Call before Data.init(): put previously downloaded data back in place so
   * the first load already uses it. Overrides from an older app build (whose
   * bundled data has since changed) or older than the bundle are dropped.
   * Never throws and never blocks startup for more than a few seconds: if it
   * cannot finish in time the app just starts with the bundled data.
   */
  async function restore(): Promise<void> {
    await loadBundled();
    let rows: StoredOverride[];
    try {
      rows = await withTimeout(dbAll(), STARTUP_TIMEOUT_MS);
    } catch (e) {
      console.warn("[data-update] could not restore downloaded data", e);
      return;
    }
    const bundledVersion = bundled.value?.version ?? null;
    const fresh = rows.filter(
      (r) =>
        r.bundledVersion === bundledVersion &&
        time(r.builtAt) >= time(bundled.value?.builtAt),
    );
    // All languages must come from the same download.
    const valid = fresh.filter((r) => r.version === fresh[0]?.version);
    if (valid.length !== rows.length) {
      // Cleanup only: don't hold up startup for it.
      dbWrite(valid, true).catch(() => {});
    }
    if (!valid.length) return;
    for (const row of valid) {
      Data.setDataOverride(row.lang, { items: row.items, stats: row.stats });
    }
    applied.value = { version: valid[0].version, builtAt: valid[0].builtAt };
  }

  async function refreshVersions(): Promise<void> {
    await loadBundled();
    remote.value = await fetchJson<VersionManifest>(
      `${rawBase()}/data-version.json`,
    );
  }

  function updateAvailable(): boolean {
    return (
      remote.value != null &&
      remote.value.version !== currentVersion() &&
      time(remote.value.builtAt) > currentBuiltAt()
    );
  }

  async function download(lang: string) {
    message.value = `Downloading data (${lang})…`;
    const [items, stats] = await Promise.all([
      fetchText(`${rawBase()}/${lang}/items.ndjson`),
      fetchText(`${rawBase()}/${lang}/stats.ndjson`),
    ]);
    return {
      items: Data.normalizeNdjson(items),
      stats: Data.normalizeNdjson(stats),
    };
  }

  /**
   * Download newer ndjson and hot-swap it into the data layer.
   * `force` re-downloads even when the version matches (but never installs
   * data older than what the app already has).
   */
  async function apply(force = false): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    error.value = null;
    const previous = Data.snapshotDataOverride();
    const previousApplied = applied.value;
    let swapped = false;
    try {
      message.value = "Checking for updated data…";
      await refreshVersions();
      const manifest = remote.value!;

      if (time(manifest.builtAt) < currentBuiltAt()) {
        message.value = `Repo data (${manifest.version}) is older than the data in use (${currentVersion() ?? "unknown"}).`;
        return false;
      }

      const newVersion = force || updateAvailable();
      // Same version, but the user switched to a language we have not fetched yet.
      const langs = newVersion
        ? targetLangs()
        : applied.value
          ? targetLangs().filter((l) => !Data.hasDataOverride(l))
          : [];

      if (!langs.length) {
        message.value = `Up to date (${currentVersion() ?? "unknown"}).`;
        return false;
      }

      // Download and validate everything before touching the live data.
      const fetched = await Promise.all(
        langs.map(async (lang) => ({ lang, ...(await download(lang)) })),
      );

      message.value = "Applying…";
      if (newVersion) Data.clearDataOverride();
      for (const f of fetched) {
        Data.setDataOverride(f.lang, { items: f.items, stats: f.stats });
      }
      swapped = true;
      await Data.loadForLang(AppConfig().language);

      const rows: StoredOverride[] = fetched.map((f) => ({
        ...f,
        version: manifest.version,
        builtAt: manifest.builtAt ?? null,
        bundledVersion: bundled.value?.version ?? null,
      }));
      applied.value = {
        version: manifest.version,
        builtAt: manifest.builtAt ?? null,
      };
      try {
        await dbWrite(rows, newVersion);
      } catch (e) {
        console.warn("[data-update] could not persist data", e);
      }

      message.value = `Updated to ${manifest.version}.`;
      return true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      message.value = "Update failed.";
      if (swapped) {
        // Roll back to exactly what was loaded before, so items and stats
        // never end up from different versions.
        Data.restoreDataOverride(previous);
        applied.value = previousApplied;
        try {
          await Data.loadForLang(AppConfig().language);
        } catch {
          /* bundled data failed too — nothing more we can do here */
        }
      }
      return false;
    } finally {
      busy.value = false;
    }
  }

  /** Run on launch / language change when auto-update is enabled. */
  async function maybeAutoUpdate(): Promise<void> {
    if (!AppConfig().dataUpdate.auto) return;
    try {
      await apply(false);
    } catch {
      /* never block startup on a data-update failure */
    }
  }

  return {
    busy,
    message,
    error,
    remoteVersion: () => remote.value?.version ?? null,
    bundledVersion: () => bundled.value?.version ?? null,
    currentVersion,
    updateAvailable,
    refreshVersions,
    restore,
    apply,
    maybeAutoUpdate,
  };
});
