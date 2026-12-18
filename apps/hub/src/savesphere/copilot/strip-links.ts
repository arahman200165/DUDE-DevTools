import { copilotItemLinkIds, renderCopilotMarkdown } from '@dude-devtools/savesphere-ai';

/**
 * Replaces every link to an item that was not sent with its label: the model cannot link the owner to an item it was not shown (the client demotes such a link again). Shared by the Copilot and the summaries.
 * The plain `[label](savesphere:item/<id>)` form becomes its label; the renderer also reads a label with nested or escaped brackets, a title after the target and similar shapes, so whatever still names the item
 * afterwards loses its target (Milestone 1045: a nested-bracket label used to survive the plain form).
 */
export function stripUnsentLinks(text: string, sent: ReadonlySet<string>): string {
  let out = text;
  for (const itemId of new Set(copilotItemLinkIds(renderCopilotMarkdown(text)))) {
    if (sent.has(itemId)) continue;
    const id = itemId.replace(/[^0-9a-f-]/gi, '');
    out = out.replace(new RegExp(`\\[([^\\]]*)\\]\\(savesphere:item/${id}\\)`, 'gi'), '$1');
    out = out.replace(new RegExp(`\\(\\s*savesphere:item/${id}[^)]*\\)`, 'gi'), '').replace(new RegExp(`savesphere:item/${id}`, 'gi'), '(item link removed)');
  }
  return out;
}
