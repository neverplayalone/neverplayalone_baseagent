const { goals } = require('mineflayer-pathfinder');

function createSkillLibrary({ bot, mcData, emit, searchRadius }) {
  const WOOD_LANDMARK_BLOCKS = [
    'oak_planks',
    'spruce_planks',
    'birch_planks',
    'oak_stairs',
    'spruce_stairs',
    'birch_stairs',
    'oak_fence',
    'spruce_fence',
    'birch_fence',
    'glass_pane',
    'white_bed',
    'yellow_bed',
    'red_bed',
    'dirt_path',
  ].filter((name) => mcData.blocksByName[name]);
  const TOOL_ORDER = {
    wood: 1,
    wooden: 1,
    stone: 2,
    golden: 2,
    iron: 3,
    diamond: 4,
    netherite: 5,
  };

  function toVec3(pos) {
    if (!pos) return null;
    if (typeof pos.offset === 'function' && typeof pos.floored === 'function') return pos;
    const Vec3Ctor = bot.entity.position.constructor;
    return new Vec3Ctor(pos.x, pos.y, pos.z);
  }

  function plainPos(pos) {
    return {
      x: Math.round(pos.x * 100) / 100,
      y: Math.round(pos.y * 100) / 100,
      z: Math.round(pos.z * 100) / 100,
    };
  }

  function travelScore(pos) {
    const dx = pos.x - bot.entity.position.x;
    const dz = pos.z - bot.entity.position.z;
    const flat = Math.sqrt((dx * dx) + (dz * dz));
    const vertical = Math.abs(pos.y - bot.entity.position.y);
    return flat + (vertical * 2);
  }

  function inventorySummary() {
    const summary = {};
    for (const item of bot.inventory.items()) {
      summary[item.name] = (summary[item.name] || 0) + item.count;
    }
    return summary;
  }

  function countItems(itemNames) {
    const wanted = new Set(itemNames);
    return bot.inventory.items()
      .filter((item) => wanted.has(item.name))
      .reduce((sum, item) => sum + item.count, 0);
  }

  function prefersCollectPlugin(blockName) {
    return blockName.includes('stone')
      || blockName.includes('cobblestone')
      || blockName.includes('ore')
      || blockName.includes('deepslate')
      || blockName.includes('granite')
      || blockName.includes('diorite')
      || blockName.includes('andesite');
  }

  async function waitTicks(ticks) {
    try {
      await bot.waitForTicks(ticks);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function safeLook(pos) {
    try {
      const target = pos.offset ? pos.offset(0, 0.5, 0) : pos;
      await bot.lookAt(target, true);
    } catch (_) {
      // Ignore transient look failures.
    }
  }

  async function withTimeout(promise, timeoutMs, label) {
    let timer = null;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function isOpenBlock(block) {
    if (!block) return false;
    if (block.name === 'lava') return false;
    if (block.boundingBox === 'empty') return true;
    return block.name === 'air'
      || block.name === 'cave_air'
      || block.name === 'void_air'
      || block.name === 'short_grass'
      || block.name === 'tall_grass'
      || block.name === 'fern'
      || block.name === 'large_fern'
      || block.name === 'vine'
      || block.name === 'water';
  }

  function isWalkableColumn(pos) {
    const feet = bot.blockAt(pos);
    const head = bot.blockAt(pos.offset(0, 1, 0));
    const below = bot.blockAt(pos.offset(0, -1, 0));
    if (!feet || !head || !below) return false;
    if (!below.boundingBox || below.boundingBox === 'empty') return false;
    return isOpenBlock(feet) && isOpenBlock(head);
  }

  function findStandableNear(pos, horizontalRadius = 3, verticalRadius = 5) {
    const originVec = toVec3(pos);
    if (!originVec) return null;
    const origin = originVec.floored ? originVec.floored() : originVec;
    const candidates = [];
    for (let dx = -horizontalRadius; dx <= horizontalRadius; dx += 1) {
      for (let dz = -horizontalRadius; dz <= horizontalRadius; dz += 1) {
        for (let dy = -verticalRadius; dy <= verticalRadius; dy += 1) {
          const probe = origin.offset(dx, dy, dz);
          if (!isWalkableColumn(probe)) continue;
          const distance = probe.distanceTo(bot.entity.position.floored());
          const flat = Math.abs(dx) + Math.abs(dz);
          candidates.push({ probe, distance, flat });
        }
      }
    }
    candidates.sort((a, b) => a.flat - b.flat || a.distance - b.distance);
    return candidates[0] ? candidates[0].probe : null;
  }

  async function manualWalkToward(target, radius, timeoutMs, label) {
    const targetVec = toVec3(target);
    if (!targetVec) throw new Error(`${label} has no target`);
    const startedAt = Date.now();
    let bestDistance = Number.POSITIVE_INFINITY;
    let lastPos = bot.entity.position.clone();
    let stuckCount = 0;

    try {
      while (Date.now() - startedAt < timeoutMs) {
        const dx = targetVec.x - bot.entity.position.x;
        const dz = targetVec.z - bot.entity.position.z;
        const flatDistance = Math.sqrt((dx * dx) + (dz * dz));
        if (flatDistance <= radius) {
          return;
        }

        await safeLook({ x: targetVec.x, y: bot.entity.position.y, z: targetVec.z });
        bot.setControlState('forward', true);
        bot.setControlState('sprint', flatDistance > 6);
        bot.setControlState('jump', bot.entity.isCollidedHorizontally || (targetVec.y - bot.entity.position.y) > 0.5);

        await waitTicks(5);

        const moved = bot.entity.position.distanceTo(lastPos);
        if (flatDistance + 0.25 < bestDistance) {
          bestDistance = flatDistance;
          stuckCount = 0;
        } else if (moved < 0.25) {
          stuckCount += 1;
        } else {
          stuckCount = Math.max(0, stuckCount - 1);
        }
        lastPos = bot.entity.position.clone();

        if (stuckCount >= 3) {
          bot.clearControlStates();
          bot.setControlState('back', true);
          bot.setControlState('jump', true);
          await waitTicks(4);
          bot.clearControlStates();
          bot.setControlState((Date.now() / 1000) % 2 > 1 ? 'left' : 'right', true);
          bot.setControlState('forward', true);
          bot.setControlState('jump', true);
          await waitTicks(6);
          const stepX = dx === 0 ? 0 : Math.round(dx / Math.abs(dx));
          const stepZ = dz === 0 ? 0 : Math.round(dz / Math.abs(dz));
          const forwardPos = toVec3({
            x: Math.floor(bot.entity.position.x) + stepX,
            y: Math.floor(bot.entity.position.y),
            z: Math.floor(bot.entity.position.z) + stepZ,
          });
          const blocking = [
            bot.blockAt(forwardPos),
            bot.blockAt(forwardPos.offset(0, 1, 0)),
          ].find((candidate) =>
            candidate
            && !isOpenBlock(candidate)
            && isSoftObstacle(candidate)
            && bot.canDigBlock(candidate)
          );
          if (blocking) {
            try {
              await equipForBlock(blocking.name, { block: blocking });
              await safeLook(blocking.position);
              emit('action', { action: 'dig', block: blocking.name, pos: plainPos(blocking.position) });
              await bot.dig(blocking);
              await waitTicks(4);
            } catch (_) {
              // Keep moving if cleanup dig fails.
            }
          }
          bot.clearControlStates();
          stuckCount = 0;
        }
      }
    } finally {
      bot.clearControlStates();
    }

    throw new Error(`${label} timed out`);
  }

  async function gotoGoal(goal, timeoutMs, label) {
    try {
      await withTimeout(bot.pathfinder.goto(goal), timeoutMs, label);
      return;
    } catch (err) {
      try {
        bot.pathfinder.stop();
      } catch (_) {
        // Ignore.
      }
      throw err;
    }
  }

  async function gotoNear(pos, radius, timeoutMs, label) {
    const origin = toVec3(pos);
    if (!origin) throw new Error(`${label} has no position`);
    const standable = findStandableNear(origin, Math.max(2, radius + 2), 6);
    const target = standable || (origin.floored ? origin.floored() : origin);
    const manualTimeout = Math.max(4000, Math.min(12000, Math.floor(timeoutMs * 0.8)));
    try {
      await manualWalkToward(target, radius + 1, manualTimeout, label);
      return;
    } catch (_) {
      // Fall through to pathfinding.
    }
    const pathTimeout = Math.max(3000, Math.min(8000, Math.floor(timeoutMs * 0.6)));
    const fallbackTimeout = Math.max(3000, Math.min(7000, timeoutMs - pathTimeout));
    try {
      await gotoGoal(new goals.GoalNear(target.x, target.y, target.z, Math.max(1, radius)), pathTimeout, label);
    } catch (_) {
      await manualWalkToward(target, radius + 1, fallbackTimeout, label);
    }
  }

  async function gotoNearPathFirst(pos, radius, timeoutMs, label) {
    const origin = toVec3(pos);
    if (!origin) throw new Error(`${label} has no position`);
    const standable = findStandableNear(origin, Math.max(2, radius + 2), 8);
    const target = standable || (origin.floored ? origin.floored() : origin);
    const pathTimeout = Math.max(4000, Math.min(12000, Math.floor(timeoutMs * 0.7)));
    const fallbackTimeout = Math.max(2500, Math.min(8000, timeoutMs - pathTimeout));
    try {
      await gotoGoal(new goals.GoalNear(target.x, target.y, target.z, Math.max(1, radius)), pathTimeout, label);
    } catch (_) {
      await manualWalkToward(target, radius + 1, fallbackTimeout, label);
    }
  }

  async function gotoBlock(block, timeoutMs, label) {
    try {
      await gotoNear(block.position, 2, timeoutMs, label);
    } catch (err) {
      const live = bot.blockAt(block.position) || block;
      if (
        live
        && live.position
        && (
          live.position.distanceTo(bot.entity.position) <= 6
          || bot.canDigBlock(live)
        )
      ) {
        return;
      }
      throw err;
    }
  }

  async function gotoXZ(pos, radius, timeoutMs, label) {
    const target = toVec3(pos);
    if (!target) throw new Error(`${label} has no position`);
    const manualTimeout = Math.max(5000, Math.min(14000, Math.floor(timeoutMs * 0.8)));
    try {
      await manualWalkToward(target, radius + 1, manualTimeout, label);
      return;
    } catch (_) {
      // Fall through to pathfinding.
    }
    const pathTimeout = Math.max(3000, Math.min(8000, Math.floor(timeoutMs * 0.6)));
    const fallbackTimeout = Math.max(3000, Math.min(7000, timeoutMs - pathTimeout));
    try {
      await gotoGoal(new goals.GoalNearXZ(target.x, target.z, Math.max(1, radius)), pathTimeout, label);
    } catch (_) {
      await manualWalkToward(target, radius + 1, fallbackTimeout, label);
    }
  }

  function getBlockIds(names) {
    return names
      .map((name) => mcData.blocksByName[name] && mcData.blocksByName[name].id)
      .filter((id) => id != null);
  }

  function nearbyBlocks(positions, allowedNames) {
    const wanted = new Set(allowedNames);
    return positions
      .map((pos) => bot.blockAt(pos))
      .filter((block) => block && wanted.has(block.name));
  }

  function isAirLike(name) {
    return name === 'air' || name === 'cave_air' || name === 'void_air' || name === 'water';
  }

  function isSoftObstacle(block) {
    if (!block) return false;
    return [
      'dirt',
      'grass_block',
      'coarse_dirt',
      'podzol',
      'rooted_dirt',
      'mud',
      'sand',
      'red_sand',
      'gravel',
      'oak_leaves',
      'spruce_leaves',
      'birch_leaves',
      'jungle_leaves',
      'acacia_leaves',
      'dark_oak_leaves',
      'mangrove_leaves',
      'cherry_leaves',
      'azalea_leaves',
      'flowering_azalea_leaves',
      'vine',
      'snow',
      'snow_block',
    ].includes(block.name);
  }

  function hasExposedFace(block) {
    const offsets = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    return offsets.some(([dx, dy, dz]) => {
      const neighbor = bot.blockAt(block.position.offset(dx, dy, dz));
      return neighbor && isAirLike(neighbor.name);
    });
  }

  function countNearbyLeaves(pos, horizontalRadius = 3, upRadius = 4, downRadius = 1) {
    let count = 0;
    for (let dx = -horizontalRadius; dx <= horizontalRadius; dx += 1) {
      for (let dz = -horizontalRadius; dz <= horizontalRadius; dz += 1) {
        for (let dy = -downRadius; dy <= upRadius; dy += 1) {
          if (dx === 0 && dy === 0 && dz === 0) continue;
          const block = bot.blockAt(pos.offset(dx, dy, dz));
          if (!block) continue;
          if (
            block.name === 'oak_leaves'
            || block.name === 'spruce_leaves'
            || block.name === 'birch_leaves'
            || block.name === 'jungle_leaves'
            || block.name === 'acacia_leaves'
            || block.name === 'dark_oak_leaves'
            || block.name === 'mangrove_leaves'
            || block.name === 'cherry_leaves'
            || block.name === 'azalea_leaves'
            || block.name === 'flowering_azalea_leaves'
          ) {
            count += 1;
          }
        }
      }
    }
    return count;
  }

  function findNearestBlock(names, maxDistance, filterFn = null) {
    const ids = getBlockIds(names);
    if (!ids.length) return null;
    const positions = bot.findBlocks({
      matching: ids,
      maxDistance,
      count: 96,
    });
    const blocks = nearbyBlocks(positions, names)
      .filter((block) => !filterFn || filterFn(block));
    if (!blocks.length) return null;
    blocks.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    return blocks[0];
  }

  function probeReachability(pos, radius = 1, timeoutMs = 150) {
    try {
      if (!bot.pathfinder.movements) return null;
      const target = toVec3(pos);
      if (!target) return null;
      const result = bot.pathfinder.getPathTo(
        bot.pathfinder.movements,
        new goals.GoalNear(target.x, target.y, target.z, Math.max(1, radius)),
        timeoutMs,
      );
      if (!result) return null;
      if (result.status !== 'success') return null;
      return result;
    } catch (_) {
      return null;
    }
  }

  function probeReachabilityXZ(pos, radius = 4, timeoutMs = 150) {
    try {
      if (!bot.pathfinder.movements) return null;
      const target = toVec3(pos);
      if (!target) return null;
      const result = bot.pathfinder.getPathTo(
        bot.pathfinder.movements,
        new goals.GoalNearXZ(target.x, target.z, Math.max(1, radius)),
        timeoutMs,
      );
      if (!result) return null;
      if (result.status !== 'success') return null;
      return result;
    } catch (_) {
      return null;
    }
  }

  function findReachableBlock(names, maxDistance, filterFn = null, radius = 2) {
    return findReachableBlocks(names, maxDistance, filterFn, radius, 1)[0] || null;
  }

  function findNearbyBlocksSimple(names, maxDistance, limit = 12) {
    const ids = getBlockIds(names);
    if (!ids.length) return [];
    const positions = bot.findBlocks({
      matching: ids,
      maxDistance,
      count: 128,
    });
    const seen = new Set();
    const blocks = [];
    for (const block of nearbyBlocks(positions, names)) {
      const key = `${block.position.x},${block.position.y},${block.position.z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      blocks.push(block);
      if (blocks.length >= limit) break;
    }
    blocks.sort((a, b) => {
      const aScore = travelScore(a.position);
      const bScore = travelScore(b.position);
      return aScore - bScore || a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position);
    });
    return blocks;
  }

  function findLocalBlocks(names, horizontalRadius = 8, verticalRadius = 12, limit = 32) {
    const wanted = new Set(names);
    const origin = bot.entity.position.floored();
    const seen = new Set();
    const blocks = [];
    for (let dx = -horizontalRadius; dx <= horizontalRadius; dx += 1) {
      for (let dz = -horizontalRadius; dz <= horizontalRadius; dz += 1) {
        for (let dy = -verticalRadius; dy <= verticalRadius; dy += 1) {
          const probe = origin.offset(dx, dy, dz);
          const block = bot.blockAt(probe);
          if (!block || !wanted.has(block.name)) continue;
          const key = `${block.position.x},${block.position.y},${block.position.z}`;
          if (seen.has(key)) continue;
          seen.add(key);
          blocks.push(block);
        }
      }
    }
    blocks.sort((a, b) => {
      const aScore = travelScore(a.position);
      const bScore = travelScore(b.position);
      return aScore - bScore || a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position);
    });
    return blocks.slice(0, limit);
  }

  function findImmediateDiggableBlocks(names, maxDistance, limit = 12) {
    const ids = getBlockIds(names);
    if (!ids.length) return [];
    const positions = bot.findBlocks({
      matching: ids,
      maxDistance,
      count: 192,
    });
    const seen = new Set();
    const blocks = [];
    for (const block of nearbyBlocks(positions, names)) {
      const key = `${block.position.x},${block.position.y},${block.position.z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!bot.canDigBlock(block)) continue;
      blocks.push(block);
      if (blocks.length >= limit) break;
    }
    blocks.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    return blocks;
  }

  function findStructureLogs(definition, maxDistance, limit = 12) {
    if (!WOOD_LANDMARK_BLOCKS.length) return [];
    const landmarks = findNearbyBlocksSimple(WOOD_LANDMARK_BLOCKS, maxDistance, 24);
    if (!landmarks.length) return [];

    const seen = new Set();
    const logs = [];
    for (const landmark of landmarks) {
      const around = findNearbyCluster(definition.blockNames, landmark.position, 5);
      for (const block of around) {
        const key = `${block.position.x},${block.position.y},${block.position.z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        logs.push(block);
        if (logs.length >= limit) {
          logs.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
          return logs;
        }
      }
    }

    logs.sort((a, b) => {
      const aScore = travelScore(a.position);
      const bScore = travelScore(b.position);
      return aScore - bScore || a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position);
    });
    return logs;
  }

  function findReachableBlocks(names, maxDistance, filterFn = null, radius = 2, limit = 8) {
    const ids = getBlockIds(names);
    if (!ids.length) return [];
    const positions = bot.findBlocks({
      matching: ids,
      maxDistance,
      count: 192,
    });
    const blocks = nearbyBlocks(positions, names)
      .filter((block) => !filterFn || filterFn(block))
      .sort((a, b) => {
        const aScore = travelScore(a.position);
        const bScore = travelScore(b.position);
        return aScore - bScore || a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position);
      });

    const candidates = [];
    const seen = new Set();
    for (const block of blocks.slice(0, 48)) {
      const key = `${block.position.x},${block.position.y},${block.position.z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const standable = findStandableNear(block.position, Math.max(2, radius + 1), 6);
      const probe = probeReachability(standable || block.position, radius);
      if (!probe) continue;
      candidates.push({
        block,
        pathLength: probe.path.length,
        distance: travelScore(block.position),
      });
      if (candidates.length >= limit) break;
    }

    candidates.sort((a, b) => a.pathLength - b.pathLength || a.distance - b.distance);
    return candidates.map((candidate) => candidate.block);
  }

  function findExplorationLandmark(maxDistance = 48) {
    if (!WOOD_LANDMARK_BLOCKS.length) return null;
    const landmarks = findNearbyBlocksSimple(WOOD_LANDMARK_BLOCKS, maxDistance, 16)
      .filter((block) => Math.abs(block.position.y - bot.entity.position.y) <= 10);
    return landmarks[0] || null;
  }

  function findNearbyCluster(names, center, radius) {
    const ids = getBlockIds(names);
    if (!ids.length) return [];
    const positions = bot.findBlocks({
      matching: ids,
      maxDistance: Math.max(radius + 2, 8),
      count: 128,
    });
    return nearbyBlocks(positions, names)
      .filter((block) =>
        Math.abs(block.position.x - center.x) <= radius
        && Math.abs(block.position.y - center.y) <= Math.max(radius, 3)
        && Math.abs(block.position.z - center.z) <= radius
      )
      .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
  }

  async function uncoverNearbyStone() {
    const origin = bot.entity.position.floored();
    const columns = [
      origin.offset(1, 0, 0),
      origin.offset(-1, 0, 0),
      origin.offset(0, 0, 1),
      origin.offset(0, 0, -1),
      origin.offset(1, 0, 1),
      origin.offset(-1, 0, -1),
    ];

    let digs = 0;
    for (const column of columns) {
      for (let depth = 0; depth <= 4; depth += 1) {
        const probePos = column.offset(0, -depth, 0);
        const block = bot.blockAt(probePos);
        const above = bot.blockAt(probePos.offset(0, 1, 0));
        if (!block || !above) break;

        if ((block.name === 'stone' || block.name === 'cobblestone') && hasExposedFace(block)) {
          emit('info', { msg: 'stone exposed', pos: plainPos(block.position) });
          return true;
        }

        if (block.name !== 'dirt' && block.name !== 'grass_block') break;
        if (!isOpenBlock(above)) break;

        try {
          await digBlock(block, {
            timeoutMs: 2000,
            skipCollect: true,
          });
          digs += 1;
        } catch (_) {
          break;
        }

        const below = bot.blockAt(probePos.offset(0, -1, 0));
        if (below && (below.name === 'stone' || below.name === 'cobblestone') && hasExposedFace(below)) {
          emit('info', { msg: 'stone exposed', pos: plainPos(below.position) });
          return true;
        }
        if (digs >= 12) return false;
      }
    }

    return false;
  }

  async function executeCobbleStaircase(definition, objective) {
    const before = countItems(definition.items);
    const startedAt = Date.now();
    const trancheTarget = Math.min(objective.targetCount, 12);
    const directions = [
      { dx: 1, dz: 0 },
      { dx: -1, dz: 0 },
      { dx: 0, dz: 1 },
      { dx: 0, dz: -1 },
    ].map((direction) => {
      const base = bot.entity.position.floored();
      const front = base.offset(direction.dx, 0, direction.dz);
      const score = [front, front.offset(0, -1, 0), base.offset(0, -1, 0)]
        .map((pos) => bot.blockAt(pos))
        .filter((block) => block && ['dirt', 'grass_block', 'stone', 'cobblestone', 'gravel', 'sand'].includes(block.name))
        .length;
      return { ...direction, score };
    }).sort((a, b) => b.score - a.score);

    for (const direction of directions) {
      let stalled = 0;
      for (
        let step = 0;
        step < 20
          && countItems(definition.items) < objective.targetCount
          && Date.now() - startedAt < 30000;
        step += 1
      ) {
        const base = bot.entity.position.floored();
        const front = base.offset(direction.dx, 0, direction.dz);
        const downFront = front.offset(0, -1, 0);
        const below = base.offset(0, -1, 0);
        let mined = false;

        for (const pos of [front, downFront, below]) {
          const block = bot.blockAt(pos);
          if (!block || isOpenBlock(block)) continue;
          if (!['dirt', 'grass_block', 'stone', 'cobblestone', 'gravel', 'sand'].includes(block.name)) continue;
          try {
            await digBlock(block, {
              timeoutMs: 3000,
              collectRounds: 4,
              postDigTicks: 4,
            });
            mined = true;
            if (countItems(definition.items) >= objective.targetCount) break;
          } catch (err) {
            emit('info', { msg: 'stair dig failed', block: block.name, err: String(err) });
          }
        }

        const nextStand = findStandableNear(downFront, 1, 2) || findStandableNear(front, 1, 2);
        if (nextStand) {
          try {
            await manualWalkToward(nextStand, 1, 2500, 'advance quarry');
          } catch (_) {
            // Ignore and continue from current ledge.
          }
        }

        await collectNearbyDrops(6);
        emit('info', {
          msg: 'cobble_stair_progress',
          cobblestone: countItems(definition.items),
          dirt: countItems(['dirt']),
        });

        if (countItems(definition.items) >= trancheTarget) {
          return true;
        }

        if (!mined) {
          stalled += 1;
        } else {
          stalled = 0;
        }
        if (stalled >= 2) break;
      }

      if (countItems(definition.items) > before) {
        return true;
      }
    }

    return false;
  }

  function findNearestMob(entityNames, maxDistance) {
    return findNearbyMobs(entityNames, maxDistance, 1)[0] || null;
  }

  function findNearbyMobs(entityNames, maxDistance, limit = 12) {
    const allowed = new Set(entityNames);
    const entities = Object.values(bot.entities).filter((entity) => {
      if (!allowed.has(entity.name)) return false;
      if (!entity.position) return false;
      if (entity.position.distanceTo(bot.entity.position) > maxDistance) return false;
      return true;
    });
    entities.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    return entities.slice(0, limit);
  }

  function passiveMobSnapshot(maxDistance = searchRadius, limit = 8) {
    const entityNames = ['sheep', 'cow', 'pig', 'chicken', 'rabbit'];
    const mobs = findNearbyMobs(entityNames, maxDistance, limit);
    return {
      count: mobs.length,
      mobs: mobs.map((entity) => ({
        name: entity.name,
        distance: Math.round(entity.position.distanceTo(bot.entity.position) * 100) / 100,
        pos: plainPos(entity.position),
      })),
    };
  }

  function findTreeCandidates(definition, maxDistance, limit = 8) {
    const ids = getBlockIds(definition.blockNames);
    if (!ids.length) return [];
    const positions = bot.findBlocks({
      matching: ids,
      maxDistance,
      count: 256,
    });
    const seen = new Set();
    const candidates = [];

    for (const block of nearbyBlocks(positions, definition.blockNames)) {
      let base = block;
      for (let depth = 0; depth < 16; depth += 1) {
        const below = bot.blockAt(base.position.offset(0, -1, 0));
        if (!below || !definition.blockNames.includes(below.name)) break;
        base = below;
      }

      const key = `${base.position.x},${base.position.y},${base.position.z}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const standable = findStandableNear(base.position, 2, 5);
      if (!standable) continue;
      const probe = probeReachability(standable, 1);
      if (!probe) continue;

      let height = 0;
      for (let dy = 0; dy < 8; dy += 1) {
        const trunk = bot.blockAt(base.position.offset(0, dy, 0));
        if (!trunk || !definition.blockNames.includes(trunk.name)) break;
        height += 1;
      }

      candidates.push({
        base,
        height,
        distance: base.position.distanceTo(bot.entity.position),
        pathLength: probe.path.length,
      });
    }

    candidates.sort((a, b) => a.pathLength - b.pathLength || a.distance - b.distance || b.height - a.height);
    return candidates.slice(0, limit);
  }

  function findTreeBase(definition, maxDistance) {
    const candidates = findTreeCandidates(definition, maxDistance, 1);
    return candidates[0] ? candidates[0].base : null;
  }

  function locateCandidate(definition) {
    if (definition.strategy === 'mob_drop' || definition.strategy === 'shear_or_hunt') {
      const entity = findNearestMob(definition.entityNames, searchRadius);
      if (!entity) return null;
      return {
        type: 'entity',
        distance: entity.position.distanceTo(bot.entity.position),
        entity,
      };
    }

    if (definition.strategy === 'tree') {
      const nearbyLog = findLocalBlocks(definition.blockNames, 8, 16, 1)[0]
        || findNearbyBlocksSimple(definition.blockNames, Math.min(searchRadius, 32), 1)[0];
      if (nearbyLog) {
        const distance = nearbyLog.position.distanceTo(bot.entity.position);
        const verticalDelta = Math.abs(nearbyLog.position.y - bot.entity.position.y);
        return {
          type: 'block',
          distance,
          block: nearbyLog,
          natural: countNearbyLeaves(nearbyLog.position) >= 6,
          verticalDelta,
        };
      }
      const tree = findTreeCandidates(definition, searchRadius, 1)[0];
      if (!tree) return null;
      return {
        type: 'block',
        distance: tree.pathLength || tree.distance,
        block: tree.base,
        natural: countNearbyLeaves(tree.base.position) >= 6,
        verticalDelta: Math.abs(tree.base.position.y - bot.entity.position.y),
      };
    }

    if (definition.strategy === 'block_cluster') {
      let block = findReachableBlock(definition.blockNames, searchRadius);
      if (definition.key === 'cobblestone') {
        block = findReachableBlock(['cobblestone'], searchRadius)
          || findReachableBlock(['stone'], searchRadius, hasExposedFace)
          || findReachableBlock(['stone'], searchRadius);
      }
      if (!block) return null;
      return {
        type: 'block',
        distance: block.position.distanceTo(bot.entity.position),
        block,
      };
    }

    const block = findReachableBlock(definition.blockNames || [], searchRadius);
    if (!block) return null;
    return {
      type: 'block',
      distance: block.position.distanceTo(bot.entity.position),
      block,
    };
  }

  async function equipItem(names) {
    const wanted = new Set(Array.isArray(names) ? names : [names]);
    const item = bot.inventory.items().find((entry) => wanted.has(entry.name));
    if (!item) return false;
    try {
      await bot.equip(item, 'hand');
      return true;
    } catch (err) {
      emit('info', { msg: 'equip failed', item: item.name, err: String(err) });
      return false;
    }
  }

  async function equipForBlock(blockName, options = {}) {
    if (options.useShears) return equipItem('shears');
    if (options.emptyHand) {
      try {
        await bot.unequip('hand');
        return true;
      } catch (_) {
        return false;
      }
    }

    const suffix = blockName.includes('log') || blockName.includes('stem')
      ? '_axe'
      : (
        blockName.includes('stone')
        || blockName.includes('ore')
        || blockName.includes('deepslate')
        || blockName.includes('cobble')
        || blockName.includes('granite')
        || blockName.includes('diorite')
        || blockName.includes('andesite')
      )
        ? '_pickaxe'
        : (
          blockName.includes('sand')
          || blockName.includes('dirt')
          || blockName.includes('gravel')
          || blockName.includes('clay')
          || blockName.includes('grass_block')
          || blockName === 'snow'
        )
          ? '_shovel'
          : null;
    if (suffix) {
      const tools = bot.inventory.items()
        .filter((item) => item.name.endsWith(suffix))
        .sort((a, b) => {
          const aScore = TOOL_ORDER[a.name.split('_')[0]] || 0;
          const bScore = TOOL_ORDER[b.name.split('_')[0]] || 0;
          return bScore - aScore;
        });
      if (tools.length) {
        try {
          await bot.equip(tools[0], 'hand');
          return true;
        } catch (err) {
          emit('info', { msg: 'equip preferred tool failed', item: tools[0].name, err: String(err) });
        }
      }
    }

    try {
      const liveBlock = bot.blockAt(options.block.position);
      const targetBlock = liveBlock || options.block;
      await bot.tool.equipForBlock(targetBlock, { requireHarvest: false });
      return true;
    } catch (err) {
      emit('info', {
        msg: 'equip tool failed',
        block: blockName,
        pos: options.block ? plainPos(options.block.position) : null,
        err: String(err),
      });
      return false;
    }
  }

  async function collectNearbyDrops(rounds = 8) {
    let collected = false;
    for (let i = 0; i < rounds; i += 1) {
      const entity = bot.nearestEntity((candidate) =>
        candidate.position
        && candidate.position.distanceTo(bot.entity.position) <= 16
        && (
          candidate.name === 'item'
          || candidate.objectType === 'Item Stack'
          || candidate.displayName === 'Item'
        )
      );
      if (!entity) {
        await waitTicks(5);
        continue;
      }
      try {
        await gotoNearPathFirst(entity.position, 1, 3500, 'collect drop');
        await waitTicks(6);
        collected = true;
      } catch (_) {
        await waitTicks(3);
      }
    }
    return collected;
  }

  async function collectSpecificDrops(entities, rounds = 6) {
    let collected = false;
    for (const entity of entities.slice(0, rounds)) {
      if (!entity || entity.isValid === false || !entity.position) continue;
      try {
        await gotoNearPathFirst(entity.position, 1, 3500, 'collect specific drop');
        await waitTicks(8);
        collected = true;
      } catch (_) {
        // Ignore and continue.
      }
    }
    return collected;
  }

  async function digBlock(block, options = {}) {
    if (!block) return false;
    const liveBlock = bot.blockAt(block.position) || block;
    const debugHarvest = liveBlock.name.includes('log')
      || liveBlock.name.includes('stone')
      || liveBlock.name.includes('cobblestone');
    const beforeInventory = debugHarvest ? inventorySummary() : null;
    const useCollectPlugin = bot.collectBlock
      && !options.skipCollect
      && !options.useShears
      && !options.emptyHand;
    const collectWithPlugin = useCollectPlugin
      && (prefersCollectPlugin(liveBlock.name) || options.preferCollectPlugin)
      && (!options.exposeIfNeeded || bot.canDigBlock(liveBlock));
    if (collectWithPlugin) {
      try {
        await withTimeout(
          bot.collectBlock.collect(liveBlock, { ignoreNoPath: true }),
          Math.max(1500, Math.min(options.timeoutMs || 4000, 3000)),
          `collect ${liveBlock.name}`
        );
        await waitTicks(options.postDigTicks || 8);
        if (debugHarvest) {
          emit('info', {
            msg: 'harvest_result',
            mode: 'collectblock',
            block: liveBlock.name,
            pos: plainPos(liveBlock.position),
            inventoryBefore: beforeInventory,
            inventoryAfter: inventorySummary(),
            blockAfter: (bot.blockAt(liveBlock.position) || { name: null }).name,
          });
        }
        return true;
      } catch (err) {
        emit('info', {
          msg: 'collectblock dig failed',
          block: liveBlock.name,
          pos: plainPos(liveBlock.position),
          err: String(err),
        });
      }
    }

    await equipForBlock(block.name, { ...options, block });
    if (options.exposeIfNeeded && !bot.canDigBlock(block)) {
      const above = bot.blockAt(block.position.offset(0, 1, 0));
      if (above && !isOpenBlock(above) && bot.canDigBlock(above)) {
        await equipForBlock(above.name, { ...options, block: above });
        await safeLook(above.position);
        emit('action', { action: 'dig', block: above.name, pos: plainPos(above.position) });
        await bot.dig(above);
        await waitTicks(3);
      }
    }
    if (!bot.canDigBlock(block)) {
      if (options.pathFirst) {
        await gotoNearPathFirst(block.position, 2, options.timeoutMs || 16000, `move to ${block.name}`);
      } else {
        await gotoBlock(block, options.timeoutMs || 16000, `move to ${block.name}`);
      }
    }
    const droppedEntities = [];
    const onItemDrop = (entity) => {
      if (!entity || !entity.position) return;
      if (entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) > 2) return;
      droppedEntities.push(entity);
    };
    bot.on('itemDrop', onItemDrop);
    await safeLook(block.position);
    emit('action', { action: 'dig', block: block.name, pos: plainPos(block.position) });
    try {
      await bot.dig(block);
      await waitTicks(options.postDigTicks || 8);
    } finally {
      bot.off('itemDrop', onItemDrop);
    }
    if (!options.skipCollect) {
      try {
        await gotoNear(block.position, 1, 2500, `collect ${block.name} drop`);
        await waitTicks(4);
      } catch (_) {
        // Ignore local pickup movement failures.
      }
      if (droppedEntities.length) {
        await collectSpecificDrops(droppedEntities, options.collectRounds || 6);
      }
      await collectNearbyDrops(options.collectRounds || 12);
    }
    if (debugHarvest) {
      emit('info', {
        msg: 'harvest_result',
        mode: 'manual',
        block: block.name,
        pos: plainPos(block.position),
        dropsSeen: droppedEntities.length,
        inventoryBefore: beforeInventory,
        inventoryAfter: inventorySummary(),
        blockAfter: (bot.blockAt(block.position) || { name: null }).name,
      });
    }
    return true;
  }

  async function attackMobUntilDrops(entity, definition, objective) {
    const interactRange = 4.25;
    await equipItem(['netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe']);
    for (let i = 0; i < 10; i += 1) {
      const live = bot.entities[entity.id];
      if (!live) break;
      if (live.position.distanceTo(bot.entity.position) > interactRange) {
        try {
          await gotoNearPathFirst(live.position, 4, 5000, `follow ${live.name}`);
        } catch (_) {
          if (live.position.distanceTo(bot.entity.position) > (interactRange + 0.75)) break;
        }
      }
      await safeLook(live.position);
      emit('action', { action: 'attack', mob: live.name, pos: plainPos(live.position) });
      bot.attack(live);
      await waitTicks(10);
      if (countItems(definition.items) >= objective.targetCount) break;
    }
    await collectNearbyDrops(10);
  }

  async function approachEntity(entity, range, timeoutMs, label) {
    const startedAt = Date.now();
    let lastKnown = entity;
    while (Date.now() - startedAt < timeoutMs) {
      const live = bot.entities[entity.id] || lastKnown;
      if (!live || !live.position) throw new Error(`${label} lost target`);
      lastKnown = live;
      if (live.position.distanceTo(bot.entity.position) <= range) return live;
      const remainingMs = Math.max(1500, timeoutMs - (Date.now() - startedAt));
      if (live.position.distanceTo(bot.entity.position) > Math.max(12, range + 8)) {
        try {
          await gotoXZ(live.position, Math.max(4, Math.ceil(range) + 2), Math.min(8000, remainingMs), `${label} xz`);
        } catch (_) {
          await waitTicks(4);
        }
      }
      try {
        await gotoNearPathFirst(live.position, Math.max(1, Math.ceil(range)), Math.min(5000, remainingMs), label);
      } catch (pathErr) {
        try {
          await manualWalkToward(live.position, range + 1, Math.min(2500, remainingMs), label);
        } catch (_) {
          await waitTicks(4);
        }
      }
      const refreshed = bot.entities[entity.id];
      if (refreshed && refreshed.position && refreshed.position.distanceTo(bot.entity.position) <= range) {
        return refreshed;
      }
      if (live.position.distanceTo(bot.entity.position) > range) {
        await waitTicks(4);
      }
    }
    throw new Error(`${label} timed out`);
  }

  async function shearSheep(entity) {
    const interactRange = 4.25;
    if (!await equipItem('shears')) return false;
    const live = bot.entities[entity.id];
    if (!live) return false;
    if (live.position.distanceTo(bot.entity.position) > interactRange) return false;
    await safeLook(live.position);
    emit('action', { action: 'shear', mob: live.name, pos: plainPos(live.position) });
    await bot.activateEntity(live);
    await waitTicks(8);
    await collectNearbyDrops(8);
    return true;
  }

  async function executeTree(definition, objective) {
    const before = countItems(definition.items);
    const treeStartedAt = Date.now();
    const harvestSeedCluster = async (seed, startedAt, xzRadius = 4) => {
      const beforeCluster = countItems(definition.items);
      try {
        await gotoXZ(seed.position, 4, 6000, 'move to logs');
      } catch (err) {
        emit('info', {
          msg: 'direct_log_move_failed',
          pos: plainPos(seed.position),
          err: String(err),
        });
        return { minedAny: false, gained: false };
      }

      const clusterLogs = findLocalBlocks(definition.blockNames, 6, 16, 48)
        .filter((log) =>
          Math.abs(log.position.x - seed.position.x) <= xzRadius
          && Math.abs(log.position.z - seed.position.z) <= xzRadius
        )
        .sort((a, b) =>
          a.position.y - b.position.y
          || travelScore(a.position) - travelScore(b.position)
        );

      let minedAny = false;
      for (const log of clusterLogs) {
        if (Date.now() - startedAt > 24000) break;
        if (countItems(definition.items) >= objective.targetCount) break;
        try {
          const preferCollectPlugin = bot.canDigBlock(log);
          await digBlock(log, {
            timeoutMs: 4500,
            pathFirst: !bot.canDigBlock(log),
            preferCollectPlugin,
            skipCollect: false,
            postDigTicks: 4,
          });
          minedAny = true;
          emit('info', { msg: 'tree_progress', logs: countItems(definition.items) });
        } catch (_) {
          break;
        }
      }

      if (minedAny) {
        try {
          await gotoNear(seed.position, 2, 3500, 'collect tree drops');
        } catch (_) {
          // Keep collecting from the current ledge.
        }
        await waitTicks(20);
        await collectNearbyDrops(20);
      }
      return {
        minedAny,
        gained: countItems(definition.items) > beforeCluster,
      };
    };

    const preferred = locateCandidate(definition);
    let preferredTried = false;
    if (
      preferred
      && preferred.block
      && preferred.natural === false
      && (preferred.distance || Number.POSITIVE_INFINITY) <= 14
      && (preferred.verticalDelta == null || preferred.verticalDelta <= 8)
    ) {
      preferredTried = true;
      emit('info', {
        msg: 'tree_preferred_seed',
        pos: plainPos(preferred.block.position),
        natural: preferred.natural !== false,
        distance: Math.round((preferred.distance || 0) * 100) / 100,
      });
      const preferredResult = await harvestSeedCluster(
        preferred.block,
        Date.now(),
        preferred.natural === false ? 5 : 4,
      );
      if (preferredResult.gained) return true;
    }

    const structureSeeds = findStructureLogs(definition, Math.min(searchRadius, 48), 8)
      .filter((block) => Math.abs(block.position.y - bot.entity.position.y) <= 12)
      .sort((a, b) => travelScore(a.position) - travelScore(b.position))
      .slice(0, 2);
    if (structureSeeds.length) {
      const startedAt = Date.now();
      for (const seed of structureSeeds) {
        if (Date.now() - treeStartedAt > 18000) break;
        if (countItems(definition.items) >= objective.targetCount) break;
        const result = await harvestSeedCluster(seed, startedAt, 5);
        if (result.gained) return true;
      }
    }

    const seenDirect = new Set();
    const directLogs = [
      ...findReachableBlocks(definition.blockNames, searchRadius, null, 2, 12),
      ...findLocalBlocks(definition.blockNames, 8, 16, 24),
      ...findNearbyBlocksSimple(definition.blockNames, Math.min(searchRadius, 32), 24),
      ...findStructureLogs(definition, Math.min(searchRadius, 48), 16),
    ]
      .filter((block) => {
        const key = `${block.position.x},${block.position.y},${block.position.z}`;
        if (seenDirect.has(key)) return false;
        seenDirect.add(key);
        return true;
      })
      .map((block) => {
        const standable = findStandableNear(block.position, 3, 6);
        const probe = bot.canDigBlock(block)
          ? { path: { length: 0 } }
          : probeReachability(standable || block.position, 2, 120);
        return {
          block,
          reachable: Boolean(probe),
          pathLength: probe ? probe.path.length : Number.POSITIVE_INFINITY,
        };
      })
      .sort((a, b) => {
        if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
        if (a.pathLength !== b.pathLength) return a.pathLength - b.pathLength;
        const aScore = travelScore(a.block.position);
        const bScore = travelScore(b.block.position);
        return aScore - bScore || a.block.position.distanceTo(bot.entity.position) - b.block.position.distanceTo(bot.entity.position);
      })
      .map((entry) => entry.block);
    if (directLogs.length) {
      const startedAt = Date.now();
      for (const seed of directLogs.slice(0, 3)) {
        if (Date.now() - treeStartedAt > 18000) break;
        if (Date.now() - startedAt > 12000) break;
        if (countItems(definition.items) >= objective.targetCount) break;
        const result = await harvestSeedCluster(seed, startedAt, 4);
        if (result.gained) return true;
      }
      if (countItems(definition.items) > before) {
        await waitTicks(10);
        await collectNearbyDrops(12);
        return true;
      }
    }

    if (
      !preferredTried
      && preferred
      && preferred.block
      && (preferred.distance || Number.POSITIVE_INFINITY) <= 14
      && (preferred.verticalDelta == null || preferred.verticalDelta <= 8)
      && Date.now() - treeStartedAt <= 18000
    ) {
      emit('info', {
        msg: 'tree_preferred_seed',
        pos: plainPos(preferred.block.position),
        natural: preferred.natural !== false,
        distance: Math.round((preferred.distance || 0) * 100) / 100,
      });
      const preferredResult = await harvestSeedCluster(
        preferred.block,
        Date.now(),
        preferred.natural === false ? 5 : 4,
      );
      if (preferredResult.gained) return true;
    }

    const treeCandidates = findTreeCandidates(definition, searchRadius, 10);
    if (!treeCandidates.length) return false;
    const startedAt = Date.now();
    let moveFailures = 0;

    for (const tree of treeCandidates) {
      if (Date.now() - treeStartedAt > 20000) break;
      if (Date.now() - startedAt > 24000) break;
      if (countItems(definition.items) >= objective.targetCount) break;
      const base = tree.base;
      try {
        await gotoXZ(base.position, 4, 10000, 'move to tree');
      } catch (err) {
        emit('info', { msg: 'move to tree failed', pos: plainPos(base.position), err: String(err) });
        const reachableLogs = [];
        for (let dy = 0; dy <= 6; dy += 1) {
          for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const candidate = bot.blockAt(base.position.offset(dx, dy, dz));
            if (!candidate || !definition.blockNames.includes(candidate.name)) continue;
            if (!bot.canDigBlock(candidate)) continue;
            reachableLogs.push(candidate);
          }
        }
        if (reachableLogs.length) {
          for (const log of reachableLogs) {
            try {
              await digBlock(log, {
                timeoutMs: 4000,
                pathFirst: true,
                skipCollect: true,
                postDigTicks: 4,
              });
            } catch (_) {
              // Ignore partial fallback failures.
            }
          }
          await waitTicks(20);
          await collectNearbyDrops(20);
          if (countItems(definition.items) > before) {
            return true;
          }
        }
        moveFailures += 1;
        if (moveFailures >= 2) break;
        continue;
      }

      const logs = [];
      const seenLogs = new Set();
      const trunkOffsets = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [-1, 0],
        [0, -1],
      ];
      for (let dy = 0; dy <= 10; dy += 1) {
        let foundAtLevel = false;
        for (const [dx, dz] of trunkOffsets) {
          const candidate = bot.blockAt(base.position.offset(dx, dy, dz));
          if (!candidate || !definition.blockNames.includes(candidate.name)) continue;
          const key = `${candidate.position.x},${candidate.position.y},${candidate.position.z}`;
          if (seenLogs.has(key)) continue;
          seenLogs.add(key);
          logs.push(candidate);
          foundAtLevel = true;
        }
        if (!foundAtLevel && dy >= 4) break;
      }

      for (const log of logs) {
        if (countItems(definition.items) >= objective.targetCount) break;
        try {
          await digBlock(log, {
            timeoutMs: 5000,
            pathFirst: true,
            preferCollectPlugin: true,
            skipCollect: false,
            postDigTicks: 4,
          });
          emit('info', { msg: 'tree_progress', logs: countItems(definition.items) });
        } catch (err) {
          emit('info', { msg: 'tree dig failed', block: log.name, err: String(err) });
        }
      }

      try {
        await gotoNear(base.position, 2, 3500, 'collect tree drops');
      } catch (_) {
        // Ignore cleanup pathing failures.
      }
      await waitTicks(20);
      await collectNearbyDrops(20);
    }

    return countItems(definition.items) > before;
  }

  async function executeBlockCluster(definition, objective) {
    const before = countItems(definition.items);
    if (definition.key === 'cobblestone') {
      const stairProgress = await executeCobbleStaircase(definition, objective);
      if (stairProgress) {
        return true;
      }
    }
    const clusterNames = definition.key === 'cobblestone'
      ? ['stone', 'cobblestone']
      : definition.key === 'dirt'
        ? ['dirt']
        : definition.blockNames;
    const startedAt = Date.now();
    let moveFailures = 0;

    let seedBlocks = definition.key === 'cobblestone'
      ? [
        ...findReachableBlocks(['cobblestone'], searchRadius, null, 2, 6),
        ...findReachableBlocks(['stone'], searchRadius, hasExposedFace, 2, 6),
      ]
      : definition.key === 'dirt'
        ? [
          ...findReachableBlocks(['dirt'], searchRadius, null, 2, 8),
          ...findReachableBlocks(['grass_block'], searchRadius, null, 2, 4),
        ]
      : findReachableBlocks(definition.blockNames, searchRadius, null, 2, 8);

    if (definition.key === 'cobblestone' && !seedBlocks.length) {
      await uncoverNearbyStone();
      seedBlocks = [
        ...findReachableBlocks(['cobblestone'], searchRadius, null, 2, 6),
        ...findReachableBlocks(['stone'], searchRadius, hasExposedFace, 2, 6),
      ];
    }

    const seenSeeds = new Set();
    for (const seedBlock of seedBlocks) {
      if (Date.now() - startedAt > (definition.key === 'cobblestone' ? 36000 : 24000)) break;
      if (countItems(definition.items) >= objective.targetCount) break;
      const seedKey = `${seedBlock.position.x},${seedBlock.position.y},${seedBlock.position.z}`;
      if (seenSeeds.has(seedKey)) continue;
      seenSeeds.add(seedKey);
      try {
        await gotoBlock(seedBlock, 12000, `move to ${definition.displayName}`);
      } catch (err) {
        emit('info', { msg: 'move to cluster failed', block: seedBlock.name, err: String(err) });
        moveFailures += 1;
        if (moveFailures >= 2) break;
        continue;
      }

      if (definition.key === 'cobblestone') {
        let cobbleMined = 0;
        while (Date.now() - startedAt <= 36000 && countItems(definition.items) < objective.targetCount) {
          const nextBlock = findReachableBlock(['cobblestone'], 8)
            || findReachableBlock(['stone'], 8, hasExposedFace)
            || findReachableBlock(['stone'], 6);
          if (!nextBlock) break;
          try {
            await digBlock(nextBlock, {
              timeoutMs: 3500,
              exposeIfNeeded: true,
              collectRounds: 3,
              postDigTicks: 4,
            });
            cobbleMined += 1;
            emit('info', { msg: 'cobble_progress', cobblestone: countItems(definition.items) });
            if (cobbleMined % 4 === 0) {
              await collectNearbyDrops(6);
              emit('info', { msg: 'cobble_collect', cobblestone: countItems(definition.items) });
            }
          } catch (err) {
            emit('info', { msg: 'cobble dig failed', block: nextBlock.name, err: String(err) });
            break;
          }
        }
        await collectNearbyDrops(10);
        continue;
      }

      const cluster = findNearbyCluster(clusterNames, seedBlock.position, 5)
        .filter((block) => definition.key !== 'cobblestone' || block.name === 'cobblestone' || hasExposedFace(block));
      for (const block of cluster) {
        if (countItems(definition.items) >= objective.targetCount) break;
        try {
          await digBlock(block, {
            timeoutMs: 5000,
            exposeIfNeeded: definition.key === 'cobblestone',
          });
        } catch (err) {
          emit('info', { msg: 'cluster dig failed', block: block.name, err: String(err) });
        }
      }
      await collectNearbyDrops(10);
    }

    return countItems(definition.items) > before;
  }

  async function executeColumn(definition) {
    const tip = findReachableBlock(definition.blockNames, searchRadius);
    if (!tip) return false;
    const before = countItems(definition.items);
    let base = tip;
    while (true) {
      const below = bot.blockAt(base.position.offset(0, -1, 0));
      if (!below || !definition.blockNames.includes(below.name)) break;
      base = below;
    }
    try {
      await digBlock(base, { timeoutMs: 7000 });
    } catch (err) {
      emit('info', { msg: 'column gather failed', block: base.name, err: String(err) });
    }
    await waitTicks(6);
    await collectNearbyDrops(8);
    return countItems(definition.items) > before;
  }

  async function executeMobDrop(definition, objective) {
    const before = countItems(definition.items);
    const targets = findNearbyMobs(definition.entityNames, searchRadius, 12);
    if (!targets.length) return false;
    try {
      await gotoXZ(targets[0].position, 6, 14000, `move near ${targets[0].name}`);
    } catch (err) {
      emit('info', { msg: 'move near mob failed', mob: targets[0].name, err: String(err) });
    }
    for (const target of targets) {
      if (countItems(definition.items) >= objective.targetCount) break;
      try {
        await approachEntity(target, 4.25, 18000, `move to ${target.name}`);
      } catch (err) {
        const live = bot.entities[target.id];
        if (!live || !live.position || live.position.distanceTo(bot.entity.position) > 5) {
          emit('info', { msg: 'move to mob failed', mob: target.name, err: String(err) });
          continue;
        }
      }
      await attackMobUntilDrops(target, definition, objective);
    }
    return countItems(definition.items) > before;
  }

  async function executeShearOrHunt(definition, objective) {
    const before = countItems(definition.items);
    const sheepTargets = findNearbyMobs(definition.entityNames, searchRadius, 10);
    if (!sheepTargets.length) return false;
    try {
      await gotoXZ(sheepTargets[0].position, 6, 14000, 'move near sheep');
    } catch (err) {
      emit('info', { msg: 'move near sheep failed', sheep: sheepTargets[0].id, err: String(err) });
    }

    for (const sheep of sheepTargets) {
      if (countItems(definition.items) >= objective.targetCount) break;
      try {
        await approachEntity(sheep, 4.25, 18000, 'move to sheep');
      } catch (err) {
        const live = bot.entities[sheep.id];
        if (!live || !live.position || live.position.distanceTo(bot.entity.position) > 5) {
          emit('info', { msg: 'shear failed', sheep: sheep.id, err: String(err) });
          continue;
        }
      }
      try {
        const sheared = await shearSheep(sheep);
        if (!sheared) {
          emit('info', { msg: 'shear skipped', sheep: sheep.id });
        }
      } catch (err) {
        emit('info', { msg: 'shear failed', sheep: sheep.id, err: String(err) });
      }
    }

    if (countItems(definition.items) > before) return true;
    return executeMobDrop(definition, objective);
  }

  async function executeLeafDrop(definition, objective) {
    const leaf = findReachableBlock(definition.blockNames, searchRadius);
    if (!leaf) return false;
    const before = countItems(definition.items);
    await gotoBlock(leaf, 16000, 'move to leaves');
    const cluster = findNearbyCluster(definition.blockNames, leaf.position, 4).slice(0, 20);

    for (const block of cluster) {
      if (countItems(definition.items) >= objective.targetCount) break;
      try {
        await digBlock(block, { emptyHand: true, timeoutMs: 4000 });
      } catch (err) {
        emit('info', { msg: 'leaf break failed', err: String(err) });
      }
    }

    await waitTicks(20);
    await collectNearbyDrops(10);
    return countItems(definition.items) > before;
  }

  function berryAge(block) {
    if (!block) return 0;
    if (typeof block.getProperties === 'function') {
      const props = block.getProperties();
      if (props && typeof props.age === 'number') return props.age;
    }
    if (Number.isFinite(block.metadata)) return block.metadata;
    return 0;
  }

  async function executeMaturePlant(definition) {
    const bush = findReachableBlock(definition.blockNames, searchRadius);
    if (!bush) return false;
    const before = countItems(definition.items);

    try {
      await gotoBlock(bush, 16000, 'move to mature plant');
      const live = bot.blockAt(bush.position);
      if (!live) return false;
      if (berryAge(live) >= 2) {
        emit('action', { action: 'harvest', block: live.name, pos: plainPos(live.position) });
        await bot.activateBlock(live);
        await waitTicks(6);
        await collectNearbyDrops();
      } else {
        await digBlock(live, { timeoutMs: 5000 });
      }
    } catch (err) {
      emit('info', { msg: 'mature plant gather failed', err: String(err) });
    }

    return countItems(definition.items) > before;
  }

  async function executeShearedBlock(definition) {
    const block = findReachableBlock(definition.blockNames, searchRadius);
    if (!block) return false;
    const before = countItems(definition.items);
    try {
      await digBlock(block, { useShears: true, timeoutMs: 7000 });
    } catch (err) {
      emit('info', { msg: 'sheared block gather failed', block: block.name, err: String(err) });
    }
    return countItems(definition.items) > before;
  }

  async function executeObjective(definition, objective) {
    switch (definition.strategy) {
      case 'tree':
        return executeTree(definition, objective);
      case 'block_cluster':
        return executeBlockCluster(definition, objective);
      case 'column':
        return executeColumn(definition, objective);
      case 'mob_drop':
        return executeMobDrop(definition, objective);
      case 'shear_or_hunt':
        return executeShearOrHunt(definition, objective);
      case 'leaf_drop':
        return executeLeafDrop(definition, objective);
      case 'mature_plant':
        return executeMaturePlant(definition);
      case 'sheared_block':
        return executeShearedBlock(definition);
      default:
        return false;
    }
  }

  async function waitForStarterKit() {
    for (let i = 0; i < 120; i += 1) {
      const ready = bot.inventory.items().some((item) =>
        item.name.endsWith('_axe')
        || item.name.endsWith('_pickaxe')
        || item.name.endsWith('_shovel')
      );
      if (ready) return true;
      await waitTicks(2);
    }
    return false;
  }

  async function eatIfNeeded() {
    if (bot.food == null || bot.food >= 16) return;
    const food = bot.inventory.items().find((item) =>
      item.name === 'cooked_beef' || item.name === 'bread'
    );
    if (!food) return;
    try {
      await bot.equip(food, 'hand');
      await bot.consume();
      emit('action', { action: 'eat', item: food.name });
    } catch (err) {
      emit('info', { msg: 'eat failed', err: String(err) });
    }
  }

  async function explore(anchorPos, step, preferredLandmark = null, allowRingFallback = true) {
    if (anchorPos && bot.entity.position.y < anchorPos.y - 2) {
      try {
        await gotoNear(anchorPos, 3, 7000, 'return to surface');
      } catch (_) {
        // Keep exploring from the current ledge if ascent fails.
      }
    }
    const landmark = preferredLandmark || findExplorationLandmark(Math.min(searchRadius, 48));
    if (landmark && landmark.position.distanceTo(bot.entity.position) > 6) {
      const dx = landmark.position.x - bot.entity.position.x;
      const dz = landmark.position.z - bot.entity.position.z;
      const flatDistance = Math.sqrt((dx * dx) + (dz * dz));
      const verticalDelta = Math.abs(landmark.position.y - bot.entity.position.y);
      if (flatDistance > 12 || verticalDelta > 4) {
        // Prefer ring exploration over long or vertical landmark chases.
      } else {
        try {
          await gotoNearPathFirst(landmark.position, 3, 9000, 'explore landmark');
          emit('action', {
            action: 'explore_landmark',
            block: landmark.name,
            pos: plainPos(landmark.position),
          });
          return true;
        } catch (err) {
          emit('info', {
            msg: 'landmark explore failed',
            block: landmark.name,
            pos: plainPos(landmark.position),
            err: String(err),
          });
          if (!allowRingFallback) return false;
        }
      }
    }
    if (!allowRingFallback) return false;
    const angle = ((step * 73) % 360) * (Math.PI / 180);
    const ring = 22 + ((step % 4) * 10);
    const target = {
      x: Math.round(anchorPos.x + (Math.cos(angle) * ring)),
      y: Math.round(anchorPos.y),
      z: Math.round(anchorPos.z + (Math.sin(angle) * ring)),
    };
    const startedFrom = bot.entity.position.clone();
    try {
      await gotoXZ(target, 5, 7000, 'explore');
      emit('action', { action: 'explore', target, step });
      return true;
    } catch (err) {
      const moved = bot.entity.position.distanceTo(startedFrom);
      if (moved >= 6 && bot.entity.position.y >= startedFrom.y - 2) {
        emit('action', {
          action: 'explore',
          target,
          step,
          partial: true,
          moved: Math.round(moved * 100) / 100,
        });
        return true;
      }
      emit('info', { msg: 'explore failed', target, err: String(err) });
      return false;
    }
  }


  async function returnTo(anchorPos, radius) {
    const dx = bot.entity.position.x - anchorPos.x;
    const dz = bot.entity.position.z - anchorPos.z;
    const distance = Math.sqrt((dx * dx) + (dz * dz));
    if (distance <= radius && bot.entity.position.y >= anchorPos.y - 2) return true;
    try {
      await gotoNear(anchorPos, Math.max(3, radius - 1), 12000, 'return to spawn');
      emit('action', {
        action: 'return_to_anchor',
        pos: plainPos(bot.entity.position),
        radius,
      });
      return true;
    } catch (err) {
      emit('info', { msg: 'return failed', err: String(err) });
      return false;
    }
  }

  function stop() {
    bot.clearControlStates();
    try {
      bot.pathfinder.stop();
    } catch (_) {
      // Ignore shutdown races.
    }
  }

  return {
    findExplorationLandmark,
    locateCandidate,
    executeObjective,
    waitForStarterKit,
    eatIfNeeded,
    explore,
    returnTo,
    inventorySummary,
    countItems,
    passiveMobSnapshot,
    plainPos,
    stop,
  };
}

module.exports = { createSkillLibrary };
