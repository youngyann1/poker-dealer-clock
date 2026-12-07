const STORAGE_KEY = "poker-dealer-clock-v1";
const TELEGRAM_STORAGE_KEY = "poker_clock_state_v2";
const SHOT_CLOCK_STORAGE_KEY = "poker-shot-clock-end";
const SHOT_CLOCK_DURATION_MS = 30_000;
const SOUND_VOLUME_STORAGE_KEY = "poker-sound-volume";
const BLINDS_WARNING_MS = 120_000;
const landscapeClock = window.matchMedia("(orientation: landscape) and (min-width: 540px)");
const TRANSFER_PREFIX = "PC2.";
const REBUY_TRANSFER_PREFIX = "PC3.";
const LEGACY_TRANSFER_PREFIX = "PC1.";
const MAX_TRANSFER_LENGTH = 80_000;
const telegramSdk = window.Telegram?.WebApp || null;
const telegram = telegramSdk && (telegramSdk.initData || (telegramSdk.platform && telegramSdk.platform !== "unknown")) ? telegramSdk : null;

const DEFAULT_CHIPS = [25, 100, 500, 1000, 5000];
const DEFAULT_PLAYER_COUNT = 9;
const BASE_BLIND_LEVELS = [
  [25, 25],
  [25, 50],
  [50, 100],
  [75, 150],
  [100, 200],
  [150, 300],
  [200, 400],
  [300, 600],
  [400, 800],
  [500, 1000],
  [600, 1200],
  [800, 1600],
  [1000, 2000],
  [1500, 3000],
  [2000, 4000],
  [2500, 5000],
  [3000, 6000],
  [4000, 8000],
  [5000, 10000],
  [6000, 12000],
  [8000, 16000],
  [10000, 20000],
  [12000, 24000],
  [15000, 30000]
];
const DEFAULT_CHIP_INVENTORY = [
  { denomination: 25, count: 100 },
  { denomination: 100, count: 100 },
  { denomination: 500, count: 50 },
  { denomination: 1000, count: 25 },
  { denomination: 5000, count: 10 }
];
const LEGACY_AUTO_STRUCTURE_VERSION = 6;
const AUTO_STRUCTURE_VERSION = 10;
const RESTORABLE_AUTO_STRUCTURE_VERSIONS = [LEGACY_AUTO_STRUCTURE_VERSION, 7, 8, 9, AUTO_STRUCTURE_VERSION];
const AUTO_LEVEL_MINUTES = 20;
const TARGET_STARTING_BIG_BLINDS = 120;
const FINISH_CHIP_DIVISOR = 30;
const MAX_REBUY_BLIND_GROWTH = 1.65;
const OVERTIME_LEVEL_COUNT = 4;

function normalizeChipDenominations(value) {
  const source = Array.isArray(value) ? value : String(value || "").match(/\d+/g) || [];
  const chips = [...new Set(source.map(Number).filter((item) => Number.isFinite(item) && item > 0))].sort((a, b) => a - b);
  return chips.length ? chips : [...DEFAULT_CHIPS];
}

function normalizeChipInventory(value, legacyDenominations) {
  const source = Array.isArray(value) && value.length
    ? value
    : Array.isArray(legacyDenominations) && legacyDenominations.length
      ? normalizeChipDenominations(legacyDenominations).map((denomination) => ({ denomination, count: 50 }))
      : structuredClone(DEFAULT_CHIP_INVENTORY);
  const merged = new Map();
  source.forEach((item) => {
    const rawDenomination = Number(item?.denomination ?? item?.value ?? item);
    if (!Number.isFinite(rawDenomination) || rawDenomination <= 0) return;
    const denomination = Math.floor(rawDenomination);
    const count = Math.max(0, Math.floor(Number(item?.count) || 0));
    if (denomination) merged.set(denomination, (merged.get(denomination) || 0) + count);
  });
  const inventory = [...merged].map(([denomination, count]) => ({ denomination, count })).sort((a, b) => a.denomination - b.denomination);
  return inventory.length ? inventory : structuredClone(DEFAULT_CHIP_INVENTORY);
}

function availableChipDenominations(inventory) {
  const available = inventory.filter((item) => item.count > 0).map((item) => item.denomination);
  return available.length ? available : inventory.map((item) => item.denomination);
}

function gcd(a, b) {
  let left = Math.abs(Number(a) || 0);
  let right = Math.abs(Number(b) || 0);
  while (right) [left, right] = [right, left % right];
  return left;
}

function allocationUtility(rank, quantity, denominationCount) {
  const desired = [10, 8, 4, 2][rank] || 0;
  const useful = Math.min(quantity, desired) * (denominationCount - rank) * 25;
  const excess = Math.max(0, quantity - desired) * 3;
  const reservePenalty = rank >= Math.max(2, denominationCount - 2) ? quantity * 45 : 0;
  return useful - excess - reservePenalty;
}

function calculateStartingAllocation(startingStack, playerCount, inventory) {
  const stack = Math.max(1, Math.floor(Number(startingStack) || 0));
  const players = Math.max(1, Math.floor(Number(playerCount) || 1));
  const chips = normalizeChipInventory(inventory);
  const unit = chips.reduce((current, item) => item.count ? gcd(current, item.denomination) : current, 0) || 1;
  const divisible = stack % unit === 0;
  const target = Math.floor(stack / unit);
  let states = new Map([[0, { score: 0, counts: [] }]]);

  chips.forEach((chip, rank) => {
    const value = chip.denomination / unit;
    const cap = Math.min(Math.floor(chip.count / players), Math.floor(stack / chip.denomination));
    const previous = [...states.entries()];
    const next = new Map(states);
    previous.forEach(([amount, candidate]) => {
      for (let quantity = 1; quantity <= cap; quantity += 1) {
        const nextAmount = amount + value * quantity;
        if (nextAmount > target) break;
        const score = candidate.score + allocationUtility(rank, quantity, chips.length);
        const existing = next.get(nextAmount);
        if (!existing || score > existing.score) {
          const counts = [...candidate.counts];
          counts[rank] = quantity;
          next.set(nextAmount, { score, counts });
        }
      }
    });
    states = next;
  });

  const exact = divisible && states.has(target);
  let reached = exact ? target : 0;
  if (!exact) for (const amount of states.keys()) reached = Math.max(reached, amount);
  const winner = states.get(reached) || { counts: [] };
  const items = chips.map((chip, index) => {
    const perPlayer = winner.counts[index] || 0;
    const issued = perPlayer * players;
    return { ...chip, perPlayer, issued, reserve: chip.count - issued };
  });
  return {
    exact,
    stackPerPlayer: reached * unit,
    shortfall: Math.max(0, stack - reached * unit),
    items,
    totalIssued: reached * unit * players,
    reserveValue: items.reduce((sum, item) => sum + item.reserve * item.denomination, 0)
  };
}

function splitSharedAllocation(shared, players, rebuyCount) {
  const items = shared.items.map((chip) => {
    const issued = chip.perPlayer * players;
    return { ...chip, issued, reserve: chip.count - issued };
  });
  const starting = {
    ...shared, items, totalIssued: shared.stackPerPlayer * players,
    reserveValue: shared.reserveValue + shared.stackPerPlayer * rebuyCount
  };
  return { starting, rebuyGroups: [{ count: rebuyCount, allocation: shared }], rebuyCount };
}

function calculateTournamentAllocation(stack, players, inventory, rebuysEnabled, optimizePartialReserve = true) {
  const starting = calculateStartingAllocation(stack, players, inventory);
  if (!rebuysEnabled || !starting.exact) return { starting, rebuyGroups: [], rebuyCount: 0 };

  const asReserve = (items) => items.map(({ denomination, reserve }) => ({ denomination, count: reserve }));
  let reserve = asReserve(starting.items);
  const rebuy = calculateStartingAllocation(stack, players, reserve);
  if (rebuy.exact) return { starting, rebuyGroups: [{ count: players, allocation: rebuy }], rebuyCount: players };

  // Try a common chip mix when the ordinary starting stacks use too much of a needed denomination.
  const combined = calculateStartingAllocation(stack, players * 2, inventory);
  if (combined.exact) return splitSharedAllocation(combined, players, players);

  const rebuyGroups = [];
  let rebuyCount = 0;
  while (rebuyCount < players) {
    let low = 0;
    let high = players - rebuyCount;
    let allocation = null;
    while (low < high) {
      const count = Math.ceil((low + high) / 2);
      const candidate = calculateStartingAllocation(stack, count, reserve);
      if (candidate.exact) {
        low = count;
        allocation = candidate;
      } else {
        high = count - 1;
      }
    }
    if (!allocation) break;
    rebuyGroups.push({ count: low, allocation });
    rebuyCount += low;
    reserve = asReserve(allocation.items);
  }
  if (optimizePartialReserve && rebuyCount < players - 1) {
    let low = rebuyCount;
    let high = players - 1;
    let shared;
    while (low < high) {
      const extra = Math.ceil((low + high) / 2);
      const candidate = calculateStartingAllocation(stack, players + extra, inventory);
      if (candidate.exact) {
        low = extra;
        shared = candidate;
      } else high = extra - 1;
    }
    if (shared) return splitSharedAllocation(shared, players, low);
  }
  return { starting, rebuyGroups, rebuyCount };
}

function normalizeRebuySeats(value, players) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((seat) => Number.isInteger(seat) && seat >= 1 && seat <= players))].sort((a, b) => a - b);
}

function secondRebuyBreak(structure) {
  const firstLevel = structure.findIndex((stage) => stage.type === "level");
  if (firstLevel < 0) return -1;
  let breaks = 0;
  for (let index = firstLevel + 1; index < structure.length; index += 1) {
    if (structure[index].type === "break" && ++breaks === 2) return index;
  }
  return -1;
}

function chipUnitForTarget(targetBb, chips) {
  const options = chips.filter((chip) => chip <= targetBb / 4);
  return options[options.length - 1] || chips[0];
}

function chipUnitForPair(targetSb, targetBb, chips) {
  const exact = chips.filter((chip) => {
    const sbUnits = targetSb / chip;
    const bbUnits = targetBb / chip;
    return Math.abs(sbUnits - Math.round(sbUnits)) < 1e-9 && Math.abs(bbUnits - Math.round(bbUnits)) < 1e-9;
  });
  return exact[exact.length - 1] || chipUnitForTarget(targetBb, chips);
}

function requiredUnitForLevels(levels, chips) {
  const amounts = levels.flatMap((stage) => [stage.sb, stage.bb, stage.ante].filter((amount) => amount > 0));
  const options = chips.filter((chip) => amounts.every((amount) => amount % chip === 0));
  return options[options.length - 1] || chips[0];
}

function usefulChipsForBlock(levels, chips, startingStack = 0) {
  const maxBb = Math.max(...levels.map((stage) => Number(stage.bb) || 0), chips[0]);
  const usefulLimit = Math.max(maxBb * 4, startingStack / 6);
  return chips.filter((chip) => chip <= usefulLimit);
}

function annotateChipChanges(stages, chips, startingStack, initialInPlay = null, protectFutureChips = false, reserve) {
  const firstBreakIndex = stages.findIndex((stage) => stage.type === "break");
  const firstBlock = stages.slice(0, firstBreakIndex < 0 ? stages.length : firstBreakIndex).filter((stage) => stage.type === "level");
  let inPlay = new Set(initialInPlay?.length ? initialInPlay : usefulChipsForBlock(firstBlock, chips, startingStack));
  const rebuyCutoff = reserve?.rebuyChips?.size ? secondRebuyBreak(stages) : -1;
  const inventoryValues = new Map(reserve?.inventory.map(({ denomination, count }) => [denomination, denomination * count]));

  stages.forEach((stage, index) => {
    if (stage.type !== "break") return;
    const nextBreakOffset = stages.slice(index + 1).findIndex((item) => item.type === "break");
    const blockEnd = nextBreakOffset < 0 ? stages.length : index + 1 + nextBreakOffset;
    const nextBlock = stages.slice(index + 1, blockEnd).filter((item) => item.type === "level");
    const requiredUnit = requiredUnitForLevels(protectFutureChips ? stages.slice(index + 1) : nextBlock, chips);
    const useful = usefulChipsForBlock(nextBlock, chips);
    const exchangeable = new Set([...inPlay, ...useful.filter((chip) => chip >= requiredUnit)]);
    let remainingValue = [...exchangeable].reduce((sum, chip) => sum + (inventoryValues.get(chip) || 0), 0);
    const chipOut = [];
    for (const chip of inPlay) {
      if (chip >= requiredUnit || (index <= rebuyCutoff && reserve.rebuyChips.has(chip))) continue;
      const chipValue = inventoryValues.get(chip) || 0;
      if (reserve && remainingValue - chipValue < reserve.tableValue) continue;
      remainingValue -= chipValue;
      chipOut.push(chip);
      inPlay.delete(chip);
    }
    const chipIn = useful.filter((chip) => chip >= requiredUnit && !inPlay.has(chip));
    chipIn.forEach((chip) => inPlay.add(chip));
    stage.chipOut = chipOut;
    stage.chipIn = chipIn;
  });
  return stages;
}

function distributeMinutes(totalMinutes, levelCount) {
  const safeCount = Math.max(1, levelCount);
  const base = Math.floor(totalMinutes / safeCount);
  const remainder = totalMinutes - base * safeCount;
  return Array.from({ length: safeCount }, (_, index) => base + (index < remainder ? 1 : 0));
}

