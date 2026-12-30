## Plugin Submission

**Plugin ID:** `dev.example.my-plugin`
**Category:** theme | renderer | layout | codegen | reverse
**Name:** My Plugin
**Maintainer:** Your Name / GitHub handle

### Checklist

- [ ] `public/plugins/<id>/kuml-plugin.json` added
- [ ] Directory name equals the plugin `id`
- [ ] `npm run build-index` run and `public/plugins/index.json` committed (not edited by hand)
- [ ] `permissions` only uses `render.read-resources`, `fs.read`, `fs.write`, `network.http`, `process.exec`
- [ ] `kumlVersionRange` is optional; if set, it is correct (for a release it must exclude kUML 0.60.0)
- [ ] `licenseSpdx` is set
- [ ] With a release: steps of "First release of a new plugin" in the README done and `npm run check-releases` passes locally
- [ ] With a release: I installed exactly this JAR (same SHA-256) with `kuml plugin install --allow-unsigned <path>`, using kUML: ____ (a release after 0.60.0, or a master commit if the JAR declares no `kumlVersionRange`)

kUML master still reports version 0.60.0 until the next release. A JAR whose `kumlVersionRange` excludes 0.60.0 cannot be installed there. To test before that release, omit `kumlVersionRange`; kUML 0.60.0 refuses such a JAR safely.

### Description

<!-- Describe what your plugin does in 2-3 sentences -->
