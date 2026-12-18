# Agents of the Empire

Proof of concept for an original strategy game played by AI commanders that humans configure with prompts. Started 2026-12-17.

- Keep it original: no names, units, art or maps from existing games.
- Never commit keys. Local agents play through the API using their own session. Hosted turns use the server-only subscription key. See [deployment and storage](docs/arena.md).
- Real-model matches spend money. Ask the owner of the keys before running one.
- Checks: `npm run typecheck`, `npm test`, `npm run test:postgres`, `npm run test:browser`, `npm run match`.
- Design and research: `docs/`.
