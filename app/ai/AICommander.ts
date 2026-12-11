import { ACTION_TYPES, BUILDING_TYPES, FAMILY_TYPES, UNIT_TYPES } from '../constants'
import { classifyMilitaryUnits } from './unitGroups'
import type { AIMilitary } from './AIMilitary'
import type { AIEntityLike, AIMemoryLike, AIStrategyPlayerLike } from './types'
import type { RuntimeCell } from '../types/map'

type Point = { i: number; j: number }
type BuildingIntel = Point & { label: string; type: string; owner: string; availableAt: number }
type Assignment = {
  unit: string
  home: Point
  until: number
  task?: { target: string; action?: string | null; work?: string | null }
}
type Operation = {
  target: string
  units: string[]
  stage: 'gathering' | 'marching' | 'fighting' | 'retreating'
  rally: Point
  startedAt: number
  progressAt: number
  distance: number
  targetHP?: number
  initialSize: number
  raid: boolean
  lastCenter?: Point
  travelBudgetMs?: number
  reinforceAt?: number
}

/** Only labels, coordinates and simulation times are persisted, never live objects. */
export type AICommandState = {
  initialized: boolean
  intel: BuildingIntel[]
  assignments: Assignment[]
  operation: Operation | null
  defenseUntil: number
  level: 'calm' | 'local' | 'reinforce' | 'emergency'
  reason: string
  style: 'raider' | 'balanced' | 'ranged'
  failures: { target: string; until: number }[]
  nextAdaptAt: number
  preferredUnit: 'infantry' | 'archers' | 'cavalry'
  searchAt: number
  lastEnemyPosition?: Point
}
export type SavedAICommand = { savedAt: number; state: AICommandState }

const alive = (unit: AIEntityLike) => !unit.isDead && !unit.isDestroyed && (unit.hitPoints || 0) > 0
const distance = (a: Point, b: Point) => Math.abs(a.i - b.i) + Math.abs(a.j - b.j)
const point = (p: Point): Point => ({ i: p.i, j: p.j })

/** Strategic building knowledge is intentionally separate from tactical enemy memory. */
export class AICommander {
  state: AICommandState
  private buildings = new Map<string, AIEntityLike>()
  private nextIntelAt = -Infinity

  constructor(
    private ai: AIStrategyPlayerLike,
    private military: AIMilitary
  ) {
    const seed = [...(ai.label || '')].reduce((sum, c) => sum + c.charCodeAt(0), 0)
    this.state = {
      initialized: false,
      intel: [],
      assignments: [],
      operation: null,
      defenseUntil: 0,
      level: 'calm',
      reason: 'Building economy',
      style: (['raider', 'balanced', 'ranged'] as const)[seed % 3],
      failures: [],
      nextAdaptAt: 0,
      preferredUnit: 'infantry',
      searchAt: 0,
    }
  }

  snapshot(): SavedAICommand {
    return { savedAt: this.ai.getNow(), state: structuredClone(this.state) }
  }

  restore(saved?: SavedAICommand): void {
    if (!saved?.state || !Array.isArray(saved.state.intel) || !Array.isArray(saved.state.assignments)) return
    if (
      !Array.isArray(saved.state.failures) ||
      !['calm', 'local', 'reinforce', 'emergency'].includes(saved.state.level) ||
      !['raider', 'balanced', 'ranged'].includes(saved.state.style)
    )
      return
    const shift = this.ai.getNow() - saved.savedAt
    if (!Number.isFinite(shift)) return
    this.state = structuredClone(saved.state)
    for (const intel of this.state.intel) intel.availableAt += shift
    for (const assignment of this.state.assignments) assignment.until += shift
    for (const failure of this.state.failures) failure.until += shift
    this.state.defenseUntil += shift
    this.state.nextAdaptAt += shift
    this.state.searchAt += shift
    if (this.state.operation) {
      this.state.operation.startedAt += shift
      this.state.operation.progressAt += shift
      if (this.state.operation.reinforceAt != null) this.state.operation.reinforceAt += shift
    }
    this.nextIntelAt = -Infinity
  }

