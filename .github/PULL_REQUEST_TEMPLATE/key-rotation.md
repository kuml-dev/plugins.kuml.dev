## Public-Key Rotation for `<plugin-id>`

**Plugin ID:**
**Reason:** (lost key / suspected compromise / scheduled rotation)
**Effective date for new key:** YYYY-MM-DD

### Files in this PR

- [ ] `public/plugins/index.json` — new key added to `signingKeys` of the plugin's entry (`publicKey`, `keyId`, `validFrom`, `status: "ACTIVE"`)
- [ ] Old key stays in `signingKeys`: `ACTIVE` for a 90-day transition, then `REVOKED`; if compromised, `REVOKED` immediately
- [ ] `npm run build-index` run, `index.json` committed

Reviewers: `signingKeys` is a trust anchor and lives only in the index, so `npm run check-index` does not flag changes to it. Check this diff by hand, and make sure `downloads` is unchanged.

### Attestation

- [ ] All future releases will be signed with the new key.
- [ ] Old releases remain verifiable as long as the old key is `ACTIVE`; this does not apply to a revoked key.
- [ ] I understand that a 24 h manual review window applies to key rotations before this PR can be merged.
