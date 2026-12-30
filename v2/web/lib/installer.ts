import { bucketFrom, signedUrl } from "../../app/shared/bucket";
import { signedRelease } from "../../app/shared/enterpriseRelease";
import { appFile, releaseFile, workRelease, type WorkPlatform, type WorkRelease } from "../../app/shared/workRelease";

/** The published release with a link that works for five minutes, or null when none is published. */
async function published<T extends WorkRelease>(platform: WorkPlatform, read: (value: unknown) => T | null) {
  const bucket = bucketFrom(process.env);
  if (!bucket) return null;
  const response = await fetch(signedUrl(bucket, "GET", releaseFile(platform)), { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (response.status === 404) return null;
  const release = response.ok ? read(await response.json()) : null;
  if (!release) throw new Error("The published release can't be read");
  const file = appFile(platform, release.version);
  return { ...release, url: signedUrl(bucket, "GET", file, { filename: file.split("/").at(-1) }) };
}

/** The newest Daylens Enterprise. Ask only for someone already checked. */
export const newest = (platform: WorkPlatform) => published(platform, workRelease);

/** The newest one personal Daylens may install: it has to be signed. */
export const installable = (platform: WorkPlatform) => published(platform, (value) => signedRelease(platform, value));