  refreshIntel(): void {
    const now = this.ai.getNow()
    if (now < this.nextIntelAt) return
    this.nextIntelAt = now + 2500
    this.buildings.clear()
    const existing = new Map(this.state.intel.map(entry => [entry.label, entry]))
    const next: BuildingIntel[] = []
    for (const enemy of this.ai.enemyPlayers?.() || []) {
      for (const building of enemy.buildings) {
        if (!alive(building) || !this.ai.isEnemy(building.owner)) continue
        this.buildings.set(building.label, building)
        const owner = building.owner?.label || ''
        const old = existing.get(building.label)
        const visible = this.ai.views?.isVisible(building.i, building.j)
        const immediate = visible || (!this.state.initialized && building.type === BUILDING_TYPES.townCenter)
        next.push({
          ...point(building),
          label: building.label,
          type: building.type,
          owner,
          availableAt:
            old?.owner === owner
              ? old.availableAt
              : now + (immediate ? 0 : (this.ai.difficultyConfig.buildingIntelDelayMs ?? 25000)),
        })
      }
    }
    this.state.intel = next
    const knownBase = next.find(entry => entry.type === BUILDING_TYPES.townCenter && entry.availableAt <= now)
    if (knownBase) this.state.lastEnemyPosition = point(knownBase)
    this.state.initialized = true
    this.state.failures = this.state.failures.filter(entry => entry.until > now && this.buildings.has(entry.target))
  }

  knownBuildings(): AIMemoryLike[] {
    const now = this.ai.getNow()
    return this.state.intel
      .filter(entry => entry.availableAt <= now)
      .flatMap(entry => {
        const instance = this.buildings.get(entry.label)
        if (!instance || !alive(instance) || !this.ai.isEnemy(instance.owner)) return []
        return [
          {
            ...point(entry),
            label: entry.label,
            type: entry.type,
            family: FAMILY_TYPES.building,
            instance,
            visible: Boolean(this.ai.views?.isVisible(entry.i, entry.j)),
            lastSeenAt: entry.availableAt,
          },
        ]
      })
  }

  isAssigned(unit: AIEntityLike): boolean {
    return this.state.assignments.some(assignment => assignment.unit === unit.label)
  }

  private soldiers(): AIEntityLike[] {
    const { infantry, archers, cavalry, hoplites } = classifyMilitaryUnits(this.ai.units)
    return [...infantry, ...archers, ...cavalry, ...hoplites].filter(unit => alive(unit) && !unit.loadedInTransport)
  }

  private openCell(center: Point, from: Point, radius = 6): RuntimeCell | null {
    let best: RuntimeCell | null = null
    let score = Infinity
    const grid = this.ai.context.map.grid
    for (let i = Math.max(0, Math.round(center.i) - radius); i <= Math.round(center.i) + radius; i++) {
      for (let j = Math.max(0, Math.round(center.j) - radius); j <= Math.round(center.j) + radius; j++) {
        const cell = grid[i]?.[j]
        if (!cell || cell.solid || cell.border || cell.waterBorder || cell.category === 'Water') continue
        const candidate = distance(cell, center) + distance(cell, from) * 0.3
        if (candidate < score) {
          best = cell
          score = candidate
        }
      }
    }
    return best
  }

  private assign(unit: AIEntityLike, home: Point): void {
    let assignment = this.state.assignments.find(entry => entry.unit === unit.label)
    if (!assignment) {
      const previous = unit.previousTargetMemory
      const dest = unit.previousDest || unit.dest
      assignment = { unit: unit.label, home: point(home), until: 0 }
      if (unit.type === UNIT_TYPES.villager && dest && 'label' in dest && typeof dest.label === 'string') {
        assignment.task = {
          target: previous?.label || dest.label,
          action: previous?.action || unit.action,
          work: unit.previousWork || unit.work,
        }
      }
      this.state.assignments.push(assignment)
    }
    assignment.home = point(home)
    assignment.until = this.ai.getNow() + 10000
    unit.assault = false
  }

