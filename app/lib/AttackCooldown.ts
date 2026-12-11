// Keep combat timing on the attacker, independently of orders and movement timers.
// Times use the simulation clock so pauses and game speed apply to the cooldown.
export class AttackCooldown {
  private readyAt: number | null = null

  remaining(now: number, interval: number, immediateFirst = false): number {
    this.readyAt ??= now + (immediateFirst ? 0 : interval)
    return Math.max(0, this.readyAt - now)
  }

  consume(now: number, interval: number): void {
    // Reserve the next attack before damage can kill a target and acquire another.
    this.readyAt = now + interval
  }
}
