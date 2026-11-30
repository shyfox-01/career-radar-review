// Match the source adapters' JSON-only boundary.
export function pageCall(fn, ...args) {
  return `(${fn})(${args.map((value) => JSON.stringify(value ?? null)).join(",")})`;
}