function scaledBlindLadder(startingStack, chipDenominations) {
  const stack = Math.max(100, Number(startingStack) || 3000);
  const chips = normalizeChipDenominations(chipDenominations);
  const smallestChip = chips[0];
  const targetStartingBb = stack / TARGET_STARTING_BIG_BLINDS;
  const scale = Math.max(targetStartingBb / 25, smallestChip / 25);
  const levels = BASE_BLIND_LEVELS.map(([baseSb, baseBb]) => {
    const targetSb = baseSb * scale;
    const targetBb = baseBb * scale;
    const unit = chipUnitForPair(targetSb, targetBb, chips);
    let sb = Math.max(unit, Math.round(targetSb / unit) * unit);
    let bb = Math.max(unit, Math.round(targetBb / unit) * unit);
    if (baseSb === baseBb) sb = bb;
    else if (bb <= sb) bb = sb + unit;
    return { sb, bb };
  });

  return levels.filter((level, index) => {
    if (!index) return true;
    const previous = levels[index - 1];
    return level.sb !== previous.sb || level.bb !== previous.bb;
  });
}

function insertHourlyBreaks(levels, scheduledLevelCount, startingStack, chips, initialInPlay, protectFutureChips = false, reserve) {
  const stages = [];
  let playedMinutes = 0;
  let nextBreakAt = 60;

  levels.forEach((level, index) => {
    stages.push(level);
    playedMinutes += level.duration;
    const nextLevel = levels[index + 1];
    if (!nextLevel || nextBreakAt > playedMinutes + 60) return;
    const nextPlayedMinutes = playedMinutes + nextLevel.duration;
    const currentDistance = Math.abs(playedMinutes - nextBreakAt);
    const nextDistance = Math.abs(nextPlayedMinutes - nextBreakAt);
    if (playedMinutes >= nextBreakAt || currentDistance <= nextDistance) {
      stages.push({ type: "break", duration: 10, overtime: index + 1 >= scheduledLevelCount });
      nextBreakAt += 60;
    }
  });

  return annotateChipChanges(stages, chips, startingStack, initialInPlay, protectFutureChips, reserve);
}

function buildLegacyAutomaticStructure(startingStack, hours, anteEnabled, chipDenominations, initialInPlay, playerCount, plannedRebuys) {
  const stack = Math.max(100, Number(startingStack) || 3000);
  const players = Math.max(2, Math.floor(Number(playerCount) || DEFAULT_PLAYER_COUNT));
  const selectedHours = Math.min(6, Math.max(3, Number(hours) || 4));
  const gameMinutes = selectedHours * 60;
  const chips = normalizeChipDenominations(chipDenominations);
  const ladder = scaledBlindLadder(stack, chips);
  const chipsInPlay = stack * (players + plannedRebuys);
  const targetFinishBb = chipsInPlay / FINISH_CHIP_DIVISOR;
  let finishIndex = ladder.findIndex((level) => level.bb >= targetFinishBb);
  if (finishIndex < 0) finishIndex = ladder.length - 1;

  const scheduledLevels = ladder.slice(0, finishIndex + 1);
  const scheduledDurations = distributeMinutes(gameMinutes, scheduledLevels.length);
  const overtimeLevels = ladder.slice(finishIndex + 1, finishIndex + 1 + OVERTIME_LEVEL_COUNT);
  const overtimeDuration = Math.max(1, Math.round(gameMinutes / scheduledLevels.length));
  const levels = [
    ...scheduledLevels.map((level, index) => ({
      type: "level",
      duration: scheduledDurations[index],
      sb: level.sb,
      bb: level.bb,
      ante: anteEnabled ? level.bb : 0,
      overtime: false
    })),
    ...overtimeLevels.map((level) => ({
      type: "level",
      duration: overtimeDuration,
      sb: level.sb,
      bb: level.bb,
      ante: anteEnabled ? level.bb : 0,
      overtime: true
    }))
  ];

  return insertHourlyBreaks(levels, scheduledLevels.length, stack, chips, initialInPlay);
}

function roundedBlindPair(previous, target, minimum, maximum, chips, tolerance) {
  // A larger unit is useful only if it has a multiple inside the range for this level.
  const desired = Math.min(maximum, Math.max(minimum, target));
  const unit = chips.findLast((chip) => {
    if (chip > Math.max(chips[0], target / 4)) return false;
    const first = Math.ceil(minimum / chip);
    const last = Math.floor(maximum / chip);
    if (first > last) return false;
    const rounded = Math.min(last, Math.max(first, Math.round(desired / chip))) * chip;
    return tolerance === undefined || chip === chips[0] || Math.abs(rounded - desired) <= desired * tolerance;
  });
  if (!unit) return previous;
  const evenBb = Math.round(desired / (2 * unit)) * 2 * unit;
  const keepsTwoToOne = evenBb >= minimum && evenBb <= maximum && Math.abs(evenBb - desired) <= desired * (tolerance ?? .1);
  const bb = keepsTwoToOne ? evenBb
    : Math.min(Math.floor(maximum / unit), Math.max(Math.ceil(minimum / unit), Math.round(target / unit))) * unit;
  const smallBlindUnit = chipUnitForPair(bb / 2, bb, chips);
  const playablePreviousSb = chips.some((chip) => previous.sb % chip === 0)
    ? previous.sb : Math.ceil(previous.sb / chips[0]) * chips[0];
  const sb = Math.min(bb, Math.max(playablePreviousSb, Math.floor(bb / (2 * smallBlindUnit)) * smallBlindUnit));
  return { sb, bb };
}

function buildAutomaticStructure(startingStack, hours, anteEnabled = false, chipDenominations = DEFAULT_CHIPS, initialInPlay = null, playerCount = DEFAULT_PLAYER_COUNT, reserve) {
  const stack = Math.max(100, Number(startingStack) || 3000);
  const selectedHours = [3, 4, 5, 6].includes(Number(hours)) ? Number(hours) : 4;
  const scheduledCount = selectedHours * 60 / AUTO_LEVEL_MINUTES;
  const chips = normalizeChipDenominations(chipDenominations);
  const smallestChip = chips[0];
  const [firstLevel] = scaledBlindLadder(stack, chips);
  const pairs = [firstLevel];
  // Keep the first hour and the level after the break gentle, within the chip denominations.
  for (const multiplier of [1.5, 2, 3]) {
    const previous = pairs.at(-1);
    const targetUnits = Math.round(firstLevel.bb * multiplier / smallestChip);
    const minimumUnits = Math.floor(previous.bb / smallestChip) + 1;
    const bb = Math.max(targetUnits, minimumUnits) * smallestChip;
    const sb = Math.max(previous.sb, Math.floor(bb / (2 * smallestChip)) * smallestChip);
    pairs.push({ sb, bb });
  }
  const openingCount = pairs.length;
  const startingBb = pairs.at(-1).bb;
  const chipsInPlay = stack * playerCount;
  const finishBb = Math.max(startingBb, Math.round(chipsInPlay / FINISH_CHIP_DIVISOR / smallestChip) * smallestChip);
  // Space out increases even with a coarse set, where some levels may have to repeat.
  const minStep = finishBb - startingBb >= (scheduledCount - openingCount) * smallestChip ? smallestChip : 0;
  const growth = (finishBb / startingBb) ** (1 / (scheduledCount - openingCount));

  for (let index = openingCount; index < scheduledCount + OVERTIME_LEVEL_COUNT; index += 1) {
    const previous = pairs.at(-1);
    const overtime = index >= scheduledCount;
    const target = overtime
      ? finishBb * Math.max(growth, 1.25) ** (index - scheduledCount + 1)
      : startingBb * growth ** (index - openingCount + 1);
    const minimum = previous.bb + (overtime ? smallestChip : minStep);
    const maximum = overtime ? Infinity : finishBb - (scheduledCount - 1 - index) * minStep;
    pairs.push(roundedBlindPair(previous, target, minimum, maximum, chips));
  }

  const levels = pairs.map(({ sb, bb }, index) => ({
    type: "level", duration: AUTO_LEVEL_MINUTES, sb, bb, ante: anteEnabled ? bb : 0, overtime: index >= scheduledCount
  }));
  return insertHourlyBreaks(levels, scheduledCount, stack, chips, initialInPlay, true, reserve);
}

function recalculateAfterRebuys(lastPlayedIndex) {
  if (!usesRebuyPacing() || !state.rebuySeats.length) return false;
  const cutoff = secondRebuyBreak(state.structure);
  if (cutoff < 0) return false;
  const firstFutureIndex = Math.max(cutoff, lastPlayedIndex) + 1;
  const played = state.structure.slice(0, firstFutureIndex);
  const future = state.structure.slice(firstFutureIndex);
  const regularCount = future.filter((stage) => stage.type === "level" && !stage.overtime).length;
  if (!regularCount) return false;

  // Respect color-ups already shown to the dealer, including the second break.
  const retired = new Set();
  const { starting, rebuyGroups } = calculateTournamentAllocation(state.startingStack, state.playerCount, state.chipInventory, true,
    state.autoStructureVersion >= AUTO_STRUCTURE_VERSION);
  const inPlay = new Set(initialTournamentChips(starting, rebuyGroups));
  for (const stage of played) {
    if (stage.type !== "break") continue;
    stage.chipOut?.forEach((chip) => { retired.add(chip); inPlay.delete(chip); });
    stage.chipIn?.forEach((chip) => { retired.delete(chip); inPlay.add(chip); });
  }
  const chips = state.chipDenominations.filter((chip) => !retired.has(chip));
  if (!chips.length) return false;
  let previous = played.findLast((stage) => stage.type === "level");
  const startingBb = previous.bb;
  let baselineBb = startingBb;
  const smallestChip = chips[0];
  const finishBb = Math.round(actualTournamentChips() / FINISH_CHIP_DIVISOR / smallestChip) * smallestChip;
  const growth = (Math.max(finishBb, startingBb) / startingBb) ** (1 / regularCount);
  let step = 0;
  const updated = future.map((stage) => {
    if (stage.type === "break") return { ...stage };
    const target = stage.overtime ? previous.bb * Math.max(1.25, Math.min(growth, MAX_REBUY_BLIND_GROWTH)) : startingBb * growth ** ++step;
    const minimum = Math.max(stage.bb, (Math.floor(previous.bb / smallestChip) + 1) * smallestChip);
    const maxGrowth = Math.max(MAX_REBUY_BLIND_GROWTH, stage.bb / baselineBb);
    const maximum = Math.max(Math.ceil(minimum / smallestChip) * smallestChip, previous.bb * maxGrowth);
    const next = roundedBlindPair(previous, target, minimum, maximum, chips, .04);
    baselineBb = stage.bb;
    previous = { sb: Math.max(stage.sb, next.sb), bb: next.bb };
    return { ...stage, ...previous, ante: state.anteEnabled ? previous.bb : 0 };
  });
  annotateChipChanges(updated, chips, state.startingStack, [...inPlay], true, {
    inventory: state.chipInventory, tableValue: actualTournamentChips()
  });
  state.structure = [...played, ...updated];
  return true;
}

function hasRestorableStructure(snapshot, mode) {
  return Array.isArray(snapshot.structure) && snapshot.structure.length > 0 && (mode === "manual"
    || RESTORABLE_AUTO_STRUCTURE_VERSIONS.includes(Number(snapshot.autoStructureVersion)));
}

function restoredStructureVersion(snapshot, restoreStructure) {
  const version = Number(snapshot.autoStructureVersion);
  return restoreStructure && RESTORABLE_AUTO_STRUCTURE_VERSIONS.includes(version) ? version : AUTO_STRUCTURE_VERSION;
}

const saved = loadState();
const initialAnteEnabled = typeof saved.anteEnabled === "boolean" ? saved.anteEnabled : false;
const initialChipInventory = normalizeChipInventory(saved.chipInventory, saved.chipDenominations);
const initialChipDenominations = availableChipDenominations(initialChipInventory);
const initialPlayerCount = Math.min(100, Math.max(2, Math.floor(Number(saved.playerCount) || DEFAULT_PLAYER_COUNT)));
const initialRebuysEnabled = saved.rebuysEnabled === true;
const initialAutoHours = [3, 4, 5, 6].includes(Number(saved.autoHours)) ? Number(saved.autoHours) : 4;
const initialStartingStack = Number(saved.startingStack) || 3000;
const initialMode = saved.structureMode === "manual" ? "manual" : "auto";
const canRestoreStructure = hasRestorableStructure(saved, initialMode);
const initialStructure = canRestoreStructure
  ? saved.structure
  : transferAutoStructure({
    startingStack: initialStartingStack, autoHours: initialAutoHours, anteEnabled: initialAnteEnabled,
    chipInventory: initialChipInventory, playerCount: initialPlayerCount, rebuysEnabled: initialRebuysEnabled
  });
initialStructure.forEach((stage) => {
  if (stage.type === "level") stage.ante = initialAnteEnabled ? Number(stage.bb) || 0 : 0;
});
const defaultStructure = buildAutomaticStructure(3000, 4, false);
const state = {
  structure: initialStructure,
  structureMode: initialMode,
  autoStructureVersion: restoredStructureVersion(saved, canRestoreStructure),
  autoHours: initialAutoHours,
  anteEnabled: initialAnteEnabled,
  chipInventory: initialChipInventory,
  chipDenominations: initialChipDenominations,
  playerCount: initialPlayerCount,
  rebuysEnabled: initialRebuysEnabled,
  rebuySeats: initialRebuysEnabled && canRestoreStructure ? normalizeRebuySeats(saved.rebuySeats, initialPlayerCount) : [],
  rebuysClosed: initialRebuysEnabled && canRestoreStructure && saved.rebuysClosed === true,
  startingStack: initialStartingStack,
  levelIndex: canRestoreStructure ? Math.min(Number(saved.levelIndex) || 0, Math.max(0, initialStructure.length - 1)) : 0,
  remainingMs: canRestoreStructure && Number.isFinite(Number(saved.remainingMs)) ? Math.max(0, Number(saved.remainingMs)) : Math.max(1, Number(initialStructure[0]?.duration) || 20) * 60_000,
  running: canRestoreStructure && Boolean(saved.running),
  endsAt: canRestoreStructure ? Number(saved.endsAt) || null : null,
  tournamentStartedAt: canRestoreStructure ? Number(saved.tournamentStartedAt) || null : null,
  elapsedBeforeStart: canRestoreStructure ? Number(saved.elapsedBeforeStart) || 0 : 0,
  players: [],
  priorPot: "",
  savedAt: Number(saved.savedAt) || 0,
  potWinners: {}
};

