import { HANDLER_VERSION, os, readEnv, type HandlerConfig } from "@handler/shared";
import { fileFor, newestRelease, NoReleases, type Release } from "@handler/shared/release";
import { DamagedDownload } from "@handler/shared/release";
import { tr } from "@handler/shared/i18n";
import { fetchFolder, putFolderInPlace } from "./new-folder.js";
import { dropOldBundles, fetchBundle, NotTrusted, putInPlace, stampOf } from "./new-version.js";
import { currentOf, dropOldVersions } from "./place.js";

const ways = os.name === "macos" ? { fetch: fetchBundle, put: putInPlace, dropOld: dropOldBundles } : { fetch: fetchFolder, put: putFolderInPlace, dropOld: async (running: string) => dropOldVersions(currentOf(running)!) };

const FIRST_MS = 60_000;
const EVERY_MS = 6 * 60 * 60_000;

export interface NewVersion {
  version: string;
  current: string;
  notes: string;
  page: string;
  file: boolean;
}

export interface Updates {
  packaged: boolean;
  bundle: string | null;
  config(): HandlerConfig["update"];
  tell(version: NewVersion, asked: boolean): void;
  share(share: number): void;
  hand(): Promise<void>;
}

let found: Release | null = null;
let busy = false;

const shown = (release: Release, bundle: string | null): NewVersion => ({ version: release.version, current: HANDLER_VERSION, notes: release.notes, page: release.page, file: bundle !== null && fileFor(release, "app") !== null });

export async function lookForVersion(updates: Updates, asked: boolean): Promise<"newer" | "latest" | "nowhere"> {
  const { releases, channel } = updates.config();
  try {
    const release = await newestRelease(releases, channel, HANDLER_VERSION);
    if (!release) return "latest";
    found = release;
    updates.tell(shown(release, updates.bundle), asked);
    return "newer";
  } catch (error) {
    if (error instanceof NoReleases) return "nowhere";
    throw error;
  }
}

export function followVersions(updates: Updates): void {
  if (!updates.packaged || readEnv("REMOTE")) return;
  const look = () => {
    if (updates.config().version_check) void lookForVersion(updates, false).catch((error: Error) => console.error(`new version: ${error.message}`));
  };
  setTimeout(look, FIRST_MS).unref();
  const { bundle } = updates;
  if (bundle) setTimeout(() => void ways.dropOld(bundle).catch((error: Error) => console.error(`old versions: ${error.message}`)), FIRST_MS).unref();
  setInterval(look, EVERY_MS).unref();
}

export async function installVersion(updates: Updates): Promise<string | null> {
  const { bundle } = updates;
  if (!found || !bundle || busy) return tr("app.new_version_gone");
  busy = true;
  try {
    const fetched = await ways.fetch(found, bundle, updates.share);
    if (!fetched) return tr("app.new_version_gone");
    const placed = await ways.put(fetched, bundle, stampOf(new Date()));
    try {
      await updates.hand();
    } catch (error) {
      await placed.undo();
      throw error;
    }
    return null;
  } catch (error) {
    if (error instanceof DamagedDownload || error instanceof NotTrusted) return tr("app.new_version_damaged");
    return (error as Error).message;
  } finally {
    busy = false;
  }
}
