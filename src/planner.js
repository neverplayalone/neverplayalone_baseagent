const { CATALOG_BY_KEY } = require('./knowledge/catalog');

function remainingCount(countFn, objective) {
  return Math.max(0, objective.targetCount - countFn(objective.key));
}

function objectivesComplete(mission, countFn) {
  return mission.objectives.every((objective) => remainingCount(countFn, objective) <= 0);
}

function shouldReturnNow(config, mission, blackboard, timeLeftSec, countFn, currentPos) {
  if (!blackboard.spawnPos || !mission.constraints.returnToSpawn) return false;
  if (timeLeftSec > config.returnBufferSec) return false;
  const dx = currentPos.x - blackboard.spawnPos.x;
  const dz = currentPos.z - blackboard.spawnPos.z;
  const distance = Math.sqrt((dx * dx) + (dz * dz));
  return distance > mission.constraints.returnRadius;
}

function chooseObjective({ mission, blackboard, countFn, locateCandidate, maxObjectiveAttempts }) {
  const incomplete = mission.objectives.filter((objective) => remainingCount(countFn, objective) > 0);
  if (!incomplete.length) return null;

  const highestUtility = incomplete.reduce((best, objective) => Math.max(best, objective.utility || 0), 0);
  const focusThreshold = highestUtility >= 7 ? highestUtility - 1 : highestUtility;
  const focusKeys = new Set(
    incomplete
      .filter((objective) => (objective.utility || 0) >= focusThreshold)
      .map((objective) => objective.key)
  );

  const reachable = [];
  const retryable = [];

  for (const objective of incomplete) {
    const state = blackboard.objectiveState[objective.key];
    if (!state) continue;
    if (state.attempts >= maxObjectiveAttempts) continue;
    retryable.push(objective);

    const candidate = locateCandidate(CATALOG_BY_KEY[objective.key]);
    if (!candidate) continue;
    reachable.push({ objective, candidate });
  }

  if (reachable.length) {
    const gatheredLogs = countFn('logs');
    const gatheredCobble = countFn('cobblestone');
    const gatheredWool = countFn('wool');
    const visibleAlternatives = new Set(reachable.map(({ objective }) => objective.key));
    const shouldDiversify = visibleAlternatives.size > 1;

    const livestockWindowOpen = blackboard.actionCount >= 1 || gatheredLogs >= 4 || gatheredCobble >= 6;
    const woolVisible = reachable.find(({ objective, candidate }) =>
      objective.key === 'wool'
      && candidate.type === 'entity'
      && candidate.entity
      && candidate.entity.name === 'sheep'
      && (candidate.distance || Number.POSITIVE_INFINITY) <= 72
    );
    if (
      woolVisible
      && livestockWindowOpen
      && gatheredWool < Math.min(3, woolVisible.objective.targetCount)
      && blackboard.objectiveState.wool
      && blackboard.objectiveState.wool.attempts < 2
    ) {
      return woolVisible.objective;
    }

    const rawMeatVisible = reachable.find(({ objective, candidate }) =>
      objective.key === 'raw_meat'
      && candidate.type === 'entity'
      && (candidate.distance || Number.POSITIVE_INFINITY) <= 72
    );
    if (
      rawMeatVisible
      && livestockWindowOpen
      && blackboard.objectiveState.raw_meat
      && blackboard.objectiveState.raw_meat.attempts < 2
    ) {
      return rawMeatVisible.objective;
    }

    const logContinuation = reachable.find(({ objective, candidate }) =>
      objective.key === 'logs'
      && gatheredLogs > 0
      && gatheredLogs < Math.min(10, objective.targetCount)
      && (candidate.natural === false || (candidate.distance || Number.POSITIVE_INFINITY) <= 6)
      && (candidate.distance || Number.POSITIVE_INFINITY) <= 12
    );
    if (logContinuation) return logContinuation.objective;

    const focusedReachable = reachable.filter(({ objective }) => focusKeys.has(objective.key));
    const pool = focusedReachable.length ? focusedReachable : reachable;

    pool.sort((a, b) => {
      const aState = blackboard.objectiveState[a.objective.key];
      const bState = blackboard.objectiveState[b.objective.key];
      const aRemaining = remainingCount(countFn, a.objective);
      const bRemaining = remainingCount(countFn, b.objective);
      const aUrgency = aRemaining / Math.max(1, a.objective.targetCount);
      const bUrgency = bRemaining / Math.max(1, b.objective.targetCount);
      const aNaturalLogPenalty = a.objective.key === 'logs' && a.candidate.natural !== false ? 18 : 0;
      const bNaturalLogPenalty = b.objective.key === 'logs' && b.candidate.natural !== false ? 18 : 0;
      const aRepeatPenalty = shouldDiversify && a.objective.key === blackboard.lastObjectiveKey ? 14 : 0;
      const bRepeatPenalty = shouldDiversify && b.objective.key === blackboard.lastObjectiveKey ? 14 : 0;
      const aPriority = (a.candidate.distance || 0)
        + ((aState ? aState.attempts : 0) * 25)
        + (a.objective.priorityHint * 2)
        + aRepeatPenalty
        + aNaturalLogPenalty
        - (a.objective.utility * 10)
        - (aUrgency * 20);
      const bPriority = (b.candidate.distance || 0)
        + ((bState ? bState.attempts : 0) * 25)
        + (b.objective.priorityHint * 2)
        + bRepeatPenalty
        + bNaturalLogPenalty
        - (b.objective.utility * 10)
        - (bUrgency * 20);
      return aPriority - bPriority;
    });
    return pool[0].objective;
  }

  if (retryable.length) return retryable[0];

  return null;
}

module.exports = {
  chooseObjective,
  objectivesComplete,
  remainingCount,
  shouldReturnNow,
};
