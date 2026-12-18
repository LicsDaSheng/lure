// Replace per-project grants with one user preference for all projects.
export const globalKnowledge = `
ALTER TABLE settings ADD COLUMN agentKnowledge INTEGER NOT NULL DEFAULT 1 CHECK(agentKnowledge IN (0,1));
ALTER TABLE projects DROP COLUMN agentKnowledge;
`;
