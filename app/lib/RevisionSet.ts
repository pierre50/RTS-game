/** Set insertion order is unchanged; revision invalidates derived indexes. */
export class RevisionSet<T> extends Set<T> {
  revision = 0

  override add(value: T): this {
    if (!this.has(value)) {
      super.add(value)
      this.revision = (this.revision || 0) + 1
    }
    return this
  }

  override delete(value: T): boolean {
    const deleted = super.delete(value)
    if (deleted) this.revision++
    return deleted
  }

  override clear(): void {
    if (this.size) {
      super.clear()
      this.revision++
    }
  }
}
