// The previews the Templates lists show: each template's preview (@linker-edit/gimp-mcp/templates.ts), rendered
// behind the list one template at a time.
import { cachedInfo, renderInfo, versionOf, type RenderPreview, type Template, type TemplateInfo } from "@linker-edit/gimp-mcp/templates.ts";

/**
 * The previews the Templates lists show. Looking one up never waits for GIMP: a missing one is rendered behind it, one
 * template at a time, and changed() says when it's there or failed. A file GIMP couldn't render isn't tried again until
 * it changes.
 */
export function createTemplatePreviews(options: { render: RenderPreview; canRender: () => boolean; changed: () => void }) {
  const rendering = new Map<string, Promise<TemplateInfo>>();
  /** By template file: the version GIMP couldn't render, and what it said. */
  const failed = new Map<string, { version: string; error: string }>();

  function failure(template: Template): string | null {
    const known = failed.get(template.file);
    return known && known.version === versionOf(template.file) ? known.error : null;
  }

  function info(template: Template): Promise<TemplateInfo> {
    const cached = cachedInfo(template);
    if (cached) return Promise.resolve(cached);
    let job = rendering.get(template.file);
    if (!job) {
      job = renderInfo(template, options.render).finally(() => rendering.delete(template.file));
      rendering.set(template.file, job);
    }
    return job;
  }

  return {
    /** The preview, rendered first when it has to be. */
    info,
    /** The preview when there is one; else null, and GIMP renders it when it can. */
    peek(template: Template): TemplateInfo | null {
      const cached = cachedInfo(template);
      if (cached || rendering.has(template.file) || !options.canRender() || failure(template) !== null) return cached;
      info(template).then(options.changed, (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        failed.set(template.file, { version: versionOf(template.file) ?? "", error: message });
        console.error(`Couldn't render a preview of ${template.file}: ${message}`);
        options.changed();
      });
      return null;
    },
    /** What GIMP said when it couldn't render the template as it is now; null when it didn't fail. */
    failure,
  };
}
