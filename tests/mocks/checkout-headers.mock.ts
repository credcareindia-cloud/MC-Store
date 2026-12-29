let token: string | undefined
export function setAuthToken(value: string | undefined) {
  token = value
}
export async function cookies() {
  return {
    get: (name: string) => (name === "auth-token" && token ? { name, value: token } : undefined),
  }
}
