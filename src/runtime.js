const mineflayer = require('mineflayer');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const { plugin: collectBlockPlugin } = require('mineflayer-collectblock');
const { plugin: toolPlugin } = require('mineflayer-tool');

const { loadConfig } = require('./config');
const { CATALOG_BY_KEY } = require('./knowledge/catalog');
const { chooseObjective, objectivesComplete, remainingCount, shouldReturnNow } = require('./planner');
const { createSkillLibrary } = require('./skills');
const { createBlackboard } = require('./state/blackboard');
const { interpretPrompt } = require('./task/promptInterpreter');

function emit(kind, data = {}) {
  process.stdout.write(`${JSON.stringify({ kind, data, t: Date.now() / 1000 })}\n`);
}

function emitPassiveMobState(skills, reason, extra = {}) {
  try {
    const snapshot = skills.passiveMobSnapshot();
    emit('info', {
      msg: 'passive_mob_state',
      reason,
      ...extra,
      count: snapshot.count,
      mobs: snapshot.mobs,
    });
  } catch (err) {
    emit('info', {
      msg: 'passive_mob_state_failed',
      reason,
      err: String(err),
    });
  }
}

function hasUndiscoveredEntityObjective(mission, skills, countFn) {
  return mission.objectives.some((objective) => {
    if (remainingCount(countFn, objective) <= 0) return false;
    const definition = CATALOG_BY_KEY[objective.key];
    if (!definition) return false;
    if (definition.strategy !== 'mob_drop' && definition.strategy !== 'shear_or_hunt') return false;
    return !skills.locateCandidate(definition);
  });
}

