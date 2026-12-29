
export const state = {
  statements: [],
  releases: [],
  rollbackError: null,
}

export class Pool {
  on() { return this }
  async connect() {
    return {
      async query(text) {
        state.statements.push(text)
        if (text === "ROLLBACK" && state.rollbackError) throw state.rollbackError
        return { rows: [] }
      },
      release(...args) { state.releases.push(args) },
    }
  }
}
export default { Pool }
