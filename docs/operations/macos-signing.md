# macOS signing and notarization

The macOS release is signed with the team's Developer ID Application certificate, notarized by Apple and stapled. `v2/app/package/build.ts` does this when `DAYLENS_MAC_SIGN=1`. The **macOS signed build** workflow (`.github/workflows/macos-signed.yml`) runs it in CI.

**Releases are built [locally](#locally).** The repository has none of the secrets below, so the workflow skips.

## What the workflow does

1. Checks that every secret below is set, without reading their values. If any is missing, it stops after this step, names the missing ones in the run summary and passes. A pull request that changes the workflow file runs only this check; the build runs only from Run workflow, so a pull request never gets the secrets.
2. On `macos-15` it builds the universal release with `npm run app:package`:
   - `DAYLENS_MAC_SIGN=1` and the certificate in `CSC_LINK`, which electron-builder imports into a temporary keychain;
   - notarization through the App Store Connect API key, which is written to a file in the runner's temporary folder and deleted at the end.
3. Runs `app/package/checkRelease.ts` on the build, then checks it:
   - the signature, with `codesign --verify --deep --strict`;
   - that it was signed for `APPLE_TEAM_ID`;
   - Gatekeeper's verdict, with `spctl --assess`;
   - the stapled ticket, with `xcrun stapler validate`.
4. Keeps the disk image and ZIP as the `macos-signed` workflow artifact for 7 days. The app inside is notarized and stapled; the disk image itself isn't signed or notarized, as with local builds.

It never publishes: there is no release, tag, upload to the website or update feed. Publishing stays a maintainer step.

Run it from **Actions › macOS signed build › Run workflow**, or `gh workflow run macos-signed.yml`.

## Secrets

Add these as repository secrets (**Settings › Secrets and variables › Actions**). Only the maintainer adds them; they never go in the repository, a pull request or a log. Anyone with write access can run the workflow from a branch with an edited copy of it, so for tighter control put the secrets in a GitHub environment with a required reviewer and add `environment:` to the build job.

| Secret | What it is | Where it comes from |
| --- | --- | --- |
| `MACOS_CERTIFICATE_P12` | The Developer ID Application certificate and its private key, exported as `.p12` and base64-encoded (`base64 -i cert.p12`) | Keychain Access on the Mac that created the certificate, from the Apple Developer account's Certificates page |
| `MACOS_CERTIFICATE_PASSWORD` | The password set when exporting the `.p12` | Chosen at export |
| `APPLE_TEAM_ID` | The 10-character Team ID | Apple Developer account, Membership details |
| `APPLE_API_KEY_P8` | The whole text of the App Store Connect API key file (`AuthKey_<id>.p8`), including its BEGIN and END lines | App Store Connect, Users and Access, Integrations, App Store Connect API (Developer role is enough for notarization) |
| `APPLE_API_KEY_ID` | That key's ID | Same page |
| `APPLE_API_ISSUER` | The issuer ID shown above the keys | Same page |

## Locally

On a Mac with the Developer ID certificate in the login keychain:

```sh
cd v2
DAYLENS_MAC_SIGN=1 APPLE_TEAM_ID=… APPLE_API_KEY=/path/to/AuthKey_….p8 APPLE_API_KEY_ID=… APPLE_API_ISSUER=… npm run app:package
```

`build.ts` refuses to start if any of the four variables is missing, if the Team ID isn't 10 characters, or if the key file doesn't exist, and it never signs a test build.

It leaves the disk image, the ZIP, their `.blockmap` files and `latest-mac.yml` in `build/release`. Attach all five to the release: installed copies read `latest-mac.yml` to find an update, and update from the ZIP. They look only at the newest release, so every later one carries the Mac files too, even one made for Windows. The same release carries [the Windows pair](windows-installer.md#releasing-it), built from the same commit.
