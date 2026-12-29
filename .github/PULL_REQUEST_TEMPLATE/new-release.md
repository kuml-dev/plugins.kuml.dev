## New Release of `<plugin-id>`

**Plugin ID:**
**New version:**
**Previous version:**
**kUML version range tested against:**

### Changed files in this PR

- [ ] `public/plugins/<id>/kuml-plugin.json` — `version` field updated to new version
- [ ] `npm run build-index` run, `index.json` committed

Reviewers: `downloads` (where the client loads the artefact from) lives only in the index; `npm run check-index` does not compare it with anything. If this PR changes it, check the target by hand.

### Changelog (1–3 bullets)

-

### Maintainer attestation

- [ ] I have tested this version locally with `kuml plugin install <path-to-jar>`.
- [ ] The JAR is signed with the same key as previous releases (or I am opening a separate key-rotation PR first).
