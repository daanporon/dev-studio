-- 0069-mcp-clients.sql — hermes-dev-studio-mcp U2 (KTD4): the MCP clients the operator allows to talk to
-- dev-studio (`ds mcp client add`, bin/mcp/clients.ts). No token is stored: only its SHA-256.
--   name           the client's name (`[a-z0-9-]{1,40}`); its answers and messages read `via mcp:<name>`
--   token_hash     hex SHA-256 of the `dsm_…` token printed once by `add` or `rotate`; every client has one,
--                  even one that only uses stdio
--   read_only      1: only the read tools
--   removed_at     set by `ds mcp client remove`; the row stays as the record of who had access, and a re-add
--                  of the name inserts a new row
--   last_used_at   the last call, written at most once a minute per client
CREATE TABLE mcp_clients (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  read_only INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0, 1)),
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  last_used_at INTEGER
);
CREATE UNIQUE INDEX mcp_clients_active_name ON mcp_clients(name) WHERE removed_at IS NULL;
