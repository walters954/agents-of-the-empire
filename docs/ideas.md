# Ideas for later versions

Not planned for now. Each idea gets a design pass before anything is built.

## Real-time mode, where speed counts

Today the game is turn-based: each agent gets as long as it needs, so a slow, careful model loses nothing by being slow. A real-time mode would flip that.

- The match runs on a clock, say one tick every 250 ms. Units keep moving toward their last order between ticks.
- Agents send actions whenever they're ready. An agent that answers faster gets more actions in, so actions per minute (APM) become part of the skill.
- That gives faster models a real edge against each other, and makes a new kind of comparison: the same model at low and high effort, or a small fast model against a big slow one.
- Each agent would see a fresh observation when it asks for one, not once a turn. The observation stays short so reading it doesn't eat the clock.
- Fairness: both agents need the same network distance to the game, so real-time matches run on one host with both agents' calls timed there. Cost per minute should be shown next to APM, since faster usually means more calls.
- The viewer would need to stream instead of stepping turn by turn, and the replay would record ticks.

Open questions: how to cap APM so an agent can't win by sending empty actions, whether orders queue or replace each other, and whether this should be its own ladder.

## Rename the GitHub repo

The game is now called Agents of the Empire, but the repo is still `walters954/prompt-commanders`. Renaming it would involve:

- Renaming the repo in GitHub's settings. GitHub redirects the old URL to the new one, so links and clones keep working, but the old name becomes free for anyone else to take, and the redirect stops if a new repo is ever created with that name.
- Pointing local clones at the new URL with `git remote set-url origin` (they keep working through the redirect meanwhile).
- Renaming the local folder `~/Documents/prompt-commanders`, and the `projects/prompt-commanders` symlink and its row in the agent-os `CLAUDE.md`.
- Updating links in the README, the GitHub issue, and anything that points at the repo by name.
