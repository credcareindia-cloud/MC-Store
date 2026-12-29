// In-memory stand-in for the sql template client. Records writes for assertions.
type Row = Record<string, unknown>
const state: { wishlist: Row[]; cart: unknown } = { wishlist: [], cart: [] }
export const dbState = state

function textOf(strings: TemplateStringsArray): string {
  return strings.join("?").replace(/\s+/g, " ").trim()
}

async function run(strings: TemplateStringsArray, values: unknown[]): Promise<unknown[]> {
  const text = textOf(strings)
  if (/^CREATE TABLE/i.test(text)) return []
  if (/SELECT product_data FROM wishlists/i.test(text)) {
    return state.wishlist.map((product_data) => ({ product_data }))
  }
  if (/INSERT INTO wishlists/i.test(text)) {
    const raw = values[2]
    state.wishlist.push(typeof raw === "string" ? JSON.parse(raw) : (raw as Row))
    return []
  }
  if (/SELECT cart_data FROM carts/i.test(text)) {
    return [{ cart_data: state.cart }]
  }
  if (/INSERT INTO carts/i.test(text)) {
    const raw = values[1]
    state.cart = typeof raw === "string" ? JSON.parse(raw) : raw
    return []
  }
  if (/DELETE FROM wishlists/i.test(text)) return []
  return []
}

export const sql = Object.assign(run, {
  query: async () => [],
  unsafe: async () => [],
})