  private releaseAssignments(): void {
    const now = this.ai.getNow()
    this.state.assignments = this.state.assignments.filter(assignment => {
      const unit = this.ai.units.find(candidate => candidate.label === assignment.unit && alive(candidate))
      if (!unit) return false
      if (assignment.until > now) {
        // A defender must never follow a retreating raider across the map.
        if (distance(unit, assignment.home) > 16) {
          unit.stop?.()
          const cell = this.openCell(assignment.home, unit)
          if (cell) unit.sendTo?.(cell)
        }
        return true
      }
      unit.stop?.()
      if (assignment.task) {
        const target = this.ai.context.map.getIndexedChildByLabel?.(assignment.task.target) as AIEntityLike | null
        if (
          target &&
          !target.isDestroyed &&
          (alive(target) || (target.quantity || 0) > 0) &&
          (target.family !== FAMILY_TYPES.building || target.owner?.label === this.ai.label)
        ) {
          const commands: Record<string, ((target: AIEntityLike) => unknown) | undefined> = {
            [ACTION_TYPES.chopwood]: unit.sendToTree?.bind(unit),
            [ACTION_TYPES.forageberry]: unit.sendToBerrybush?.bind(unit),
            [ACTION_TYPES.minegold]: unit.sendToGold?.bind(unit),
            [ACTION_TYPES.minestone]: unit.sendToStone?.bind(unit),
            [ACTION_TYPES.farm]: unit.sendToFarm?.bind(unit),
            [ACTION_TYPES.fishing]: unit.sendToFish?.bind(unit),
            [ACTION_TYPES.takemeat]: unit.sendToTakeMeat?.bind(unit),
            [ACTION_TYPES.hunt]: unit.sendToHunt?.bind(unit),
            [ACTION_TYPES.build]: unit.sendToBuilding?.bind(unit),
          }
          const resume = assignment.task.action && commands[assignment.task.action]
          if (resume) resume(target)
          else {
            unit.work = null
          }
        } else {
          unit.work = null
        }
      } else if (unit.type === UNIT_TYPES.villager) {
        unit.work = null
      }
      return false
    })
  }

