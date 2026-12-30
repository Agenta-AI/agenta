# Tasks

The table below gives the order. Section 3 needs section 2. Section 4 needs the setup contract of section 1 and the approved design of AGE-4665. The parts in section 0 that can still change the design are 0.3, 0.4 and 0.9. Task 1.1 needs the `steps` field of 2.7, and the stop tests of 1.9 need 2.3 and 2.5.

## Order of the build

| When | Tasks | Reason |
| --- | --- | --- |
| First part, in its own pull request | 1.1, 1.4, 1.8, 2.1 to 2.10, 4.4 | Shared code and documented facts. |
| Now | 1.2, 1.3, 1.7, 3.1 to 3.3, 3.6, 3.7, 4.1 to 4.3, 4.5 | Part 1 of the install test answered them. In 1.3 and 3.3, an error that is not known yet gets the general handling, until 0.3 and 0.9 are complete. |
| After the separate pull request for approval answers | 3.5 | It uses the shared rule of D16. Approvals in 3.1 are complete only with it. |
| Now, the first part of 1.5 | 1.5: the signature, the locator and `created` | The payloads are recorded. Test data must be invented. |
| After the `prompted` events of 0.4 | 1.5: `prompted`, and 3.5 | Their payload is not confirmed. |
| After the tasks above | 1.6 and 1.9 after all of 1.5, 3.4 after 3.3, 3.5 and 3.6, section 5 last | They need the finished adapter. |

Do not show Linear in the product before section 5 passes. The registry entry of 1.6 and the platform list of 4.1 make it visible.

## 0. Test with a real Linear install

These tests need a Linear test workspace with an admin, and a public HTTPS address that records requests.

- [x] 0.1 Create an app through the prefilled link and request a client credentials token with no browser install. Result: 200 with the four scopes. The app user can be mentioned and delegated to. There is no install button, and no install is necessary. A second token request works, and the older token still works.
- [ ] 0.2 Record what the prefilled link fills in. Result: client credentials, the webhook address and `AgentSessionEvent` work, and Linear shows both secrets again. Still open: the name rule for capital letters and for a word such as "Linearity", the icon and the description in the form, and the address of the page where an admin changes the teams.
- [ ] 0.3 Record the errors of the token request. Result: a wrong secret gives 400 with `invalid_secret`. Still open: the errors for client credentials that are off and for refused scopes, what a member who is not an admin sees, and the roles on Enterprise.
- [ ] 0.4 Record the raw payloads. Result for `created` after a mention and after a delegation: complete, see the table in the design. **Not confirmed: the `prompted` event** for a selected option, typed text and a stop, with the place of the body, the `signal` and `createdAt`. The shape of `guidance` is also open.
- [x] 0.5 Answer a `select` with an option, then with free text. Result: the body holds the option's value, and the person sees it as their message. The value is therefore the label (D16).
- [x] 0.6 Press Stop in a running session and in a session that waits for an answer. Result: a prompt with `signal: stop` and the body "stop". A `response` completes the session.
- [x] 0.7 Answer the first delivery with 500, and another one with 202. Result: after the 500, a retry came after 60 seconds with the same `Linear-Delivery`, session and activity, and with a new `webhookTimestamp`. After the 202, no retry came in 7.5 minutes. The route answers 200.
- [x] 0.8 Wait before the first activity and between two activities. Result: the API shows `pending` after 15 seconds and `active` after 31 minutes. An `action` after a `response`, and a `thought` during an `elicitation`, make the session `active` again (D9). What the screen shows after 15 seconds is not recorded.
- [ ] 0.9 Delete the app, rotate the client secret, and remove a team from the app. Record the error of the next token request and of the next API call, and if a deleted app and a wrong client secret give different errors. Check that a token request after a removal does not add the agent again.
- [ ] 0.10 Mention one agent from another agent's answer. Record whether a session starts and whether `creator` is empty.
- [x] 0.11 Check that `read` lists the workspace's members. Result: it does, and `app` marks the app users.
- [ ] 0.12 Write the results into the design, and correct the specs and the tasks. Part 1 and the `created` events of part 2 are complete. Next: the `prompted` events and their `createdAt` (D16). After the last checks: the errors of 0.3 and 0.9.

**Not covered by the prepared install test.** Nobody has tested these points. Do not read them as facts. They do not block a first build.

- 0.3: what a member who is not an admin sees, and the roles on Enterprise.
- 0.4: a mention in a document or a project, and a delegation by an automation.
- 0.7: the second and third retries of a failed delivery, after 1 hour and 6 hours. A retry after a 202 that comes later than 7.5 minutes.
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
- [ ] 3.5 Linear's part of D16: send the label as the `value`, set `sent_at` from the `createdAt` of the activity, and return the `createdAt` of the `elicitation` in the receipt. **Depends on the separate pull request for approval answers**, which holds the shared rule for every channel and its tests. That fix is not part of Linear.
- [ ] 3.6 Shared: no progress after an answer or during a question (D9), with one lock for each conversation. Test it with two outbox workers.
- [ ] 3.7 Add `rendering.controls.stop_shown` and the one last message after a stop in Linear (D8). Test a stop during a run with and without text, during an approval, and after the turn ended.

## 4. Setup and settings screens (frontend) and docs

- [ ] 4.1 Add Linear to the platform list, labels, icon and texts in `@agenta/settings-ui`, in every language.
- [ ] 4.2 Build the setup flow and the states of D5 from the approved design. Read `document.link`, `oauth.client_name` and `webhook.url` from `document.content`, `linear_organization_name`, `linear_url_key` and `application_name`. Use the variant without an approval, with the button "Connect Linear".
- [ ] 4.3 Build the manage view without place rules, with the people list, the new secrets form and disconnect.
- [ ] 4.4 Change the shared form for new secrets to the rules of D5: `flags.is_active` for every channel, and any one secret for Linear only. Check that Slack and WhatsApp still require the first secret, and show the notice of the archive response for Linear.
- [ ] 4.5 Write the "Connect Linear" guide, with the self-hosting needs (a public HTTPS address in `AGENTA_API_URL`), the steps for an owner who is not a Linear admin, the webhook check after a reconnect, and what happens to a waiting message after a stop.

## 5. Live check

- [ ] 5.1 With a real workspace, run: setup, a mention, a delegation, a follow-up, a follow-up during a turn, an approval, a denial, a stop during a run, a stop during an approval, a failed run, a refused person, new secrets and disconnect. Also write as a refused person while an approval is open, and check that the approval can still be answered.
- [ ] 5.2 Run a delegation on a cold cloud sandbox. Check that Linear never shows the agent as unresponsive.
