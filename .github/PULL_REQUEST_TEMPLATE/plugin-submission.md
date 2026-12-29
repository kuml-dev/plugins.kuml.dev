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
- [ ] `downloads` is the default `plugins/<id>/releases/`, or the other target is explained below (reviewers check it by hand)
- [ ] `kumlVersionRange` is set correctly
- [ ] `licenseSpdx` is set
- [ ] Plugin tested locally with `kuml plugin install <path-to-jar>`
- [ ] If releases are signed: public key added as `signingKeys` to the plugin's entry in `public/plugins/index.json` (not to the manifest), then `npm run build-index` run again

### Description

<!-- Describe what your plugin does in 2-3 sentences -->