  /** One response per local group; only visible enemies can create an alert. */
  defend(): number {
    this.releaseAssignments()
    const now = this.ai.getNow()
    const ai = this.ai
    const groups: { home: AIEntityLike; hostiles: AIEntityLike[]; targets: AIEntityLike[] }[] = []
    const reports = ai.getActiveThreats?.() || []
    for (const report of reports) {
      const hostiles = report.hostiles.filter(enemy => alive(enemy) && ai.views?.isVisible(enemy.i, enemy.j))
      if (!hostiles.length) continue
      const group = groups.find(
        entry => distance(entry.home, report.target) <= 12 || entry.hostiles.some(enemy => hostiles.includes(enemy))
      )
      if (group) {
        group.hostiles = [...new Set([...group.hostiles, ...hostiles])]
        group.targets.push(report.target)
      } else {
        groups.push({ home: report.target, hostiles, targets: [report.target] })
      }
    }
    // Visible military entering any settlement can be intercepted before the first hit.
    for (const building of ai.buildings.filter(alive)) {
      if (groups.some(group => distance(group.home, building) <= 12)) continue
      const hostiles = (ai.getVisibleHostilesNear?.(building, 10) || []).filter(
        enemy =>
          enemy.family === FAMILY_TYPES.unit &&
          enemy.type !== UNIT_TYPES.villager &&
          alive(enemy) &&
          ai.isEnemy(enemy.owner)
      )
      if (hostiles.length) groups.push({ home: building, hostiles, targets: [building] })
    }
    const soldiers = this.soldiers()
    const workers = ai.getLivingUnitsByType(UNIT_TYPES.villager).filter(alive)
    const used = new Set<string>()
    let level: AICommandState['level'] = now < this.state.defenseUntil ? this.state.level : 'calm'
    let actions = 0
    const rank = { calm: 0, local: 1, reinforce: 2, emergency: 3 }
    groups.sort((a, b) => {
      const score = (group: typeof a) =>
        this.military.getGroupCombatPower(group.hostiles) +
        (group.targets.some(target => target.type === BUILDING_TYPES.townCenter) ? 30 : 0)
      return score(b) - score(a)
    })
    for (const group of groups) {
      const militaryEnemies = group.hostiles.filter(
        enemy => enemy.family === FAMILY_TYPES.unit && enemy.type !== UNIT_TYPES.villager
      )
      const villagerEnemies = group.hostiles.filter(enemy => enemy.type === UNIT_TYPES.villager)
      const nearTC = ai.buildings.some(
        building =>
          alive(building) && building.type === BUILDING_TYPES.townCenter && distance(building, group.home) <= 12
      )
      const targetTC = group.targets.some(target => target.type === BUILDING_TYPES.townCenter)
      const hostilePower = this.military.getGroupCombatPower(group.hostiles)
      const nearby = soldiers.filter(unit => !used.has(unit.label) && distance(unit, group.home) <= 14)
      const localPower = this.military.getGroupCombatPower(nearby)
      const criticalHP = group.targets.some(target => (target.hitPoints || 0) < (target.totalHitPoints || 1) * 0.4)
      const emergency =
        (targetTC || nearTC) &&
        (militaryEnemies.length > 0 || villagerEnemies.length >= 4) &&
        (hostilePower > localPower * 1.1 || criticalHP)
      const settlementThreat = nearTC || group.targets.some(target => target.family === FAMILY_TYPES.building)
      const reinforce = settlementThreat && militaryEnemies.length > 0 && hostilePower > localPower * 0.9
      const currentLevel = emergency ? 'emergency' : reinforce ? 'reinforce' : 'local'
      if (rank[currentLevel] > rank[level]) level = currentLevel
      if (rank[currentLevel] >= rank.reinforce) this.state.defenseUntil = now + 12000
      const target = group.hostiles[0]
      const targetIsWorker = group.home.type === UNIT_TYPES.villager
      const candidates = soldiers
        .filter(
          unit =>
            !used.has(unit.label) && (distance(unit, group.home) <= 14 || ((emergency || reinforce) && !targetIsWorker))
        )
        .sort(
          (a, b) =>
            distance(a, group.home) / Math.max(a.speed || 1, 0.1) -
            distance(b, group.home) / Math.max(b.speed || 1, 0.1)
        )
      let power = 0
      const needed = hostilePower * (emergency ? 1.35 : 1.1)
      for (const unit of candidates) {
        if (power >= needed) break
        // Remote expendable buildings may be lost before distant relief arrives.
        if (!nearTC && !targetTC && criticalHP && distance(unit, group.home) > 25) continue
        used.add(unit.label)
        this.assign(unit, group.home)
        if (!unit.dest || !('label' in unit.dest) || unit.dest.label !== target.label || unit.inactif)
          unit.sendTo?.(target, ACTION_TYPES.attack)
        power += this.military.getCombatPower(unit)
        actions++
      }
      const localWorkers = workers
        .filter(unit => !used.has(unit.label) && distance(unit, group.home) <= 10)
        .sort((a, b) => distance(a, group.home) - distance(b, group.home))
      let workerLimit = militaryEnemies.length
        ? 0
        : Math.min(Math.ceil(group.hostiles.length * 1.5) + 1, 8, Math.ceil(workers.length * 0.5))
      if (emergency && targetTC && criticalHP && power < needed)
        workerLimit = Math.min(4, Math.floor(localWorkers.length / 2))
      let fighters = 0
      for (const worker of localWorkers) {
        const healthy = (worker.hitPoints || 0) >= (worker.totalHitPoints || 1) * 0.5
        if (fighters < workerLimit && healthy && power < needed) {
          this.assign(worker, group.home)
          used.add(worker.label)
          if (target.family === FAMILY_TYPES.animal) worker.sendToHunt?.(target)
          else worker.sendToAttack?.(target)
          power += this.military.getCombatPower(worker)
          fighters++
          actions++
        } else if ((militaryEnemies.length && power < needed) || !healthy) {
          this.assign(worker, group.home)
          used.add(worker.label)
          worker.runaway?.(target)
          actions++
        }
      }
      const damaged = group.targets.find(
        building =>
          building.family === FAMILY_TYPES.building &&
          (building.hitPoints || 0) < (building.totalHitPoints || 0) &&
          alive(building)
      )
      const repairer = localWorkers.find(
        worker => !used.has(worker.label) && (worker.hitPoints || 0) > (worker.totalHitPoints || 1) * 0.5
      )
      if (damaged && repairer && power >= needed) {
        this.assign(repairer, group.home)
        used.add(repairer.label)
        repairer.sendToBuilding?.(damaged)
        actions++
      }
    }
    this.state.level = level
    if (level === 'emergency') {
      this.cancelOperation('Base endangered: offensive cancelled')
      const transport =
        ai.navalOperation?.transportLabel && this.military.getUnitByLabel(ai.navalOperation.transportLabel)
      if (transport && ai.navalOperation?.stage !== 'returning') this.military.returnNavalCargoHome(transport)
    } else if (level === 'reinforce') this.state.reason = 'Reinforcing settlement; new attacks suspended'
    if (this.state.operation)
      this.state.operation.units = this.state.operation.units.filter(
        label => !this.state.assignments.some(entry => entry.unit === label)
      )
    return actions
  }

