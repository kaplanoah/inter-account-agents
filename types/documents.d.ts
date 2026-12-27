// Wrangler puts a document's text into the bundle.
declare module "*.md" {
  const text: string;
  export default text;
}

// And a font's bytes.
declare module "*.woff2" {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