let audioContext = null;
let audioMaster = null;
let blindVoiceAssets = null;
let blindVoiceSources = [];
let blindVoiceRequest = 0;
let shotClockEndsAt = loadShotClock();
let clockUndo = null;
let savedBadgeSlide = null;
let portraitView = "clock";
let wakeLock = null;
let wakeLockPending = false;
let toastTimer = null;
let telegramSaveTimer = null;
let telegramPersistChain = Promise.resolve();

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const formatNumber = (value) => new Intl.NumberFormat("ru-RU").format(Number(value) || 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
let soundVolume = loadSoundVolume();

function loadState() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; }
  catch { return {}; }
}

function stateSnapshot() {
  return {
    structure: state.structure,
    structureMode: state.structureMode,
    autoStructureVersion: state.autoStructureVersion,
    autoHours: state.autoHours,
    anteEnabled: state.anteEnabled,
    chipInventory: state.chipInventory,
    chipDenominations: state.chipDenominations,
    playerCount: state.playerCount,
    rebuysEnabled: state.rebuysEnabled,
    rebuySeats: state.rebuySeats,
    rebuysClosed: state.rebuysClosed,
    startingStack: state.startingStack,
    levelIndex: state.levelIndex,
    remainingMs: state.remainingMs,
    running: state.running,
    endsAt: state.endsAt,
    tournamentStartedAt: state.tournamentStartedAt,
    elapsedBeforeStart: state.elapsedBeforeStart,
    savedAt: state.savedAt
  };
}

function writeLocalSnapshot(snapshot = stateSnapshot()) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); }
  catch { /* Telegram DeviceStorage remains available when browser storage is restricted. */ }
}

function saveState(options = {}) {
  state.savedAt = Date.now();
  const snapshot = stateSnapshot();
  writeLocalSnapshot(snapshot);
  if (options.telegram !== false) queueTelegramSave(snapshot);
}

function queueTelegramSave(snapshot) {
  if (!telegram) return;
  clearTimeout(telegramSaveTimer);
  setTelegramStatus("Сохраняю…", "syncing");
  telegramSaveTimer = setTimeout(() => {
    telegramPersistChain = telegramPersistChain.then(() => persistToTelegram(snapshot)).catch(() => {
      setTelegramStatus("Сохранено локально", "error");
    });
  }, 300);
}

async function persistToTelegram(snapshot) {
  if (!telegram) return;
  const value = JSON.stringify(snapshot);
  const targets = [telegram.DeviceStorage, telegram.CloudStorage].filter(Boolean);
  if (!targets.length) {
    setTelegramStatus("Сохранено локально");
    return;
  }
  const results = await Promise.all(targets.map((storage) => telegramStorageSet(storage, TELEGRAM_STORAGE_KEY, value)));
  if (results.some(Boolean)) setTelegramStatus(results.every(Boolean) ? "Сохранено" : "Сохранено на устройстве");
  else setTelegramStatus("Сохранено локально", "error");
}

function telegramStorageSet(storage, key, value) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(() => finish(false), 2500);
    try { storage.setItem(key, value, (error, stored) => finish(!error && stored !== false)); }
    catch { finish(false); }
  });
}

function telegramStorageGet(storage, key) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(value || null);
    };
    const timeout = setTimeout(() => finish(null), 2500);
    try { storage.getItem(key, (error, value) => finish(error ? null : value)); }
    catch { finish(null); }
  });
}

function parseStoredSnapshot(value) {
  if (!value) return null;
  try {
    const snapshot = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(snapshot.structure) || !snapshot.structure.length) return null;
    return snapshot;
  } catch { return null; }
}

function applyStoredSnapshot(snapshot) {
  if (!snapshot) return false;
  if (clockUndo?.kind !== "shot") clearClockUndo();
  state.structureMode = snapshot.structureMode === "manual" ? "manual" : "auto";
  state.autoHours = [3, 4, 5, 6].includes(Number(snapshot.autoHours)) ? Number(snapshot.autoHours) : 4;
  state.anteEnabled = typeof snapshot.anteEnabled === "boolean" ? snapshot.anteEnabled : false;
  state.chipInventory = normalizeChipInventory(snapshot.chipInventory, snapshot.chipDenominations);
  state.chipDenominations = availableChipDenominations(state.chipInventory);
  state.playerCount = clamp(Math.floor(Number(snapshot.playerCount) || DEFAULT_PLAYER_COUNT), 2, 100);
  state.startingStack = Number(snapshot.startingStack) || 3000;
  state.rebuysEnabled = snapshot.rebuysEnabled === true;
  const restoreStructure = hasRestorableStructure(snapshot, state.structureMode);
  state.autoStructureVersion = restoredStructureVersion(snapshot, restoreStructure);
  state.structure = restoreStructure
    ? snapshot.structure
    : transferAutoStructure(state);
  state.structure.forEach((stage) => {
    if (stage.type === "level") stage.ante = state.anteEnabled ? Number(stage.bb) || 0 : 0;
  });
  state.levelIndex = restoreStructure ? clamp(Number(snapshot.levelIndex) || 0, 0, state.structure.length - 1) : 0;
  state.rebuySeats = state.rebuysEnabled && restoreStructure ? normalizeRebuySeats(snapshot.rebuySeats, state.playerCount) : [];
  state.rebuysClosed = state.rebuysEnabled && restoreStructure && snapshot.rebuysClosed === true;
  updateRebuyCutoff();
  state.remainingMs = restoreStructure ? Math.max(0, Number(snapshot.remainingMs) || 0) : stageDurationMs();
  state.running = restoreStructure && Boolean(snapshot.running);
  state.endsAt = restoreStructure ? Number(snapshot.endsAt) || null : null;
  state.tournamentStartedAt = restoreStructure ? Number(snapshot.tournamentStartedAt) || null : null;
  state.elapsedBeforeStart = restoreStructure ? Number(snapshot.elapsedBeforeStart) || 0 : 0;
  state.savedAt = Number(snapshot.savedAt) || 0;
  return true;
}

async function hydrateFromTelegram() {
  if (!telegram) return;
  const storages = [telegram.DeviceStorage, telegram.CloudStorage].filter(Boolean);
  if (!storages.length) return setTelegramStatus("Локальное сохранение");
  setTelegramStatus("Восстановление…", "syncing");
  const values = await Promise.all(storages.map((storage) => telegramStorageGet(storage, TELEGRAM_STORAGE_KEY)));
  const candidates = [stateSnapshot(), ...values.map(parseStoredSnapshot).filter(Boolean)];
  candidates.sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0));
  const freshest = candidates[0];
  const previousSavedAt = state.savedAt;
  if ((Number(freshest.savedAt) || 0) > previousSavedAt) applyStoredSnapshot(freshest);
  reconcileRunningTimer();
  saveState();
  renderClock();
  renderSchedule();
  renderPlayers();
  setTelegramStatus((Number(freshest.savedAt) || 0) > previousSavedAt ? "Восстановлено" : "Сохранено");
}

function setTelegramStatus(text, mode = "") {
  const badge = document.querySelector("#telegramStatus");
  if (!badge || !telegram) return;
  badge.hidden = false;
  badge.textContent = text;
  badge.classList.toggle("is-syncing", mode === "syncing");
  badge.classList.toggle("is-error", mode === "error");
}

function updateTelegramClosingProtection() {
  if (!telegram) return;
  try {
    if (state.running) telegram.enableClosingConfirmation?.();
    else telegram.disableClosingConfirmation?.();
  } catch { /* Older Telegram clients can ignore this enhancement. */ }
}

function resumeFromBackground() {
  const previousIndex = state.levelIndex;
  const wasRunning = state.running;
  reconcileRunningTimer();
  if (previousIndex !== state.levelIndex || wasRunning !== state.running) {
    clearClockUndo("blinds");
    saveState();
    if (wasRunning && document.visibilityState === "visible") playStageChange(state.running ? previousIndex : state.levelIndex);
  }
  if (state.running) requestWakeLock();
  renderClock();
  updateShotClock();
  updateTelegramClosingProtection();
}

function initializeTelegram() {
  if (!telegram) return;
  try {
    telegram.ready();
    telegram.expand();
    telegram.setHeaderColor?.("#07111f");
    telegram.setBackgroundColor?.("#050a13");
    telegram.setBottomBarColor?.("#050a13");
    if (telegram.isVersionAtLeast?.("8.0")) {
      telegram.onEvent?.("fullscreenChanged", syncTelegramFullscreen);
      telegram.unlockOrientation?.();
      if (!telegram.isFullscreen) telegram.requestFullscreen?.();
    }
    telegram.onEvent?.("activated", resumeFromBackground);
    telegram.onEvent?.("deactivated", () => saveState());
  } catch { /* The regular browser build keeps working outside Telegram. */ }
  syncTelegramFullscreen();
  updateTelegramClosingProtection();
  window.addEventListener("offline", () => {
    saveState();
    setTelegramStatus("Оффлайн · сохранено", "error");
  });
  window.addEventListener("online", () => hydrateFromTelegram());
  hydrateFromTelegram();
}

function syncTelegramFullscreen() {
  document.documentElement.classList.toggle("is-telegram-fullscreen", telegram?.isFullscreen === true);
}

function currentStage() { return state.structure[state.levelIndex] || state.structure[0]; }

function stageDurationMs(stage = currentStage()) {
  return Math.max(1, Number(stage?.duration) || 1) * 60_000;
}

function reconcileRunningTimer(now = Date.now()) {
  if (!state.running || !state.endsAt) return;
  let structureChanged = false;
  while (now >= state.endsAt && state.levelIndex < state.structure.length - 1) {
    const previousIndex = state.levelIndex;
    state.levelIndex += 1;
    structureChanged = updateRebuyCutoff(false, previousIndex) || structureChanged;
    state.endsAt += stageDurationMs();
  }
  structureChanged = updateRebuyCutoff() || structureChanged;
  if (now >= state.endsAt && state.levelIndex >= state.structure.length - 1) {
    updateRebuyCutoff(true);
    state.elapsedBeforeStart = elapsedAt(state.endsAt);
    state.tournamentStartedAt = null;
    state.remainingMs = 0;
    state.running = false;
    state.endsAt = null;
    releaseWakeLock();
  } else {
    state.remainingMs = Math.max(0, state.endsAt - now);
  }
  if (structureChanged && $("#structureView").classList.contains("is-active")) renderSchedule();
}

function formatClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function nonBreakLevelNumber(index) {
  return state.structure.slice(0, index + 1).filter((stage) => stage.type === "level").length;
}

function renderClock() {
  const stage = currentStage();
  const next = state.structure[state.levelIndex + 1];
  const duration = stageDurationMs(stage);
  const progress = clamp((state.remainingMs / duration) * 100, 0, 100);
  const isBreak = stage.type === "break";

  $("#levelLabel").textContent = isBreak
    ? (stage.overtime ? "Перерыв · доп. время" : "Перерыв")
    : (stage.overtime ? `Доп. уровень ${nonBreakLevelNumber(state.levelIndex)}` : `Уровень ${nonBreakLevelNumber(state.levelIndex)}`);
  $("#levelLabel").classList.toggle("break", isBreak);
  $("#levelDuration").textContent = `${stage.duration} ${pluralMinutes(stage.duration)}`;
  $("#timerKicker").textContent = isBreak ? "ДО КОНЦА ПЕРЕРЫВА" : "ДО ПОВЫШЕНИЯ";
  $("#timerDisplay").textContent = formatClock(state.remainingMs);
  const warnsOfIncrease = next?.type === "level" && state.remainingMs <= BLINDS_WARNING_MS;
  const warnsOfBreak = next?.type !== "level" && state.remainingMs <= 60_000 && state.remainingMs > 10_000;
  $("#timerDisplay").classList.toggle("is-warning", warnsOfIncrease || warnsOfBreak);
  $("#timerDisplay").classList.toggle("is-critical", state.remainingMs <= 10_000);
  $("#progressBar").style.width = `${progress}%`;
  $("#currentBlindsBlock").hidden = isBreak;
  if (!isBreak) {
    $("#currentBlinds").textContent = `${formatNumber(stage.sb)} / ${formatNumber(stage.bb)}`;
    $("#currentAnte").textContent = stage.ante ? `анте ${formatNumber(stage.ante)}` : "без анте";
  }
  const showChipNotice = isBreak && state.structureMode === "auto";
  $("#breakChipNotice").hidden = !showChipNotice;
  if (showChipNotice) {
    const actions = [];
    if (stage.chipOut?.length) actions.push(`вывести ${formatChipList(stage.chipOut)}`);
    if (stage.chipIn?.length) actions.push(`ввести ${formatChipList(stage.chipIn)}`);
    $("#breakChipTitle").textContent = actions.length ? "Пора обновить набор фишек" : "Состав фишек без изменений";
    $("#breakChipText").textContent = actions.length ? `${actions.join("; ")}.` : "На этом перерыве ничего выводить или вводить не нужно.";
  }
  if (!next) {
    $("#nextBlinds").textContent = "Конец турнира";
    $("#nextMeta").textContent = "Последний уровень структуры";
  } else if (next.type === "break") {
    $("#nextBlinds").textContent = "Перерыв";
    $("#nextMeta").textContent = `${next.duration} ${pluralMinutes(next.duration)}`;
  } else {
    $("#nextBlinds").textContent = `${formatNumber(next.sb)} / ${formatNumber(next.bb)}`;
    $("#nextMeta").textContent = `${next.overtime ? "доп. время · " : ""}${next.duration} мин · ${next.ante ? `анте ${formatNumber(next.ante)}` : "без анте"}`;
  }
  $("#playIcon").textContent = state.running ? "Ⅱ" : "▶";
  $("#playButton").setAttribute("aria-label", state.running ? "Поставить таймер на паузу" : "Запустить таймер");
  renderRebuyClock();
}