  private cancelOperation(reason: string, failed = false): void {
    const op = this.state.operation
    if (op) {
      if (failed) this.state.failures.push({ target: op.target, until: this.ai.getNow() + 60000 })
      for (const unit of this.ai.units.filter(
        unit => op.units.includes(unit.label) && alive(unit) && !this.isAssigned(unit)
      )) {
        unit.assault = false
        unit.stop?.()
        const home = this.ai.getHomeAnchor()
        const cell = home && this.openCell(home, unit)
        if (cell) {
          unit.sendTo?.(cell)
          this.assign(unit, home!)
        }
      }
    }
    this.state.operation = null
    this.state.reason = reason
  }

  private chooseTarget(units: AIEntityLike[]): AIEntityLike | null {
    const candidates = this.military
      .getOffensiveMemories()
      .filter(
        memory =>
          memory.instance &&
          alive(memory.instance) &&
          (memory.family === FAMILY_TYPES.building || memory.visible) &&
          !this.state.failures.some(failure => failure.target === memory.label && failure.until > this.ai.getNow())
      )
    const center = this.military.getArmyCenter(units) || this.ai.getHomeAnchor()
    const land = candidates.filter(
      memory => !center || this.military.strategy.areLandConnected?.(center, memory) !== false
    )
    return (
      land.sort((a, b) => this.military.scoreEnemyTarget(b, center) - this.military.scoreEnemyTarget(a, center))[0]
        ?.instance || null
    )
  }

