# Tasks

## 1. Vault

- [x] 1.1 Add the kind `composio_project`, `PLATFORM_SECRET_KINDS` and the enum migration
- [x] 1.2 Leave platform kinds out of every DAO read, list, update and delete, refuse them in the row mapping and in the create and update DTOs
- [x] 1.3 Read and create-once methods on the DAO and on `VaultService`
- [x] 1.4 One test that runs every reader of the vault against a stored project key

## 2. Composio calls

- [x] 2.1 `ComposioProjects`: placement rule, organization checks, creation on first use
- [x] 2.2 Pass the scope from connections, tools, automations and the MCP gateway
- [x] 2.3 Event address for each organization, and the worker's address check
- [x] 2.4 `COMPOSIO_PROJECT_KEY_ALLOWED_IPS`
- [x] 2.5 Log only the status of a failed Composio call

## 3. Old connections

- [x] 3.1 Mark connections of the shared project at API start
- [x] 3.2 Set up the automations of a connection again when it is linked again
- [x] 3.3 Show "Needs reconnect" in the app, in every language

## 4. Before the setting is turned on in a deployment

- [ ] 4.1 Check with a test project: connect, run a tool, search, one automation event
- [ ] 4.2 Find the function limits a project key needs there and set them
- [ ] 4.3 Check the limit by outbound address on staging
- [x] 4.4 Add the settings to the Helm chart, for the API workload only
- [ ] 4.5 Choose a quiet moment for the switch
