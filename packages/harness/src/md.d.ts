// Prompts are Markdown files imported as text: Vite's `?raw` in the Workers build and in vitest.
declare module "*.md?raw" {
  const text: string;
  export default text;
}