  private advanceOperation(): number {
    const op = this.state.operation
    if (!op) return 0
    const now = this.ai.getNow()
    let units = this.ai.units.filter(
      unit => op.units.includes(unit.label) && alive(unit) && !this.isAssigned(unit) && !unit.loadedInTransport
    )
    for (const unit of units.filter(unit => (unit.hitPoints || 0) < (unit.totalHitPoints || 1) * 0.3)) {
      const home = this.ai.getHomeAnchor()
      unit.stop?.()
      unit.assault = false
      if (home) {
        this.assign(unit, home)
        const cell = this.openCell(home, unit)
        if (cell) unit.sendTo?.(cell)
      }
    }
    units = units.filter(unit => !this.isAssigned(unit) && (unit.hitPoints || 0) >= (unit.totalHitPoints || 1) * 0.3)
    op.units = units.map(unit => unit.label)
    if (!units.length || units.length < Math.ceil(op.initialSize * 0.4)) {
      this.cancelOperation('Regrouping after losses', true)
      return 1
    }
    let target = this.military.getOffensiveMemories().find(memory => memory.label === op.target)?.instance
    if (!target || !alive(target) || !this.ai.isEnemy(target.owner)) {
      target = this.chooseTarget(units)
      if (!target) {
        this.cancelOperation('Objective gone; regrouping')
        return 1
      }
      op.target = target.label
      op.progressAt = now
      op.distance = Number.MAX_SAFE_INTEGER
      op.targetHP = undefined
      op.stage = 'marching'
    }
    const center = this.military.getArmyCenter(units)!
    if (op.stage !== 'gathering' && now >= (op.reinforceAt ?? Number.MAX_SAFE_INTEGER)) {
      const reinforcements = this.soldiers()
        .filter(
          unit =>
            !op.units.includes(unit.label) &&
            !this.isAssigned(unit) &&
            unit.inactif &&
            (unit.hitPoints || 0) >= (unit.totalHitPoints || 1) * 0.5
        )
        .slice(1, 7)
      if (reinforcements.length >= 2 && !op.raid) {
        for (const unit of reinforcements) {
          const cell = this.openCell(center, unit)
          if (!cell) continue
          unit.assault = true
          unit.sendTo?.(cell)
          op.units.push(unit.label)
          units.push(unit)
        }
      }
      op.reinforceAt = now + this.ai.difficultyConfig.attackCooldownMs
    }
    if (op.stage === 'gathering') {
      const gathered = units.filter(unit => distance(unit, op.rally) <= 7).length
      if (gathered >= Math.ceil(units.length * 0.7)) {
        op.stage = 'marching'
        op.progressAt = now
      } else if (now - op.startedAt > 18000) {
        this.cancelOperation('Rally unreachable; replanning', true)
        return 1
      } else {
        for (const unit of units.filter(unit => unit.inactif)) {
          const cell = this.openCell(op.rally, unit, 3)
          if (cell) unit.sendTo?.(cell)
        }
        this.state.reason = `Gathering ${gathered}/${units.length}`
        return 1
      }
    }
    const remaining = distance(center, target)
    const visible = Boolean(this.ai.views?.isVisible(target.i, target.j))
    if (
      remaining < op.distance - 1 ||
      (op.lastCenter && distance(center, op.lastCenter) >= 2) ||
      (visible && op.targetHP != null && (target.hitPoints || 0) < op.targetHP)
    ) {
      op.progressAt = now
      op.distance = remaining
      op.lastCenter = point(center)
    }
    if (visible) op.targetHP = target.hitPoints
    if (now - op.progressAt > 30000 || now - op.startedAt > (op.travelBudgetMs ?? 180000)) {
      this.cancelOperation('No offensive progress; changing objective', true)
      return 1
    }
    const observed = this.ai
      .getEnemyMemories({ family: FAMILY_TYPES.unit, visibleOnly: true, freshWithin: 10000 })
      .filter(memory => distance(memory, center) <= 10 && memory.instance && alive(memory.instance))
    const enemy = observed.sort((a, b) => distance(a, center) - distance(b, center))[0]?.instance
    if (
      enemy &&
      this.military.getGroupCombatPower(units) <
        this.military.getGroupCombatPower(observed.map(memory => memory.instance!)) * 0.65
    ) {
      this.cancelOperation('Visible defenders too strong; retreating', true)
      return 1
    }
    for (const unit of units) {
      unit.assault = true
      const combatTarget = enemy || (visible ? target : null)
      if (combatTarget) {
        if (!unit.dest || !('label' in unit.dest) || unit.dest.label !== combatTarget.label || unit.inactif)
          this.military.sendToAttack([unit], combatTarget)
        op.stage = 'fighting'
      } else {
        op.stage = 'marching'
        if (unit.inactif || !unit.path?.length) {
          const cell = this.openCell(target, unit, 5)
          if (cell) unit.sendTo?.(cell)
        }
      }
    }
    this.state.reason = `${op.raid ? 'Raid' : 'Wave'} ${op.stage}: ${target.type} (${units.length})`
    return 1
  }

