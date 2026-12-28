# Tasks

The table below gives the order. Section 3 needs section 2. Section 4 needs the setup contract of section 1 and the approved design of AGE-4665. The parts in section 0 that can change the design are 0.1, 0.2, 0.3, 0.5 and 0.9. Task 1.1 needs the `steps` field of 2.7, and the stop tests of 1.9 need 2.3 and 2.5.

## Order of the build

| When | Tasks | Reason |
| --- | --- | --- |
| Now | 2.1 to 2.10, 4.4 | Shared code and the shared form. No Linear behavior decides them. |
| Now, after 2.7 | 1.1, 1.4, 1.8 | They use only facts from Linear's documentation. The three fields of 1.1 stay provisional until 0.1. |
| After the test | 1.2 (0.1, 0.2), 1.3 (0.1 to 0.3), 1.5 (0.4, 0.5), 1.7 (0.11), 3.1 (0.5, 0.6, 0.8), 3.2 (0.8), 3.3 (0.9), 4.1 to 4.3 and 4.5 (0.1, 0.2) | The numbers in brackets are the tests that can change the task. |
| After the tasks above | 1.6 and 1.9 after 1.5, 3.4 after 3.3, section 5 last | They need the finished adapter. |

Do not show Linear in the product before section 5 passes. The registry entry of 1.6 and the platform list of 4.1 make it visible.

## 0. Test with a real Linear install

These tests need a Linear test workspace with an admin, and a public HTTPS address that records requests.

- [ ] 0.1 Create an app through the prefilled link and request a client credentials token with the four scopes, with no browser install. Check that people can mention the app user and delegate to it, and that `AgentSessionEvent` arrives. Record if the token request works before an install. If an install is necessary, test the install link of D15: if it completes with no exchange of the code, if it works after some days, what changes in the API when the admin approves (the SDK types name `isMentionable`, `isAssignable` and `supportsAgentSessions` on a user), and which error the token request gives before the approval and after a cancelled install. Also check if the admin can install the app in Linear directly after they create it, with no install link. If yes, one request to the admin is enough (D15).
- [ ] 0.2 Record what the prefilled link fills in: the name, description, icon, webhook, `AgentSessionEvent` and client credentials. Check how Linear applies the name rule: capital letters and a word such as "Linearity". Record the address of the page where an admin changes the teams. Record where Linear shows the client ID, the client secret and the signing secret, and how often it shows them. If the client secret is shown only once, record how an admin creates a new one and if the old one stops at once. This result selects the text for a wrong client ID or client secret (D4). If the signing secret is shown only once, also correct the hint for it.
- [ ] 0.3 Check that only an admin can create an app, also through the prefilled link, and what a member sees. Check the roles on Enterprise. Record the errors of the token request for a wrong secret, for client credentials turned off, and for refused scopes.
- [ ] 0.4 Record the raw payloads of `created` after a mention, a delegation, a mention in a document or a project, and a delegation by an automation. Check `creator`, `promptContext` and the place of the body in `prompted`.
- [ ] 0.5 Answer a `select` with an option, then with free text. Record whether the body holds the value or the label, and what the person sees. If people see the choice token, use the label as the value.
- [ ] 0.6 Press Stop in a running session and in a session that waits for an answer. Record the event and the state of the session after a `response`.
- [ ] 0.7 Answer the first delivery with 500. Record the `webhookTimestamp` and the IDs of the second one. Check that 202 is a failed delivery.
- [ ] 0.8 Wait longer than 10 seconds before the first activity, and longer than 30 minutes between two activities. Record what people see and whether the next activity recovers the session. Post an `action` after a `response`, and a `thought` while an `elicitation` is open, and record the state.
- [ ] 0.9 Delete the app, rotate the client secret, and remove a team from the app. Record the error of the next token request and of the next API call, and if a deleted app and a wrong client secret give different errors. Check that a token request after a removal does not add the agent again.
- [ ] 0.10 Mention one agent from another agent's answer. Record whether a session starts and whether `creator` is empty.
- [ ] 0.11 Check that `read` lists the workspace's members, and how the list marks app users.
- [ ] 0.12 Write the results into the design, and correct the specs and the tasks. Keep one of the two texts for a wrong client ID or client secret, and remove the other scenario. If an install is necessary, add requirements and tasks for the install link, "Check approval", the static page and its redirect address. Add the state "Not installed yet" only if the check passes before the approval and another Linear call shows the approval. Name that call. If the body of an approval answer holds the label (task 0.5), add the guard against a repeated answer to section 2. Choose one or two requests to the admin.