function usesRebuyPacing() {
  return state.rebuysEnabled && state.structureMode === "auto" && state.autoStructureVersion >= 9;
}

function actualTournamentChips() {
  return state.startingStack * (state.playerCount + state.rebuySeats.length);
}

function updateRebuyCutoff(finished = false, lastPlayedIndex = state.levelIndex) {
  if (!state.rebuysEnabled || state.rebuysClosed) return false;
  const cutoff = secondRebuyBreak(state.structure);
  if (!finished && (cutoff < 0 || state.levelIndex <= cutoff)) return false;
  state.rebuysClosed = true;
  return !finished && recalculateAfterRebuys(lastPlayedIndex);
}

function rebuyWindowText() {
  return secondRebuyBreak(state.structure) >= 0 ? "до конца второго перерыва" : "до закрытия дилером";
}

function renderRebuyClock() {
  $("#rebuyClock").hidden = !state.rebuysEnabled;
  if (!state.rebuysEnabled) return;
  const status = $("#rebuyClockStatus");
  const chipCount = $("#rebuyChipCount");
  const button = $("#openRebuy");
  const used = state.rebuySeats.length;
  const chipsInPlay = actualTournamentChips();
  const closed = state.rebuysClosed || used === state.playerCount;
  const title = closed ? `Ребаи закрыты · ${used} из ${state.playerCount}` : `Ребаи · ${used} из ${state.playerCount}`;
  const finishIndex = state.rebuysClosed && state.structureMode === "auto"
    ? state.structure.findIndex((stage) => stage.type === "level" && stage.bb >= chipsInPlay / FINISH_CHIP_DIVISOR)
    : -1;
  const finish = finishIndex >= 0 ? ` · ориентир ${state.structure[finishIndex].overtime ? "на доп. уровне " : "на уровне "}${nonBreakLevelNumber(finishIndex)}` : "";
  const details = `По учёту ${formatNumber(chipsInPlay)} фишек${finish}`;
  const label = closed ? "По местам" : "+ Ребай";
  if (status.textContent !== title) status.textContent = title;
  if (chipCount.textContent !== details) chipCount.textContent = details;
  if (button.textContent !== label) button.textContent = label;
  if (closed && $("#rebuyDialog").open && !$("#closeRebuys").hidden) renderRebuyDialog();
}

function renderRebuyDialog() {
  const closed = state.rebuysClosed || state.rebuySeats.length === state.playerCount;
  const used = new Set(state.rebuySeats);
  $("#rebuyDialogHint").textContent = closed
    ? "Отмечены места, которые уже использовали ребай."
    : `Выберите номер места. Один ребай добавляет ${formatNumber(state.startingStack)} фишек. Ребаи доступны ${rebuyWindowText()}.${usesRebuyPacing() ? " После закрытия пересчитаются будущие блайнды." : ""}`;
  $("#rebuySeats").innerHTML = Array.from({ length: state.playerCount }, (_, index) => {
    const seat = index + 1;
    const marked = used.has(seat);
    const label = `Место ${seat}${marked ? ", ребай использован" : ""}`;
    return `<button class="outline-button" type="button" data-rebuy-seat="${seat}" aria-label="${label}" ${closed || marked ? "disabled" : ""}>${seat}${marked ? " ✓" : ""}</button>`;
  }).join("");
  $("#closeRebuys").hidden = closed;
}

function openRebuyDialog() {
  renderRebuyDialog();
  $("#rebuyDialog").showModal();
}

function recordRebuy(seat) {
  if (state.running && state.endsAt && state.endsAt <= Date.now()) timerTick();
  if (!state.rebuysEnabled || state.rebuysClosed || !Number.isInteger(seat)
    || seat < 1 || seat > state.playerCount || state.rebuySeats.includes(seat)) return;
  rememberClockAction("rebuy");
  state.rebuySeats = [...state.rebuySeats, seat];
  saveState();
  renderRebuyClock();
  $("#rebuyDialog").close();
  showToast(`Ребай записан · место ${seat}`);
}

function closeRebuysManually() {
  if (!state.rebuysEnabled || state.rebuysClosed) return;
  rememberClockAction("rebuy");
  state.rebuysClosed = true;
  const changed = recalculateAfterRebuys(state.levelIndex);
  saveState();
  renderClock();
  $("#rebuyDialog").close();
  showToast(changed ? "Ребаи закрыты · будущие блайнды пересчитаны" : "Ребаи закрыты");
}

function pluralMinutes(value) {
  const n = Math.abs(Number(value)) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return "минут";
  if (n1 > 1 && n1 < 5) return "минуты";
  if (n1 === 1) return "минута";
  return "минут";
}

function loadShotClock() {
  try {
    const savedEnd = localStorage.getItem(SHOT_CLOCK_STORAGE_KEY);
    if (savedEnd === null) return null;
    const endsAt = Number(savedEnd);
    return Number.isFinite(endsAt) && endsAt > Date.now() ? endsAt : 0;
  } catch {
    return null;
  }
}

function saveShotClock(endsAt) {
  shotClockEndsAt = endsAt;
  try {
    if (endsAt === null) localStorage.removeItem(SHOT_CLOCK_STORAGE_KEY);
    else localStorage.setItem(SHOT_CLOCK_STORAGE_KEY, String(endsAt));
  } catch { /* The countdown works without local storage. */ }
}

function toggleShotClock() {
  const now = Date.now();
  if (shotClockEndsAt > 0 && shotClockEndsAt <= now) updateShotClock(now);
  rememberClockAction("shot", now);
  if (shotClockEndsAt === null) {
    unlockAudio();
    saveShotClock(now + SHOT_CLOCK_DURATION_MS);
  } else {
    saveShotClock(null);
  }
  updateShotClock(now);
}

function updateShotClock(now = Date.now()) {
  const expired = shotClockEndsAt > 0 && shotClockEndsAt <= now;
  if (expired) saveShotClock(0);

  const running = shotClockEndsAt > 0;
  const finished = shotClockEndsAt === 0;
  const remaining = running ? shotClockEndsAt - now : finished ? 0 : SHOT_CLOCK_DURATION_MS;
  const container = $("#shotClock");
  const display = $("#shotClockDisplay");
  const status = $("#shotClockStatus");
  const time = formatClock(remaining);
  const message = finished ? "Время вышло" : "";
  const action = running || finished ? "Сбросить таймер хода до 30 секунд" : "Запустить таймер хода";

  if (display.textContent !== time) display.textContent = time;
  if (status.textContent !== message) status.textContent = message;
  if (container.getAttribute("aria-label") !== action) container.setAttribute("aria-label", action);
  container.classList.toggle("is-running", running);
  container.classList.toggle("is-urgent", running && remaining <= 5_000);
  container.classList.toggle("is-finished", finished);

  if (expired && document.visibilityState === "visible") playShotClockAlarm();
}

function blindsRemainingAt(now) {
  return state.running && state.endsAt ? Math.max(0, state.endsAt - now) : state.remainingMs;
}

function elapsedAt(now) {
  return state.elapsedBeforeStart + (state.tournamentStartedAt ? Math.max(0, now - state.tournamentStartedAt) : 0);
}

function shotClockRemainingAt(now) {
  return shotClockEndsAt === null ? null : Math.max(0, shotClockEndsAt - now);
}

function rememberClockAction(kind, now = Date.now()) {
  if (kind === "shot") {
    clockUndo = { kind, remainingMs: shotClockRemainingAt(now) };
  } else if (kind === "rebuy") {
    clockUndo = { kind, rebuySeats: state.rebuySeats, rebuysClosed: state.rebuysClosed, structure: state.structure };
  } else {
    clockUndo = {
      kind,
      levelIndex: state.levelIndex,
      remainingMs: blindsRemainingAt(now),
      elapsedMs: elapsedAt(now),
      running: state.running,
      rebuysClosed: state.rebuysClosed,
      structure: state.structure
    };
  }
  $("#undoClockAction").disabled = false;
}

function clearClockUndo(kind) {
  if (kind && clockUndo?.kind !== kind) return;
  clockUndo = null;
  $("#undoClockAction").disabled = true;
}

function undoClockAction() {
  if (!clockUndo) return;
  const previous = clockUndo;
  const now = Date.now();
  clearClockUndo();
  const shotRemaining = previous.kind === "shot" ? previous.remainingMs : previous.shotRemainingMs;
  if (shotRemaining !== undefined) {
    saveShotClock(shotRemaining > 0 ? now + shotRemaining : shotRemaining);
    updateShotClock(now);
  }
  if (previous.rebuySeats !== undefined) state.rebuySeats = previous.rebuySeats;
  if (previous.rebuysClosed !== undefined) state.rebuysClosed = previous.rebuysClosed;
  if (previous.structure && previous.structure !== state.structure) {
    state.structure = previous.structure;
    state.structure.forEach((stage) => { if (stage.type === "level") stage.ante = state.anteEnabled ? stage.bb : 0; });
  }
  if (previous.kind === "blinds") {
    if (state.levelIndex !== previous.levelIndex) cancelBlindVoice();
    state.levelIndex = previous.levelIndex;
    state.remainingMs = previous.remainingMs;
    state.running = previous.running;
    state.endsAt = previous.running ? now + previous.remainingMs : null;
    state.tournamentStartedAt = previous.running ? now : null;
    state.elapsedBeforeStart = previous.elapsedMs;
    if (state.running) requestWakeLock();
    else releaseWakeLock();
    saveState();
    updateTelegramClosingProtection();
    renderClock();
  } else if (previous.kind === "rebuy") {
    updateRebuyCutoff();
    saveState();
    renderClock();
  }
  showToast("Действие отменено");
}

function setLevelMenuOpen(open) {
  const menu = $("#levelMenu");
  if (menu.hidden === !open) return;
  const badge = $("#telegramStatus");
  const animateBadge = !badge.hidden && typeof badge.animate === "function"
    && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const before = animateBadge ? badge.getBoundingClientRect().left : 0;
  savedBadgeSlide?.cancel();

  $("#levelStrip").classList.toggle("is-reset-open", open);
  $("#levelLabel").setAttribute("aria-expanded", String(open));
  menu.hidden = !open;

  if (animateBadge) {
    const offset = before - badge.getBoundingClientRect().left;
    if (Math.abs(offset) >= 1) {
      savedBadgeSlide = badge.animate(
        [{ transform: `translateX(${offset}px)` }, { transform: "translateX(0)" }],
        { duration: 200, easing: "ease-out" }
      );
    }
  }
}

function resetClockToFirstLevel() {
  const now = Date.now();
  reconcileRunningTimer();
  rememberClockAction("blinds", now);
  clockUndo.shotRemainingMs = shotClockRemainingAt(now);
  clockUndo.rebuySeats = state.rebuySeats;
  if (usesRebuyPacing() && state.rebuysClosed && state.rebuySeats.length) state.structure = transferAutoStructure(state);
  const firstLevel = state.structure.findIndex((stage) => stage.type === "level");
  resetTournamentProgress(Math.max(0, firstLevel));
  setLevelMenuOpen(false);
  $("#levelLabel").focus({ preventScroll: true });
  saveState();
  renderClock();
  updateTelegramClosingProtection();
  showToast("Часы сброшены к первому уровню");
}

