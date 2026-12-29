import { dirtyProduct } from "../helpers/fixtures.ts"

export async function getProducts() {
  return { items: [dirtyProduct()], total: 1, page: 1, limit: 24, totalPages: 1 }
}
export async function getTrendingProducts() {
  return [dirtyProduct()]
}
export async function getProductById(id: number) {
  return id === 42 ? dirtyProduct() : null
}
export async function getRelatedProducts() {
  return [dirtyProduct()]
}
export async function searchProducts(query: string) {
  return { items: [dirtyProduct()], total: 1, query }
}
