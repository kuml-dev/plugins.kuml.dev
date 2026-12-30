// Validation and issue text of the submission form. No DOM access, so node:test can import it.

/**
 * fields: trimmed form values by field id. patterns: { id, version, pluginApiVersion } from the manifest schema.
 * Returns { [fieldId]: message }, empty if the submission is valid.
 */
export function validateSubmission(fields, patterns) {
  const errors = {};
  const matches = (pattern, value) => new RegExp(pattern).test(value);
  const isUrl = (value) => {
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  };

  if (!fields.pluginId) {
    errors.pluginId = 'Plugin ID is required.';
  } else if (!matches(patterns.id, fields.pluginId)) {
    errors.pluginId =
      'Use segments separated by dots, each starting with a lowercase letter; only lowercase letters, digits and single hyphens inside a segment.';
  }
  if (!fields.name) errors.name = 'Display name is required.';
  if (!fields.category) errors.category = 'Please select a category.';
  if (!fields.version) {
    errors.version = 'Version is required.';
  } else if (!matches(patterns.version, fields.version)) {
    errors.version = 'Must be a valid semantic version, e.g. 1.0.0';
  }
  if (fields.pluginApiVersion && !matches(patterns.pluginApiVersion, fields.pluginApiVersion)) {
    errors.pluginApiVersion = 'Must be major.minor, e.g. 1.0';
  }
  if (!fields.repoUrl) {
    errors.repoUrl = 'Repository URL is required.';
  } else if (!isUrl(fields.repoUrl)) {
    errors.repoUrl = 'Must be a valid URL.';
  }
  if (fields.homepage && !isUrl(fields.homepage)) errors.homepage = 'Must be a valid URL.';
  if (!fields.license) errors.license = 'Please select a license.';
  if (!fields.maintainer) errors.maintainer = 'Maintainer is required.';
  if (!fields.description) {
    errors.description = 'Description is required.';
  } else if (fields.description.length > 300) {
    errors.description = 'Description must be 300 characters or fewer.';
  }
  return errors;
}

/** The body of the GitHub issue; empty optional values are left out. */
export function buildIssueBody(fields) {
  const optional = (label, value) => (value ? `- **${label}:** ${value}` : null);
  return [
    `## Plugin Submission`,
    ``,
    `- **Plugin ID:** \`${fields.pluginId}\``,
    `- **Name:** ${fields.name}`,
    `- **Category:** ${fields.category}`,
    `- **Version:** ${fields.version}`,
    optional('kUML Version Range', fields.kumlVersionRange),
    optional('Plugin API version', fields.pluginApiVersion),
    `- **Repository:** ${fields.repoUrl}`,
    optional('Homepage', fields.homepage),
    `- **License:** ${fields.license}`,
    `- **Maintainer:** ${fields.maintainer}`,
    ``,
    `### Description`,
    ``,
    fields.description,
    ``,
    `## Reviewer Checklist`,
    ``,
    `- [ ] Manifest schema valid`,
    `- [ ] Permissions reviewed`,
    `- [ ] Release URL, SHA-256 and size listed, if a release exists`,
    `- [ ] Registry checks pass in CI (manifest schema, permissions, index in sync; submitted JARs are never executed)`,
  ]
    .filter((line) => line !== null)
    .join('\n');
}
