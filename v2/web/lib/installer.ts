import { bucketFrom, signedUrl } from "../../app/shared/bucket";
import { appFile, releaseFile, workRelease, type WorkPlatform } from "../../app/shared/workRelease";

/** The newest Daylens Enterprise with a link that works for five minutes, or null when none is published. Ask only for someone already checked. */
export async function newest(platform: WorkPlatform) {
  const bucket = bucketFrom(process.env);
  if (!bucket) return null;
  const response = await fetch(signedUrl(bucket, "GET", releaseFile(platform)), { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (response.status === 404) return null;
  const release = response.ok ? workRelease(await response.json()) : null;
  if (!release) throw new Error("The published release can't be read");
  const file = appFile(platform, release.version);
  return { ...release, url: signedUrl(bucket, "GET", file, { filename: file.split("/").at(-1) }) };
}