function showTransferStatus(message, isError = false) {
  const status = $("#transferStatus");
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function openTransferDialog() {
  setLevelMenuOpen(false);
  $("#transferExport").hidden = true;
  $("#transferCode").value = "";
  showTransferStatus("");
  $("#transferDialog").showModal();
}

function initialTournamentChips(starting, rebuyGroups) {
  return [...starting.items, ...rebuyGroups.flatMap(({ allocation }) => allocation.items)]
    .filter((item) => item.perPlayer > 0).map((item) => item.denomination);
}

function transferAutoStructure({ startingStack, autoHours, anteEnabled, chipInventory, playerCount, rebuysEnabled }, version = AUTO_STRUCTURE_VERSION) {
  const inventory = normalizeChipInventory(chipInventory);
  const safeColorUp = version >= AUTO_STRUCTURE_VERSION;
  const { starting, rebuyGroups, rebuyCount } = calculateTournamentAllocation(startingStack, playerCount, inventory, rebuysEnabled, safeColorUp);
  const inPlay = initialTournamentChips(starting, rebuyGroups);
  const chips = availableChipDenominations(inventory);
  if (version === LEGACY_AUTO_STRUCTURE_VERSION) {
    return buildLegacyAutomaticStructure(startingStack, autoHours, anteEnabled, chips, inPlay, playerCount, rebuysEnabled ? playerCount : 0);
  }
  const reserve = safeColorUp ? {
    inventory,
    tableValue: startingStack * (playerCount + rebuyCount),
    rebuyChips: new Set(rebuyGroups.flatMap(({ allocation }) => allocation.items.filter((chip) => chip.perPlayer > 0).map((chip) => chip.denomination)))
  } : undefined;
  return buildAutomaticStructure(startingStack, autoHours, anteEnabled, chips, inPlay, playerCount, reserve);
}

function packTransferStages(structure) {
  return structure.map((stage) => {
    if (stage.type === "break") {
      return [-stage.duration, Number(Boolean(stage.overtime)), stage.chipIn || [], stage.chipOut || []];
    }
    const level = [stage.duration, stage.sb, stage.bb];
    if (stage.overtime) level.push(1);
    return level;
  });
}

function encodeTransfer(snapshot) {
  const manual = snapshot.structureMode === "manual";
  const flags = (snapshot.autoHours - 3) | (snapshot.anteEnabled ? 4 : 0) | (manual ? 8 : 0);
  const payload = [snapshot.levelIndex, snapshot.remainingMs, snapshot.elapsedBeforeStart, snapshot.startingStack, snapshot.playerCount, flags];
  const inventory = snapshot.chipInventory.map(({ denomination, count }) => [denomination, count]);
  const defaultInventory = DEFAULT_CHIP_INVENTORY.map(({ denomination, count }) => [denomination, count]);
  const hasCustomInventory = JSON.stringify(inventory) !== JSON.stringify(defaultInventory);
  const stages = packTransferStages(snapshot.structure);
  // Existing receivers infer omitted stages using the original preset calculation.
  const hasCustomStages = manual || snapshot.shotClockEnd != null || (snapshot.rebuysEnabled && snapshot.autoStructureVersion >= 9)
    || JSON.stringify(stages) !== JSON.stringify(packTransferStages(transferAutoStructure(snapshot, LEGACY_AUTO_STRUCTURE_VERSION)));
  // Older receivers ignore the extra field on the first stage and can still read all blinds.
  if (hasCustomStages) stages[0][4] = [snapshot.autoStructureVersion ?? AUTO_STRUCTURE_VERSION, snapshot.shotClockEnd ?? null];
  if (hasCustomInventory || hasCustomStages || snapshot.rebuysEnabled) payload.push(hasCustomInventory ? inventory : null);
  if (hasCustomStages || snapshot.rebuysEnabled) payload.push(hasCustomStages ? stages : null);
  if (snapshot.rebuysEnabled) payload.push([snapshot.rebuySeats, Number(snapshot.rebuysClosed)]);
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  return (snapshot.rebuysEnabled ? REBUY_TRANSFER_PREFIX : TRANSFER_PREFIX) + encoded.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeTransfer(value) {
  if (value.length > MAX_TRANSFER_LENGTH) return null;
  const code = value.replace(/\s/g, "");
  const prefix = [REBUY_TRANSFER_PREFIX, TRANSFER_PREFIX, LEGACY_TRANSFER_PREFIX].find((value) => code.startsWith(value));
  if (!prefix) return null;
  const encoded = code.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return prefix === LEGACY_TRANSFER_PREFIX ? validateTransfer(payload) : unpackTransfer(payload, prefix === REBUY_TRANSFER_PREFIX);
  } catch {
    return null;
  }
}

function unpackTransfer(payload, rebuysEnabled = false) {
  if (!Array.isArray(payload) || (rebuysEnabled ? payload.length !== 9 : payload.length < 6 || payload.length > 8)) return null;
  const [levelIndex, remainingMs, elapsedBeforeStart, startingStack, playerCount, flags, inventory, stages, rebuyData] = payload;
  if (!Number.isInteger(flags) || flags < 0 || flags > 15) return null;
  if (inventory != null && (!Array.isArray(inventory) || inventory.length > 50 || !inventory.every((pair) => Array.isArray(pair) && pair.length === 2))) return null;
  if (stages != null && (!Array.isArray(stages) || stages.length > 300 || !stages.every(Array.isArray))) return null;
  if (rebuysEnabled && (!Array.isArray(rebuyData) || rebuyData.length !== 2 || !Array.isArray(rebuyData[0]) || ![0, 1].includes(rebuyData[1]))) return null;
  const metadata = stages?.[0]?.[4];
  if (metadata != null && (!Array.isArray(metadata) || metadata.length !== 2)) return null;
  const structure = stages?.map(([duration, second, third, fourth]) => duration < 0
    ? { type: "break", duration: -duration, overtime: second === 1, chipIn: third, chipOut: fourth }
    : { type: "level", duration, sb: second, bb: third, overtime: fourth === 1 });
  return validateTransfer({
    structure,
    structureMode: flags & 8 ? "manual" : "auto",
    autoHours: 3 + (flags & 3),
    anteEnabled: Boolean(flags & 4),
    chipInventory: inventory?.map(([denomination, count]) => ({ denomination, count })) ?? structuredClone(DEFAULT_CHIP_INVENTORY),
    startingStack,
    playerCount,
    rebuysEnabled,
    rebuySeats: rebuyData?.[0],
    rebuysClosed: rebuyData?.[1] === 1,
    levelIndex,
    remainingMs,
    elapsedBeforeStart,
    autoStructureVersion: metadata?.[0],
    shotClockEnd: metadata?.[1]
  }, stages == null);
}

function validateTransfer(snapshot, inferAutoStructure = false) {
  const whole = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
  const amount = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(value) && value >= min && value <= max;
  if (!snapshot || !["auto", "manual"].includes(snapshot.structureMode)) return null;
  const { chipInventory, startingStack, playerCount, levelIndex, remainingMs, elapsedBeforeStart } = snapshot;
  if (!Array.isArray(chipInventory) || !chipInventory.length || chipInventory.length > 50) return null;
  if (!amount(startingStack, 100) || !whole(playerCount, 2, 100) || ![3, 4, 5, 6].includes(snapshot.autoHours)) return null;
  if (!whole(remainingMs, 0) || !whole(elapsedBeforeStart, 0) || typeof snapshot.anteEnabled !== "boolean") return null;
  if (snapshot.shotClockEnd != null && !whole(snapshot.shotClockEnd, 0)) return null;
  const rebuysEnabled = snapshot.rebuysEnabled === true;
  const rebuySeats = rebuysEnabled ? normalizeRebuySeats(snapshot.rebuySeats, playerCount) : [];
  if (rebuysEnabled && (!Array.isArray(snapshot.rebuySeats) || snapshot.rebuySeats.length !== rebuySeats.length)) return null;

  if (!chipInventory.every((chip) => chip && whole(chip.denomination, 1) && whole(chip.count, 0))) return null;
  if (new Set(chipInventory.map((chip) => chip.denomination)).size !== chipInventory.length) return null;

  // Bound the work needed to rebuild the chip allocation from a pasted code.
  const unit = chipInventory.reduce((value, chip) => gcd(value, chip.denomination), 0);
  const possibleAmounts = Math.floor(startingStack / unit) + 1;
  let allocations = 1;
  let allocationWork = 0;
  for (const chip of [...chipInventory].sort((a, b) => a.denomination - b.denomination)) {
    const count = Math.min(Math.floor(chip.count / (rebuysEnabled ? 1 : playerCount)), Math.floor(startingStack / chip.denomination));
    allocationWork += allocations * count;
    allocations = Math.min(allocations * (count + 1), possibleAmounts);
    if (allocationWork > 4_000_000 || allocations > 50_000) return null;
  }

  if (inferAutoStructure && snapshot.structureMode !== "auto") return null;
  const structure = inferAutoStructure ? transferAutoStructure(snapshot, LEGACY_AUTO_STRUCTURE_VERSION) : snapshot.structure;
  if (!Array.isArray(structure) || !structure.length || structure.length > 300 || !whole(levelIndex, 0, structure.length - 1)) return null;
  const chipNotes = (values) => values === undefined || (Array.isArray(values) && values.length <= 50 && values.every((value) => whole(value, 1)));
  if (!structure.every((stage) => {
    if (!stage || !amount(stage.duration, 1, Number.MAX_SAFE_INTEGER / 60_000)) return false;
    if (stage.type === "break") return chipNotes(stage.chipIn) && chipNotes(stage.chipOut);
    return stage.type === "level" && amount(stage.sb, 0) && amount(stage.bb, 0);
  })) return null;

  return {
    structure: structure.map((stage) => stage.type === "break"
      ? { type: "break", duration: stage.duration, overtime: stage.overtime === true, chipIn: stage.chipIn, chipOut: stage.chipOut }
      : { type: "level", duration: stage.duration, sb: stage.sb, bb: stage.bb, overtime: stage.overtime === true }),
    structureMode: snapshot.structureMode,
    autoStructureVersion: inferAutoStructure ? LEGACY_AUTO_STRUCTURE_VERSION : restoredStructureVersion(snapshot, true),
    autoHours: snapshot.autoHours,
    anteEnabled: snapshot.anteEnabled,
    chipInventory,
    startingStack,
    playerCount,
    rebuysEnabled,
    rebuySeats,
    rebuysClosed: rebuysEnabled && snapshot.rebuysClosed === true,
    levelIndex,
    remainingMs,
    elapsedBeforeStart,
    shotClockEnd: snapshot.shotClockEnd ?? null,
    running: false
  };
}

function createTransfer() {
  const now = Date.now();
  reconcileRunningTimer(now);
  const snapshot = validateTransfer({
    ...stateSnapshot(),
    remainingMs: Math.round(blindsRemainingAt(now)),
    elapsedBeforeStart: Math.round(elapsedAt(now)),
    shotClockEnd: shotClockEndsAt
  });
  const code = snapshot ? encodeTransfer(snapshot) : "";
  if (!code || code.length > MAX_TRANSFER_LENGTH) {
    showTransferStatus("Не удалось создать код для этой структуры.", true);
    return;
  }
  if (state.running) {
    rememberClockAction("blinds", now);
    pauseBlinds(now);
  }
  saveState();
  renderClock();
  updateTelegramClosingProtection();
  $("#transferCode").value = code;
  $("#transferExport").hidden = false;
  showTransferStatus("Код готов. Скопируйте его и отправьте новому дилеру.");
}

async function copyTransfer() {
  const field = $("#transferCode");
  try {
    await navigator.clipboard.writeText(field.value);
    showTransferStatus("Код скопирован.");
  } catch {
    field.focus();
    field.select();
    showTransferStatus("Скопируйте выделенный код через меню телефона.");
  }
}

function importTransfer() {
  const field = $("#transferInput");
  const snapshot = decodeTransfer(field.value);
  if (!snapshot) {
    showTransferStatus("Код не распознан. Скопируйте его целиком и попробуйте снова.", true);
    return;
  }
  if (!confirm("Принять турнир и заменить текущую структуру и время?")) return;
  cancelBlindVoice();
  clearClockUndo();
  applyStoredSnapshot(snapshot);
  const now = Date.now();
  const shotEnd = snapshot.shotClockEnd;
  saveShotClock(shotEnd === null ? null : shotEnd <= now ? 0 : Math.min(shotEnd, now + SHOT_CLOCK_DURATION_MS));
  updateShotClock(now);
  releaseWakeLock();
  saveState();
  updateTelegramClosingProtection();
  renderClock();
  renderSchedule();
  field.value = "";
  $("#transferDialog").close();
  showToast("Турнир принят. Для продолжения нажмите ▶");
}

function pauseBlinds(now) {
  state.remainingMs = blindsRemainingAt(now);
  state.elapsedBeforeStart = elapsedAt(now);
  state.running = false;
  state.endsAt = null;
  state.tournamentStartedAt = null;
  releaseWakeLock();
}

function toggleTimer() {
  const now = Date.now();
  const wasRunning = state.running;
  reconcileRunningTimer(now);
  if (wasRunning && !state.running) {
    clearClockUndo("blinds");
    saveState();
    updateTelegramClosingProtection();
    renderClock();
    return;
  }
  rememberClockAction("blinds", now);
  unlockAudio();
  if (state.running) {
    pauseBlinds(now);
  } else {
    if (state.remainingMs <= 0) state.remainingMs = stageDurationMs();
    state.running = true;
    state.endsAt = now + state.remainingMs;
    state.tournamentStartedAt = now;
    requestWakeLock();
  }
  saveState();
  updateTelegramClosingProtection();
  renderClock();
}

function adjustMinute(delta) {
  rememberClockAction("blinds");
  const current = state.running ? Math.max(0, state.endsAt - Date.now()) : state.remainingMs;
  state.remainingMs = Math.max(0, current + delta * 60_000);
  if (state.running) state.endsAt = Date.now() + state.remainingMs;
  saveState();
  renderClock();
  showToast(delta > 0 ? "Добавлена 1 минута" : "Убрана 1 минута");
}

function changeLevel(delta) {
  const previousIndex = state.levelIndex;
  const nextIndex = clamp(previousIndex + delta, 0, state.structure.length - 1);
  if (nextIndex === previousIndex && delta !== 0) return;
  rememberClockAction("blinds");
  state.levelIndex = nextIndex;
  const structureChanged = updateRebuyCutoff(false, previousIndex);
  state.remainingMs = stageDurationMs();
  if (state.running) state.endsAt = Date.now() + state.remainingMs;
  saveState();
  renderClock();
  if (structureChanged && $("#structureView").classList.contains("is-active")) renderSchedule();
  playStageChange(previousIndex);
  showToast(currentStage().type === "break" ? "Начался перерыв" : `Уровень ${nonBreakLevelNumber(state.levelIndex)}`);
}

function timerTick() {
  if (shotClockEndsAt > 0) updateShotClock();
  if (state.running && state.endsAt) {
    const before = state.remainingMs;
    const now = Date.now();
    state.remainingMs = Math.max(0, state.endsAt - now);
    if (state.remainingMs === 0) {
      const previousIndex = state.levelIndex;
      clearClockUndo("blinds");
      reconcileRunningTimer(now);
      saveState();
      updateTelegramClosingProtection();
      playStageChange(state.running ? previousIndex : state.levelIndex);
      showToast(state.running
        ? (currentStage().type === "break" ? "Начался перерыв" : `Уровень ${nonBreakLevelNumber(state.levelIndex)}`)
        : "Структура завершена");
    } else if (Math.floor(before / 1000) !== Math.floor(state.remainingMs / 1000)) {
      if (state.remainingMs <= 10_000 && state.remainingMs > 0) playTick();
    }
  }
  renderClock();
}

function loadSoundVolume() {
  try {
    const value = localStorage.getItem(SOUND_VOLUME_STORAGE_KEY);
    return value !== null && Number.isFinite(Number(value)) ? clamp(Number(value), 0, 100) : 100;
  } catch { return 100; }
}

function renderSoundVolume() {
  $("#soundVolume").value = soundVolume;
  $("#soundVolumeValue").textContent = `${soundVolume}%`;
}

function setSoundVolume(value) {
  soundVolume = clamp(Number(value), 0, 100);
  if (audioMaster) audioMaster.gain.setTargetAtTime(soundVolume / 100, audioContext.currentTime, .015);
  try { localStorage.setItem(SOUND_VOLUME_STORAGE_KEY, String(soundVolume)); }
  catch { /* The setting still applies for this session. */ }
  renderSoundVolume();
}

function unlockAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return;
  try {
    if (!audioContext) {
      const context = new Audio();
      const master = context.createGain();
      master.gain.value = soundVolume / 100;
      master.connect(context.destination);

      audioMaster = master;
      audioContext = context;
    }
    if (audioContext.state !== "running") audioContext.resume().catch(() => {});
  } catch { /* Timers still work if the device blocks audio. */ }
}

