# Daylens Enterprise on a Mac

Daylens Enterprise is its own app beside [personal Daylens](../../README.md): `Daylens Enterprise.app`, with app ID `com.daylens.enterprise` and its own menu bar icon in `build/enterprise/`. Both use the icon in `build/`. Only one records at a time, and [each keeps its own record](../system-design.md#personal-and-enterprise-on-one-computer).

| | Personal | Enterprise |
|---|---|---|
| Record | `~/Library/Application Support/Daylens V2` | `~/Library/Application Support/Daylens V2 Shell Enterprise/members/<account>` |
| Accessibility entry | Daylens (`com.daylens.desktop.capture`) | Daylens Enterprise (`com.daylens.enterprise.capture`) |
| Key for saved sign-ins, in the Keychain | Daylens Safe Storage | Daylens Enterprise Safe Storage |
| Pages | Browser history and the Daylens extension | Browser history |
| Updates | GitHub releases | The firm's dashboard |

The browser extension stays with personal Daylens, since a browser starts one app for it. Neither app records the other: time in any Daylens window is left out.

## Build

From `v2/`, with the same public settings as the [Windows build](windows-enterprise.md#build-on-a-windows-pc) and the signing variables listed in `app/package/build.ts`:

```sh
export VITE_DAYLENS_ENTERPRISE=1 DAYLENS_WEB_URL=... NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=...
npm ci && npm run build:sqlite
DAYLENS_MAC_SIGN=1 npm run app:package
node app/package/checkRelease.ts
```

This makes `build/enterprise/Daylens-Enterprise-pilot-<version>-mac.dmg` for a first install and the `.zip` beside it for updates. macOS installs an update only when it has the same signature, so both must be signed and notarized.

## Let personal Daylens install Enterprise

Both platforms use one Enterprise release signer. It is separate from Apple signing. Keep its private file on the release Mac, outside the checkout, Drive and CI. The app and dashboard trust only SHA-256 fingerprints in `RELEASE_PINS` in `app/shared/enterpriseRelease.ts`.

1. Test the signed, notarized Mac ZIP and the Windows installer. From `v2/`, run `node app/package/signEnterprise.ts <installer> <private-file>` for each. This writes a signed manifest beside the installer.
2. After approval to deploy, publish each with `node app/package/publishEnterprise.ts <installer>`. The dashboard and personal Daylens both check the manifest’s public key against the trusted fingerprints and verify the signature for that platform, version, size and file hash.
3. Set `DAYLENS_ENTERPRISE_INSTALL=1` on the dashboard only when both downloads are ready. Leave it unset to keep the endpoint closed.

To rotate the signer, run `node app/package/signEnterprise.ts --new-key <new-private-file>` on the release Mac. It prints only the fingerprint. Ship the new fingerprint alongside the old one in the dashboard and personal app before switching signers. Remove a compromised fingerprint immediately and pause installation until updated copies are available.
