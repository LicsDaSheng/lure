export const networkProxy = `
ALTER TABLE settings ADD COLUMN proxy_enabled INTEGER NOT NULL DEFAULT 0 CHECK(proxy_enabled IN (0,1));
ALTER TABLE settings ADD COLUMN http_proxy TEXT;
ALTER TABLE settings ADD COLUMN https_proxy TEXT;
ALTER TABLE settings ADD COLUMN no_proxy TEXT NOT NULL DEFAULT 'localhost,127.0.0.1,::1';
`;
