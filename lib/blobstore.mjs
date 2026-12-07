// Recordings in a private Vercel Blob store, for deployments whose disk doesn't
// last. Used when the project is connected to a Blob store (BLOB_STORE_ID, set
// by Vercel) or BLOB_READ_WRITE_TOKEN is set. The store must be private:
// recordings are health conversations.
//
// The audio routes and clip cutting work on files, so a recording that isn't
// on this instance's disk is downloaded to it once and read from there.
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { put, get } from "@vercel/blob";

export const usingBlob = (env = process.env) => Boolean(env.BLOB_STORE_ID || env.BLOB_READ_WRITE_TOKEN) && env.TANDEM_STORAGE !== "files";

let client = { put, get };

/** Replaces the Blob client, for tests. Needs `put` and `get` like @vercel/blob's. */
export function useBlobClient(c) {
  client = c ?? { put, get };
}

/** Uploads a recording. Returns the pathname to keep on the conversation. */
export async function saveRecordingAudio(pathname, data, contentType) {
  await client.put(pathname, data, { access: "private", contentType, allowOverwrite: true, addRandomSuffix: false });
  return pathname;
}

const downloads = new Map();

/** Downloads a stored recording to `dest`, once even when asked for twice at the same time. */
export function downloadRecordingAudio(pathname, dest) {
  if (!downloads.has(dest)) {
    downloads.set(
      dest,
      (async () => {
        const res = await client.get(pathname, { access: "private" });
        if (!res || res.statusCode !== 200 || !res.stream) throw new Error(`Recording ${pathname} is not in the Blob store`);
        await mkdir(dirname(dest), { recursive: true });
        const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
        try {
          await pipeline(Readable.fromWeb(res.stream), createWriteStream(tmp));
          await rename(tmp, dest);
        } catch (err) {
          await rm(tmp, { force: true });
          throw err;
        }
        return dest;
      })().finally(() => downloads.delete(dest)),
    );
  }
  return downloads.get(dest);
}
