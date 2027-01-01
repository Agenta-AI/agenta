# Two independent installations

Use two disposable API deployments with distinct PostgreSQL, Redis, SuperTokens and signing configuration. Use independent clients. Record only response status and equality checks. Never copy a credential from one client into the other.

1. Before serving the local database, call `await create_local_owner()` in the API process environment. Keep the returned key private. Start the API. Without credentials, submit an empty body to `POST /sessions/streams/` and expect 401. With the local key, read `GET /profile` and `GET /projects/`. Save the user and default project IDs in memory. Confirm the role is owner and `POST /sessions/query` with an empty object returns 200. Restart the API and repeat with the same key. Both IDs must match.
2. On the remote deployment use a short test session lifetime. Sign up and sign in through SuperTokens. Keep the access token without automatic refresh. Use the admin account fixtures to create a different organization and project, and add this user as an editor in both. Send the project ID with every company request.
3. Check that the company session query returns 200. An empty object sent to `POST /sessions/turns/` reaches validation and returns 422. After token expiry both requests must return 401. Repeat the local profile, project and session queries and compare the IDs from step 1.
4. Sign in again and repeat the positive company checks. Remove the editor's project and organization memberships. Repeat before the new token expires. Both company requests must return 401. The same token must still open a separate control project. Repeat the local checks and compare both IDs again.

These checks cover admission to the API. They do not execute a device turn. A populated OSS installation may require an administrator to seed the control project after signup.
