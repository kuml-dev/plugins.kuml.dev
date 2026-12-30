## New Release of `<plugin-id>`

**Plugin ID:**
**New version:**
**Previous version:**
**kUML version used for testing:**

### Steps (see "Publishing a release" in the README)

- [ ] JAR published under a permanent `https` URL
- [ ] `public/plugins/<id>/kuml-plugin.json` set to the values of the manifest inside the JAR (`version`, `pluginApiVersion`, `kumlVersionRange`, `permissions`, `name`, `extensions`)
- [ ] Release added to `releases` in `public/plugins/index.json` with `url`, `sha256` and `size`
- [ ] `npm run build-index` run, `index.json` committed
- [ ] `npm run check-releases` passes locally

### Release

- [ ] The `kuml-plugin.json` inside the JAR declares `pluginApiVersion`
- [ ] `kumlVersionRange` is absent or excludes kUML 0.60.0
- [ ] Version is plain `X.Y.Z` (no pre-release)
- [ ] Existing releases unchanged

kUML master still reports version 0.60.0 until the next release. A JAR whose `kumlVersionRange` excludes 0.60.0 cannot be installed there. To test before that release, omit `kumlVersionRange`; kUML 0.60.0 refuses such a JAR safely.

Reviewers: check that the URL belongs to the author.

### Changelog (1–3 bullets)

-

### Maintainer attestation

- [ ] I installed exactly this JAR (same SHA-256) with `kuml plugin install --allow-unsigned <path>`, using kUML: ____ (a release after 0.60.0, or a master commit if the JAR declares no `kumlVersionRange`)
- [ ] I will not replace the file behind a published URL.
