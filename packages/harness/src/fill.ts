// Prompt texts live in data/prompts as Markdown, imported as strings.

/** A prompt block with its `{{name}}`s filled in. The file's final newline is not part of the text. */
export function fill(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\n$/, "").replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!(name in vars)) throw new Error(`prompt: no value for {{${name}}}`);
    return String(vars[name]);
  });
}
