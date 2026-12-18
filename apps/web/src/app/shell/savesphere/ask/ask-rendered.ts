import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { CopilotBlock, CopilotInline } from '@dude-devtools/savesphere-ai/copilot-render';

/**
 * One line of an answer's closed-Markdown token tree (32-SS5, Milestone 1036, PD-258). Everything is rendered by INTERPOLATION: text, bold, italic, code, a break, and an `item-link` as an internal router link to the item
 * (the view model has already turned every link to an item the answer did not use into plain text). There is no `innerHTML`, no `href` taken from the model and no image: a URL in the model's text is just characters.
 */
@Component({
  selector: 'app-ask-inline',
  imports: [RouterLink],
  template: `
    @for (token of tokens(); track $index) {
      @if (token.type === 'text') {
        <span>{{ token.text }}</span>
      } @else if (token.type === 'break') {
        <br />
      } @else if (token.type === 'bold') {
        <strong class="font-semibold"><app-ask-inline [tokens]="token.children" /></strong>
      } @else if (token.type === 'italic') {
        <em><app-ask-inline [tokens]="token.children" /></em>
      } @else if (token.type === 'code') {
        <code class="rounded-sm bg-bg px-1 font-mono text-ui-xs">{{ token.text }}</code>
      } @else if (token.type === 'item-link') {
        <a [routerLink]="['/savesphere', token.itemId]" class="text-accent underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" data-testid="ask-item-link">{{ token.label }}</a>
      }
    }
  `,
})
export class AskInline {
  readonly tokens = input.required<readonly CopilotInline[]>();
}

/** The block level of the same tree: paragraphs, headings, lists and code blocks. */
@Component({
  selector: 'app-ask-rendered',
  imports: [AskInline],
  template: `
    <div class="flex flex-col gap-2 text-ui text-text" data-testid="ask-rendered">
      @for (block of blocks(); track $index) {
        @if (block.type === 'paragraph') {
          <p><app-ask-inline [tokens]="block.children" /></p>
        } @else if (block.type === 'heading') {
          <p class="font-semibold text-text" data-testid="ask-heading"><app-ask-inline [tokens]="block.children" /></p>
        } @else if (block.type === 'code-block') {
          <pre class="overflow-x-auto rounded-sm border border-border bg-bg p-2 font-mono text-ui-xs" tabindex="0" aria-label="Code in the answer">{{ block.text }}</pre>
        } @else if (block.type === 'list') {
          @if (block.ordered) {
            <ol class="list-decimal pl-4" [attr.start]="block.start">
              @for (item of block.items; track $index) { <li><app-ask-inline [tokens]="item" /></li> }
            </ol>
          } @else {
            <ul class="list-disc pl-4">
              @for (item of block.items; track $index) { <li><app-ask-inline [tokens]="item" /></li> }
            </ul>
          }
        }
      }
    </div>
  `,
})
export class AskRendered {
  readonly blocks = input.required<readonly CopilotBlock[]>();
}
