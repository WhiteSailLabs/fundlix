import { lexer } from './vendor/marked-16.4.2.mjs';

type SyntaxBody = {
  raw?: string;
  text?: string;
  tokens?: readonly MarkdownToken[];
};
type ListItem = { tokens: readonly MarkdownToken[]; task: boolean; checked?: boolean };
export type TableCell = { tokens: readonly MarkdownToken[] };

declare const parsedCitationIdentity: unique symbol;
export type MarkdownCitationRef = (
  `WEB:${string}:${number}` | `PDF:web-pdf-${'page' | 'cell'}:sha256:${string}`
) & { readonly [parsedCitationIdentity]: true };

export type MarkdownToken = SyntaxBody &
  (
    | { type: 'heading'; depth: number }
    | { type: 'link'; href: string }
    | ({ type: 'list'; items: readonly ListItem[] } & (
        { ordered: true; start: number } | { ordered: false; start: '' }
      ))
    | { type: 'table'; header: readonly TableCell[]; rows: readonly (readonly TableCell[])[] }
    | {
        type:
          | 'space'
          | 'paragraph'
          | 'blockquote'
          | 'strong'
          | 'em'
          | 'del'
          | 'codespan'
          | 'code'
          | 'hr'
          | 'br'
          | 'image'
          | 'checkbox'
          | 'text'
          | 'escape'
          | 'html'
          | 'def'
          | 'list_item';
      }
  );

// Both the citation scanner and the renderer use the pinned GFM tokenization.
// Its embedded/default GFM lexing path has no renderer extensions or plugin hooks.
export function lex(text: string): readonly MarkdownToken[] {
  return lexer(text, { gfm: true }) as readonly MarkdownToken[];
}

export const MAX_RENDERED_MARKDOWN = 160_000,
  MAX_MARKDOWN_DEPTH = 32;
export const citationMatches = (text: string) =>
  text.matchAll(
    /\[\[((?:WEB:[a-f0-9]{64}:[1-9][0-9]{0,3})|(?:PDF:web-pdf-(?:page|cell):sha256:[a-f0-9]{64}))\]\]/g
  ) as Iterable<RegExpExecArray & { 1: MarkdownCitationRef }>;
const inlineContainers = new Set([
  'heading',
  'paragraph',
  'blockquote',
  'strong',
  'em',
  'del',
  'text'
]);

// Only visible evidence markers count. In particular, a
// Markdown link, image, code block or code span is never a clickable citation.
export function markdownCitationRefs(text: unknown): Set<MarkdownCitationRef> {
  const refs = new Set<MarkdownCitationRef>();
  if (typeof text !== 'string' || text.length > MAX_RENDERED_MARKDOWN) return refs;
  const scan = (tokens: readonly MarkdownToken[] | undefined, depth: number): void => {
    if (depth > MAX_MARKDOWN_DEPTH) return;
    for (const token of tokens ?? []) {
      if (token.type === 'text' && !token.tokens?.length) {
        for (const match of citationMatches(token.text ?? '')) refs.add(match[1]);
      } else if (inlineContainers.has(token.type)) scan(token.tokens, depth + 1);
      else if (token.type === 'list') for (const item of token.items) scan(item.tokens, depth + 1);
      else if (token.type === 'table') {
        for (const cells of [token.header, ...token.rows])
          for (const cell of cells) scan(cell.tokens, depth + 1);
      }
    }
  };
  try {
    scan(lex(text), 0);
  } catch {
    return new Set();
  }
  return refs;
}
