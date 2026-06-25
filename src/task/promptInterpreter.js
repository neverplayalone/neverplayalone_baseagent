const { OBJECTIVE_CATALOG } = require('../knowledge/catalog');

function parseReturnRadius(prompt) {
  const match = prompt.match(/\bwithin\s+(\d+)\s+blocks?\s+of\s+spawn\b/i);
  return match ? parseInt(match[1], 10) : 20;
}

function parseAcquireObjectives(prompt) {
  const lower = prompt.toLowerCase();
  const objectives = [];

  for (const entry of OBJECTIVE_CATALOG) {
    let matchedIndex = Number.POSITIVE_INFINITY;
    let matchedCount = null;

    for (const alias of entry.aliases) {
      const regex = new RegExp(`\\b(\\d+)\\s+${alias}\\b`, 'i');
      const match = regex.exec(lower);
      if (!match) continue;
      const index = match.index >= 0 ? match.index : 0;
      if (index < matchedIndex) {
        matchedIndex = index;
        matchedCount = parseInt(match[1], 10);
      }
    }

    if (matchedCount == null) continue;
    objectives.push({
      id: `${entry.key}:${matchedIndex}`,
      type: entry.kind,
      key: entry.key,
      displayName: entry.displayName,
      targetCount: matchedCount,
      priorityHint: objectives.length,
      utility: entry.utility,
    });
  }

  objectives.sort((a, b) => {
    const aIndex = parseInt(a.id.split(':')[1], 10);
    const bIndex = parseInt(b.id.split(':')[1], 10);
    return aIndex - bIndex;
  });

  return objectives.map((objective, index) => ({
    ...objective,
    priorityHint: index,
  }));
}

function interpretPrompt(prompt) {
  const objectives = parseAcquireObjectives(prompt);
  return {
    rawPrompt: prompt,
    mode: objectives.length ? 'objective_driven' : 'explore_and_observe',
    objectives,
    constraints: {
      keepInventory: true,
      returnToSpawn: /\bspawn\b/i.test(prompt),
      returnRadius: parseReturnRadius(prompt),
    },
  };
}

module.exports = { interpretPrompt };