function tone(frequency, duration, gain, delay = 0, release = .04) {
  unlockAudio();
  if (!audioContext) return;
  try {
    const start = audioContext.currentTime + delay;
    const end = start + duration;
    const osc = audioContext.createOscillator();
    const volume = audioContext.createGain();
    osc.frequency.value = frequency;
    osc.type = "sine";
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.exponentialRampToValueAtTime(gain, start + 0.015);
    volume.gain.setValueAtTime(gain, end - release);
    volume.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(volume).connect(audioMaster);
    osc.start(start);
    osc.stop(end);
  } catch { /* The countdowns remain usable if audio fails. */ }
}

function playTick() { tone(710, 0.08, .86); }

function playShotClockAlarm(delay = 0) {
  tone(880, .16, .92, delay);
  tone(1046.5, .24, .96, delay + .19);
}

function playAlarm(delay = 0) {
  tone(523.25, .30, .52, delay, .26);
  tone(659.25, .34, .52, delay + .13, .30);
  tone(783.99, .50, .54, delay + .26, .45);
  if (delay === 0) navigator.vibrate?.([180, 100, 260]);
}

function loadBlindVoice() {
  blindVoiceAssets ??= Promise.all([
    fetch("./blind-voice.mp3?v=25").then((response) => response.arrayBuffer()).then((bytes) => audioContext.decodeAudioData(bytes)),
    fetch("./blind-voice.json?v=25").then((response) => response.json())
  ]).catch((error) => {
    blindVoiceAssets = null;
    throw error;
  });
  return blindVoiceAssets;
}

function blindNumberClips(value) {
  const [whole, fraction] = value.toLocaleString("ru-RU", { useGrouping: false }).split(",");
  const scales = [null, "thousand", "million", "billion", "trillion", "quadrillion"];
  const groups = [];
  for (let end = whole.length; end > 0; end -= 3) groups.push(Number(whole.slice(Math.max(0, end - 3), end)));
  if (groups.length > scales.length || groups.some(Number.isNaN)) return [];

  const clips = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group === 0) continue;
    const hundreds = group - group % 100;
    const remainder = group % 100;
    const ones = remainder % 10;
    if (hundreds) clips.push(String(hundreds));
    if (remainder >= 20) clips.push(String(remainder - ones));
    if (remainder >= 10 && remainder < 20) clips.push(String(remainder));
    else if (ones) clips.push(index === 1 && ones <= 2 ? `f${ones}` : String(ones));
    if (index > 0) {
      const form = remainder >= 11 && remainder <= 14 ? 3 : ones === 1 ? 1 : ones >= 2 && ones <= 4 ? 2 : 3;
      clips.push(`${scales[index]}${form}`);
    }
  }
  if (!clips.length) clips.push("0");
  if (fraction) clips.push("point", ...fraction);
  return clips;
}

function cancelBlindVoice() {
  blindVoiceRequest += 1;
  blindVoiceSources.forEach((source) => source.stop());
  blindVoiceSources = [];
}

async function playBlindVoice(stage, delay = .83) {
  cancelBlindVoice();
  if (!audioContext || soundVolume === 0) return false;
  const request = blindVoiceRequest;
  const plannedStart = audioContext.currentTime + delay;
  const small = blindNumberClips(stage.sb);
  const big = blindNumberClips(stage.bb);
  if (!small.length || !big.length) return false;
  try {
    const [buffer, clips] = await loadBlindVoice();
    if (request !== blindVoiceRequest || document.visibilityState !== "visible") return true;
    const fullAnnouncement = `p${stage.sb}/${stage.bb}`;
    const smallAmount = `n${stage.sb}`;
    const bigAmount = `n${stage.bb}`;
    const announcement = clips[fullAnnouncement] ? [fullAnnouncement] : [
      "small", ...(clips[smallAmount] ? [smallAmount] : small), "big", ...(clips[bigAmount] ? [bigAmount] : big)
    ];
    let start = Math.max(plannedStart, audioContext.currentTime + .025);
    for (const key of announcement) {
      const [offset, duration] = clips[key];
      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioMaster);
      source.start(start, offset, duration);
      blindVoiceSources.push(source);
      source.onended = () => { blindVoiceSources = blindVoiceSources.filter((other) => other !== source); };
      start += duration + .008;
    }
    return true;
  } catch { return false; }
}

function playStageChange(previousIndex) {
  playAlarm();
  if (currentStage().type === "level" && state.levelIndex > previousIndex) playBlindVoice(currentStage());
  else cancelBlindVoice();
}

function playSoundTest() {
  const button = $("#soundTest");
  if (button.disabled) return;
  if (soundVolume === 0) return showToast("Громкость установлена на 0%");
  unlockAudio();
  if (!audioContext) return showToast("Не удалось включить звук");

  button.disabled = true;
  playTick();
  playShotClockAlarm(.24);
  playAlarm(.85);
  playBlindVoice({ sb: 25, bb: 50 }, 1.68).then((ok) => {
    if (!ok) showToast("Озвучка блайндов недоступна");
  });
  setTimeout(() => { button.disabled = false; }, 6500);
}

async function requestWakeLock() {
  if (!("wakeLock" in navigator) || !state.running || document.visibilityState !== "visible"
    || wakeLockPending || (wakeLock && !wakeLock.released)) return;
  wakeLockPending = true;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (state.running && document.visibilityState === "visible") wakeLock = lock;
    else await lock.release();
  } catch { /* Screen wake lock is best-effort. */ }
  finally { wakeLockPending = false; }
}

function releaseWakeLock() {
  wakeLock?.release?.();
  wakeLock = null;
}

function renderSchedule() {
  const container = $("#scheduleList");
  container.innerHTML = "";
  const editable = state.structureMode === "manual";
  const rebuyCutoff = state.rebuysEnabled ? secondRebuyBreak(state.structure) : -1;
  let levelNumber = 0;
  state.structure.forEach((stage, index) => {
    if (stage.type === "level") levelNumber += 1;
    const item = document.createElement("div");
    item.className = `schedule-item${stage.type === "break" ? " is-break" : ""}${stage.overtime ? " is-overtime" : ""}`;
    if (stage.type === "break") {
      const chipNotes = state.structureMode === "auto" ? `
        <div class="break-chip-note">
          <strong>Замена фишек</strong>
          <span>${stage.chipOut?.length ? `Вывести: ${formatChipList(stage.chipOut)}.` : "Ничего не выводить."} ${stage.chipIn?.length ? `Ввести: ${formatChipList(stage.chipIn)}.` : "Новые номиналы не нужны."}</span>
        </div>` : "";
      const rebuyNote = index === rebuyCutoff
        ? '<div class="break-chip-note"><strong>Ребаи</strong><span>Приём закроется в конце этого перерыва.</span></div>' : "";
      item.innerHTML = `
        <div class="schedule-number">☕</div>
        <div class="break-label">Перерыв</div>
        ${compactField("Мин", stage.duration, "duration", index)}
        <button class="delete-button" data-delete-stage="${index}" type="button" aria-label="Удалить перерыв" ${editable ? "" : "disabled"}>×</button>
        ${chipNotes}${rebuyNote}`;
    } else {
      item.innerHTML = `
        <div class="schedule-number">${levelNumber}</div>
        ${compactField("SB", stage.sb, "sb", index)}
        ${compactField("BB", stage.bb, "bb", index)}
        ${compactField("Минут", stage.duration, "duration", index)}
        <button class="delete-button" data-delete-stage="${index}" type="button" aria-label="Удалить уровень" ${editable ? "" : "disabled"}>×</button>
        <div class="schedule-ante">${stage.overtime ? '<span class="overtime-tag">Если игра затянется</span>' : ""}${state.anteEnabled ? `Анте автоматически: ${formatNumber(stage.bb)}` : "Без анте"}</div>`;
    }
    container.appendChild(item);
  });
  $("#startingStack").value = state.startingStack;
  $("#playerCount").value = state.playerCount;
  $("#rebuysEnabled").checked = state.rebuysEnabled;
  $("#rebuyPlan").hidden = !state.rebuysEnabled;
  if (state.rebuysEnabled) {
    const pacing = usesRebuyPacing()
      ? " После закрытия будущие уровни рассчитываются по выданным ребаям и оставшемуся игровому времени."
      : state.structureMode === "auto" ? " Эта структура рассчитана с резервом на все ребаи." : "";
    $("#rebuyPlan").textContent = `По одному ребаю на место, ${formatNumber(state.startingStack)} фишек, ${rebuyWindowText()}.${pacing}`;
  }
  $$('[data-structure-mode]').forEach((button) => button.classList.toggle("is-active", button.dataset.structureMode === state.structureMode));
  $$('[data-auto-hours]').forEach((button) => button.classList.toggle("is-active", Number(button.dataset.autoHours) === state.autoHours));
  $$('[data-ante-mode]').forEach((button) => button.classList.toggle("is-active", (button.dataset.anteMode === "on") === state.anteEnabled));
  $("#autoControls").hidden = state.structureMode !== "auto";
  $("#manualControls").hidden = state.structureMode !== "manual";
  $("#manualAddRow").hidden = state.structureMode !== "manual";
  $("#stackHint").textContent = state.structureMode === "auto"
    ? "Изменение стека сразу пересчитает всю структуру."
    : "Стек сохраняется для справки; уровни в ручном режиме не пересчитываются.";
  const scheduledLevels = state.structure.filter((stage) => stage.type === "level" && !stage.overtime);
  const gameMinutes = scheduledLevels.reduce((sum, stage) => sum + Math.max(0, Number(stage.duration) || 0), 0);
  const breakMinutes = state.structure.filter((stage) => stage.type === "break" && !stage.overtime).reduce((sum, stage) => sum + Math.max(0, Number(stage.duration) || 0), 0);
  const firstLevel = scheduledLevels[0];
  const finishLevel = scheduledLevels.at(-1);
  const startingDepth = firstLevel ? Math.round(state.startingStack / firstLevel.bb) : 0;
  const durations = [...new Set(scheduledLevels.map((stage) => stage.duration))];
  const durationText = durations.length === 1 ? `${durations[0]} мин` : `${Math.min(...durations)}–${Math.max(...durations)} мин`;
  $("#autoSummary").textContent = `${state.playerCount} игроков · ${formatDurationWords(gameMinutes)} игры${breakMinutes ? ` + ${breakMinutes} мин перерывов` : ""}`;
  $("#autoMethodSummary").textContent = firstLevel && finishLevel
    ? `Старт: ${formatNumber(firstLevel.sb)} / ${formatNumber(firstLevel.bb)} (${startingDepth} ББ). Расчётный финиш: ${formatNumber(finishLevel.sb)} / ${formatNumber(finishLevel.bb)}. ${scheduledLevels.length} ${pluralLevels(scheduledLevels.length)} по ${durationText}; после них предусмотрены запасные уровни.`
    : "Введите параметры турнира, чтобы рассчитать структуру.";
  renderChipInventory();
}

