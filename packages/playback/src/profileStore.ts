import type { IptvStorage } from './iptvPreferences.ts'

// Index opaque, encrypted keys per profile so account removal also erases retired libraries.
export function profileStore(vault: IptvStorage, scope: string) {
  const key = (id?: string) => JSON.stringify(['browse-v1', scope, id])
  let pending = Promise.resolve()
  let closed = false
  let known: Set<string> | undefined
  async function keys() {
    if (known) return known
    const ids: unknown = JSON.parse(await vault.read(key()) ?? '[]')
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new Error('Invalid browse index')
    return known = new Set<string>(ids)
  }
  return {
    read(id: string) {
      return pending.then(() => closed ? null : vault.read(key(id)))
    },
    write(id: string, value: string | null) {
      if (closed) return Promise.resolve()
      const task = pending.then(async () => {
        const ids = await keys()
        if (value !== null && !ids.has(id)) {
          await vault.write(key(), JSON.stringify([...ids, id]))
          ids.add(id)
        }
        await vault.write(key(id), value)
      })
      pending = task.catch(() => {})
      return task
    },
    async remove() {
      closed = true
      await pending
      for (const id of await keys()) await vault.write(key(id), null)
      await vault.write(key(), null)
    }
  }
}
