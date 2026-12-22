# Tasks

## 1. Vault

- [ ] 1.1 Add the kind `composio_project`, `PLATFORM_SECRET_KINDS` and the enum migration
- [ ] 1.2 Leave platform kinds out of every DAO read, list, update and delete, refuse them in the row mapping and in the create and update DTOs
- [ ] 1.3 Read and create-once methods on the DAO and on `VaultService`
- [ ] 1.4 One test that runs every reader of the vault against a stored project key

## 2. Composio calls

- [ ] 2.1 `ComposioProjects`: placement rule, organization checks, creation on first use
- [ ] 2.2 Pass the scope from connections, tools, automations and the MCP gateway
- [ ] 2.3 Event address for each organization, and the worker's address check
- [ ] 2.4 `COMPOSIO_PROJECT_KEY_ALLOWED_IPS`
- [ ] 2.5 Log only the status of a failed Composio call

## 3. Old connections

- [ ] 3.1 Mark connections of the shared project at API start
- [ ] 3.2 Set up the automations of a connection again when it is linked again
- [ ] 3.3 Show "Needs reconnect" in the app, in every language

## 4. Before the setting is turned on in a deployment

- [ ] 4.1 Check with a test project: connect, run a tool, search, one automation event
- [ ] 4.2 Find the function limits a project key needs there and set them
- [ ] 4.3 Check the limit by outbound address on staging
- [ ] 4.4 Add the settings to the Helm chart, for the API workload only
- [ ] 4.5 Choose a quiet moment for the switch