function renderChipInventory() {
  const rows = $("#chipInventoryRows");
  rows.innerHTML = state.chipInventory.map((item, index) => `
    <div class="inventory-row">
      <input class="field-input" type="number" min="1" inputmode="numeric" value="${item.denomination}" aria-label="Номинал фишки" data-chip-denomination="${index}" />
      <input class="field-input" type="number" min="0" inputmode="numeric" value="${item.count}" aria-label="Количество фишек" data-chip-count="${index}" />
      <button class="inventory-remove" type="button" data-remove-chip="${index}" aria-label="Удалить номинал">×</button>
    </div>`).join("");

  const { starting: allocation, rebuyGroups, rebuyCount } = calculateTournamentAllocation(
    state.startingStack, state.playerCount, state.chipInventory, state.rebuysEnabled, state.autoStructureVersion >= AUTO_STRUCTURE_VERSION
  );
  const used = allocation.items.filter((item) => item.perPlayer > 0);
  const piecesPerPlayer = allocation.items.reduce((sum, item) => sum + item.perPlayer, 0);
  $("#initialChipPlan").textContent = allocation.exact
    ? `На старте используются номиналы: ${formatChipList(used.map((item) => item.denomination))}. Крупные неиспользованные фишки остаются в резерве для перерывов.`
    : `Из этого набора нельзя собрать каждому ровно ${formatNumber(state.startingStack)}. Ближайший одинаковый стек: ${formatNumber(allocation.stackPerPlayer)}.`;

  const result = $("#allocationResult");
  const inventoryTotal = allocation.totalIssued + allocation.reserveValue;
  const summary = allocation.exact
    ? `<div class="allocation-summary"><strong>${formatNumber(state.startingStack)}</strong> каждому из ${state.playerCount} игроков · ${piecesPerPlayer} фишек на человека · всего выдать ${formatNumber(allocation.totalIssued)}</div>`
    : `<div class="allocation-summary is-warning">На старт нужно ${formatNumber(state.startingStack * state.playerCount)}, в наборе ${formatNumber(inventoryTotal)}. Ближайшая одинаковая раскладка даёт ${formatNumber(allocation.stackPerPlayer)} каждому.</div>`;
  result.innerHTML = `${summary}
    <div class="allocation-table-head"><span>Фишка</span><span>Каждому</span><span>В резерве</span></div>
    ${allocation.items.map((item) => `<div class="allocation-table-row"><strong>${formatNumber(item.denomination)}</strong><span>${item.perPlayer} шт.</span><span>${item.reserve} шт.</span></div>`).join("")}
    <div class="allocation-foot">Резерв: ${formatNumber(allocation.reserveValue)} фишек по стоимости. Он остаётся у дилера для размена и ввода крупных номиналов.</div>`;
  if (state.rebuysEnabled) {
    const requirements = rebuyGroups.map(({ count, allocation }) => {
      const chips = allocation.items.filter((chip) => chip.perPlayer > 0)
        .map((chip) => `${chip.perPlayer} × ${formatNumber(chip.denomination)}`).join(" + ");
      return `<br />${count} × (${chips})`;
    }).join("");
    const warning = rebuyCount < state.playerCount;
    const message = warning
      ? `По этой раскладке хватает на ${rebuyCount} из ${state.playerCount} ребаев. Проверьте набор фишек или уменьшите стартовый стек.`
      : `Подготовьте ${rebuyCount} запасных стеков по ${formatNumber(state.startingStack)} фишек.`;
    result.insertAdjacentHTML("beforeend", `<div class="allocation-summary${warning ? " is-warning" : ""}">
      <strong>Резерв на ребаи</strong><br />${message}
      ${requirements}
    </div>`);
  }
}

function formatChipList(chips) {
  return chips.length ? chips.map(formatNumber).join(", ") : "—";
}

function pluralLevels(value) {
  const n = Math.abs(Number(value)) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return "уровней";
  if (n1 === 1) return "уровень";
  if (n1 > 1 && n1 < 5) return "уровня";
  return "уровней";
}

function formatDurationWords(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return `${minutes} мин`;
  if (!minutes) return `${hours} ${hours === 1 ? "час" : hours < 5 ? "часа" : "часов"}`;
  return `${hours} ч ${minutes} мин`;
}

function compactField(label, value, key, index) {
  const disabled = state.structureMode === "manual" ? "" : "disabled";
  return `<div class="compact-field"><label>${label}</label><input type="number" min="0" inputmode="numeric" value="${Number(value) || 0}" data-stage-index="${index}" data-stage-key="${key}" ${disabled} /></div>`;
}

function updateStage(index, key, value) {
  const stage = state.structure[index];
  if (state.structureMode !== "manual" || !stage) return;
  const maximum = key === "duration" ? Math.floor(Number.MAX_SAFE_INTEGER / 60_000) : Number.MAX_SAFE_INTEGER;
  const input = Number(value) || 0;
  const number = clamp(key === "duration" ? input : Math.floor(input), key === "duration" ? 1 : 0, maximum);
  if ((key === "sb" && number > stage.bb) || (key === "bb" && number < stage.sb)) {
    renderSchedule();
    return showToast("Укажите большой блайнд не меньше малого");
  }
  const now = Date.now();
  reconcileRunningTimer(now);
  clearClockUndo("blinds");
  const durationBefore = stageDurationMs(stage);
  stage[key] = number;
  if (key === "bb" && stage.type === "level") stage.ante = state.anteEnabled ? number : 0;
  if (index === state.levelIndex && key === "duration") {
    state.remainingMs = Math.max(0, blindsRemainingAt(now) + stageDurationMs(stage) - durationBefore);
    if (state.running) state.endsAt = now + state.remainingMs;
  }
  updateRebuyCutoff();
  saveState();
  updateTelegramClosingProtection();
  renderSchedule();
  renderClock();
}

function deleteStage(index) {
  const stage = state.structure[index];
  if (state.structureMode !== "manual" || !stage) return;
  if (stage.type === "level" && !state.structure.some((item, i) => item.type === "level" && i !== index)) {
    return showToast("Нужен хотя бы один игровой уровень");
  }
  const now = Date.now();
  reconcileRunningTimer(now);
  const removedCurrent = index === state.levelIndex;
  clearClockUndo("blinds");
  state.structure.splice(index, 1);
  if (index < state.levelIndex) state.levelIndex -= 1;
  state.levelIndex = clamp(state.levelIndex, 0, state.structure.length - 1);
  if (removedCurrent) {
    state.remainingMs = stageDurationMs();
    if (state.running) state.endsAt = now + state.remainingMs;
  }
  updateRebuyCutoff();
  saveState();
  updateTelegramClosingProtection();
  renderSchedule();
  renderClock();
}

function addStage(type) {
  if (state.structureMode !== "manual") return;
  const previousLevel = [...state.structure].reverse().find((item) => item.type === "level") || defaultStructure[0];
  state.structure.push(type === "break"
    ? { type: "break", duration: 10 }
    : { type: "level", duration: previousLevel.duration || 20, sb: previousLevel.bb, bb: previousLevel.bb * 2, ante: state.anteEnabled ? previousLevel.bb * 2 : 0 });
  saveState();
  renderSchedule();
  requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
}

function tournamentHasProgress() {
  return state.running || state.levelIndex > 0 || state.elapsedBeforeStart > 0 || state.rebuySeats.length > 0
    || shotClockEndsAt > 0 || state.remainingMs !== stageDurationMs();
}

function confirmAutomaticRestart() {
  return !tournamentHasProgress() || confirm("Пересчитать уровни и начать турнир заново? Текущий отсчёт и ребаи будут сброшены.");
}

function resetStructure() {
  const message = tournamentHasProgress() ? "Пересчитать уровни и начать турнир заново? Текущий отсчёт и ребаи будут сброшены."
    : state.structureMode === "manual"
    ? "Заменить ручную структуру автоматической?"
    : "Пересчитать автоматическую структуру с текущими настройками?";
  if (!confirm(message)) return;
  applyAutomaticStructure(state.autoHours);
}

function resetTournamentProgress(levelIndex = 0) {
  cancelBlindVoice();
  state.levelIndex = levelIndex;
  state.remainingMs = stageDurationMs();
  state.running = false;
  state.endsAt = null;
  state.tournamentStartedAt = null;
  state.elapsedBeforeStart = 0;
  state.rebuySeats = [];
  state.rebuysClosed = false;
  saveShotClock(null);
  updateShotClock();
  releaseWakeLock();
}

function applyAutomaticStructure(hours, notify = true) {
  clearClockUndo();
  state.structureMode = "auto";
  state.autoHours = Number(hours);
  state.autoStructureVersion = AUTO_STRUCTURE_VERSION;
  state.structure = transferAutoStructure(state);
  resetTournamentProgress();
  saveState();
  renderSchedule();
  renderClock();
  updateTelegramClosingProtection();
  if (notify) showToast(`Рассчитано: ${state.autoHours} ${state.autoHours < 5 ? "часа" : "часов"} чистой игры`);
}

function setRebuysEnabled(enabled) {
  if (state.rebuysEnabled === enabled) return;
  const started = tournamentHasProgress();
  if (started && !confirm("Изменить режим ребаев? Записанные ребаи будут сброшены. В режиме «Авто» часы вернутся к первому уровню.")) {
    $("#rebuysEnabled").checked = state.rebuysEnabled;
    return;
  }
  state.rebuysEnabled = enabled;
  if (state.structureMode === "auto") {
    applyAutomaticStructure(state.autoHours, false);
    return;
  }
  clearClockUndo();
  state.rebuySeats = [];
  state.rebuysClosed = false;
  updateRebuyCutoff();
  saveState();
  renderSchedule();
  renderClock();
}

function setStructureMode(mode) {
  if (mode === state.structureMode) return;
  if (mode === "auto") {
    if (confirmAutomaticRestart()) applyAutomaticStructure(state.autoHours);
    return;
  }
  state.structureMode = "manual";
  saveState();
  renderSchedule();
  renderClock();
  showToast("Ручное редактирование включено");
}

function setAnteMode(enabled) {
  state.anteEnabled = Boolean(enabled);
  state.structure.forEach((stage) => {
    if (stage.type === "level") stage.ante = state.anteEnabled ? Number(stage.bb) || 0 : 0;
  });
  saveState();
  renderSchedule();
  renderClock();
  showToast(state.anteEnabled ? "Анте равно большому блайнду" : "Игра без анте");
}

function readChipAmount(raw) {
  const text = raw.replace(/\s/g, "");
  if (!text) return 0;
  const value = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(value) ? value : NaN;
}

function renderPlayers() {
  $("#playersTable").hidden = state.players.length === 0;
  $("#playerRows").innerHTML = state.players.map((player) => {
    const name = escapeHtml(player.name.trim() || "Игрок");
    return `
      <div class="player-row">
        <input class="player-input player-name" value="${escapeHtml(player.name)}" aria-label="Имя участника" data-player-name="${player.id}" />
        <input class="player-input player-amount" type="text" inputmode="numeric" enterkeyhint="done" value="${escapeHtml(player.amount)}" placeholder="0" aria-label="Ставка, ${name}" aria-invalid="${Number.isNaN(readChipAmount(player.amount))}" data-player-amount="${player.id}" />
        <button class="fold-button ${player.active ? "" : "is-folded"}" type="button" data-player-fold="${player.id}" aria-label="Фолд, ${name}" aria-pressed="${!player.active}">Фолд</button>
        <button class="remove-player" type="button" data-remove-player="${player.id}" aria-label="Удалить, ${name}">×</button>
      </div>`;
  }).join("");
  calculateSidePots();
}

function currentCall() {
  return state.players.reduce((highest, player) => {
    const amount = readChipAmount(player.amount);
    return player.active && amount > highest ? amount : highest;
  }, 0);
}

function addPlayer(amount = 0) {
  const id = Math.max(0, ...state.players.map((player) => Number(player.id))) + 1;
  state.players.push({ id: String(id), name: `Игрок ${id}`, amount: amount ? String(amount) : "", active: true });
  state.potWinners = {};
  renderPlayers();
  if (!amount) $(`[data-player-amount="${id}"]`).focus();
}

function clearAllin() {
  state.players = [];
  state.priorPot = "";
  state.potWinners = {};
  $("#priorPot").value = "";
  $("#priorPot").setAttribute("aria-invalid", "false");
  renderPlayers();
}

function splitSidePots(players, priorPot) {
  const pots = [];
  const refunds = [];
  const addPot = (amount, eligible, prior = false) => {
    const last = pots.at(-1);
    const key = eligible.map((player) => player.id).join(",");
    if (last?.eligibility === key) {
      last.amount += amount;
    } else {
      pots.push({ amount, eligible, eligibility: key, prior });
    }
  };

  if (priorPot > 0) addPot(priorPot, players.filter((player) => player.active), true);
  const tiers = [...new Set(players.map((player) => player.amount).filter((amount) => amount > 0))].sort((a, b) => a - b);
  let previous = 0;
  for (const tier of tiers) {
    const contributors = players.filter((player) => player.amount >= tier);
    const amount = (tier - previous) * contributors.length;
    if (contributors.length === 1) refunds.push({ player: contributors[0], amount });
    else addPot(amount, contributors.filter((player) => player.active));
    previous = tier;
  }
  return { pots, refunds };
}

function calculateSidePots() {
  const call = currentCall();
  const callerButton = $("#addCaller");
  callerButton.disabled = call === 0;
  callerButton.textContent = call ? `+ Колл ${formatNumber(call)}` : "+ Колл";
  $("#clearAllin").disabled = !state.players.length && !state.priorPot;

  const results = $("#calculationResults");
  const priorPot = readChipAmount(state.priorPot);
  const players = state.players.filter((player) => player.amount.trim())
    .map((player) => ({ ...player, amount: readChipAmount(player.amount), name: player.name.trim() || `Игрок ${player.id}` }));
  const total = players.reduce((sum, player) => sum + player.amount, priorPot);
  if (!Number.isSafeInteger(total)) {
    results.innerHTML = '<div class="warning-card">Проверьте суммы. Введите целое число фишек.</div>';
    return;
  }
  if (players.length < 2 || !total) {
    results.innerHTML = '<p class="allin-hint">Банки появятся после ввода сумм двух участников. Для игрока, который уже выставился и претендует на прежний банк, введите 0.</p>';
    return;
  }

  const { pots, refunds } = splitSidePots(players, priorPot);
  renderPotResults(pots, refunds);
}

function smallestChipInPlay() {
  const chips = new Set(state.chipDenominations);
  for (const stage of state.structure.slice(0, state.levelIndex)) {
    if (stage.type !== "break") continue;
    stage.chipOut?.forEach((chip) => chips.delete(chip));
    stage.chipIn?.forEach((chip) => chips.add(chip));
  }
  return chips.size ? Math.min(...chips) : 1;
}

