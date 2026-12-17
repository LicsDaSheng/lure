export const transcriptDetail = `
ALTER TABLE settings ADD COLUMN transcriptDetail INTEGER NOT NULL DEFAULT 1 CHECK(transcriptDetail BETWEEN 1 AND 4);
`;