**Not covered by the prepared install test.** Nobody has tested these points. Do not read them as facts. They do not block a first build.

- 0.1: if the install link works after some days.
- 0.3: what a member who is not an admin sees, and the roles on Enterprise.
- 0.4: a mention in a document or a project, and a delegation by an automation.
- 0.7: the second and third retries of a failed delivery, after 1 hour and 6 hours.
- 0.10: a mention of one agent in the answer of another agent.

## 1. Connection and inbound (backend)

- [ ] 1.1 Add `ChannelSecretKind.LINEAR` and the capability declaration of D6, and read `linear_organization_name` before `application_name` for the default connection name.
- [ ] 1.2 Build the manifest and the prefilled link, with the name rules and the public address check.
- [ ] 1.3 Write `verify_connection` with the token request, the workspace query and the error messages.
- [ ] 1.4 Write the token cache with one new token after a 401.
- [ ] 1.5 Write the signature check, the locator and the event mapping, with the payloads of task 0.4 as test data.
- [ ] 1.6 Add the route with status 200, the registry entry and the four public endpoint entries.
- [ ] 1.7 List the workspace's active human members for the people picker.
- [ ] 1.8 Return the disconnect notice from `revoke_installation`.
- [ ] 1.9 Unit tests for each scenario of `linear-connection` and `linear-conversation`.

## 2. Shared pipeline (backend)

- [ ] 2.1 Add `post_received` to the interface and call it from the dispatcher after the queue decision, and after an approval answer that continues the run.
- [ ] 2.2 Add `error` to `RenderPart` and set it for a failed start, a run with no answer and a run that failed after some text.
- [ ] 2.3 Correct the stop command: the waiting turn, also after the watchdog released its lock, and the consumed event. Test it with the real `SessionCommandsService`, and check that the queue in Agenta accepts the next message.
- [ ] 2.4 Forget a closed approval after a stop and after a late answer.
- [ ] 2.5 Post "Stopped." for a cancelled turn with no text.
- [ ] 2.6 Move the tool name rule into one helper for approvals and steps.
- [ ] 2.7 Add `rendering.controls.steps`, `post_step` and the step loop.
- [ ] 2.8 Post the text for a turn that waits for anything other than one approval. First reproduce today's card on one channel.
- [ ] 2.9 Name the new `error` field in the bridge documentation.
- [ ] 2.10 Unit tests for `channel-progress` and `channel-stop`. The existing channel tests pass with no changes apart from the stop text.

## 3. Delivery (backend)

- [ ] 3.1 Map text, indicator, error and approval parts to activities.
- [ ] 3.2 Write `post_received` and `post_step`.
- [ ] 3.3 Map GraphQL errors to status codes, and turn the connection off on a refused credential.
- [ ] 3.4 Unit tests for `linear-delivery`. Measure the time from the webhook to the first activity on a local stack.

## 4. Setup and settings screens (frontend) and docs

- [ ] 4.1 Add Linear to the platform list, labels, icon and texts in `@agenta/settings-ui`, in every language.
- [ ] 4.2 Build the setup flow and the states of D5 from the approved design. Read `document.link`, `oauth.client_name` and `webhook.url` from `document.content`, `linear_organization_name`, `linear_url_key` and `application_name`.
- [ ] 4.3 Build the manage view without place rules, with the people list, the new secrets form and disconnect.
- [ ] 4.4 Change the shared form for new secrets to the rules of D5: `flags.is_active` for every channel, and any one secret for Linear only. Check that Slack and WhatsApp still require the first secret, and show the notice of the archive response for Linear.
- [ ] 4.5 Write the "Connect Linear" guide, with the self-hosting needs (a public HTTPS address in `AGENTA_API_URL`), the steps for an owner who is not a Linear admin, the webhook check after a reconnect, and what happens to a waiting message after a stop.

## 5. Live check

- [ ] 5.1 With a real workspace, run: setup, a mention, a delegation, a follow-up, a follow-up during a turn, an approval, a denial, a stop during a run, a stop during an approval, a failed run, a refused person, new secrets and disconnect.
- [ ] 5.2 Run a delegation on a cold cloud sandbox. Check that Linear never shows the agent as unresponsive.
