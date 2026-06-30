export const descriptions: Record<string, string> = {
  'dev.kuml.plugin.theme.pdv':
    'Apply the official Partei der Vernunft branding to all kUML diagram outputs — colors, fonts, and styles aligned with PdV visual identity guidelines.',
  'dev.kuml.plugin.renderer.pdf':
    'Render kUML diagrams directly to PDF. Produces print-ready vector output suitable for documentation and formal reports.',
  'dev.kuml.plugin.layout.elk':
    'Use the Eclipse Layout Kernel (ELK) as the layout engine for kUML diagrams — advanced automatic graph layout algorithms.',
  'dev.kuml.plugin.codegen.typescript':
    'Generate TypeScript type definitions and interfaces from kUML class and component diagrams.',
  'dev.kuml.plugin.reverse.typescript':
    'Reverse-engineer TypeScript source files into kUML models — import existing codebases as diagrams.',
};

export function getDescription(pluginId: string): string {
  return descriptions[pluginId] ?? 'A kUML extension plugin.';
}
