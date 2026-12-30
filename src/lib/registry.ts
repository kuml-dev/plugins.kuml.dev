// Build-time access to the registry data under public/plugins/.
//
// The files are imported through Vite instead of read with fs relative to
// import.meta.url: since Astro 5+ pages are prerendered from a bundled chunk
// inside dist/, so a path derived from import.meta.url no longer points at the
// source tree.
import indexData from '../../public/plugins/index.json';

const manifests = import.meta.glob<{ default: any }>('../../public/plugins/*/kuml-plugin.json', {
  eager: true,
});

export const plugins: any[] = (indexData as any).plugins;

export function getManifest(plugin: any): any {
  const entry = manifests[`../../public/plugins/${plugin.id}/kuml-plugin.json`];
  return (
    entry?.default ?? {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      extensions: [],
      permissions: [],
    }
  );
}

/** Releases are written newest first by build-index. */
export function latestRelease(plugin: any): any {
  return plugin.releases?.[0];
}

export function releaseFileName(release: any): string {
  return release.url.slice(release.url.lastIndexOf('/') + 1);
}

export function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
