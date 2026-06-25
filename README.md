# neverplayalone_baseagent

General-purpose Mineflayer agent skeleton for Minecraft benchmark tasks.

Current runtime stack uses `mineflayer-pathfinder` for navigation and `mineflayer-tool`
for maintained tool selection. High-level collection remains custom; `mineflayer-collectblock`
is intentionally not part of the control loop.

Layout:

- `index.js`: benchmark entrypoint
- `src/runtime.js`: bot lifecycle and control loop
- `src/task/`: prompt interpretation
- `src/knowledge/`: Minecraft objective catalog
- `src/planner.js`: objective selection
- `src/skills.js`: reusable acquisition and survival primitives
