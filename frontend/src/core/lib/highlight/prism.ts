// Copied from code-review frontend/src/lib/highlight/prism.ts; adapted: none
import './prismManual';
import Prism from 'prismjs';
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-ruby';
import 'prismjs/components/prism-markup-templating';
import 'prismjs/components/prism-php';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-diff';

// Loaded lazily (useTokenizer in features/diff), so the main bundle carries no grammar. Only the data tokenizer is used:
// never Prism's highlight functions, which build markup.

export type PrismToken = string | Prism.Token;

/** `text` as Prism's token tree; a language Prism lacks yields the text as one plain string. */
export function tokenize(text: string, lang: string): PrismToken[] {
  const grammar = Prism.languages[lang];
  return grammar ? Prism.tokenize(text, grammar) : [text];
}