function renderPotResults(pots, refunds) {
  const payouts = new Map();
  const total = pots.reduce((sum, pot) => sum + pot.amount, 0);
  const chip = smallestChipInPlay();

  const cards = pots.map((pot, index) => {
    const potKey = String(index);
    const selected = state.potWinners[potKey] || [];
    const winners = pot.eligible.length === 1 ? pot.eligible : pot.eligible.filter((player) => selected.includes(player.id));
    const needsChange = winners.length > 1 && pot.amount % chip !== 0;
    const share = winners.length > 1 ? Math.floor(pot.amount / chip / winners.length) * chip : pot.amount;
    const remainder = winners.length > 1 && !needsChange ? pot.amount - share * winners.length : 0;
    if (!needsChange) winners.forEach((player) => {
      payouts.set(player.id, { name: player.name, amount: (payouts.get(player.id)?.amount || 0) + share });
    });
    const potTitle = index === 0 ? "Основной банк" : `Побочный банк ${index}`;
    return `
      <article class="pot-card">
        <div class="pot-title"><h3>${potTitle}</h3><span class="pot-amount">${formatNumber(pot.amount)}</span></div>
        ${pot.prior ? '<p class="pot-note">Включает фишки, которые уже лежали в банке.</p>' : ""}
        ${pot.eligible.length === 0 ? '<p class="remainder">У банка нет победителя. Проверьте ставки и фолды.</p>' : ""}
        ${pot.eligible.length === 1 ? `<p class="pot-note">Забирает ${escapeHtml(pot.eligible[0].name)}</p>` : ""}
        ${pot.eligible.length > 1 ? `
          <div class="winner-buttons" role="group" aria-label="Победители · ${potTitle}">
            ${pot.eligible.map((player) => {
              const isSelected = selected.includes(player.id);
              return `<button class="winner-button ${isSelected ? "is-selected" : ""}" type="button" aria-pressed="${isSelected}" data-pot-key="${potKey}" data-winner-id="${player.id}">${escapeHtml(player.name)}</button>`;
            }).join("")}
          </div>` : ""}
        ${needsChange ? `<p class="remainder">Для делёжки проверьте сумму: банк должен быть кратен младшей фишке ${formatNumber(chip)}.</p>` : ""}
        ${remainder ? `<p class="remainder">Остаток ${formatNumber(remainder)}. При делёжке отдайте нечётные фишки победителям по порядку слева от баттона.</p>` : ""}
      </article>`;
  });

  $("#calculationResults").innerHTML = `
    <div class="summary-line" role="status"><span>Всего в банках</span><strong>${formatNumber(total)}</strong></div>
    ${refunds.map(({ player, amount }) => `<div class="return-card">Вернуть <strong>${formatNumber(amount)}</strong> · ${escapeHtml(player.name)}</div>`).join("")}
    ${pots.some((pot) => pot.eligible.length > 1) ? '<p class="allin-hint">Нажмите на победителя. При делёжке выберите нескольких.</p>' : ""}
    ${cards.join("")}
    ${payouts.size ? `
      <div class="payout-summary">
        <h3>Выдать из банков</h3>
        ${[...payouts.values()].map((row) => `<div class="payout-row"><span>${escapeHtml(row.name)}</span><strong>+${formatNumber(row.amount)}</strong></div>`).join("")}
      </div>` : ""}`;
}

function toggleWinner(potKey, playerId) {
  const winners = new Set(state.potWinners[potKey] || []);
  if (winners.has(playerId)) winners.delete(playerId);
  else winners.add(playerId);
  state.potWinners[potKey] = [...winners];
  calculateSidePots();
  $(`[data-pot-key="${potKey}"][data-winner-id="${playerId}"]`)?.focus({ preventScroll: true });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
}

function showView(name) {
  portraitView = name;
  renderActiveView();
}

function renderActiveView() {
  const name = landscapeClock.matches ? "clock" : portraitView;
  setLevelMenuOpen(false);
  $(".app-shell").classList.toggle("is-clock-view", name === "clock");
  $$(".view").forEach((view) => view.classList.toggle("is-active", view.dataset.view === name));
  $$(".nav-button").forEach((button) => button.classList.toggle("is-active", button.dataset.target === name));
  if (name === "allin") calculateSidePots();
  if (name === "structure" && usesRebuyPacing()) renderSchedule();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 1900);
}

function commitInventoryChange(draft) {
  const inventory = normalizeChipInventory(draft);
  if (JSON.stringify(inventory) === JSON.stringify(state.chipInventory)) return renderChipInventory();
  const stocked = (items) => JSON.stringify(items.filter((chip) => chip.count > 0));
  const rebuild = state.structureMode === "auto" && stocked(inventory) !== stocked(state.chipInventory);
  if (rebuild && !confirmAutomaticRestart()) return renderChipInventory();
  state.chipInventory = inventory;
  state.chipDenominations = availableChipDenominations(state.chipInventory);
  if (rebuild) applyAutomaticStructure(state.autoHours, false);
  else {
    saveState();
    renderSchedule();
  }
}

function addChipDenomination() {
  const used = new Set(state.chipInventory.map((item) => item.denomination));
  const suggested = DEFAULT_CHIPS.find((denomination) => !used.has(denomination))
    || Math.max(...state.chipDenominations, 1) * 5;
  commitInventoryChange([...state.chipInventory, { denomination: suggested, count: 0 }]);
  requestAnimationFrame(() => $("#chipInventoryRows .inventory-row:last-child input")?.focus());
}

function bindEvents() {
  document.addEventListener("click", () => {
    unlockAudio();
    if (audioContext) loadBlindVoice().catch(() => {});
  }, { capture: true, once: true });
  $$(".nav-button").forEach((button) => button.addEventListener("click", () => showView(button.dataset.target)));
  landscapeClock.addEventListener("change", renderActiveView);
  $("#playButton").addEventListener("click", toggleTimer);
  $("#minusMinute").addEventListener("click", () => adjustMinute(-1));
  $("#plusMinute").addEventListener("click", () => adjustMinute(1));
  $("#previousLevel").addEventListener("click", () => changeLevel(-1));
  $("#nextLevel").addEventListener("click", () => changeLevel(1));
  $("#levelLabel").addEventListener("click", () => setLevelMenuOpen($("#levelMenu").hidden));
  const resetDialog = $("#clockResetDialog");
  $("#resetClock").addEventListener("click", () => {
    setLevelMenuOpen(false);
    resetDialog.returnValue = "";
    resetDialog.showModal();
  });
  resetDialog.addEventListener("close", () => {
    if (resetDialog.returnValue === "reset") resetClockToFirstLevel();
    else $("#levelLabel").focus({ preventScroll: true });
  });
  $("#shotClock").addEventListener("click", toggleShotClock);
  $("#undoClockAction").addEventListener("click", undoClockAction);
  document.addEventListener("click", (event) => {
    if (!$("#levelMenu").hidden && !$("#levelActions").contains(event.target)) setLevelMenuOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("#levelMenu").hidden) {
      setLevelMenuOpen(false);
      $("#levelLabel").focus({ preventScroll: true });
    }
  });
  $("#openTransfer").addEventListener("click", openTransferDialog);
  $("#transferDialog").addEventListener("close", () => $("#levelLabel").focus({ preventScroll: true }));
  $("#createTransfer").addEventListener("click", createTransfer);
  $("#copyTransfer").addEventListener("click", copyTransfer);
  $("#importTransfer").addEventListener("click", importTransfer);
  $("#startingStack").addEventListener("change", (event) => {
    const startingStack = clamp(Math.floor(Number(event.target.value) || 3000), 100, Math.floor(Number.MAX_SAFE_INTEGER / 200));
    if (startingStack === state.startingStack || (state.structureMode === "auto" && !confirmAutomaticRestart())) {
      event.target.value = state.startingStack;
      return;
    }
    state.startingStack = startingStack;
    if (state.structureMode === "auto") applyAutomaticStructure(state.autoHours);
    else {
      saveState();
      renderSchedule();
      renderClock();
    }
  });
  $("#playerCount").addEventListener("change", (event) => {
    const players = clamp(Math.floor(Number(event.target.value) || DEFAULT_PLAYER_COUNT), 2, 100);
    if (players === state.playerCount || (state.structureMode === "auto" && !confirmAutomaticRestart())) {
      event.target.value = state.playerCount;
      return;
    }
    if (state.structureMode === "manual" && state.rebuySeats.some((seat) => seat > players)) {
      event.target.value = state.playerCount;
      return showToast("Сначала сбросьте турнир: на этих местах уже записаны ребаи.");
    }
    state.playerCount = players;
    if (state.structureMode === "auto") applyAutomaticStructure(state.autoHours);
    else {
      clearClockUndo("rebuy");
      saveState();
      renderSchedule();
      renderRebuyClock();
    }
  });
  $("#addChipDenomination").addEventListener("click", addChipDenomination);
  $("#chipInventoryRows").addEventListener("change", (event) => {
    const denominationInput = event.target.closest("[data-chip-denomination]");
    const countInput = event.target.closest("[data-chip-count]");
    if (!denominationInput && !countInput) return;
    const draft = state.chipInventory.map((chip) => ({ ...chip }));
    if (denominationInput) draft[Number(denominationInput.dataset.chipDenomination)].denomination = Math.max(1, Math.floor(Number(denominationInput.value) || 1));
    if (countInput) draft[Number(countInput.dataset.chipCount)].count = Math.max(0, Math.floor(Number(countInput.value) || 0));
    commitInventoryChange(draft);
  });
  $("#chipInventoryRows").addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-chip]");
    if (!button) return;
    if (state.chipInventory.length <= 1) return showToast("Нужен хотя бы один номинал");
    commitInventoryChange(state.chipInventory.filter((_, index) => index !== Number(button.dataset.removeChip)));
  });
  $("#scheduleList").addEventListener("change", (event) => {
    const input = event.target.closest("[data-stage-index]");
    if (input) updateStage(Number(input.dataset.stageIndex), input.dataset.stageKey, input.value);
  });
  $("#scheduleList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-stage]");
    if (button) deleteStage(Number(button.dataset.deleteStage));
  });
  $("#addLevel").addEventListener("click", () => addStage("level"));
  $("#addBreak").addEventListener("click", () => addStage("break"));
  $("#resetStructure").addEventListener("click", resetStructure);
  $("#soundTest").addEventListener("click", playSoundTest);
  $("#soundVolume").addEventListener("input", (event) => setSoundVolume(event.target.value));
  $("#rebuysEnabled").addEventListener("change", (event) => setRebuysEnabled(event.target.checked));
  $("#openRebuy").addEventListener("click", openRebuyDialog);
  $("#rebuySeats").addEventListener("click", (event) => {
    const button = event.target.closest("[data-rebuy-seat]");
    if (button) recordRebuy(Number(button.dataset.rebuySeat));
  });
  $("#closeRebuys").addEventListener("click", closeRebuysManually);
  $$('[data-structure-mode]').forEach((button) => button.addEventListener("click", () => setStructureMode(button.dataset.structureMode)));
  $$('[data-auto-hours]').forEach((button) => button.addEventListener("click", () => {
    const hours = Number(button.dataset.autoHours);
    if (hours === state.autoHours && state.autoStructureVersion === AUTO_STRUCTURE_VERSION && tournamentHasProgress()) return;
    if (confirmAutomaticRestart()) applyAutomaticStructure(hours);
  }));
  $$('[data-ante-mode]').forEach((button) => button.addEventListener("click", () => setAnteMode(button.dataset.anteMode === "on")));
  $("#addPlayer").addEventListener("click", () => addPlayer());
  $("#addCaller").addEventListener("click", () => addPlayer(currentCall()));
  $("#clearAllin").addEventListener("click", clearAllin);
  $("#priorPot").addEventListener("input", (event) => {
    state.priorPot = event.target.value;
    event.target.setAttribute("aria-invalid", String(Number.isNaN(readChipAmount(state.priorPot))));
    state.potWinners = {};
    calculateSidePots();
  });
  $("#playerRows").addEventListener("input", updatePlayerFromInput);
  $("#playerRows").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.matches("input")) event.target.blur();
  });
  $("#playerRows").addEventListener("click", (event) => {
    const foldButton = event.target.closest("[data-player-fold]");
    if (foldButton) {
      const player = state.players.find((item) => item.id === foldButton.dataset.playerFold);
      if (!player) return;
      player.active = !player.active;
      state.potWinners = {};
      foldButton.classList.toggle("is-folded", !player.active);
      foldButton.setAttribute("aria-pressed", String(!player.active));
      calculateSidePots();
      return;
    }
    const button = event.target.closest("[data-remove-player]");
    if (!button) return;
    state.players = state.players.filter((player) => player.id !== button.dataset.removePlayer);
    state.potWinners = {};
    renderPlayers();
  });
  $("#calculationResults").addEventListener("click", (event) => {
    const button = event.target.closest("[data-pot-key]");
    if (button) toggleWinner(button.dataset.potKey, button.dataset.winnerId);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      resumeFromBackground();
    }
  });
  window.addEventListener("pagehide", () => writeLocalSnapshot());
}

function updatePlayerFromInput(event) {
  const target = event.target;
  const id = target.dataset.playerName || target.dataset.playerAmount;
  if (!id) return;
  const player = state.players.find((item) => item.id === id);
  if (!player) return;
  if (target.dataset.playerName) player.name = target.value;
  else {
    player.amount = target.value;
    target.setAttribute("aria-invalid", String(Number.isNaN(readChipAmount(player.amount))));
    state.potWinners = {};
  }
  calculateSidePots();
}

function initialize() {
  reconcileRunningTimer();
  updateRebuyCutoff();
  if (saved.remainingMs == null && !state.running) state.remainingMs = stageDurationMs();
  bindEvents();
  renderSoundVolume();
  renderClock();
  updateShotClock();
  renderSchedule();
  renderPlayers();
  initializeTelegram();
  setInterval(timerTick, 250);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js?v=30").catch(() => {});
}

initialize();