  commandMilitary(): number {
    const ai = this.ai
    const now = ai.getNow()
    let actions = this.military.handleActiveNavalOperation()
    if (this.state.level === 'emergency' || this.state.level === 'reinforce' || now < this.state.defenseUntil) {
      this.state.reason = `Defending (${this.state.level}); attacks suspended`
      return actions
    }
    if (this.state.operation) return actions + this.advanceOperation()
    if (ai.navalOperation) {
      this.state.reason = `Naval ${ai.navalOperation.stage}`
      return actions
    }
    const available = this.soldiers().filter(
      unit => !this.isAssigned(unit) && unit.inactif && (unit.hitPoints || 0) >= (unit.totalHitPoints || 1) * 0.4
    )
    const cooldown = ai.difficultyConfig.attackCooldownMs * (this.state.style === 'raider' ? 0.8 : 1)
    if (now - (ai.lastAttackWaveAt ?? -Infinity) < cooldown) {
      this.state.reason = 'Regrouping between attacks'
      return actions
    }
    const reserve = this.state.level === 'local' ? 2 : 1
    const force = available.slice(reserve)
    const raid = force.length < Math.max(5, 4 + ai.age)
    const minForce = raid
      ? ai.difficultyConfig.raidSize || ai.difficultyConfig.attackThreshold
      : this.military.getMinAttackForce()
    if (force.length < minForce) {
      this.state.reason = `Recruiting: ${force.length}/${minForce} available after defense reserve`
      return actions
    }
    const target = this.chooseTarget(force)
    if (!target) {
      actions += this.military.maybeStartNavalTransportAttack(force)
      this.state.reason = actions
        ? 'Preparing naval operation'
        : 'No reachable objective; preparing transport or searching'
      if (!this.knownBuildings().length && now >= this.state.searchAt) {
        const last = this.state.lastEnemyPosition
        const searcher = force[0]
        const cell = last && searcher && !ai.views?.isVisible(last.i, last.j) && this.openCell(last, searcher)
        if (cell) searcher.sendTo?.(cell)
        else searcher?.explore?.()
        this.state.searchAt = now + 20000
      }
      return actions
    }
    const party = raid ? force.slice(0, Math.max(minForce, ai.difficultyConfig.raidSize)) : force
    if (!this.military.canCommitToTarget(party, target, 0.4, raid ? 0.8 : 1)) {
      this.state.failures.push({ target: target.label, until: now + 20000 })
      this.state.reason = 'Known defenses too strong; seeking another objective'
      return actions
    }
    const center = this.military.getArmyCenter(party)!
    const rally = this.openCell(center, target)
    if (!rally) {
      this.state.reason = 'No rally position'
      return actions
    }
    this.state.operation = {
      target: target.label,
      units: party.map(unit => unit.label),
      stage: 'gathering',
      rally: point(rally),
      startedAt: now,
      progressAt: now,
      distance: distance(center, target),
      initialSize: party.length,
      raid,
      lastCenter: point(center),
      travelBudgetMs: Math.max(180000, distance(center, target) * 2500),
      reinforceAt: now + ai.difficultyConfig.attackCooldownMs,
    }
    for (const unit of party) {
      unit.assault = true
      unit.sendTo?.(rally)
    }
    ai.lastAttackWaveAt = now
    return actions + 1
  }

  adaptProduction(): void {
    const now = this.ai.getNow()
    if (now < this.state.nextAdaptAt) return
    this.state.nextAdaptAt = now + 30000
    const enemies = this.ai
      .getEnemyMemories({ family: FAMILY_TYPES.unit, freshWithin: 30000, visibleOnly: true })
      .map(memory => memory.instance)
      .filter((unit): unit is AIEntityLike => !!unit && alive(unit))
    const ranged = enemies.filter(unit => (unit.range || 0) > 1).length
    this.state.preferredUnit =
      ranged >= 3 ? 'cavalry' : enemies.length >= 3 || this.state.style === 'ranged' ? 'archers' : 'infantry'
  }

  prepare(): number {
    this.refreshIntel()
    this.adaptProduction()
    return this.defend()
  }
}
