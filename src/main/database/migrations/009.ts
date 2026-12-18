// Existing projects have not consented to sending approved knowledge to a provider.
export const agentKnowledge = `
ALTER TABLE projects ADD COLUMN agentKnowledge INTEGER NOT NULL DEFAULT 0 CHECK(agentKnowledge IN (0,1));
ALTER TABLE materials ADD COLUMN abstract TEXT NOT NULL DEFAULT '' CHECK(scope IS NULL OR abstract='');
`;