function startAgent() {
  const config = loadConfig();
  const mission = interpretPrompt(config.prompt);
  const blackboard = createBlackboard(mission);

  const bot = mineflayer.createBot({
    host: config.host,
    port: config.port,
    username: config.username,
    version: false,
    auth: 'offline',
  });

  bot.loadPlugin(pathfinder);
  bot.loadPlugin(collectBlockPlugin);
  bot.loadPlugin(toolPlugin);

  function finish(reason, skills) {
    if (blackboard.finished) return;
    blackboard.finished = true;
    blackboard.stopRequested = true;
    if (skills) skills.stop();
    emit('done', {
      msg: reason,
      actionCount: blackboard.actionCount,
      objectives: mission.objectives.map((objective) => {
        const definition = CATALOG_BY_KEY[objective.key];
        return {
          key: objective.key,
          displayName: objective.displayName,
          targetCount: objective.targetCount,
          gathered: definition ? skills.countItems(definition.items) : 0,
        };
      }),
      inventory: skills ? skills.inventorySummary() : {},
    });
  }

  bot.once('spawn', async () => {
    const mcData = require('minecraft-data')(bot.version);
    const startedAt = Date.now();
    const decisionDeadline = startedAt + Math.max(1, config.timeoutSec - 5) * 1000;
    const movements = new Movements(bot, mcData);
    movements.canDig = true;
    movements.allow1by1towers = true;
    movements.allowParkour = true;
    movements.allowFreeMotion = true;
    movements.allowSprinting = true;
    movements.maxDropDown = 16;
    bot.pathfinder.setMovements(movements);

    const skills = createSkillLibrary({
      bot,
      mcData,
      emit,
      searchRadius: config.searchRadius,
    });

    emit('ready', {
      prompt: mission.rawPrompt,
      objectives: mission.objectives,
      constraints: mission.constraints,
    });

    const kitReady = await skills.waitForStarterKit();
    blackboard.spawnPos = bot.entity.position.clone();
    emit('info', {
      msg: 'spawned',
      kitReady,
      spawnPos: skills.plainPos(blackboard.spawnPos),
    });
    emitPassiveMobState(skills, 'spawn');
    emit('info', {
      msg: 'initial_candidates',
      candidates: mission.objectives.map((objective) => {
        const definition = CATALOG_BY_KEY[objective.key];
        const candidate = definition ? skills.locateCandidate(definition) : null;
        return {
          key: objective.key,
          strategy: definition ? definition.strategy : null,
          candidate: candidate
            ? {
              type: candidate.type,
              distance: Math.round((candidate.distance || 0) * 100) / 100,
              block: candidate.block ? {
                name: candidate.block.name,
                pos: skills.plainPos(candidate.block.position),
              } : null,
              entity: candidate.entity ? {
                name: candidate.entity.name,
                pos: skills.plainPos(candidate.entity.position),
              } : null,
            }
            : null,
        };
      }),
    });
    const landmark = skills.findExplorationLandmark(Math.min(config.searchRadius, 48));
    if (landmark) {
      const dx = landmark.position.x - blackboard.spawnPos.x;
      const dz = landmark.position.z - blackboard.spawnPos.z;
      const flatDistance = Math.sqrt((dx * dx) + (dz * dz));
      const verticalDelta = Math.abs(landmark.position.y - blackboard.spawnPos.y);
      if (flatDistance > 10 || verticalDelta > 4) {
        // Skip risky startup detours and let the normal objective loop decide.
      } else {
        try {
          await skills.explore(blackboard.spawnPos, blackboard.explorationStep, landmark, false);
          blackboard.explorationStep += 1;
        } catch (_) {
          // Fall into the normal objective loop.
        }
      }
    }

    setTimeout(() => finish('time budget exhausted', skills), Math.max(1, config.timeoutSec - 3) * 1000);

    while (!blackboard.stopRequested) {
      const wallClockLeftSec = Math.max(0, Math.floor((decisionDeadline - Date.now()) / 1000));
      await skills.eatIfNeeded();

      const countFn = (key) => {
        const definition = CATALOG_BY_KEY[key];
        return definition ? skills.countItems(definition.items) : 0;
      };

      if (mission.mode === 'explore_and_observe' || !mission.objectives.length) {
        if (wallClockLeftSec <= config.returnBufferSec && mission.constraints.returnToSpawn && blackboard.spawnPos) {
          await skills.returnTo(blackboard.spawnPos, mission.constraints.returnRadius);
          finish('exploration loop complete', skills);
          return;
        }
        if (blackboard.spawnPos) {
          await skills.explore(blackboard.spawnPos, blackboard.explorationStep);
          blackboard.explorationStep += 1;
          emitPassiveMobState(skills, 'explore_observe', { step: blackboard.explorationStep - 1 });
        }
        continue;
      }

      if (objectivesComplete(mission, countFn)) {
        if (mission.constraints.returnToSpawn && blackboard.spawnPos) {
          await skills.returnTo(blackboard.spawnPos, mission.constraints.returnRadius);
        }
        finish('objectives complete', skills);
        return;
      }

      if (shouldReturnNow(config, mission, blackboard, wallClockLeftSec, countFn, bot.entity.position)) {
        await skills.returnTo(blackboard.spawnPos, mission.constraints.returnRadius);
        finish('returning before timeout', skills);
        return;
      }

      const objective = chooseObjective({
        mission,
        blackboard,
        countFn,
        locateCandidate: (definition) => skills.locateCandidate(definition),
        maxObjectiveAttempts: config.maxObjectiveAttempts,
      });

      if (!objective) {
        if (blackboard.spawnPos) {
          await skills.explore(blackboard.spawnPos, blackboard.explorationStep);
          blackboard.explorationStep += 1;
          emitPassiveMobState(skills, 'explore_no_objective', { step: blackboard.explorationStep - 1 });
        }
        continue;
      }

      const definition = CATALOG_BY_KEY[objective.key];
      const state = blackboard.objectiveState[objective.key];
      emit('info', {
        msg: 'objective_selected',
        key: objective.key,
        displayName: objective.displayName,
        needed: remainingCount(countFn, objective),
        attempts: state ? state.attempts : 0,
      });

      let progressed = false;
      try {
        progressed = await skills.executeObjective(definition, objective);
        blackboard.actionCount += 1;
      } catch (err) {
        emit('error', { msg: 'objective execution failed', key: objective.key, err: String(err) });
      }

      if (progressed) {
        state.attempts = 0;
        blackboard.lastObjectiveKey = objective.key;
        if (mission.constraints.returnToSpawn && blackboard.spawnPos) {
          const dx = bot.entity.position.x - blackboard.spawnPos.x;
          const dz = bot.entity.position.z - blackboard.spawnPos.z;
          const distanceFromSpawn = Math.sqrt((dx * dx) + (dz * dz));
          if (
            distanceFromSpawn > (mission.constraints.returnRadius + 6)
            && wallClockLeftSec > (config.returnBufferSec + 10)
          ) {
            await skills.returnTo(blackboard.spawnPos, Math.max(3, mission.constraints.returnRadius - 2));
          }
        }
        if (
          blackboard.spawnPos
          && blackboard.discoveryExplores < 3
          && wallClockLeftSec > (config.returnBufferSec + 15)
          && hasUndiscoveredEntityObjective(mission, skills, countFn)
          && (objective.key === 'logs' || objective.key === 'cobblestone' || objective.key === 'dirt')
        ) {
          await skills.explore(blackboard.spawnPos, blackboard.explorationStep);
          blackboard.explorationStep += 1;
          blackboard.discoveryExplores += 1;
          emitPassiveMobState(skills, 'explore_post_progress', {
            step: blackboard.explorationStep - 1,
            objective: objective.key,
            discoveryExplores: blackboard.discoveryExplores,
          });
        }
        emitPassiveMobState(skills, 'progressed', { objective: objective.key });
        continue;
      }

      state.attempts += 1;
      if (mission.constraints.returnToSpawn && blackboard.spawnPos) {
        const dx = bot.entity.position.x - blackboard.spawnPos.x;
        const dz = bot.entity.position.z - blackboard.spawnPos.z;
        const distanceFromSpawn = Math.sqrt((dx * dx) + (dz * dz));
        if (
          distanceFromSpawn > (mission.constraints.returnRadius + 12)
          && wallClockLeftSec > (config.returnBufferSec + 8)
        ) {
          await skills.returnTo(blackboard.spawnPos, Math.max(3, mission.constraints.returnRadius - 2));
        }
      }
      if (blackboard.spawnPos) {
        await skills.explore(blackboard.spawnPos, blackboard.explorationStep);
        blackboard.explorationStep += 1;
        emitPassiveMobState(skills, 'explore_after_failure', {
          step: blackboard.explorationStep - 1,
          objective: objective.key,
          attempts: state.attempts,
        });
      }
    }
  });

  bot.on('death', () => {
    emit('dead', { msg: 'agent died' });
    try {
      bot.respawn();
    } catch (_) {
      // Ignore respawn races.
    }
  });
  bot.on('kicked', (reason) => emit('error', { msg: 'kicked', reason: String(reason) }));
  bot.on('error', (err) => emit('error', { msg: 'bot error', err: String(err) }));
  process.on('unhandledRejection', (err) => emit('error', { msg: 'unhandled rejection', err: String(err) }));
  bot.on('end', () => {
    emit('info', { msg: 'disconnected' });
    process.exit(0);
  });

  async function shutdown() {
    blackboard.stopRequested = true;
    try {
      bot.pathfinder.stop();
    } catch (_) {
      // Ignore.
    }
    try {
      bot.quit();
    } catch (_) {
      // Ignore.
    }
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { startAgent };
