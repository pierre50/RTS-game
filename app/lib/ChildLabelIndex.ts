import type { Container, ContainerChild } from 'pixi.js'

/** Labels are assigned before attachment. Duplicate labels retain Pixi's child-order lookup. */
export class ChildLabelIndex {
  private labels = new Map<string, Set<ContainerChild>>()
  private names = new WeakMap<ContainerChild, string>()

  constructor(private host: Container) {
    for (const child of host.children) this.add(child)
    host.on('childAdded', this.add)
    host.on('childRemoved', this.remove)
  }

  private add = (child: ContainerChild): void => {
    this.remove(child)
    const label = child.label
    if (typeof label !== 'string') return
    let matches = this.labels.get(label)
    if (!matches) this.labels.set(label, (matches = new Set()))
    matches.add(child)
    this.names.set(child, label)
  }

  private remove = (child: ContainerChild): void => {
    const label = this.names.get(child)
    if (label === undefined) return
    const matches = this.labels.get(label)
    matches?.delete(child)
    if (!matches?.size) this.labels.delete(label)
    this.names.delete(child)
  }

  get(label: string): ContainerChild | null {
    const matches = this.labels.get(label)
    if (matches?.size === 1) {
      const child = matches.values().next().value!
      if (child.label === label && child.parent === this.host) return child
      this.remove(child)
      if (child.parent === this.host) this.add(child)
    }
    // Missing or duplicate labels keep the exact existing lookup semantics.
    const child = this.host.getChildByLabel(label)
    if (child) this.add(child)
    return child
  }

  destroy(): void {
    this.host.off('childAdded', this.add)
    this.host.off('childRemoved', this.remove)
    this.labels.clear()
    this.names = new WeakMap()
  }
}
