function createBlackboard(mission) {
  return {
    spawnPos: null,
    explorationStep: 0,
    discoveryExplores: 0,
    actionCount: 0,
    lastObjectiveKey: null,
    stopRequested: false,
    finished: false,
    objectiveState: Object.fromEntries(
      mission.objectives.map((objective) => [
        objective.key,
        {
          attempts: 0,
          lastSeenDistance: null,
        },
      ])
    ),
  };
}

module.exports = { createBlackboard };
