// The snapshot's Parquet files, imported as Data modules (wrangler.jsonc `rules`).
declare module '*.parquet' {
  const bytes: ArrayBuffer
  export default bytes
}
declare module '*.wasm' {
  const module: WebAssembly.Module
  export default module
}
